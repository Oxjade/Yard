import "server-only"
import { randomBytes } from "node:crypto"
import { and, eq, gt, isNull, lt } from "drizzle-orm"
import { cookies } from "next/headers"
import type { AdminProfile } from "@/lib/api/contracts/session"
import { ADMIN_APP_COMPLETE_PATH, ADMIN_APP_START_TTL_MS, adminAppCompleteUrl, adminAppSignInPath, adminMfaFresh, type AdminAppResult } from "@/lib/auth/admin-app"
import { writeAudit } from "../audit"
import { db, withTx } from "../db"
import { adminMembers } from "../db/schema"
import { authAdminAppStarts, authAppHandoffs } from "../db/schema/identity"
import { getEnv } from "../env"
import { HttpError } from "../http/errors"
import { newId } from "../ids"
import { log } from "../log"
import { sha256hex } from "../security/crypto"
import { getAdmin } from "./dal"
import { deletionPending, openSession, userById, type RequestMeta } from "./identity"
import { limitOauthStart, limitTokenConsume } from "./limits"
import { APP_CODE_RE, APP_VERIFIER_RE, HANDOFF_TTL_MS, challengeOf, hashHandoffCode, newHandoffCode, type AppClient } from "./oauth/app-core"
import { clearSessionCookie, cookieToken, endCurrentSession } from "./session"
import { sessionAuthOf } from "./session-auth"

/**
 * Admin (Control Center) sign-in for the native apps (the pure rules: src/lib/auth/admin-app.ts).
 *
 * The sign-in itself is the Control Center's own, unchanged (password, then the authenticator code
 * or a recovery code). What this adds is the way back to the app:
 *  - app-start remembers { client, challenge } for this browser: a row keyed by sha256 of a random
 *    value whose only copy is an httpOnly SameSite=Lax cookie (__Host- on https), 10 minutes;
 *  - app-complete hands off only for a live admin session that passed the authenticator within
 *    the last 10 minutes, as a single-use code (auth_app_handoffs, actor admin, provider password,
 *    sha256 only, 2 minutes) bound to the challenge;
 *  - app-exchange trades { code, verifier } for a NEW admin session in the app's cookie jar,
 *    opened exactly like the web sign-in opens one (method password, MFA satisfied now).
 * The shopper / brand exchange (oauth/app-exchange.ts) keeps refusing admin hand-offs.
 */

const startCookie = () => (getEnv().cookieSecure ? "__Host-" : "") + "yard_admin_app"
const startCookieOptions = (maxAgeSec: number) => ({ httpOnly: true, sameSite: "lax", secure: getEnv().cookieSecure, path: "/", maxAge: maxAgeSec }) as const
const absolute = (path: string) => new URL(path, getEnv().publicUrl).toString()
const START_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/

/**
 * GET /api/auth/admin/app-start. Returns where to redirect: app-complete when this browser's
 * admin session passed the authenticator within 10 minutes, else the Control Center sign-in page
 * (set to come back to app-complete). An older or demo admin session in this browser is signed out
 * first, because the sign-in page forwards a signed-in admin straight on: the app only ever gets
 * a session whose authenticator code is fresh.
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
    await d.delete(authAdminAppStarts).where(lt(authAdminAppStarts.expiresAt, new Date(Date.now() - 60 * 60_000)))
    await d.insert(authAdminAppStarts).values({ id: newId("aas"), tokenHash: sha256hex(token), client: input.client, challenge: input.challenge, expiresAt: new Date(Date.now() + ADMIN_APP_START_TTL_MS) })
  })
  const jar = await cookies()
  jar.set(startCookie(), token, startCookieOptions(ADMIN_APP_START_TTL_MS / 1000))

  const admin = await getAdmin()
  const how = admin ? await sessionAuthOf(admin.sessionId) : null
  if (admin && !admin.demo && how && how.method !== "demo" && adminMfaFresh(how.mfaAt)) return absolute(ADMIN_APP_COMPLETE_PATH)
  if (await cookieToken("admin")) {
    await withTx(() => endCurrentSession("admin", "app_reauth"))
    await clearSessionCookie("admin")
  }
  return absolute(adminAppSignInPath())
}

function refuse(result: AdminAppResult, reason: string, userId?: string | null) {
  log.warn(`[yard] auth: admin app sign-in refused: ${result} (${reason}${userId ? `, user ${userId}` : ""})`)
  return adminAppCompleteUrl({ result })
}

/**
 * GET /api/auth/admin/app-complete. Never throws: every outcome is a yard://admin/complete URL.
 * The remembered start is claimed (and its cookie cleared) whatever happens next, so one start
 * yields at most one code.
 */
