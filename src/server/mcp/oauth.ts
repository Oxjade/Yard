import "server-only"
import { createHash } from "node:crypto"
import { and, desc, eq, gt, isNull, lt } from "drizzle-orm"
import {
  clientMayRefresh,
  clientRedirect,
  MCP_ACCESS_TTL_MS,
  MCP_CLIENT_ID_RE,
  MCP_CODE_TTL_MS,
  MCP_CONNECT_PAGE,
  MCP_GRANT_TTL_MS,
  MCP_REQUEST_TTL_MS,
  MCP_SECRET_RE,
  mcpResourceUrl,
  parseRegistration,
  parseAuthorize,
  PKCE_VERIFIER_RE,
  type AuthorizeRefusal,
} from "@/lib/mcp/oauth"
import { adminRolePermissions, type AdminRole } from "@/lib/permissions"
import { writeAudit } from "../audit"
import type { AdminActor } from "../auth/dal"
import { deletionPending, userById, type RequestMeta } from "../auth/identity"
import { requireRecentReauth } from "../auth/reauth"
import { db, withTx } from "../db"
import { adminMembers, mcpAuthRequests, mcpClients, mcpGrants, mcpTokens } from "../db/schema"
import { getEnv } from "../env"
import { HttpError, notFound } from "../http/errors"
import { newId, randomToken } from "../ids"
import { log } from "../log"
import { hit } from "../security/rate-limit"
import { sha256hex, safeEqual } from "../security/crypto"

/**
 * The admin MCP connector's OAuth server (the rules and the flow: src/lib/mcp/oauth.ts). Codes,
 * handles and tokens are 32 random bytes; only their sha256 is stored. Every grant belongs to one
 * admin, and every token check re-reads that admin, so removing an admin's seat, suspending the
 * account or a pending deletion ends the connector at once, without waiting for tokens to expire.
 */

/** OAuth's own error shape (RFC 6749 §5.2), not the app's: the clients are OAuth libraries. */
export class OAuthError extends Error {
  constructor(
    readonly status: number,
    readonly error: string,
    readonly description: string,
  ) {
    super(description)
  }
}

const oauthLimit = (key: string, limit: number, windowSec: number) => {
  const r = hit(key, limit, windowSec)
  if (!r.ok) throw new OAuthError(429, "slow_down", "Too many requests. Wait a minute, then try again.")
}

const pkceOk = (verifier: string, challenge: string) => PKCE_VERIFIER_RE.test(verifier) && safeEqual(createHash("sha256").update(verifier).digest("base64url"), challenge)

const publicUrl = () => getEnv().publicUrl
/** RFC 9207 `iss`: the issuer in the authorization server metadata. */
const issuerUrl = () => new URL(publicUrl()).origin

/** Demo admins have no authenticator: only a development server lets them connect. */
const demoAllowed = () => getEnv().dev

// ── 1. Registration ─────────────────────────────────────────────────────────────────────────────

/** POST /api/mcp/oauth/register (RFC 7591). Public clients only; every redirect URI allow-listed. */
export async function registerClient(input: unknown, meta: RequestMeta) {
  oauthLimit(`mcp.register:${meta.ipHash ?? "anon"}`, 10, 3600)
  oauthLimit("mcp.register:global", 100, 3600)
  const parsed = parseRegistration(input)
  if (!parsed.ok) throw new OAuthError(400, parsed.error, parsed.description)
  const { name, redirectUris, grantTypes } = parsed
  const id = newId("mcc")
  const d = await db()
  await d.insert(mcpClients).values({ id, name, redirectUris, grantTypes })
  log.info(`[yard] mcp: client registered ${id} (${name})`)
  return {
    client_id: id,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: redirectUris,
    grant_types: grantTypes,
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  }
}

async function clientById(id: string | null) {
  if (!id || !MCP_CLIENT_ID_RE.test(id)) return null
  const d = await db()
  const [c] = await d.select().from(mcpClients).where(eq(mcpClients.id, id)).limit(1)
  return c ?? null
}

// ── 2. /authorize ───────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/mcp/oauth/authorize. Either a redirect (to the consent page, or an error back to the
 * client's checked redirect URI) or a refusal shown as a plain page (unknown client / redirect URI).
 */
