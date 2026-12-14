import { desc, sql, type SQL } from "drizzle-orm"
import { payouts } from "../db/schema/ledger"

/**
 * Paging payouts newest first (listPayouts). A payout's requestedAt reaches clients to the
 * millisecond while the column keeps microseconds, so the cursor compares and sorts at millisecond
 * precision and breaks ties by id: with `beforeId`, a page edge inside one millisecond skips
 * nothing. `before` alone can't tell payouts in its own millisecond apart, so every caller sends both.
 */
const atMs = sql`date_trunc('milliseconds', ${payouts.requestedAt})`

export function payoutCursorWhere(before: Date, beforeId?: string): SQL {
  const at = before.toISOString()
  if (!beforeId) return sql`${atMs} < ${at}::timestamptz`
  return sql`(${atMs} < ${at}::timestamptz or (${atMs} = ${at}::timestamptz and ${payouts.id} < ${beforeId}))`
}

export const payoutOrder = () => [desc(atMs), desc(payouts.id)]
