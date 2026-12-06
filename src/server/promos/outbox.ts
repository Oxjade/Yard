import "server-only"
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, notInArray, or, sql, type AnyColumn, type SQL } from "drizzle-orm"
import { isSameOriginPath, type NotificationDto } from "@/lib/api/contracts/notifications"
import { afterCommit, db, withTx } from "../db"
import { notifications, users } from "../db/schema"
import { notificationPreferences, promoPushes } from "../db/schema/engagement"
import { getEnv } from "../env"
import { newId } from "../ids"
import { log } from "../log"
import { recipientChannel, toNotificationDto } from "../notify"
import { queuePush } from "../push"
import { publish } from "../realtime/bus"
import type { Copy } from "./copy"
import { byPriority, decide, inQuietHours, schedule, TRANSACTIONAL_GAP_MS, type PromoKind, type PromoSkipReason, type UserState } from "./rules"

/**
 * The Offers & picks outbox (promo_pushes): queueing for every promo kind and admin campaigns,
 * and the 5-minute tick that sends what is due, under the rules in rules.ts. A sent promo is an
 * in-app notification (category "offers", so it shows in the apps' and the website's notification
 * lists) pushed to the shopper's Android and iOS devices through the usual push path
 * (src/server/push, with the `offers` preference checked once more).
 */

export type PromoRow = typeof promoPushes.$inferSelect
/** In-app category of a sent promo. The shipped apps show an unknown category as a plain "Yard" bell. */
export const PROMO_CATEGORY = "offers"

const BATCH = 500
const ROUNDS = 4

/** Whether demo accounts are a real audience (the demo deployment and development only, like the Newsletter). */
const includeDemo = () => getEnv().seedDemo

/** SQL: the account may get promos at all (not suspended, erased or being erased; not a demo account outside the demo). */
function accountOkSql(u: SQL) {
  return sql`(${u}.status <> 'suspended' and ${u}.email not like '%@deleted.invalid' and not exists (select 1 from account_deletions ad where ad.user_id = ${u}.id and ad.status in ('pending', 'processing'))${includeDemo() ? sql`` : sql` and ${u}.demo = false`})`
}

/** SQL: `userId` names an account that may get promos and has Offers & picks switched on. The kinds' selections use it. */
export function offersOnSql(userId: SQL | AnyColumn) {
  return sql`exists (select 1 from users pu join notification_preferences pnp on pnp.user_id = pu.id where pu.id = ${userId} and pnp.inapp_offers = true and ${accountOkSql(sql.raw("pu"))})`
}

/** The users among `userIds` who may get a promo now. */
async function offersOn(userIds: string[]): Promise<Set<string>> {
  const out = new Set<string>()
  const d = await db()
  for (let i = 0; i < userIds.length; i += BATCH) {
    const ids = userIds.slice(i, i + BATCH)
    const rows = await d
      .select({ id: users.id })
      .from(users)
      .innerJoin(notificationPreferences, eq(notificationPreferences.userId, users.id))
      .where(and(inArray(users.id, ids), eq(notificationPreferences.inappOffers, true), accountOkSql(sql.raw('"users"'))))
    for (const r of rows) out.add(r.id)
  }
  return out
}

export type PromoInput = {
  userId: string
  kind: PromoKind
  /** Unique per user: a second promo with the same key is not queued (sent, pending or skipped). */
  dedupeKey: string
  title: string
  body: string
  /** A Yard path (same origin), opened by the push and the in-app item. */
  url: string
  /** What the send-time re-check reads (ids, windows). Never copy text. */
  subject?: Record<string, unknown>
  /** Not before this (moved out of quiet hours). Default: now. */
  sendAfter?: Date | null
}

const cut = (v: string, n: number) => (v.length > n ? `${v.slice(0, n - 1)}…` : v)

/**
 * Queues promos for the users among them who may get one (offers on, account in order). Idempotent
 * per (user, dedupeKey). Returns how many were queued.
 */
