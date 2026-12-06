import "server-only"
import { eq } from "drizzle-orm"
import type { Executor } from "../db"
import { promoPushes } from "../db/schema/engagement"
import { log } from "../log"
import { yard } from "../state"
import { finishCampaigns, startDueCampaigns } from "./campaigns"
import { queueCartReminders, queueComeBack, queueNewFromFollows, queueWeeklyPicks, recheck } from "./kinds"
import { purgeOldPromos, runPromoTick, type PromoPushSender } from "./outbox"
import { inLocalWindow, localDate } from "./rules"

/**
 * Offers & picks: promotional pushes and in-app items for shoppers who switched them on (the
 * `offers` preference, off by default). docs/APP.md "Offers & picks" has the rules and the kinds.
 *
 * - rules.ts: the delivery rules (opt-in, caps, quiet hours, stale), pure.
 * - outbox.ts: the promo_pushes outbox, queuePromo() for admin campaigns, the 5-minute tick and
 *   the 90-day purge.
 * - campaigns.ts: Admin › Push campaigns (drafts, test, send now or later, cancel) on top of queuePromo.
 * - kinds.ts: who gets each of the seven kinds, and the re-check right before sending.
 * - hooks.ts: the event-driven kinds (drop scheduled, stock fell, charts closed).
 * - picks.ts: the weekly picks count (the seam the For You ranking replaces).
 */
export const IMPL: string = "PROMOS-v1-2026-12-05"

export { PROMO_CATEGORY, PROMO_RETENTION_DAYS, purgeOldPromos, queuePromo, runPromoTick } from "./outbox"
export { cancelCampaign, campaignAudienceCount, campaignCities, createCampaign, deleteCampaign, finishCampaigns, getCampaign, listCampaigns, sendCampaign, startDueCampaigns, testCampaign, updateCampaign } from "./campaigns"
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
  // Retention: sent and skipped promo rows older than 90 days, at night.
  { name: "purge", due: (now) => inLocalWindow(now, 3, 6), run: purgeOldPromos },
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
  if (Object.keys(ran).length) log.info(`[yard] promos: daily ${JSON.stringify(ran)}`)
  return ran
}

/** One campaign step of the tick; a failure is logged and never stops the sends. */
async function campaignStep(name: string, run: () => Promise<unknown>) {
  try {
    await run()
  } catch (e) {
    log.error(`[yard] promos: campaigns ${name} failed`, e)
  }
}

/**
 * The 5-minute tick: queues admin campaigns whose scheduled time has come (so they go out in this
 * same tick), sends what is due under the rules, then marks campaigns with nothing left waiting as
 * sent. With nothing scheduled or sending, the campaign steps are one indexed query each.
 */
export async function runTick(opts: { now?: Date; push?: PromoPushSender } = {}) {
  await campaignStep("start", () => startDueCampaigns(opts.now))
  const out = await runPromoTick({ now: opts.now, push: opts.push, recheck })
  await campaignStep("finish", () => finishCampaigns(opts.now))
  return out
}

/** Scheduler jobs, resolved afresh on every tick (schedulers.ts). */
export const jobs = {
  /** Every 5 minutes: due campaigns into the outbox, then sends what is due under the rules. */
  tick: () => runTick(),
  /** Every 10 minutes: the daily kinds inside their Lagos windows, and the nightly purge. */
  daily: () => runDailyPromos(),
  /** Hourly: carts left 24–48 hours ago. */
  cartReminders: () => queueCartReminders(),
}

/** Account erasure (auth/erasure.ts): the shopper's promo outbox rows. The preference row goes with the email module's. */
export async function eraseCustomerData(tx: Executor, userId: string): Promise<{ erased: number }> {
  const rows = await tx.delete(promoPushes).where(eq(promoPushes.userId, userId)).returning({ id: promoPushes.id })
  return { erased: rows.length }
}
