/* Day helpers for the Control Center overview (overview-stats.ts), kept free of the database so
 * they can be tested on their own. Every day is a UTC calendar day written YYYY-MM-DD. */

const DAY_MS = 86_400_000

/** `count` consecutive UTC days starting at `since` (a UTC midnight), oldest first. */
export function dayKeys(since: Date, count: number): string[] {
  return Array.from({ length: count }, (_, i) => new Date(since.getTime() + i * DAY_MS).toISOString().slice(0, 10))
}

export type DaySales = { day: string; currency: string; minor: number }

/**
 * Paid sales per day and currency from the grouped query's rows (`minor` may come back as a
 * string or bigint): only the given `days`, one entry per day and currency (summed if a pair
 * repeats), oldest day first, then by currency. A day without paid sales has no entry.
 */
export function salesByDay(rows: readonly { day: string; currency: string; minor: number | string | bigint }[], days: readonly string[]): DaySales[] {
  const window = new Set(days)
  const sums = new Map<string, DaySales>()
  for (const r of rows) {
    if (!window.has(r.day)) continue
    const key = `${r.day} ${r.currency}`
    const cur = sums.get(key)
    if (cur) cur.minor += Number(r.minor)
    else sums.set(key, { day: r.day, currency: r.currency, minor: Number(r.minor) })
  }
  return [...sums.values()].sort((a, b) => (a.day === b.day ? (a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0) : a.day < b.day ? -1 : 1))
}