export async function insertPromos(list: PromoInput[], now = new Date()): Promise<number> {
  if (!list.length) return 0
  for (const p of list) if (!isSameOriginPath(p.url)) throw new Error(`queuePromo(${p.kind}): url must be a Yard path`)
  const allowed = await offersOn([...new Set(list.map((p) => p.userId))])
  const rows = list
    .filter((p) => allowed.has(p.userId))
    .map((p) => {
      const when = schedule(now, p.sendAfter)
      return { id: newId("pp"), userId: p.userId, kind: p.kind, dedupeKey: p.dedupeKey.slice(0, 200), title: cut(p.title, 160), body: cut(p.body, 300), url: p.url, subject: p.subject ?? {}, createdAt: now, sendAfter: when.sendAfter, expiresAt: when.expiresAt }
    })
  let queued = 0
  const d = await db()
  for (let i = 0; i < rows.length; i += BATCH) {
    const done = await d.insert(promoPushes).values(rows.slice(i, i + BATCH)).onConflictDoNothing({ target: [promoPushes.userId, promoPushes.dedupeKey] }).returning({ id: promoPushes.id })
    queued += done.length
  }
  return queued
}

/**
 * The entry point for anything that isn't one of the built-in kinds, an admin campaign first:
 * the same copy to many shoppers, through the same opt-in, quiet hours, caps and stale rule as
 * every promo (a campaign push counts toward a shopper's 1-a-day and 3-a-week). `dedupeKey` is the
 * campaign's own key (e.g. `campaign:<id>`): one row per shopper, so re-running the send queues
 * nobody twice. `sendAfter` schedules it (moved out of quiet hours; stale 24 h after that time).
 */
export async function queuePromo(input: { userIds: string[]; kind?: PromoKind; dedupeKey: string; title: string; body: string; url: string; sendAfter?: Date; now?: Date }): Promise<{ queued: number }> {
  const kind = input.kind ?? "campaign"
  const queued = await insertPromos(
    [...new Set(input.userIds)].map((userId) => ({ userId, kind, dedupeKey: input.dedupeKey, title: input.title, body: input.body, url: input.url, sendAfter: input.sendAfter })),
    input.now,
  )
  return { queued }
}

/**
 * Users among `userIds` who already have a `kind` promo whose key starts with `keyPrefix`, created
 * after `since`, that was sent or is still waiting (a skipped one doesn't count): the "once per
 * product per 7 days" / "once per 30 days" rules, on top of the per-key dedupe.
 */
