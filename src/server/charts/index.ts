import "server-only"
import { and, eq, gte, inArray, like } from "drizzle-orm"
import { brandById } from "@/lib/data/brands"
import { refusedSampleBrand } from "../catalog/sample-guard"
import { kindToSlug } from "@/lib/api/contracts/charts"
import { afterCommit, db, t } from "../db"
import { log } from "../log"
import { notify } from "../notify"
import { refreshFlags } from "./antifraud"
import { addDays, dayStart, dropAnchor, todayUtc } from "./baseline"
import { activeKeys, boardKeyString, computeFinals, datesNeeded, loadPrior, PERIODS, writeSnapshots, type SnapshotWrite } from "./editions"
import { loadUniverse, type Period } from "./metrics"
import { chartsState, dropCaches } from "./public"
import { cityName } from "./scope"
import { promoChartsClosed } from "../promos/hooks"

/**
 * Charts contract (cluster C, §1.8, §6.3). Everything uses db(), so a caller's transaction carries
 * through (§1.3); nothing here does network or file I/O.
 */
export const IMPL: string = "C-2026-11-06"

export { getBoard, getScopes, getBrandBest, TTL_MS } from "./public"
export { refreshFlags, reincludeFlagEvents } from "./antifraud"

const DAY = 86_400_000

/** Which final editions the backfill and the nightly close keep, per period (§6.3 "Backfill"). */
export function finalPlan(today: string): Record<Period, string[]> {
  const last8 = Array.from({ length: 8 }, (_, i) => addDays(today, -(i + 1)))
  return { daily: last8, weekly: [...last8, addDays(today, -14)], monthly: [...last8, addDays(today, -30)] }
}

export type BackfillResult = { snapshots: number; entries: number; ms: number; dates: number }

/**
 * Computes and writes final editions. `missingOnly` skips the dates that already have finals
 * (the nightly close and the catch-up after a server was off at midnight); the seed passes false.
 * The whole compute reads in JS from one loaded universe, then writes in one short transaction.
 */
export async function backfillFinals(opts: { now?: number; missingOnly: boolean; onlyDates?: string[] }): Promise<{ result: BackfillResult; writes: SnapshotWrite[] }> {
  const started = Date.now()
  const now = opts.now ?? Date.now()
  const today = todayUtc(now)
  const plan = finalPlan(today)
  if (opts.onlyDates) for (const p of PERIODS) plan[p] = plan[p].filter((x) => opts.onlyDates!.includes(x))
  if (opts.missingOnly) {
    const d = await db()
    const all = [...new Set(Object.values(plan).flat())]
    const have = await d
      .selectDistinct({ period: t.chartSnapshots.period, edition: t.chartSnapshots.edition })
      .from(t.chartSnapshots)
      .where(and(eq(t.chartSnapshots.status, "final"), eq(t.chartSnapshots.chart, "top"), eq(t.chartSnapshots.scope, "global"), inArray(t.chartSnapshots.edition, all)))
    const done = new Set(have.map((h) => `${h.period}:${h.edition}`))
    for (const p of PERIODS) plan[p] = plan[p].filter((x) => !done.has(`${p}:${x}`))
  }
  const dates = [...new Set(Object.values(plan).flat())].sort()
  if (!dates.length) return { result: { snapshots: 0, entries: 0, ms: Date.now() - started, dates: 0 }, writes: [] }

  // Scopes people used in the last 7 days close too, whatever their cohort today.
  const d = await db()
  const used = await d.selectDistinct({ scope: t.chartSnapshots.scope }).from(t.chartSnapshots).where(gte(t.chartSnapshots.edition, addDays(today, -7)))
  const u = await loadUniverse(addDays(dates[0], -59), dates[dates.length - 1], { now, anchor: dropAnchor(now) })
  const keysFor = (edition: string) => activeKeys(u, edition, used.map((x) => x.scope))
  const allKeys = [...new Map(dates.flatMap(keysFor).map((k) => [`${k.chart}:${k.period}:${k.scope}`, k])).values()]
  const priorDates = [...new Set(dates.flatMap((x) => datesNeeded(x, PERIODS)))].filter((x) => !dates.includes(x))
  const seed = await loadPrior(allKeys, priorDates)
  const writes = computeFinals(u, plan, keysFor, seed, new Date(now))
  await writeSnapshots(writes)
  const entries = writes.reduce((s, w) => s + w.entries.length, 0)
  afterCommit(() => dropCaches())
  return { result: { snapshots: writes.length, entries, ms: Date.now() - started, dates: dates.length }, writes }
}

const notifiable = new Set(["top", "trending", "emerging", "city"])
const boardWord: Record<string, string> = { top: "Top brands", trending: "Trending", emerging: "Emerging" }

