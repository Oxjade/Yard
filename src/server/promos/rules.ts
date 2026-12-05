import type { PROMO_KINDS, PROMO_SKIP_REASONS } from "../../lib/api/contracts/enums"

/**
 * The delivery rules of Offers & picks (promotional pushes), in one place and with no I/O, so every
 * promo kind and an admin campaign follow the same ones and `tsx --test` checks them directly
 * (rules.test.ts). The outbox (outbox.ts) applies them when it queues a promo and again when the
 * 5-minute tick is about to send it.
 *
 * - Only shoppers who switched `offers` on (checked when queued and again at send time).
 * - At most CAP_24H promo sent per rolling 24 hours and CAP_7D per rolling 7 days, whatever the
 *   kind, campaigns included. A promo that would go over is skipped with the cap as its reason,
 *   never held back for later.
 * - Quiet hours: never between 22:00 and 08:00 in PROMO_TIME_ZONE. A promo that falls due at night
 *   waits until 08:00 the next morning.
 * - Stale: a promo still unsent 24 hours after it was first due is skipped.
 * - Never on top of another notification: a promo waits while the shopper got any other
 *   notification in the last TRANSACTIONAL_GAP_MS (promos only ever go out from the tick).
 */

export type PromoKind = (typeof PROMO_KINDS)[number]
export type PromoSkipReason = (typeof PROMO_SKIP_REASONS)[number]

/** Yard's promo clock: quiet hours, the daily jobs and the times in copy ("Fri 7pm") use it. */
export const PROMO_TIME_ZONE = "Africa/Lagos"
export const QUIET_START_HOUR = 22
export const QUIET_END_HOUR = 8
export const CAP_24H = 1
export const CAP_7D = 3
export const STALE_AFTER_MS = 24 * 3_600_000
export const TRANSACTIONAL_GAP_MS = 60_000

const DAY = 86_400_000

/**
 * When several promos of one shopper are due in the same tick, the first in this order goes and the
 * cap skips the rest: what is about to stop being true (low stock, a drop) before what keeps.
 */
export const PROMO_PRIORITY: Record<PromoKind, number> = {
  saved_low_stock: 1,
  drop_announced: 2,
  cart_reminder: 3,
  weekly_picks: 4,
  new_from_follows: 5,
  charts: 6,
  come_back: 7,
  campaign: 8,
}

/* ---------- Local time ---------- */

export type LocalParts = { year: number; month: number; day: number; hour: number; minute: number; weekday: number }

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
const formatters = new Map<string, Intl.DateTimeFormat>()

/** The wall-clock date and time of `at` in `timeZone` (weekday 0 = Sunday). */
export function localParts(at: Date, timeZone = PROMO_TIME_ZONE): LocalParts {
  let f = formatters.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", weekday: "short" })
    formatters.set(timeZone, f)
  }
  const p: Record<string, string> = {}
  for (const part of f.formatToParts(at)) p[part.type] = part.value
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour % 24, minute: +p.minute, weekday: WEEKDAYS[p.weekday] ?? 0 }
}

/** The instant a wall-clock time in `timeZone` names (day may overflow: day + 1 is tomorrow). */
export function atLocal(year: number, month: number, day: number, hour: number, minute = 0, timeZone = PROMO_TIME_ZONE): Date {
  const wall = Date.UTC(year, month - 1, day, hour, minute)
  let guess = wall
  // Two passes settle a zone's offset (Lagos has one all year; a DST zone may need the second).
  for (let i = 0; i < 2; i++) {
    const p = localParts(new Date(guess), timeZone)
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
    guess += wall - shown
  }
  return new Date(guess)
}

/** 'YYYY-MM-DD' of `at` on the promo clock (daily dedupe keys). */
export function localDate(at: Date, timeZone = PROMO_TIME_ZONE) {
  const p = localParts(at, timeZone)
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`
}

/** ISO week ("2026-W49") of the local date of `at` (weekly dedupe keys). */
export function localIsoWeek(at: Date, timeZone = PROMO_TIME_ZONE) {
  const p = localParts(at, timeZone)
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day))
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7))
  const week = Math.ceil(((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / DAY + 1) / 7)
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`
}

export function inQuietHours(at: Date) {
  const h = localParts(at).hour
  return h >= QUIET_START_HOUR || h < QUIET_END_HOUR
}

/** The first moment at or after `at` outside quiet hours: `at` itself by day, else 08:00 that morning (or the next, after 22:00). */
export function sendableAt(at: Date): Date {
  const p = localParts(at)
  if (p.hour >= QUIET_START_HOUR) return atLocal(p.year, p.month, p.day + 1, QUIET_END_HOUR)
  if (p.hour < QUIET_END_HOUR) return atLocal(p.year, p.month, p.day, QUIET_END_HOUR)
  return at
}

/** Whether `at` falls in [fromHour, toHour) local on the given weekday (any day when omitted): the daily jobs' windows. */
export function inLocalWindow(at: Date, fromHour: number, toHour: number, weekday?: number) {
  const p = localParts(at)
  return p.hour >= fromHour && p.hour < toHour && (weekday === undefined || p.weekday === weekday)
}

/* ---------- Queueing ---------- */

/**
 * When a promo queued at `now` (optionally asked for `requested`) may go out and when it goes
 * stale: due at the requested time moved out of quiet hours, stale 24 hours after the requested
 * time (or `now`).
 */
export function schedule(now: Date, requested?: Date | null): { sendAfter: Date; expiresAt: Date } {
  const from = requested && requested > now ? requested : now
  return { sendAfter: sendableAt(from), expiresAt: new Date(from.getTime() + STALE_AFTER_MS) }
}

/* ---------- Sending ---------- */

export type DueRow = { kind: PromoKind; createdAt: Date; sendAfter: Date; expiresAt: Date }

export type UserState = {
  /** Not suspended, erased or waiting to be erased (and, outside the demo, not a demo account). */
  eligible: boolean
  offersOn: boolean
  /** Promos sent in the rolling 24 hours / 7 days before now. */
  sent24h: number
  sent7d: number
  /** The newest other notification the shopper got (null when none in the last minute). */
  lastNotificationAt: Date | null
}

export type Decision = { do: "send" } | { do: "wait" } | { do: "skip"; reason: PromoSkipReason }

/** What the tick does with one due row now. Order matters: stale and consent first; caps only once it could really go out. */
export function decide(row: DueRow, user: UserState, now: Date): Decision {
  if (now >= row.expiresAt) return { do: "skip", reason: "stale" }
  if (!user.eligible) return { do: "skip", reason: "account" }
  if (!user.offersOn) return { do: "skip", reason: "opted_out" }
  if (now < row.sendAfter || inQuietHours(now)) return { do: "wait" }
  if (user.sent24h >= CAP_24H) return { do: "skip", reason: "cap_24h" }
  if (user.sent7d >= CAP_7D) return { do: "skip", reason: "cap_7d" }
  if (user.lastNotificationAt && now.getTime() - user.lastNotificationAt.getTime() < TRANSACTIONAL_GAP_MS) return { do: "wait" }
  return { do: "send" }
}

/** A shopper's due rows in the order the tick tries them. */
export function byPriority<T extends { kind: PromoKind; createdAt: Date }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => PROMO_PRIORITY[a.kind] - PROMO_PRIORITY[b.kind] || a.createdAt.getTime() - b.createdAt.getTime())
}
