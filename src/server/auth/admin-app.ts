import "server-only"
import { randomBytes } from "node:crypto"
import { and, eq, gt, isNull, lt } from "drizzle-orm"
import { cookies } from "next/headers"
import type { AdminProfile } from "@/lib/api/contracts/session"
import { ADMIN_APP_SESSION_METHOD, ADMIN_APP_START_TTL_MS, adminAppCompleteUrl, adminAppSessionLifetimeMs, adminAppSignInPath, adminAppSourceMethodOk, adminAppSourceRefusal, type AdminAppResult } from "@/lib/auth/admin-app"
import { writeAudit } from "../audit"
import { db, withTx } from "../db"
import { adminMembers } from "../db/schema"
import { authAdminAppStarts, authAppHandoffs } from "../db/schema/identity"
import { getEnv } from "../env"
import { HttpError } from "../http/errors"
import { newId } from "../ids"
import { log } from "../log"
import { countEvent } from "../monitoring/minutes"
import { sha256hex } from "../security/crypto"
import { getAdmin, type AdminActor } from "./dal"
import { deletionPending, openSession, userById, type RequestMeta } from "./identity"
import { limitOauthStart, limitTokenConsume } from "./limits"
import { APP_CODE_RE, APP_VERIFIER_RE, HANDOFF_TTL_MS, challengeOf, hashHandoffCode, newHandoffCode, type AppClient } from "./oauth/app-core"
import { sessionById, sessionPolicy } from "./session"
import { sessionAuthOf } from "./session-auth"

/**
 * Admin (Control Center) sign-in for the native apps (the pure rules and the whole flow:
 * src/lib/auth/admin-app.ts).
 *
 * The sign-in itself is the Control Center's own (password, then the authenticator code or a
 * recovery code), always asked again in app hand-off mode. What this adds is the way back:
 *  - app-start remembers { client, challenge } for this browser: a row keyed by sha256 of a random
 *    value whose only copy is an httpOnly SameSite=Lax cookie (__Host- on https), 10 minutes. It
 *    never skips the sign-in page and never touches the browser's admin session;
 *  - app-complete (reached only by the tap on "Open the Yard app") hands off only for a live web
 *    admin session whose authenticator was passed during this flow, as a single-use code
 *    (auth_app_handoffs, actor admin, provider password, sha256 only, 2 minutes) bound to the
 *    challenge and to that session (source_session_id), returned on the site's own https
 *    callback (https://<site>/app/admin/complete), which only the verified Yard app receives;
 *  - app-exchange trades { code, verifier } for a NEW admin session in the app's cookie jar,
 *    method admin_app, carrying the source session's authenticator / re-auth times and never
 *    outliving it; the source session must still be live.
 * The shopper / brand exchange (oauth/app-exchange.ts) never claims admin hand-offs.
 */

const startCookie = () => (getEnv().cookieSecure ? "__Host-" : "") + "yard_admin_app"
const startCookieOptions = (maxAgeSec: number) => ({ httpOnly: true, sameSite: "lax", secure: getEnv().cookieSecure, path: "/", maxAge: maxAgeSec }) as const
const absolute = (path: string) => new URL(path, getEnv().publicUrl).toString()
const START_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/

/**
 * GET /api/auth/admin/app-start. Remembers the start and returns the Control Center sign-in page in
 * app hand-off mode (next = app-complete), always: the page asks for the password and the
 * authenticator code whatever session this browser holds, so nothing is handed off silently.
 */
export async function startAdminAppSignIn(input: { client: AppClient; challenge: string }, meta: RequestMeta): Promise<string> {
  try {
    await limitOauthStart(meta.ipHash)
  } catch (e) {
    if (e instanceof HttpError && e.code === "rate_limited") return refuse("rate_limited", `app-start rate limited, app ${input.client}`)
    throw e
  }
  const token = randomBytes(32).toString("base64url")
  await withTx(async () => {
    const d = await db()
    const now = Date.now()
    await d.delete(authAdminAppStarts).where(lt(authAdminAppStarts.expiresAt, new Date(now - 60 * 60_000)))
    // created_at from this clock, the one session_auth.mfa_at is written with (compared at app-complete).
    await d.insert(authAdminAppStarts).values({ id: newId("aas"), tokenHash: sha256hex(token), client: input.client, challenge: input.challenge, createdAt: new Date(now), expiresAt: new Date(now + ADMIN_APP_START_TTL_MS) })
  })
  const jar = await cookies()
  jar.set(startCookie(), token, startCookieOptions(ADMIN_APP_START_TTL_MS / 1000))
  return absolute(adminAppSignInPath())
}

