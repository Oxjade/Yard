import { desc, lt, sql, type SQL } from "drizzle-orm"
import { payouts } from "../db/schema/ledger"

/**
 * Paging payouts newest first (listPayouts). A payout's requestedAt reaches clients to the
 * millisecond while the column keeps microseconds, so the cursor compares and sorts at millisecond
 * precision and breaks ties by id: with `beforeId`, a page edge inside one millisecond skips
 * nothing. Without it, `before` alone keeps the older strict less-than.
 */
const atMs = sql`date_trunc('milliseconds', ${payouts.requestedAt})`

export function payoutCursorWhere(before: Date, beforeId?: string): SQL {
  if (!beforeId) return lt(payouts.requestedAt, before)
  const at = before.toISOString()
  return sql`(${atMs} < ${at}::timestamptz or (${atMs} = ${at}::timestamptz and ${payouts.id} < ${beforeId}))`
}

export const payoutOrder = () => [desc(atMs), desc(payouts.id)]