export async function startAuthorization(q: URLSearchParams, meta: RequestMeta): Promise<{ redirect: string } | { refusal: AuthorizeRefusal }> {
  oauthLimit(`mcp.authorize:${meta.ipHash ?? "anon"}`, 30, 600)
  const client = await clientById(q.get("client_id"))
  const parsed = parseAuthorize(q, client?.redirectUris ?? null, publicUrl())
  if (!parsed.ok) {
    const r = parsed.refusal
    if (r.redirect) return { redirect: clientRedirect(q.get("redirect_uri")!, { error: r.error, description: r.description, state: q.get("state") }, issuerUrl()) }
    return { refusal: r }
  }
  const p = parsed.params
  const handle = randomToken(32)
  const now = Date.now()
  const d = await db()
  await d.delete(mcpAuthRequests).where(lt(mcpAuthRequests.expiresAt, new Date(now - 60 * 60_000)))
  await d.insert(mcpAuthRequests).values({
    id: newId("mar"),
    handleHash: sha256hex(handle),
    clientId: p.clientId,
    redirectUri: p.redirectUri,
    challenge: p.challenge,
    state: p.state,
    scope: p.scope,
    resource: p.resource,
    createdAt: new Date(now),
    expiresAt: new Date(now + MCP_REQUEST_TTL_MS),
  })
  return { redirect: new URL(`${MCP_CONNECT_PAGE}?request=${handle}`, publicUrl()).toString() }
}

async function pendingRequest(handle: string) {
  if (!MCP_SECRET_RE.test(handle)) return null
  const d = await db()
  const [row] = await d
    .select({ r: mcpAuthRequests, clientName: mcpClients.name })
    .from(mcpAuthRequests)
    .innerJoin(mcpClients, eq(mcpClients.id, mcpAuthRequests.clientId))
    .where(and(eq(mcpAuthRequests.handleHash, sha256hex(handle)), isNull(mcpAuthRequests.decidedAt), gt(mcpAuthRequests.expiresAt, new Date())))
    .limit(1)
  return row ?? null
}

const expiredRequest = () => new HttpError(410, "gone", "This connection request expired or was already answered. Start again from the app.")

/** GET /api/mcp/oauth/consent?request=: what the consent page shows. */
export async function describeRequest(actor: AdminActor, handle: string) {
  const row = await pendingRequest(handle)
  if (!row) throw expiredRequest()
  return {
    client: { name: row.clientName, redirectHost: new URL(row.r.redirectUri).host },
    admin: { name: actor.name, role: actor.role },
    access: "read",
    demoBlocked: actor.demo && !demoAllowed(),
    expiresAt: row.r.expiresAt.toISOString(),
  }
}

// ── 3. Consent ──────────────────────────────────────────────────────────────────────────────────

/**
 * POST /api/mcp/oauth/consent { request, decision }. Allow needs the authenticator code within
 * the last 5 minutes (the page asks for it on the 403, as refunds do). Answers { redirectTo }:
 * the client's allow-listed callback with the code, or with error=access_denied.
 */
export async function decideRequest(actor: AdminActor, input: { request: string; decision: "allow" | "deny" }, meta: RequestMeta): Promise<{ redirectTo: string }> {
  if (input.decision === "allow") {
    if (actor.demo && !demoAllowed()) throw new HttpError(422, "rule", "Demo admin accounts can't connect AI apps. Sign in with your own admin account.")
    await requireRecentReauth(actor, 300)
  }
  return withTx(async () => {
    const d = await db()
    const now = Date.now()
    const [claimed] = await d
      .update(mcpAuthRequests)
      .set({ decidedAt: new Date(now), userId: actor.userId })
      .where(and(eq(mcpAuthRequests.handleHash, MCP_SECRET_RE.test(input.request) ? sha256hex(input.request) : "-"), isNull(mcpAuthRequests.decidedAt), gt(mcpAuthRequests.expiresAt, new Date(now))))
      .returning()
    if (!claimed) throw expiredRequest()
    const [client] = await d.select().from(mcpClients).where(eq(mcpClients.id, claimed.clientId)).limit(1)
    const audit = { kind: "admin" as const, id: actor.userId, name: actor.name, role: actor.role }
    if (input.decision === "deny") {
      await writeAudit({ actor: audit, action: "admin.mcp_connect_denied", target: client?.name ?? "MCP client", subjectType: "mcp_client", subjectId: claimed.clientId, ipHash: meta.ipHash, meta: { requestId: claimed.id } })
      return { redirectTo: clientRedirect(claimed.redirectUri, { error: "access_denied", description: "The admin declined.", state: claimed.state }, issuerUrl()) }
    }
    const grantId = newId("mcg")
    await d.insert(mcpGrants).values({ id: grantId, clientId: claimed.clientId, userId: actor.userId, scope: claimed.scope, createdAt: new Date(now), expiresAt: new Date(now + MCP_GRANT_TTL_MS) })
    const code = randomToken(32)
    await d
      .update(mcpAuthRequests)
      .set({ grantId, codeHash: sha256hex(code), codeExpiresAt: new Date(now + MCP_CODE_TTL_MS) })
      .where(eq(mcpAuthRequests.id, claimed.id))
    await writeAudit({
      actor: audit,
      action: "admin.mcp_connected",
      target: client?.name ?? "MCP client",
      subjectType: "mcp_grant",
      subjectId: grantId,
      ipHash: meta.ipHash,
      meta: { clientId: claimed.clientId, scope: claimed.scope, requestId: claimed.id },
    })
    return { redirectTo: clientRedirect(claimed.redirectUri, { code, state: claimed.state }, issuerUrl()) }
  })
}