function refuse(result: AdminAppResult, reason: string, userId?: string | null) {
  log.warn(`[yard] auth: admin app sign-in refused: ${result} (${reason}${userId ? `, user ${userId}` : ""})`)
  return adminAppCompleteUrl(getEnv().publicUrl, { result })
}

type Refusal = { result: AdminAppResult; reason: string; client: AppClient; startId: string; admin: AdminActor | null }

/** A refusal for a real start (or a real admin session) is audited; anonymous noise is only logged. */
async function refuseAudited(r: Refusal, meta: RequestMeta) {
  await writeAudit({
    actor: r.admin ? { kind: "admin", id: r.admin.userId, name: r.admin.name, role: r.admin.role } : { kind: "system" },
    action: "admin.app_handoff_refused",
    target: r.admin?.name ?? r.client,
    subjectType: r.admin ? "session" : null,
    subjectId: r.admin?.sessionId ?? null,
    reason: r.reason,
    ipHash: meta.ipHash,
    meta: { result: r.result, client: r.client, startId: r.startId, sourceSessionId: r.admin?.sessionId ?? null },
  })
  return refuse(r.result, `${r.reason}, app ${r.client}`, r.admin?.userId)
}

/**
 * GET /api/auth/admin/app-complete. Never throws (short of a YARD_PUBLIC_URL that isn't a URL,
 * which the env check refuses first): every outcome is https://<site>/app/admin/complete?…, the
 * verified link only the real Yard app receives (never yard://).
 * The remembered start is claimed (and its cookie cleared) whatever happens next, so one start
 * yields at most one code. `fetchSite` is the request's Sec-Fetch-Site: the page's own link sends
 * "same-origin"; a navigation from another site is refused (its Strict admin cookie isn't sent
 * either).
 */
export async function completeAdminAppSignIn(meta: RequestMeta, fetchSite: string | null = null): Promise<string> {
  try {
    const jar = await cookies()
    const token = jar.get(startCookie())?.value
    jar.set(startCookie(), "", startCookieOptions(0))
    if (!token || !START_TOKEN_RE.test(token)) return refuse("expired", "no app-start cookie in this browser")
    const admin = await getAdmin()
    const how = admin ? await sessionAuthOf(admin.sessionId) : null
    const source = admin ? await sessionById(admin.sessionId) : null
    return await withTx(async () => {
      const d = await db()
      const now = Date.now()
      const [start] = await d
        .update(authAdminAppStarts)
        .set({ usedAt: new Date(now) })
        .where(and(eq(authAdminAppStarts.tokenHash, sha256hex(token)), isNull(authAdminAppStarts.usedAt), gt(authAdminAppStarts.expiresAt, new Date(now))))
        .returning()
      if (!start) return refuse("expired", "app-start unknown, used or expired", admin?.userId)
      const client = start.client as AppClient
      const r = (result: AdminAppResult, reason: string) => refuseAudited({ result, reason, client, startId: start.id, admin }, meta)
      if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return r("not_signed_in", `opened from another site (${fetchSite.slice(0, 20)})`)
      const verdict = adminAppSourceRefusal(admin && source ? { demo: admin.demo, method: how?.method ?? "demo", mfaAt: how?.mfaAt ?? null } : null, start.createdAt, now)
      if (verdict === "not_signed_in") return r(verdict, "no live admin session")
      if (verdict === "not_allowed") return r(verdict, `session not a web sign-in (${how?.method ?? "demo"})`)
      if (verdict === "reauth_required") return r(verdict, "authenticator not passed during this flow, or older than 10 minutes")
      if (!admin || !how || !source) return r("not_signed_in", "no live admin session")
      const user = await userById(admin.userId)
      if (!user || user.demo || user.status === "suspended" || (await deletionPending(user.id))) return r("not_allowed", "account not eligible")
      await d.delete(authAppHandoffs).where(lt(authAppHandoffs.expiresAt, new Date(now - 60 * 60_000)))
      const { code, hash } = newHandoffCode()
      const handoffId = newId("aho")
      await d.insert(authAppHandoffs).values({
        id: handoffId,
        codeHash: hash,
        userId: user.id,
        actor: "admin",
        brandId: null,
        client,
        challenge: start.challenge,
        provider: "password",
        mode: "signin",
        result: "signed_in",
        isNew: false,
        sourceSessionId: source.id,
        expiresAt: new Date(now + HANDOFF_TTL_MS),
      })
      await writeAudit({
        actor: { kind: "admin", id: admin.userId, name: admin.name, role: admin.role },
        action: "admin.app_handoff_issued",
        target: admin.name,
        subjectType: "session",
        subjectId: source.id,
        ipHash: meta.ipHash,
        meta: { client, handoffId, sourceSessionId: source.id, startId: start.id },
      })
      return adminAppCompleteUrl(getEnv().publicUrl, { code })
    })
  } catch (e) {
    log.error("[yard] auth: admin app-complete threw (diagnostic; the refusal line follows)", e)
    return refuse("error", "app-complete threw")
  }
}

