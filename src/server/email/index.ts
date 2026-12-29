import "server-only"
import { and, asc, eq, gt, inArray, isNull, lte, notInArray, or, lt, sql } from "drizzle-orm"
import { afterCommit, db, withTx, type Executor, type Tx } from "../db"
import { users } from "../db/schema"
import { emailOutbox, notificationPreferences } from "../db/schema/engagement"
import { newsletterRecipients } from "../db/schema/newsletter"
import { newId } from "../ids"
import { log } from "../log"
import { getEnv } from "../env"
import { yard } from "../state"
import { afterFailure, OUR_PROBLEMS } from "./failure"
import { emailAllowed, unsubscribeApiUrl, unsubscribePageUrl, type OptionalCategory } from "./preferences"
import { tellAboutOutage } from "./outage"
import { emailFrom, emailProvider } from "./provider"
import { renderEmail, resolveTemplate, templateCategory, TRANSACTIONAL, type EmailCategory, type EmailTemplateKey } from "./templates"

/**
 * ENGAGEMENT email contract (v3). enqueueEmail writes an outbox row inside the caller's
 * transaction (idempotent by dedupeKey); the delivery worker sends it after commit and on a
 * schedule (jobs.deliver, every minute), with retries and backoff. No network I/O ever happens
 * inside a transaction.
 */
export const IMPL: string = "ENGAGEMENT-v3-2026-11-08"

export { emailConfigured } from "./provider"
export { templates as emailTemplates, resolveTemplate, type EmailTemplateKey } from "./templates"
export {
  getPreferences,
  updatePreferences,
  suppress,
  unsubscribeToken,
  readUnsubscribeToken,
  applyUnsubscribe,
  OPTIONAL_CATEGORIES,
  type Preferences,
  type PreferencesPatch,
  type OptionalCategory,
} from "./preferences"

export type EnqueueEmailInput = { template: string; to: string; vars: Record<string, string | number>; dedupeKey: string }

