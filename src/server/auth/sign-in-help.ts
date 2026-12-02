import "server-only"
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm"
import { ADMIN_RESET_AUDIT_ACTION, ADMIN_RESETS_PER_HOUR, maskEmail, providerLabel, resetRefusal, signInSummary, type AdminResetResult, type ResetEmailStatus, type ResetLinkState, type SignInHelpDto } from "@/lib/sign-in-help"
import { writeAudit } from "../audit"
import { db, withTx, type Executor } from "../db"
import { adminMembers, auditLog, users } from "../db/schema"
import { emailOutbox, emailSuppressions } from "../db/schema/engagement"
import { accountDeletions, authTokens, oauthIdentities, userCredentials } from "../db/schema/identity"
import { notFound, rateLimited, rule } from "../http/errors"
import { authLinks } from "./auth-env"
import type { AdminActor } from "./dal"
import { AUTH_EMAIL_TEMPLATES, sendAuthEmail } from "./identity"
import { issueToken, tokenTtlMinutes, voidTokens } from "./tokens"

/**
 * Admin › Users › account › Sign-in (support.manage). Read-only diagnosis of how a person signs
 * in and what happened to their recent reset links and emails, and "Send password reset email",
 * which runs the person's own reset flow: the same reset_password token (YARD_RESET_LINK_MINUTES, 2 hours by default), the same
 * `reset` email, the same /auth/reset page. The admin never sees the link or the password.
 * Wording and refusals: src/lib/sign-in-help.ts.
 */

const HOUR_MS = 3600_000
/** A reset audited this close to a token being marked used is that token's use (they share a transaction). */
const USED_WINDOW_MS = 10_000

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null)

async function load(ex: Executor, userId: string, now = new Date()): Promise<SignInHelpDto> {
  const [u] = await ex.select().from(users).where(eq(users.id, userId)).limit(1)
  if (!u) throw notFound("That account doesn't exist.")
  const email = u.email.trim().toLowerCase()
  const hourAgo = new Date(now.getTime() - HOUR_MS)
  const [[cred], [admin], idents, tokens, resetsDone, outbox, suppressions, [pending], sends] = await Promise.all([
    ex.select().from(userCredentials).where(eq(userCredentials.userId, userId)).limit(1),
    ex.select({ role: adminMembers.role }).from(adminMembers).where(eq(adminMembers.userId, userId)).limit(1),
    ex.select().from(oauthIdentities).where(eq(oauthIdentities.userId, userId)).orderBy(desc(oauthIdentities.createdAt)),
    ex.select().from(authTokens).where(and(eq(authTokens.userId, userId), eq(authTokens.purpose, "reset_password"))).orderBy(desc(authTokens.createdAt)).limit(5),
    ex.select({ at: auditLog.at }).from(auditLog).where(and(eq(auditLog.subjectType, "user"), eq(auditLog.subjectId, userId), eq(auditLog.action, "auth.password_reset"))).orderBy(desc(auditLog.at)).limit(10),
    ex
      .select()
      .from(emailOutbox)
      .where(and(eq(emailOutbox.template, AUTH_EMAIL_TEMPLATES.resetPassword), sql`lower(${emailOutbox.toEmail}) = ${email}`))
      .orderBy(desc(emailOutbox.createdAt))
      .limit(5),
    ex.select().from(emailSuppressions).where(and(eq(emailSuppressions.emailLower, email), inArray(emailSuppressions.reason, ["bounce", "complaint"]))).limit(1),
    ex.select({ id: accountDeletions.id }).from(accountDeletions).where(and(eq(accountDeletions.userId, userId), inArray(accountDeletions.status, ["pending", "processing"]))).limit(1),
    ex.select({ at: auditLog.at }).from(auditLog).where(and(eq(auditLog.subjectType, "user"), eq(auditLog.subjectId, userId), eq(auditLog.action, ADMIN_RESET_AUDIT_ACTION), gt(auditLog.at, hourAgo))).orderBy(auditLog.at),
  ])

  const resets = tokens.map((t) => {
    const m = (t.meta ?? {}) as { by?: unknown; byName?: unknown }
    let state: ResetLinkState
    if (!t.usedAt) state = t.expiresAt > now ? "live" : "expired"
    // Voided after it had already run out (a newer link voids every unused one): it expired unused.
    else if (t.usedAt >= t.expiresAt) state = "expired"
    else state = resetsDone.some((r) => Math.abs(r.at.getTime() - t.usedAt!.getTime()) < USED_WINDOW_MS) ? "used" : "replaced"
    return {
      id: t.id,
      requestedAt: t.createdAt.toISOString(),
      expiresAt: t.expiresAt.toISOString(),
      usedAt: state === "used" ? iso(t.usedAt) : null,
      state,
      by: typeof m.by === "string" ? ("admin" as const) : ("person" as const),
      adminName: typeof m.byName === "string" ? m.byName : null,
    }
  })
  const lastHour = sends.length
  const base = {
    userId: u.id,
    name: u.name,
    email: u.email,
    kind: u.kind,
    status: u.status as SignInHelpDto["status"],
    demo: u.demo,
    adminRole: admin?.role ?? null,
    deletionPending: !!pending,
    password: { set: !!cred?.passwordHash, updatedAt: iso(cred?.passwordUpdatedAt) },
    providers: idents.map((i) => ({ provider: i.provider, label: providerLabel(i.provider, i.subject), email: i.email, linkedAt: i.createdAt.toISOString(), lastUsedAt: iso(i.lastUsedAt) })),
    emailVerified: !!cred?.emailVerifiedAt,
    lockedUntil: cred?.lockedUntil && cred.lockedUntil > now ? cred.lockedUntil.toISOString() : null,
    lastSignInAt: iso(cred?.lastSignInAt),
    resets,
    emails: outbox.map((r) => ({ id: r.id, at: r.createdAt.toISOString(), status: r.status as ResetEmailStatus, sentAt: iso(r.sentAt), error: r.lastError, attempts: r.attempts })),
    bounced: suppressions[0] ? { reason: suppressions[0].reason, at: suppressions[0].createdAt.toISOString() } : null,
    adminSends: { lastHour, limit: ADMIN_RESETS_PER_HOUR, nextAt: lastHour >= ADMIN_RESETS_PER_HOUR ? new Date(sends[0].at.getTime() + HOUR_MS).toISOString() : null },
    ttlMinutes: tokenTtlMinutes("reset_password"),
  }
  const refusal = resetRefusal(base)
  return { ...base, canSend: refusal ? { ok: false, reason: refusal } : { ok: true }, summary: signInSummary(base, now.getTime()) }
}

