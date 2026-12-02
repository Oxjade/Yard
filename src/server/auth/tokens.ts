import "server-only"
import { and, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm"
import { RESET_LINK_DEFAULT_MINUTES } from "@/lib/sign-in-help"
import { db } from "../db"
import { getEnv } from "../env"
import { authTokens, AUTH_TOKEN_PURPOSES } from "../db/schema/identity"
import { newId, randomToken } from "../ids"
import { sha256hex } from "../security/crypto"

/**
 * Single-use tokens (verify email, reset password, magic link, MFA challenge). The raw token is
 * 32 random bytes sent once (email link or response body); only sha256 is stored. Consuming is a
 * compare-and-set on used_at, so two parallel consumers can't both win.
 */
export type TokenPurpose = (typeof AUTH_TOKEN_PURPOSES)[number]

export const TOKEN_TTL_MIN: Record<TokenPurpose, number> = {
  verify_email: 24 * 60,
  /** The default only: a reset link's lifetime is YARD_RESET_LINK_MINUTES (tokenTtlMinutes). */
  reset_password: RESET_LINK_DEFAULT_MINUTES,
  magic_link: 15,
  mfa_challenge: 10,
  change_email: 24 * 60,
  pickup_location: 7 * 24 * 60,
}

/**
 * How long a new token of this purpose works. A reset link reads YARD_RESET_LINK_MINUTES (2 hours
 * by default, 15 minutes to a day; env.ts checks it at boot), so the email, the reset page and
 * Admin all say what the token really does.
 */
export function tokenTtlMinutes(purpose: TokenPurpose): number {
  return purpose === "reset_password" ? getEnv().resetLinkMinutes : TOKEN_TTL_MIN[purpose]
}

/** Issues a token. `replace` voids the user's other unused tokens of the same purpose first. */
export async function issueToken(userId: string, purpose: TokenPurpose, meta: Record<string, unknown> = {}, opts: { replace?: boolean; ttlMinutes?: number } = {}) {
  const d = await db()
  if (opts.replace ?? true)
    await d
      .update(authTokens)
      .set({ usedAt: new Date() })
      .where(and(eq(authTokens.userId, userId), eq(authTokens.purpose, purpose), isNull(authTokens.usedAt)))
  const token = randomToken(32)
  const ttl = opts.ttlMinutes ?? tokenTtlMinutes(purpose)
  const expiresAt = new Date(Date.now() + ttl * 60_000)
  await d.insert(authTokens).values({ id: newId("atk"), userId, purpose, tokenHash: sha256hex(token), meta, expiresAt })
  return { token, expiresAt, ttlMinutes: ttl }
}

const shapeOk = (token: string) => /^[\w-]{40,64}$/.test(token)

/**
 * A token bound to a brand rather than to the person holding it (pickup_location: the brand's
 * "share your pickup spot" link). `issuedBy` is the admin who created it (user_id). The brand's
 * other live tokens of the purpose stop working first: they are expired now, not marked used, so
 * the page can tell "replaced or expired" from "already used". Runs in the caller's transaction.
 */
export async function issueBrandToken(brandId: string, issuedBy: string, purpose: TokenPurpose, meta: Record<string, unknown> = {}, now = new Date()) {
  const d = await db()
  const replaced = await d
    .update(authTokens)
    .set({ expiresAt: now })
    .where(and(eq(authTokens.brandId, brandId), eq(authTokens.purpose, purpose), isNull(authTokens.usedAt), gt(authTokens.expiresAt, now)))
    .returning({ id: authTokens.id })
  const token = randomToken(32)
  const ttl = tokenTtlMinutes(purpose)
  const expiresAt = new Date(now.getTime() + ttl * 60_000)
  const id = newId("atk")
  await d.insert(authTokens).values({ id, userId: issuedBy, brandId, purpose, tokenHash: sha256hex(token), meta, expiresAt, createdAt: now })
  return { id, token, expiresAt, replaced: replaced.length }
}

/** A token's row whatever its state (used, expired or live), for a page that explains which; null when unknown. */
export async function findToken(token: string, purpose: TokenPurpose) {
  if (!shapeOk(token)) return null
  const d = await db()
  const [row] = await d
    .select()
    .from(authTokens)
    .where(and(eq(authTokens.tokenHash, sha256hex(token)), eq(authTokens.purpose, purpose)))
    .limit(1)
  return row ?? null
}

/** The live (unused, unexpired) row for a token, without consuming it. */
export async function peekToken(token: string, purpose: TokenPurpose) {
  if (!shapeOk(token)) return null
  const d = await db()
  const [row] = await d
    .select()
    .from(authTokens)
    .where(and(eq(authTokens.tokenHash, sha256hex(token)), eq(authTokens.purpose, purpose), isNull(authTokens.usedAt), gt(authTokens.expiresAt, new Date())))
    .limit(1)
  return row ?? null
}

/** Consumes a token: returns its row once, null when unknown, used, expired or of another purpose. */
export async function consumeToken(token: string, purpose: TokenPurpose) {
  if (!shapeOk(token)) return null
  const d = await db()
  const [row] = await d
    .update(authTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(authTokens.tokenHash, sha256hex(token)), eq(authTokens.purpose, purpose), isNull(authTokens.usedAt), gt(authTokens.expiresAt, new Date())))
    .returning()
  return row ?? null
}

/** Counts a wrong code against a challenge; kills it at `max`. Returns attempts left. */
export async function failChallenge(id: string, max = 5) {
  const d = await db()
  const [row] = await d
    .update(authTokens)
    .set({ attempts: sql`${authTokens.attempts} + 1`, usedAt: sql`case when ${authTokens.attempts} + 1 >= ${max} then now() else ${authTokens.usedAt} end` })
    .where(eq(authTokens.id, id))
    .returning({ attempts: authTokens.attempts })
  return Math.max(0, max - (row?.attempts ?? max))
}

export async function markTokenUsed(id: string) {
  const d = await db()
  await d.update(authTokens).set({ usedAt: new Date() }).where(eq(authTokens.id, id))
}

export async function voidTokens(userId: string, purposes?: TokenPurpose[]) {
  const d = await db()
  const rows = await d
    .update(authTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(authTokens.userId, userId), isNull(authTokens.usedAt), purposes?.length ? inArray(authTokens.purpose, purposes) : undefined))
    .returning({ id: authTokens.id })
  return rows.length
}

/** Hourly: drop tokens used or expired more than a day ago. */
export async function purgeTokens() {
  const d = await db()
  const cutoff = new Date(Date.now() - 24 * 3600_000)
  const gone = await d
    .delete(authTokens)
    .where(or(lt(authTokens.expiresAt, cutoff), lt(authTokens.usedAt, cutoff)))
    .returning({ id: authTokens.id })
  return gone.length
}