// ── 4. Tokens ───────────────────────────────────────────────────────────────────────────────────

export type TokenResponse = { access_token: string; token_type: "Bearer"; expires_in: number; refresh_token?: string; scope: string }

/** An access token, plus a refresh token for a client that registered refresh_token. */
async function issueTokens(grant: typeof mcpGrants.$inferSelect, now: number, withRefresh: boolean): Promise<TokenResponse> {
  const d = await db()
  const access = randomToken(32)
  const refresh = withRefresh ? randomToken(32) : null
  const accessExpires = Math.min(now + MCP_ACCESS_TTL_MS, grant.expiresAt.getTime())
  await d.insert(mcpTokens).values([
    { id: newId("mct"), grantId: grant.id, kind: "access", tokenHash: sha256hex(access), createdAt: new Date(now), expiresAt: new Date(accessExpires) },
    ...(refresh ? [{ id: newId("mct"), grantId: grant.id, kind: "refresh" as const, tokenHash: sha256hex(refresh), createdAt: new Date(now), expiresAt: grant.expiresAt }] : []),
  ])
  await d.delete(mcpTokens).where(and(eq(mcpTokens.grantId, grant.id), lt(mcpTokens.expiresAt, new Date(now - 24 * 60 * 60_000))))
  const out: TokenResponse = { access_token: access, token_type: "Bearer", expires_in: Math.max(1, Math.floor((accessExpires - now) / 1000)), scope: grant.scope }
  if (refresh) out.refresh_token = refresh
  return out
}

const invalidGrant = (why: string) => {
  log.warn(`[yard] mcp: token refused (${why})`)
  return new OAuthError(400, "invalid_grant", "The code or refresh token is invalid, expired or already used.")
}

/** The admin behind a grant, if they may still use it: still an admin, active, not deleting (demo only in development). */
async function eligibleAdmin(userId: string) {
  const user = await userById(userId)
  if (!user || user.status === "suspended" || (user.demo && !demoAllowed()) || (await deletionPending(user.id))) return null
  const d = await db()
  const [m] = await d.select().from(adminMembers).where(eq(adminMembers.userId, user.id)).limit(1)
  if (!m) return null
  return { user, role: m.role as AdminRole }
}

async function revokeGrantRow(grantId: string, reason: string) {
  const d = await db()
  await d.update(mcpGrants).set({ revokedAt: new Date(), revokeReason: reason }).where(and(eq(mcpGrants.id, grantId), isNull(mcpGrants.revokedAt)))
  await d.delete(mcpTokens).where(eq(mcpTokens.grantId, grantId))
}