export async function alreadyHad(userIds: string[], kind: PromoKind, keyPrefix: string, since: Date): Promise<Set<string>> {
  if (!userIds.length) return new Set()
  const d = await db()
  const rows = await d
    .selectDistinct({ userId: promoPushes.userId })
    .from(promoPushes)
    .where(and(inArray(promoPushes.userId, userIds), eq(promoPushes.kind, kind), sql`${promoPushes.dedupeKey} like ${`${keyPrefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`, gt(promoPushes.createdAt, since), isNull(promoPushes.skippedReason)))
  return new Set(rows.map((r) => r.userId))
}

/* ---------- The tick ---------- */

/** Sends one in-app item's push. The default is the usual shopper push path, filtered by the `offers` preference. */
export type PromoPushSender = (userId: string, n: NotificationDto) => void | Promise<void>
/** The send-time re-check of a kind: fresh copy (and url) when the claim is still true, or not ok. */
export type RecheckResult = { ok: true; copy?: Copy; url?: string } | { ok: false }
export type Recheck = (row: PromoRow, now: Date) => Promise<RecheckResult>

const defaultPush: PromoPushSender = (userId, n) => queuePush({ kind: "shopper", id: userId }, n, "offers")

async function userStates(userIds: string[], now: Date): Promise<Map<string, UserState>> {
  const d = await db()
  const [accounts, sent, recent] = await Promise.all([
    d
      .select({ id: users.id, ok: sql<boolean>`${accountOkSql(sql.raw('"users"'))}`, offers: notificationPreferences.inappOffers })
      .from(users)
      .leftJoin(notificationPreferences, eq(notificationPreferences.userId, users.id))
      .where(inArray(users.id, userIds)),
    d
      .select({
        userId: promoPushes.userId,
        day: sql<number>`count(*) filter (where ${promoPushes.sentAt} > ${new Date(now.getTime() - 86_400_000)})::int`,
        week: sql<number>`count(*)::int`,
      })
      .from(promoPushes)
      .where(and(inArray(promoPushes.userId, userIds), gt(promoPushes.sentAt, new Date(now.getTime() - 7 * 86_400_000))))
      .groupBy(promoPushes.userId),
    d
      .select({ userId: notifications.recipientId, at: sql<Date>`max(${notifications.createdAt})` })
      .from(notifications)
      .where(and(eq(notifications.recipientKind, "shopper"), inArray(notifications.recipientId, userIds), ne(notifications.category, PROMO_CATEGORY), gt(notifications.createdAt, new Date(now.getTime() - TRANSACTIONAL_GAP_MS))))
      .groupBy(notifications.recipientId),
  ])
  const sentBy = new Map(sent.map((r) => [r.userId, r]))
  const recentBy = new Map(recent.map((r) => [r.userId, r.at ? new Date(r.at) : null]))
  const out = new Map<string, UserState>()
  for (const id of userIds) out.set(id, { eligible: false, offersOn: false, sent24h: 0, sent7d: 0, lastNotificationAt: null })
  for (const a of accounts) {
    const s = sentBy.get(a.id)
    out.set(a.id, { eligible: !!a.ok, offersOn: a.offers === true, sent24h: Number(s?.day ?? 0), sent7d: Number(s?.week ?? 0), lastNotificationAt: recentBy.get(a.id) ?? null })
  }
  return out
}

async function skip(id: string, reason: PromoSkipReason, now: Date) {
  const d = await db()
  await d
    .update(promoPushes)
    .set({ skippedReason: reason, skippedAt: now })
    .where(and(eq(promoPushes.id, id), isNull(promoPushes.sentAt), isNull(promoPushes.skippedReason)))
}

/** Claims the row and writes its in-app item in one transaction; the push follows the commit. */
async function send(row: PromoRow, copy: Copy, url: string, now: Date, push: PromoPushSender): Promise<boolean> {
  return withTx(async () => {
    const d = await db()
    const [claimed] = await d
      .update(promoPushes)
      .set({ sentAt: now, title: copy.title, body: copy.body, url })
      .where(and(eq(promoPushes.id, row.id), isNull(promoPushes.sentAt), isNull(promoPushes.skippedReason)))
      .returning({ id: promoPushes.id })
    if (!claimed) return false
    const recipient = { kind: "shopper" as const, id: row.userId }
    const values = { category: PROMO_CATEGORY, title: copy.title, body: copy.body, href: url, createdAt: now, readAt: null }
    const [n] = await d
      .insert(notifications)
      .values({ id: newId("nt"), recipientKind: recipient.kind, recipientId: recipient.id, eventKey: `promo:${row.id}`, ...values })
      .onConflictDoUpdate({ target: [notifications.recipientKind, notifications.recipientId, notifications.eventKey], set: values })
      .returning()
    const dto = toNotificationDto(n)
    await publish(recipientChannel(recipient), "notification.created", dto)
    afterCommit(() => push(row.userId, dto))
    return true
  })
}

export type TickResult = { sent: number; skipped: Partial<Record<PromoSkipReason, number>>; waiting: number }

/**
 * Every 5 minutes: skips stale rows, then (outside quiet hours) takes the shoppers with something
 * due, and for each goes through their due rows by priority: decide() under the rules, the kind's
 * re-check right before sending, then the send. `push` and `recheck` are injectable for tests.
 */
export async function runPromoTick(opts: { now?: Date; push?: PromoPushSender; recheck?: Recheck } = {}): Promise<TickResult> {
  const now = opts.now ?? new Date()
  const push = opts.push ?? defaultPush
  const out: TickResult = { sent: 0, skipped: {}, waiting: 0 }
  const count = (reason: PromoSkipReason, n = 1) => (out.skipped[reason] = (out.skipped[reason] ?? 0) + n)
  const unsent = and(isNull(promoPushes.sentAt), isNull(promoPushes.skippedReason))
  const d = await db()
  // A row is always due before it expires (send_after ≤ expires_at), so the due index finds them.
  const stale = await d
    .update(promoPushes)
    .set({ skippedReason: "stale", skippedAt: now })
    .where(and(unsent, lte(promoPushes.sendAfter, now), lte(promoPushes.expiresAt, now)))
    .returning({ id: promoPushes.id })
  if (stale.length) count("stale", stale.length)
  if (inQuietHours(now)) return out

  const seen: string[] = []
  for (let round = 0; round < ROUNDS; round++) {
    const due = and(unsent, lte(promoPushes.sendAfter, now))
    const batch = await d
      .select({ userId: promoPushes.userId })
      .from(promoPushes)
      .where(and(due, seen.length ? notInArray(promoPushes.userId, seen) : undefined))
      .groupBy(promoPushes.userId)
      .orderBy(sql`min(${promoPushes.sendAfter})`)
      .limit(BATCH)
    if (!batch.length) break
    const ids = batch.map((b) => b.userId)
    seen.push(...ids)
    const rows = await d.select().from(promoPushes).where(and(due, inArray(promoPushes.userId, ids))).orderBy(asc(promoPushes.createdAt))
    const states = await userStates(ids, now)
    for (const id of ids) {
      const state = states.get(id)!
      for (const row of byPriority(rows.filter((r) => r.userId === id) as (PromoRow & { kind: PromoKind })[])) {
        const decision = decide(row, state, now)
        if (decision.do === "wait") {
          out.waiting++
          break
        }
        if (decision.do === "skip") {
          await skip(row.id, decision.reason, now)
          count(decision.reason)
          continue
        }
        let check: RecheckResult
        try {
          check = opts.recheck ? await opts.recheck(row, now) : { ok: true }
        } catch (e) {
          // Left for the next tick (and stale after 24 h): never sent unchecked.
          log.warn(`[yard] promos: re-check of ${row.kind} ${row.id} failed`, e)
          out.waiting++
          continue
        }
        if (!check.ok) {
          await skip(row.id, "no_longer_true", now)
          count("no_longer_true")
          continue
        }
        const url = check.url && isSameOriginPath(check.url) ? check.url : row.url
        if (await send(row, check.copy ?? { title: row.title, body: row.body }, url, now, push)) {
          out.sent++
          state.sent24h++
          state.sent7d++
        }
      }
    }
    if (batch.length < BATCH) break
  }
  if (out.sent || Object.keys(out.skipped).length) log.info(`[yard] promos: sent ${out.sent}, skipped ${JSON.stringify(out.skipped)}, waiting ${out.waiting}`)
  return out
}

/* ---------- Retention ---------- */

/** How long sent and skipped promo rows are kept: well past every window the rules and kinds read (7 days for the caps, 30 for come back). */
export const PROMO_RETENTION_DAYS = 90
const PURGE_BATCH = 5000
const PURGE_ROUNDS = 20

/**
 * Deletes promo_pushes rows created more than PROMO_RETENTION_DAYS ago that were sent or skipped
 * (a row still waiting is never touched). Daily, from runDailyPromos; batches of 5,000 on the
 * created_at index, at most 100,000 a run (the rest go the next night). The in-app notifications a
 * sent promo wrote are not touched, and a campaign's numbers were copied onto it when it finished.
 */
export async function purgeOldPromos(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - PROMO_RETENTION_DAYS * 86_400_000)
  const d = await db()
  let purged = 0
  for (let round = 0; round < PURGE_ROUNDS; round++) {
    const old = d
      .select({ id: promoPushes.id })
      .from(promoPushes)
      .where(and(lt(promoPushes.createdAt, cutoff), or(isNotNull(promoPushes.sentAt), isNotNull(promoPushes.skippedReason))))
      .limit(PURGE_BATCH)
    const gone = await d.delete(promoPushes).where(inArray(promoPushes.id, old)).returning({ id: promoPushes.id })
    purged += gone.length
    if (gone.length < PURGE_BATCH) break
  }
  return purged
}