const EMAIL_RE = /^[^\s@<>()",;:\\[\]]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}$/
const BATCH = 25
const LOCK_MS = 2 * 60_000

/**
 * Templates whose `url` carries a raw single-use auth token (AUTH stores only its hash). The outbox
 * keeps that link only while the row can still be sent: it is removed when the row reaches sent,
 * failed or suppressed (and stub in production, where no one reads the stub output), and from any
 * row older than the longest token lifetime (invites, founding claim links and location links: 7 days). Stale stub rows of these templates are
 * never re-queued.
 */
const SECRET_TEMPLATES: readonly string[] = ["verification", "reset", "magic_link", "team_invite", "founding_claim", "brand_pickup_link", "brand_pickup_city_default"]

/**
 * Newsletter campaign emails (Admin › Newsletter). Bulk rows carry only { campaignId, name }; the
 * content is read from the campaign when the row is rendered. They are claimed after every other
 * due row (a password reset never waits behind a campaign), sent at most one per BULK_GAP_MS to a
 * live provider (Resend's default limit is 2 a second), never re-queued from 'stub', and a
 * cancelled campaign's rows are dropped.
 */
export const BULK_TEMPLATES: readonly string[] = ["newsletter", "service_notice"]
const BULK_GAP_MS = Math.max(100, Number(process.env.YARD_NEWSLETTER_GAP_MS) || 600)
/** A deliver run stops taking bulk rows after this long, so it never runs into the next minute's run. */
const BULK_RUN_MS = 45_000
const isBulk = (template: string) => BULK_TEMPLATES.includes(template)

/** Sign-in and account links stop working on their own: past this the email would only carry a dead link, so it fails instead of waiting (the defaults of src/server/auth/tokens.ts). */
const linkLifeMs = (template: string): number => (template === "reset" ? getEnv().resetLinkMinutes * 60_000 : template === "magic_link" ? 15 * 60_000 : template === "verification" ? 24 * 3600_000 : Infinity)
const LINK_EXPIRED = "The link expired before the email could be sent."

/** Mail that has to arrive (account, orders, payouts): sent before everything else, and kept through an outage. */
const mustArrive = (r: { category: string; template: string }) => TRANSACTIONAL.has(r.category as EmailCategory) && !isBulk(r.template)
const mustArriveSql = () => and(inArray(emailOutbox.category, [...TRANSACTIONAL]), notInArray(emailOutbox.template, [...BULK_TEMPLATES]))!
/** After the provider said the sending limit is used up, only mail that has to arrive is tried for this long, so orders get what is left. */
const QUOTA_PAUSE_MS = 60 * 60_000

/**
 * Fills a bulk Newsletter row's content from its campaign; null = the campaign is gone or cancelled.
 * The shopper welcome gets its brands to follow from the live catalogue (picked at send time).
 * Other rows pass through.
 */
async function withCampaign(ex: Executor, template: string, vars: Record<string, string | number>): Promise<Record<string, string | number> | null> {
  if (template === "shopper_welcome") {
    const { welcomeSendVars } = await import("./welcome")
    return welcomeSendVars(ex, vars)
  }
  if (!isBulk(template) || vars.body !== undefined || typeof vars.campaignId !== "string") return vars
  const { campaignVars } = await import("../newsletter/content")
  const c = await campaignVars(ex, vars.campaignId)
  if (!c || c.status === "cancelled" || c.status === "draft") return null
  return { ...c.vars, ...vars }
}
const SECRET_RETENTION = "8 days"
/** Finished rows are deleted after this. */
const ROW_RETENTION = "90 days"
const PURGE_EVERY_MS = 60 * 60_000
const TOKEN_RE = /[?&#](token|code|key|secret)=/i

/** vars without anything that could carry a credential: `url` of secret templates and any value holding a token-like query. */
export function scrubVars(template: string, vars: Record<string, string | number>): Record<string, string | number> {
  const secret = SECRET_TEMPLATES.includes(template)
  const out: Record<string, string | number> = {}
  for (const [k, v] of Object.entries(vars ?? {})) {
    if (secret && k === "url") continue
    if (typeof v === "string" && TOKEN_RE.test(v)) continue
    out[k] = v
  }
  return out
}

function cleanVars(vars: Record<string, string | number>) {
  const out: Record<string, string | number> = {}
  for (const [k, v] of Object.entries(vars ?? {}).slice(0, 30)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(k)) continue
    if (typeof v === "number") out[k] = Number.isFinite(v) ? v : 0
    // `items` is the order receipt's JSON (templates.ts parses it defensively); `body` is an admin's
    // message to a brand (brand_message, up to 3,000 characters); everything else is a short value.
    // A Newsletter test send carries its own body (up to 8,000 characters, the composer's limit).
    else if (typeof v === "string") out[k] = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").slice(0, k === "items" ? 12_000 : k === "body" ? 8_000 : 500)
  }
  return out
}

/**
 * Queues an email (contract). Call inside the transaction that caused it. Never throws for a
 * bad template or address: the row is stored as failed (with the reason) and logged, so a caller's
 * transaction isn't rolled back by an email problem. A second call with the same dedupeKey is a no-op.
 */
export async function enqueueEmail(tx: Tx | Executor, input: EnqueueEmailInput): Promise<void> {
  const to = String(input.to ?? "").trim()
  const dedupeKey = String(input.dedupeKey ?? "").slice(0, 200)
  if (!dedupeKey) throw new Error("enqueueEmail: dedupeKey is required")
  const key = resolveTemplate(String(input.template ?? ""))
  const vars = cleanVars(input.vars)
  let status: "pending" | "failed" | "suppressed" = "pending"
  let lastError: string | null = null
  const category = key ? templateCategory(key) : "account"
  if (!key) {
    status = "failed"
    lastError = `Unknown email template "${String(input.template).slice(0, 60)}".`
    log.error(`[yard] enqueueEmail: ${lastError}`)
  } else if (!EMAIL_RE.test(to)) {
    status = "failed"
    lastError = "The recipient address isn't valid."
  } else {
    try {
      const full = await withCampaign(tx, key, vars)
      if (!full) throw new Error("The campaign was cancelled.")
      renderEmail(key, full, { unsubscribeUrl: null })
    } catch (e) {
      status = "failed"
      lastError = e instanceof Error ? e.message.slice(0, 300) : "render failed"
      log.error(`[yard] enqueueEmail: ${lastError}`)
    }
    if (status === "pending") {
      const allowed = await emailAllowed(tx, to, category)
      if (!allowed.ok) {
        status = "suppressed"
        lastError = allowed.reason ?? "suppressed"
      }
    }
  }
  const inserted = await tx
    .insert(emailOutbox)
    .values({ id: newId("em"), template: key ?? String(input.template).slice(0, 60), category, toEmail: to.slice(0, 320), vars: status === "pending" ? vars : scrubVars(key ?? "", vars), dedupeKey, status, lastError })
    .onConflictDoNothing({ target: emailOutbox.dedupeKey })
    .returning({ id: emailOutbox.id })
  if (inserted.length && status === "pending") afterCommit(() => kickDelivery())
}

/* ---------- Delivery worker ---------- */

/** Starts a delivery run soon after a commit; runs never overlap. A kick during a run is kept: the run takes the new email in before any reminder or campaign mail, or another run follows it. */
function kickDelivery() {
  const slots = (yard.slots ??= {})
  if (slots.emailDelivering) {
    slots.emailKicked = true
    return
  }
  if (slots.emailKick) return
  slots.emailKick = setTimeout(() => {
    slots.emailKick = undefined
    void deliverDue().catch((e) => log.error("[yard] email delivery failed", e))
  }, 250)
}

type OutboxRow = typeof emailOutbox.$inferSelect

/** Claims up to BATCH due rows (pending, due, unlocked) and locks them: mail that has to arrive first, then other mail, campaign emails last. */
async function claimDue(): Promise<OutboxRow[]> {
  return withTx(async (tx) => {
    const now = new Date()
    const rows = await tx
      .select()
      .from(emailOutbox)
      .where(and(inArray(emailOutbox.status, ["pending", "sending"]), lte(emailOutbox.nextAttemptAt, now), or(isNull(emailOutbox.lockedUntil), lt(emailOutbox.lockedUntil, now)), (await quotaUsedUp(tx, now)) ? mustArriveSql() : undefined))
      .orderBy(sql`case when ${mustArriveSql()} then 0 when ${inArray(emailOutbox.template, [...BULK_TEMPLATES])} then 2 else 1 end`, asc(emailOutbox.nextAttemptAt))
      .limit(BATCH)
    if (!rows.length) return []
    await tx
      .update(emailOutbox)
      .set({ status: "sending", lockedUntil: new Date(now.getTime() + LOCK_MS) })
      .where(inArray(
        emailOutbox.id,
        rows.map((r) => r.id),
      ))
    return rows
  })
}

/** The provider's sending limit was reached lately, or an email that has to arrive is still waiting for it. */
async function quotaUsedUp(ex: Executor, now: Date): Promise<boolean> {
  const at = (yard.slots ??= {}).emailQuotaAt
  if (typeof at === "number" && now.getTime() - at < QUOTA_PAUSE_MS) return true
  const [waiting] = await ex
    .select({ id: emailOutbox.id })
    .from(emailOutbox)
    .where(and(eq(emailOutbox.status, "pending"), eq(emailOutbox.problem, "quota"), mustArriveSql()))
    .limit(1)
  return !!waiting
}

/** The provider takes email again: everything that waited for it goes now, not at the end of its own wait. */
async function releaseWaiting(): Promise<number> {
  const d = await db()
  const now = new Date()
  const rows = await d
    .update(emailOutbox)
    .set({ nextAttemptAt: now })
    .where(and(eq(emailOutbox.status, "pending"), inArray(emailOutbox.problem, [...OUR_PROBLEMS]), gt(emailOutbox.nextAttemptAt, now)))
    .returning({ id: emailOutbox.id })
  return rows.length
}

/**
 * Sends due outbox rows (jobs.deliver). Re-checks suppressions at send time, renders, sends
 * outside any transaction, then records the outcome (failure.ts says what a refusal means). When the
 * provider refuses Yard itself (key, sender, limit) the run ends there: every other email would meet
 * the same answer, so the next run tries one again. Returns counts.
 */
export async function deliverDue(): Promise<{ sent: number; failed: number; stub: number; suppressed: number }> {
  const slots = (yard.slots ??= {})
  if (slots.emailDelivering) return { sent: 0, failed: 0, stub: 0, suppressed: 0 }
  slots.emailDelivering = true
  slots.emailKicked = false
  const counts = { sent: 0, failed: 0, stub: 0, suppressed: 0 }
  try {
    const provider = emailProvider()
    const from = emailFrom()
    const started = Date.now()
    // A restart is how a wrong key or sender gets fixed on the server: try what waited for that now.
    if (provider.live && slots.emailHealthy === undefined) {
      slots.emailHealthy = false
      await releaseWaiting()
    }
    let lastBulk = 0
    /** Nothing more is tried in this run. */
    let stop = false
    /** Tries in a row the provider didn't answer. */
    let silent = 0
    for (let round = 0; round < 8 && !stop; round++) {
      const rows = await claimDue()
      if (!rows.length) break
      let another = rows.length === BATCH
      for (const [i, row] of rows.entries()) {
        const key = resolveTemplate(row.template) as EmailTemplateKey | null
        const bulk = isBulk(row.template)
        const must = mustArrive(row)
        // A new email was queued meanwhile: what has to arrive goes before the rest of this batch.
        if (!must && slots.emailKicked) {
          slots.emailKicked = false
          another = true
          await giveBack(rows.slice(i))
          break
        }
        // Out of time for campaign mail this run: the next run takes it.
        if (bulk && provider.live && Date.now() - started > BULK_RUN_MS) stop = true
        if (stop) {
          await giveBack(rows.slice(i))
          break
        }
        if (bulk && provider.live) {
          const wait = lastBulk + BULK_GAP_MS - Date.now()
          if (wait > 0) await new Promise((r) => setTimeout(r, wait))
          lastBulk = Date.now()
        }
        const d = await db()
        // A finished row (anything but a retry) keeps no credential-bearing link; dev keeps stub links (the local mailbox).
        const finish = (set: Partial<typeof emailOutbox.$inferInsert>) => {
          const done = set.status !== "pending" && (set.status !== "stub" || getEnv().nodeEnv === "production")
          return d.update(emailOutbox).set({ lockedUntil: null, ...set, ...(done ? { vars: scrubVars(row.template, row.vars) } : {}) }).where(eq(emailOutbox.id, row.id))
        }
        if (!key) {
          await finish({ status: "failed", lastError: "Unknown template." })
          counts.failed++
          continue
        }
        const ageMs = Date.now() - row.createdAt.getTime()
        if (provider.live && ageMs > linkLifeMs(row.template)) {
          await finish({ status: "failed", lastError: LINK_EXPIRED })
          counts.failed++
          continue
        }
        const allowed = await emailAllowed(d, row.toEmail, row.category as never)
        if (!allowed.ok) {
          await finish({ status: "suppressed", lastError: allowed.reason ?? "suppressed" })
          counts.suppressed++
          continue
        }
        const optional = !TRANSACTIONAL.has(templateCategory(key))
        const vars = await withCampaign(d, row.template, row.vars)
        if (!vars) {
          await finish({ status: "suppressed", lastError: "The campaign was cancelled." })
          counts.suppressed++
          continue
        }
        // A campaign's unsubscribe link names the campaign, so its stats count the unsubscribe.
        const ref = bulk && typeof row.vars.campaignId === "string" ? row.vars.campaignId : null
        let rendered
        try {
          rendered = renderEmail(key, vars, { unsubscribeUrl: optional ? unsubscribePageUrl(row.toEmail, row.category as OptionalCategory, ref) : null })
        } catch (e) {
          await finish({ status: "failed", lastError: e instanceof Error ? e.message.slice(0, 300) : "render failed" })
          counts.failed++
          continue
        }
        const headers: Record<string, string> = { "X-Yard-Email-Id": row.id }
        if (optional) {
          headers["List-Unsubscribe"] = `<${unsubscribeApiUrl(row.toEmail, row.category as OptionalCategory, ref)}>`
          headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
        }
        // A try before this one got no answer (or Yard stopped in the middle of it): it may have gone
        // out, whatever later tries were told, so this stays the same request until it is taken.
        const repeat = row.status === "sending" || row.problem === "busy" || row.attempts > row.refusals
        const result = await provider.send({ to: row.toEmail, from, subject: rendered.subject, text: rendered.text, html: rendered.html, headers, sendKey: `yard-email/${row.id}/${row.refusals}`, repeat })
        const attempts = row.attempts + 1
        if (result.ok) {
          await finish({ status: "sent", attempts, provider: provider.name, providerMessageId: result.messageId, sentAt: new Date(), lastError: null, problem: null })
          counts.sent++
          silent = 0
          if (!slots.emailHealthy) {
            slots.emailHealthy = true
            another = true
            await releaseWaiting()
          }
          continue
        }
        if (!provider.live) {
          await finish({ status: "stub", attempts, provider: provider.name, lastError: result.error })
          counts.stub++
          continue
        }
        const { problem } = result
        const next = afterFailure({ problem, transactional: must, attempts, ageMs })
        const refusals = row.refusals + (repeat || problem === "busy" ? 0 : 1)
        if (next.fail) {
          await finish({ status: "failed", attempts, refusals, problem, provider: provider.name, lastError: result.error })
          counts.failed++
        } else await finish({ status: "pending", attempts, refusals, problem, provider: provider.name, lastError: result.error, nextAttemptAt: new Date(Date.now() + next.waitMs) })
        if (problem === "quota") slots.emailQuotaAt = Date.now()
        silent = problem === "busy" ? silent + 1 : 0
        if (OUR_PROBLEMS.includes(problem) || silent >= 3) {
          slots.emailHealthy = false
          stop = true
        }
      }
      if (!another) break
    }
  } finally {
    slots.emailDelivering = false
    if (slots.emailKicked) {
      slots.emailKicked = false
      kickDelivery()
    }
  }
  if (counts.sent + counts.failed + counts.stub) log.info(`[yard] email: ${counts.sent} sent, ${counts.failed} failed, ${counts.stub} not sent (stub), ${counts.suppressed} suppressed`)
  return counts
}

/** Claimed rows this run didn't try: due again at once, with their tries as they were. One a stopped process left half sent keeps saying so. */
async function giveBack(rows: OutboxRow[]) {
  const d = await db()
  const half = rows.filter((r) => r.status === "sending").map((r) => r.id)
  const rest = rows.filter((r) => r.status !== "sending").map((r) => r.id)
  if (rest.length) await d.update(emailOutbox).set({ status: "pending", lockedUntil: null }).where(inArray(emailOutbox.id, rest))
  if (half.length) await d.update(emailOutbox).set({ status: "pending", lockedUntil: null, problem: "busy" }).where(inArray(emailOutbox.id, half))
}

/** Puts 'stub' rows back in the queue once a provider is configured (admin action / boot). */
export async function requeueStubbed(): Promise<number> {
  if (!emailProvider().live) return 0
  const d = await db()
  const rows = await d
    .update(emailOutbox)
    // The try that ended as 'stub' was no try: without it, attempts > refusals still says an earlier one went unanswered (deliverDue).
    .set({ status: "pending", nextAttemptAt: new Date(), attempts: sql`greatest(${emailOutbox.attempts} - 1, 0)`, lastError: null })
    // Campaign emails are never re-queued: a campaign that ran without a provider doesn't go out days later.
    // Mail that has to arrive waits as long as it does for any other trouble of ours (failure.ts KEEP_MS).
    .where(and(eq(emailOutbox.status, "stub"), notInArray(emailOutbox.template, [...SECRET_TEMPLATES, ...BULK_TEMPLATES]), sql`${emailOutbox.createdAt} > now() - case when ${inArray(emailOutbox.category, [...TRANSACTIONAL])} then interval '3 days' else interval '2 days' end`))
    .returning({ id: emailOutbox.id })
  return rows.length
}

/**
 * Retention (hourly, from jobs.deliver): removes credential-bearing links from rows older than the
 * longest auth-token lifetime whatever their status (an unsent one is marked failed: its link has
 * expired), and deletes finished rows older than ROW_RETENTION.
 */
export async function purgeOutbox(): Promise<{ scrubbed: number; deleted: number }> {
  const d = await db()
  const old = await d
    .select({ id: emailOutbox.id, template: emailOutbox.template, vars: emailOutbox.vars, status: emailOutbox.status })
    .from(emailOutbox)
    .where(and(sql`${emailOutbox.createdAt} < now() - ${sql.raw(`interval '${SECRET_RETENTION}'`)}`, sql`(${inArray(emailOutbox.template, [...SECRET_TEMPLATES])} or ${emailOutbox.vars}::text ~* '[?&#](token|code|key|secret)=')`))
    .limit(1000)
  let scrubbed = 0
  for (const r of old) {
    const vars = scrubVars(r.template, r.vars)
    if (Object.keys(vars).length === Object.keys(r.vars ?? {}).length) continue
    const unsent = r.status === "pending" || r.status === "sending"
    await d
      .update(emailOutbox)
      .set({ vars, ...(unsent ? { status: "failed", lockedUntil: null, lastError: LINK_EXPIRED } : {}) })
      .where(eq(emailOutbox.id, r.id))
    scrubbed++
  }
  const deleted = await d
    .delete(emailOutbox)
    .where(and(inArray(emailOutbox.status, ["sent", "failed", "suppressed", "stub"]), sql`${emailOutbox.createdAt} < now() - ${sql.raw(`interval '${ROW_RETENTION}'`)}`))
    .returning({ id: emailOutbox.id })
  return { scrubbed, deleted: deleted.length }
}

/** Outbox status for one dedupe key (AUTH can tell a user whether their email went out). */
export async function emailStatus(dedupeKey: string): Promise<{ status: string; sentAt: Date | null } | null> {
  const d = await db()
  const [row] = await d.select({ status: emailOutbox.status, sentAt: emailOutbox.sentAt }).from(emailOutbox).where(eq(emailOutbox.dedupeKey, dedupeKey)).limit(1)
  return row ?? null
}

export const jobs = {
  /** Every minute. */
  deliver: async () => {
    const slots = (yard.slots ??= {})
    const last = typeof slots.emailPurgedAt === "number" ? slots.emailPurgedAt : 0
    if (Date.now() - last > PURGE_EVERY_MS) {
      slots.emailPurgedAt = Date.now()
      await purgeOutbox().catch((e) => log.error("[yard] email outbox purge failed", e))
    }
    await requeueStubbed()
    const counts = await deliverDue()
    await tellAboutOutage().catch((e) => log.error("[yard] email: the outage alert failed", e))
    return counts
  },
}

/**
 * AUTH erasure hook (src/server/auth/erasure.ts; runs before the users row is anonymised). Deletes
 * the shopper's notification preferences and every outbox row to their address, except the
 * account_deleted confirmation (it may not be delivered yet; the 8-day scrub and 90-day purge
 * remove it). Suppressions stay: they are the do-not-contact list for that address.
 */
export async function eraseCustomerData(tx: Tx | Executor, userId: string): Promise<{ erased: number }> {
  const [u] = await tx.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1)
  await tx.delete(notificationPreferences).where(eq(notificationPreferences.userId, userId))
  await tx.delete(newsletterRecipients).where(eq(newsletterRecipients.userId, userId))
  if (!u?.email) return { erased: 0 }
  const rows = await tx
    .delete(emailOutbox)
    .where(and(sql`lower(${emailOutbox.toEmail}) = ${u.email.trim().toLowerCase()}`, sql`${emailOutbox.template} <> 'account_deleted'`))
    .returning({ id: emailOutbox.id })
  return { erased: rows.length }
}