/** POST /api/mcp/oauth/token, form-encoded (RFC 6749 §4.1.3, §6). */
export async function exchangeToken(form: URLSearchParams, meta: RequestMeta): Promise<TokenResponse> {
  oauthLimit(`mcp.token:${meta.ipHash ?? "anon"}`, 60, 600)
  for (const k of new Set(form.keys())) if (form.getAll(k).length > 1) throw new OAuthError(400, "invalid_request", `Send ${k} once.`)
  const grantType = form.get("grant_type")
  const clientId = form.get("client_id")
  if (grantType === "authorization_code") {
    const code = form.get("code") ?? ""
    const verifier = form.get("code_verifier") ?? ""
    if (!MCP_SECRET_RE.test(code) || !PKCE_VERIFIER_RE.test(verifier)) throw invalidGrant("malformed code or verifier")
    const out = await withTx(async (): Promise<TokenResponse | { refused: string; revoke?: string }> => {
      const d = await db()
      const now = Date.now()
      const [r] = await d.select().from(mcpAuthRequests).where(eq(mcpAuthRequests.codeHash, sha256hex(code))).limit(1)
      if (!r || !r.grantId || !r.codeExpiresAt) return { refused: "unknown code" }
      // A second use of a code revokes what the first one issued (RFC 6749 §4.1.2).
      if (r.codeUsedAt) return { refused: `code of request ${r.id} reused`, revoke: r.grantId }
      if (r.codeExpiresAt.getTime() <= now) return { refused: `code of request ${r.id} expired` }
      if (clientId !== r.clientId) return { refused: `client mismatch on request ${r.id}` }
      if (form.get("redirect_uri") !== r.redirectUri) return { refused: `redirect_uri mismatch on request ${r.id}` }
      // A wrong verifier leaves the code unspent (it expires in 2 minutes anyway).
      if (!pkceOk(verifier, r.challenge)) return { refused: `PKCE verifier mismatch on request ${r.id}` }
      const [spent] = await d.update(mcpAuthRequests).set({ codeUsedAt: new Date(now) }).where(and(eq(mcpAuthRequests.id, r.id), isNull(mcpAuthRequests.codeUsedAt))).returning({ id: mcpAuthRequests.id })
      if (!spent) return { refused: `code of request ${r.id} raced` }
      const [grant] = await d.select().from(mcpGrants).where(and(eq(mcpGrants.id, r.grantId), isNull(mcpGrants.revokedAt))).limit(1)
      if (!grant || !(await eligibleAdmin(grant.userId))) return { refused: `grant ${r.grantId} revoked or admin not eligible` }
      const [client] = await d.update(mcpClients).set({ lastUsedAt: new Date(now) }).where(eq(mcpClients.id, grant.clientId)).returning({ grantTypes: mcpClients.grantTypes })
      if (!client) return { refused: `client of grant ${grant.id} gone` }
      return issueTokens(grant, now, clientMayRefresh(client.grantTypes))
    })
    if ("refused" in out) {
      if (out.revoke) await withTx(() => revokeGrantRow(out.revoke!, "authorization code reused"))
      throw invalidGrant(out.refused)
    }
    return out
  }
  if (grantType === "refresh_token") {
    const refresh = form.get("refresh_token") ?? ""
    if (!MCP_SECRET_RE.test(refresh)) throw invalidGrant("malformed refresh token")
    const out = await withTx(async (): Promise<TokenResponse | { refused: string; revoke?: string }> => {
      const d = await db()
      const now = Date.now()
      const [t] = await d.select().from(mcpTokens).where(and(eq(mcpTokens.tokenHash, sha256hex(refresh)), eq(mcpTokens.kind, "refresh"))).limit(1)
      if (!t) return { refused: "unknown refresh token" }
      // Reuse of a rotated refresh token: someone else may hold the family. End the whole grant.
      if (t.usedAt) return { refused: `refresh token reused on grant ${t.grantId}`, revoke: t.grantId }
      if (t.expiresAt.getTime() <= now) return { refused: `refresh token expired on grant ${t.grantId}` }
      const [grant] = await d.select().from(mcpGrants).where(and(eq(mcpGrants.id, t.grantId), isNull(mcpGrants.revokedAt), gt(mcpGrants.expiresAt, new Date(now)))).limit(1)
      if (!grant) return { refused: `grant ${t.grantId} revoked or expired` }
      if (clientId && clientId !== grant.clientId) return { refused: `client mismatch on grant ${grant.id}` }
      const [client] = await d.select({ grantTypes: mcpClients.grantTypes }).from(mcpClients).where(eq(mcpClients.id, grant.clientId)).limit(1)
      if (!client || !clientMayRefresh(client.grantTypes)) return { refused: `client of grant ${grant.id} did not register refresh_token` }
      if (!(await eligibleAdmin(grant.userId))) return { refused: `admin of grant ${grant.id} not eligible` }
      const [spent] = await d.update(mcpTokens).set({ usedAt: new Date(now) }).where(and(eq(mcpTokens.id, t.id), isNull(mcpTokens.usedAt))).returning({ id: mcpTokens.id })
      if (!spent) return { refused: `refresh token raced on grant ${grant.id}`, revoke: grant.id }
      return issueTokens(grant, now, true)
    })
    if ("refused" in out) {
      if (out.revoke) {
        await withTx(async () => {
          await revokeGrantRow(out.revoke!, "refresh token reused")
          await writeAudit({ actor: { kind: "system" }, action: "admin.mcp_revoked", target: "Refresh token reused", subjectType: "mcp_grant", subjectId: out.revoke!, ipHash: meta.ipHash, reason: "A refresh token was presented twice, so every token on this connection was ended." })
        })
      }
      throw invalidGrant(out.refused)
    }
    return out
  }
  throw new OAuthError(400, "unsupported_grant_type", "Use authorization_code or refresh_token.")
}

