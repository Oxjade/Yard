import "server-only"
import { eq } from "drizzle-orm"
import type { Executor } from "../db"
import { promoPushes } from "../db/schema/engagement"
import { log } from "../log"
import { yard } from "../state"
import { queueCartReminders, queueComeBack, queueNewFromFollows, queueWeeklyPicks, recheck } from "./kinds"
import { runPromoTick } from "./outbox"
import { inLocalWindow, localDate } from "./rules"

/**
 * Offers & picks: promotional pushes and in-app items for shoppers who switched them on (the
 * `offers` preference, off by default). docs/APP.md "Offers & picks" has the rules and the kinds.
 *
 * - rules.ts: the delivery rules (opt-in, caps, quiet hours, stale), pure.
 * - outbox.ts: the promo_pushes outbox, queuePromo() for admin campaigns, and the 5-minute tick.
 * - kinds.ts: who gets each of the seven kinds, and the re-check right before sending.
 * - hooks.ts: the event-driven kinds (drop scheduled, stock fell, charts closed).
 * - picks.ts: the weekly picks count (the seam the For You ranking replaces).
 */
export const IMPL: string = "PROMOS-v1-2026-12-05"

export { PROMO_CATEGORY, queuePromo, runPromoTick } from "./outbox"
export { queueCartReminders, queueChartPromos, queueComeBack, queueDropAnnounced, queueNewFromFollows, queueSavedLowStock, queueWeeklyPicks, recheck } from "./kinds"

/** Africa/Lagos weekday numbers (rules.localParts: 0 = Sunday). */
const FRIDAY = 5

type DailyJob = { name: string; due: (now: Date) => boolean; run: (now: Date) => Promise<number> }

/**
 * The once-a-day kinds. The scheduler calls runDailyPromos every 10 minutes; each kind runs once
 * per Lagos date, at the first call inside its window (18:00 is the 18:00–18:10 call). The window
 * is 3 hours wide so a restart or a slow tick still runs it that day. A run that throws isn't
 * marked and tries again at the next call; the per-shopper dedupe keys make a second run harmless.
 */
const DAILY: DailyJob[] = [
  // Weekly picks first on Fridays: when it and new-from-follows are both due, the priority order
  // and the 1-a-day cap send one of them, and the queue order doesn't matter, but this keeps the
  // log readable.
  { name: "weekly_picks", due: (now) => inLocalWindow(now, 18, 21, FRIDAY), run: queueWeeklyPicks },
  { name: "new_from_follows", due: (now) => inLocalWindow(now, 18, 21), run: queueNewFromFollows },
  { name: "come_back", due: (now) => inLocalWindow(now, 12, 15), run: queueComeBack },
]

export async function runDailyPromos(now = new Date()): Promise<Record<string, number>> {
  const slots = (yard.slots ??= {})
  const last = ((slots["promos:daily"] as Record<string, string> | undefined) ??= {})
  const today = localDate(now)
  const ran: Record<string, number> = {}
  for (const job of DAILY) {
    if (!job.due(now) || last[job.name] === today) continue
    try {
      ran[job.name] = await job.run(now)
      last[job.name] = today
    } catch (e) {
      log.error(`[yard] promos: ${job.name} failed`, e)
    }
  }
  if (Object.keys(ran).length) log.info(`[yard] promos: queued ${JSON.stringify(ran)}`)
  return ran
}

/** Scheduler jobs, resolved afresh on every tick (schedulers.ts). */
export const jobs = {
  /** Every 5 minutes: sends what is due under the rules. */
  tick: () => runPromoTick({ recheck }),
  /** Every 10 minutes: the daily kinds inside their Lagos windows. */
  daily: () => runDailyPromos(),
  /** Hourly: carts left 24–48 hours ago. */
  cartReminders: () => queueCartReminders(),
}

/** Account erasure (auth/erasure.ts): the shopper's promo outbox rows. The preference row goes with the email module's. */
export async function eraseCustomerData(tx: Executor, userId: string): Promise<{ erased: number }> {
  const rows = await tx.delete(promoPushes).where(eq(promoPushes.userId, userId)).returning({ id: promoPushes.id })
  return { erased: rows.length }
}