export type AdminAppExchangeResult = { status: "signed_in"; actor: "admin"; profile: AdminProfile }

const invalidCode = () => new HttpError(400, "invalid_code", "This sign-in has expired or was already used. Start again.")

/** A refused exchange: counted for Admin › Health, logged, and answered with the one 400. */
function exchangeFailed(reason: string) {
  countEvent("auth.app_exchange_fail.admin")
  log.warn(`[yard] auth: admin app-exchange refused (${reason})`)
  return invalidCode()
}

/**
 * POST /api/auth/admin/app-exchange. One UPDATE claims the code (unused, unexpired, an admin
 * hand-off, sha256(verifier) = its challenge); a wrong verifier leaves it unspent. The account is
 * checked again (still an admin, not suspended, not demo, no deletion pending) and so is the
 * browser session that approved it (still live, still a web sign-in with its authenticator
 * passed). The app's new admin session (method admin_app) carries that session's authenticator and
 * re-auth times, never now, and expires no later than it, so a hand-off can't refresh step-up
 * re-auth or extend a session.
 */
export async function exchangeAdminAppHandoff(input: { code: string; verifier: string }, meta: RequestMeta): Promise<AdminAppExchangeResult> {
  await limitTokenConsume("admin_app_exchange", meta.ipHash)
  if (!APP_CODE_RE.test(input.code) || !APP_VERIFIER_RE.test(input.verifier)) throw exchangeFailed("malformed code or verifier")
  // A refusal after the claim commits it (the code is spent) and answers the same 400.
  const out = await withTx(async (): Promise<AdminAppExchangeResult | { refused: string }> => {
    const d = await db()
    const [h] = await d
      .update(authAppHandoffs)
      .set({ used: true })
      .where(
        and(
          eq(authAppHandoffs.codeHash, hashHandoffCode(input.code)),
          eq(authAppHandoffs.used, false),
          gt(authAppHandoffs.expiresAt, new Date()),
          eq(authAppHandoffs.challenge, challengeOf(input.verifier)),
          eq(authAppHandoffs.actor, "admin"),
        ),
      )
      .returning()
    if (!h) return { refused: "unknown, used or expired code, or wrong verifier" }
    if (!h.sourceSessionId) return { refused: `hand-off ${h.id} has no source session` }
    const source = await sessionById(h.sourceSessionId)
    const how = source ? await sessionAuthOf(source.id) : null
    if (!source || source.actor !== "admin" || source.userId !== h.userId || !how || !adminAppSourceMethodOk(how.method) || !how.mfaAt) return { refused: `source session of hand-off ${h.id} ended or not eligible` }
    const absoluteMs = adminAppSessionLifetimeMs(source.absoluteExpiresAt, sessionPolicy.admin.absoluteMs)
    if (!absoluteMs) return { refused: `source session of hand-off ${h.id} expired` }
    const user = await userById(h.userId)
    if (!user || user.demo || user.status === "suspended" || (await deletionPending(user.id))) return { refused: `account of hand-off ${h.id} not eligible` }
    const [m] = await d.select().from(adminMembers).where(eq(adminMembers.userId, user.id)).limit(1)
    if (!m) return { refused: `account of hand-off ${h.id} is no longer an admin` }
    const link = { client: h.client, handoffId: h.id, sourceSessionId: source.id }
    const opened = await openSession({
      actor: "admin",
      user,
      brandId: null,
      method: ADMIN_APP_SESSION_METHOD,
      mfa: true,
      meta,
      carry: { mfaAt: how.mfaAt, reauthAt: how.reauthAt, absoluteMs },
      auditMeta: link,
    })
    await writeAudit({ actor: { kind: "admin", id: user.id, name: user.name, role: m.role }, action: "admin.app_sign_in", target: user.name, subjectType: "session", subjectId: opened.session.id, ipHash: meta.ipHash, meta: link })
    return { status: "signed_in" as const, actor: "admin" as const, profile: opened.profile as AdminProfile }
  })
  if ("refused" in out) throw exchangeFailed(out.refused)
  return out
}