// ── 5. The MCP endpoint's bearer check ──────────────────────────────────────────────────────────

export type McpCaller = { actor: AdminActor; grantId: string; clientName: string }

/**
 * Authorization: Bearer <access token> → the admin it acts as, re-read now: the role is the
 * admin's current one, so a role change applies to the next call. Null for anything else.
 */
export async function authenticateBearer(header: string | null): Promise<McpCaller | null> {
  const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header ?? "")
  if (!m) return null
  const d = await db()
  const now = new Date()
  const [row] = await d
    .select({ t: mcpTokens, g: mcpGrants, clientName: mcpClients.name })
    .from(mcpTokens)
    .innerJoin(mcpGrants, eq(mcpGrants.id, mcpTokens.grantId))
    .innerJoin(mcpClients, eq(mcpClients.id, mcpGrants.clientId))
    .where(and(eq(mcpTokens.tokenHash, sha256hex(m[1])), eq(mcpTokens.kind, "access"), gt(mcpTokens.expiresAt, now), isNull(mcpGrants.revokedAt), gt(mcpGrants.expiresAt, now)))
    .limit(1)
  if (!row) return null
  const admin = await eligibleAdmin(row.g.userId)
  if (!admin) return null
  // last_used_at at most once a minute, so a busy conversation doesn't write on every call.
  if (!row.g.lastUsedAt || now.getTime() - row.g.lastUsedAt.getTime() > 60_000) await d.update(mcpGrants).set({ lastUsedAt: now }).where(eq(mcpGrants.id, row.g.id))
  return {
    grantId: row.g.id,
    clientName: row.clientName,
    actor: {
      kind: "admin",
      // Not a browser session: nothing that needs a session (re-auth, sign-out) can pass with it.
      sessionId: `mcp:${row.g.id}`,
      userId: admin.user.id,
      name: admin.user.name,
      role: admin.role,
      permissions: adminRolePermissions[admin.role] ?? [],
      demo: admin.user.demo,
      photoMediaId: admin.user.photoMediaId ?? null,
    },
  }
}

// ── The admin's own connections (/admin/connect) ────────────────────────────────────────────────

export async function listConnections(actor: AdminActor) {
  const d = await db()
  const rows = await d
    .select({ g: mcpGrants, clientName: mcpClients.name })
    .from(mcpGrants)
    .innerJoin(mcpClients, eq(mcpClients.id, mcpGrants.clientId))
    .where(and(eq(mcpGrants.userId, actor.userId), isNull(mcpGrants.revokedAt), gt(mcpGrants.expiresAt, new Date())))
    .orderBy(desc(mcpGrants.createdAt))
    .limit(50)
  return {
    // What an AI app is given to connect: this site's MCP endpoint, from the configured address.
    address: mcpResourceUrl(publicUrl()),
    connections: rows.map((r) => ({ id: r.g.id, clientName: r.clientName, scope: r.g.scope, createdAt: r.g.createdAt.toISOString(), lastUsedAt: r.g.lastUsedAt?.toISOString() ?? null, expiresAt: r.g.expiresAt.toISOString() })),
  }
}

/** DELETE /api/mcp/connections/{id}: an admin ends one of their own connections. */
export async function disconnect(actor: AdminActor, grantId: string, meta: RequestMeta) {
  return withTx(async () => {
    const d = await db()
    const [g] = await d
      .select({ g: mcpGrants, clientName: mcpClients.name })
      .from(mcpGrants)
      .innerJoin(mcpClients, eq(mcpClients.id, mcpGrants.clientId))
      .where(and(eq(mcpGrants.id, grantId), isNull(mcpGrants.revokedAt), eq(mcpGrants.userId, actor.userId)))
      .limit(1)
    if (!g) throw notFound("We couldn't find that connection.")
    await revokeGrantRow(g.g.id, "disconnected in the Control Center")
    await writeAudit({ actor: { kind: "admin", id: actor.userId, name: actor.name, role: actor.role }, action: "admin.mcp_revoked", target: g.clientName, subjectType: "mcp_grant", subjectId: g.g.id, ipHash: meta.ipHash, meta: { ownerUserId: g.g.userId } })
    return { ok: true }
  })
}