/** ISO week of a 'YYYY-MM-DD' date, e.g. "2026-W45" (weeks start on Monday; week 1 holds the first Thursday). */
export function isoWeek(date: string) {
  const d = new Date(`${date}T00:00:00Z`)
  // The Thursday of this week decides the year; count weeks from that year's 1 January.
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7))
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1)
  const week = Math.ceil(((d.getTime() - yearStart) / DAY + 1) / 7)
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`
}

/**
 * `chart_movement` (§6.3): at edition close, a brand that entered the weekly top 10 of Top
 * brands, Trending, Emerging or its City board is told, with the sample line while the baseline
 * is on. Weekly editions close every day, so "entered" means it was outside the top 10 (or off the
 * board) in the weekly edition closed the day before; a brand that stays in the top 10 hears once.
 * Keyed chart:<board>:<scope>:<ISO week>, so a brand that slips out and back in the same week has
 * one notice (moved to its new rank) rather than two, and a re-run never notifies twice.
 *
 * `reconcile` (the development re-close only) also takes back this edition's notices that the
 * rule doesn't give, including the old per-day keys, so a re-close leaves exactly what the rule says.
 */
async function notifyMovement(writes: SnapshotWrite[], edition: string, opts: { reconcile?: boolean } = {}) {
  const boards = writes.filter((w) => {
    if (w.edition !== edition || w.key.period !== "weekly" || !notifiable.has(w.key.chart)) return false
    return w.key.chart === "city" ? !w.key.scope.includes("|") : w.key.scope === "global"
  })
  const dayBefore = addDays(edition, -1)
  const before = await loadPrior(
    boards.map((w) => w.key),
    [dayBefore],
  )
  let sent = 0
  const keep = new Set<string>()
  for (const w of boards) {
    const isCity = w.key.chart === "city"
    const prev = before.get(`${boardKeyString(w.key)}:${dayBefore}`)
    for (const e of w.entries) {
      const was = prev?.get(e.subjectId)?.rank
      if (e.rank > 10 || (was !== undefined && was <= 10)) continue
      // The sample brand only in demo and development: production never notifies a sample brand.
      const brand = refusedSampleBrand(e.brandId) ? undefined : brandById.get(e.brandId)
      if (!brand) continue
      const citySlug = w.key.scope.replace(/^city:/, "")
      const key = `chart:${w.key.chart}:${w.key.scope}:${isoWeek(edition)}`
      keep.add(`${e.brandId}|${key}`)
      await notify(
        { kind: "brand", id: e.brandId },
        {
          key,
          template: "chart.movement",
          vars: { brand: brand.name, rank: e.rank, board: isCity ? `the ${cityName(citySlug) ?? "city"} chart` : boardWord[w.key.chart], sample: 1 },
          href: isCity ? `/charts?chart=city&period=weekly&city=${citySlug}` : `/charts?chart=${kindToSlug(w.key.chart)}&period=weekly`,
        },
      )
      sent++
    }
  }
  if (opts.reconcile) {
    const d = await db()
    const mine = await d
      .select({ id: t.notifications.id, recipientId: t.notifications.recipientId, key: t.notifications.eventKey })
      .from(t.notifications)
      .where(and(eq(t.notifications.recipientKind, "brand"), eq(t.notifications.category, "chart_movement"), like(t.notifications.eventKey, "chart:%")))
    // Week keys can come from an earlier day of the same week, so only this edition's old per-day keys are taken back.
    const ids = mine.filter((n) => n.key.endsWith(`:${edition}`) && !keep.has(`${n.recipientId}|${n.key}`)).map((n) => n.id)
    if (ids.length) await d.delete(t.notifications).where(inArray(t.notifications.id, ids))
  }
  return sent
}

/**
 * Closes the day's editions at 00:00 UTC (the scheduler), for every period and every scope with a
 * cohort or used in the last 7 days. It also closes any day of the last 8 a stopped server missed.
 */
export async function closeEditions(now = Date.now(), opts: { reclose?: boolean; notify?: boolean } = {}): Promise<BackfillResult & { notified: number }> {
  await refreshFlags(now)
  // `reclose` (development only, POST /api/charts/close?reclose=1) recomputes yesterday's finals even
  // though they exist, so the close can be checked without waiting for midnight. It sends the
  // movement notices again only when asked (`notify`), since a notice upsert marks it unread.
  const { result, writes } = opts.reclose ? await backfillFinals({ now, missingOnly: false, onlyDates: [addDays(todayUtc(now), -1)] }) : await backfillFinals({ now, missingOnly: true })
  const notified = !opts.reclose || opts.notify ? await notifyMovement(writes, addDays(todayUtc(now), -1), { reconcile: opts.reclose }) : 0
  // Offers & picks: followers of a city's top 3 hear about it once the week's edition closes (after commit, detached).
  if (!opts.reclose || opts.notify) promoChartsClosed(writes)
  if (result.snapshots || opts.reclose) log.info(`[yard] charts: closed ${result.snapshots} editions over ${result.dates} ${result.dates === 1 ? "day" : "days"} in ${result.ms} ms; ${notified} movement ${notified === 1 ? "notice" : "notices"}`)
  return { ...result, notified }
}

/**
 * The first board read of a day makes sure yesterday (and any day a stopped server missed) is
 * closed, so movement always compares with a real final edition. Once per process per day.
 */
export function ensureClosed(now = Date.now()): Promise<unknown> {
  const s = chartsState() as ReturnType<typeof chartsState> & { closedFor?: { day: string; run: Promise<unknown> } }
  const day = todayUtc(now)
  if (s.closedFor?.day === day) return s.closedFor.run
  const run = closeEditions(now).catch((e) => log.error("[yard] charts: catch-up close failed", e))
  s.closedFor = { day, run }
  return run
}

/**
 * Drops cached boards (all, or those a brand appears on) after a status, flag or freeze change.
 * Admin decisions call it inside their transaction, so it waits for the commit.
 */
export function invalidate(brandId?: string): void {
  void brandId
  afterCommit(() => dropCaches())
}

/** Admin "Recompute now" (M): re-runs the detectors and drops every cached board. */
export async function recompute(now = Date.now()) {
  const flags = await refreshFlags(now)
  afterCommit(() => dropCaches())
  return flags
}

/** Milliseconds until the next 00:00 UTC (for the hand-off and the scheduler's log). */
export const msUntilClose = (now = Date.now()) => dayStart(todayUtc(now)) + DAY - now

/** Scheduler jobs, resolved afresh on every tick (§1.3 Schedulers). */
export const jobs = { closeEditions: () => closeEditions().then(() => undefined) }