/** GET /api/admin/users/{id}/sign-in: how the account signs in and what happened to its recent resets. */
export async function signInHelp(userId: string): Promise<SignInHelpDto> {
  return load(await db(), userId)
}

/**
 * POST /api/admin/users/{id}/password-reset: emails the person a reset link, exactly as Forgot
 * password would. Older unused reset links stop working; at most ADMIN_RESETS_PER_HOUR per account
 * per rolling hour across every admin (counted from the audit log, serialised on the users row);
 * a retry with the same idempotencyKey sends nothing new. Audited with the admin's id.
 */
export async function sendResetByAdmin(actor: AdminActor, userId: string, input: { idempotencyKey: string }, ipHash: string | null = null): Promise<AdminResetResult> {
  return withTx(async (tx) => {
    // Serialises sends to one account, so two admins can't both take the last slot of the hour.
    const [locked] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update")
    if (!locked) throw notFound("That account doesn't exist.")
    const [prior] = await tx
      .select({ at: auditLog.at, meta: auditLog.meta })
      .from(auditLog)
      .where(and(eq(auditLog.subjectType, "user"), eq(auditLog.subjectId, userId), eq(auditLog.action, ADMIN_RESET_AUDIT_ACTION), sql`${auditLog.meta}->>'requestKey' = ${input.idempotencyKey}`))
      .limit(1)
    const before = await load(tx, userId)
    if (prior) {
      const m = prior.meta as { expiresAt?: string }
      return { help: before, sent: { to: maskEmail(before.email), at: prior.at.toISOString(), expiresAt: m.expiresAt ?? prior.at.toISOString(), ttlMinutes: before.ttlMinutes, created: false } }
    }
    const refusal = resetRefusal(before)
    if (refusal) {
      if (before.adminSends.lastHour >= before.adminSends.limit && before.adminSends.nextAt) throw rateLimited(Math.max(1, Math.ceil((Date.parse(before.adminSends.nextAt) - Date.now()) / 1000)), refusal)
      throw rule(refusal)
    }

    // The same token, email and page as Forgot password (identity.ts requestPasswordReset).
    const replaced = await voidTokens(userId, ["reset_password"])
    const t = await issueToken(userId, "reset_password", { email: before.email, by: actor.userId, byName: actor.name }, { replace: false })
    await sendAuthEmail(tx, AUTH_EMAIL_TEMPLATES.resetPassword, before.email, { name: before.name, url: authLinks.resetPassword(t.token), expiresMinutes: t.ttlMinutes }, `reset-admin:${userId}:${t.expiresAt.getTime()}`)
    const at = new Date()
    await writeAudit({
      actor: { kind: "admin", id: actor.userId, name: actor.name, role: actor.role },
      action: ADMIN_RESET_AUDIT_ACTION,
      target: `${before.name}, ${maskEmail(before.email)}`,
      subjectType: "user",
      subjectId: userId,
      ipHash,
      meta: { adminId: actor.userId, expiresAt: t.expiresAt.toISOString(), replacedLinks: replaced, hadPassword: before.password.set, requestKey: input.idempotencyKey },
    })
    return { help: await load(tx, userId), sent: { to: maskEmail(before.email), at: at.toISOString(), expiresAt: t.expiresAt.toISOString(), ttlMinutes: t.ttlMinutes, created: true } }
  })
}