export async function completeAdminAppSignIn(meta: RequestMeta): Promise<string> {
  try {
    const jar = await cookies()
    const token = jar.get(startCookie())?.value
    jar.set(startCookie(), "", startCookieOptions(0))
    if (!token || !START_TOKEN_RE.test(token)) return refuse("expired", "no app-start cookie in this browser")
    const admin = await getAdmin()
    const how = admin ? await sessionAuthOf(admin.sessionId) : null
    return await withTx(async () => {
      const d = await db()
      const [start] = await d
        .update(authAdminAppStarts)
        .set({ usedAt: new Date() })
        .where(and(eq(authAdminAppStarts.tokenHash, sha256hex(token)), isNull(authAdminAppStarts.usedAt), gt(authAdminAppStarts.expiresAt, new Date())))
        .returning()
      if (!start) return refuse("expired", "app-start unknown, used or expired")
      const client = start.client as AppClient
      if (!admin) return refuse("not_signed_in", `no admin session, app ${client}`)
      if (admin.demo || !how || how.method === "demo") return refuse("not_allowed", `demo admin session, app ${client}`, admin.userId)
      if (!adminMfaFresh(how.mfaAt)) return refuse("reauth_required", `authenticator code older than 10 minutes, app ${client}`, admin.userId)
      const user = await userById(admin.userId)
      if (!user || user.demo || user.status === "suspended" || (await deletionPending(user.id))) return refuse("not_allowed", `account not eligible, app ${client}`, admin.userId)
      await d.delete(authAppHandoffs).where(lt(authAppHandoffs.expiresAt, new Date(Date.now() - 60 * 60_000)))
      const { code, hash } = newHandoffCode()
      await d.insert(authAppHandoffs).values({
        id: newId("aho"),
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
        expiresAt: new Date(Date.now() + HANDOFF_TTL_MS),
      })
      await writeAudit({ actor: { kind: "admin", id: admin.userId, name: admin.name, role: admin.role }, action: "admin.app_handoff_issued", target: admin.name, subjectType: "session", subjectId: admin.sessionId, ipHash: meta.ipHash, meta: { client } })
      return adminAppCompleteUrl({ code })
    })
  } catch (e) {
    log.error("[yard] auth: admin app-complete threw (diagnostic; the refusal line follows)", e)
    return refuse("error", "app-complete threw")
  }
}

export type AdminAppExchangeResult = { status: "signed_in"; actor: "admin"; profile: AdminProfile }

const invalidCode = () => new HttpError(400, "invalid_code", "This sign-in has expired or was already used. Start again.")

/**
 * POST /api/auth/admin/app-exchange. One UPDATE claims the code (unused, unexpired, an admin
 * hand-off, sha256(verifier) = its challenge); a wrong verifier leaves it unspent. The account is
 * checked again (still an admin, not suspended, not demo, no deletion pending), then a new admin
 * session is opened for the app, recorded as signed in with the password and the authenticator
 * now, as the web sign-in records it.
 */
export async function exchangeAdminAppHandoff(input: { code: string; verifier: string }, meta: RequestMeta): Promise<AdminAppExchangeResult> {
  await limitTokenConsume("admin_app_exchange", meta.ipHash)
  if (!APP_CODE_RE.test(input.code) || !APP_VERIFIER_RE.test(input.verifier)) throw invalidCode()
  return withTx(async () => {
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
    if (!h) throw invalidCode()
    const user = await userById(h.userId)
    if (!user || user.demo || user.status === "suspended" || (await deletionPending(user.id))) throw invalidCode()
    const [m] = await d.select().from(adminMembers).where(eq(adminMembers.userId, user.id)).limit(1)
    if (!m) throw invalidCode()
    const out = await openSession({ actor: "admin", user, brandId: null, method: "password", mfa: true, meta })
    await writeAudit({ actor: { kind: "admin", id: user.id, name: user.name, role: m.role }, action: "admin.app_sign_in", target: user.name, subjectType: "session", subjectId: out.session.id, ipHash: meta.ipHash, meta: { client: h.client } })
    return { status: "signed_in" as const, actor: "admin" as const, profile: out.profile as AdminProfile }
  })
}
