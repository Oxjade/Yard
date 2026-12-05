import "server-only"
import { afterCommit } from "../db"
import { log } from "../log"
import type { SnapshotWrite } from "../charts/editions"

/**
 * The event-driven Offers & picks kinds, called from the code that changes the thing: a drop being
 * scheduled (drops/service.ts), stock going down after a sale or a Studio edit (catalog/stock.ts),
 * the weekly charts closing (charts/index.ts). Each runs after the caller's transaction commits and
 * is detached from it: a brand's request or a checkout never waits on, or fails because of, a promo.
 * Loaded lazily so the callers don't pull the promos module in.
 */
const pending = new Set<Promise<unknown>>()

function detached(what: string, run: () => Promise<unknown>) {
  afterCommit(() => {
    const p = run()
      .catch((e: unknown) => log.error(`[yard] promos: ${what} failed`, e))
      .finally(() => pending.delete(p))
    pending.add(p)
  })
}

/** A drop went from draft to scheduled: tell followers who haven't set a reminder (drop_announced). */
export function promoDropScheduled(dropId: string) {
  detached(`drop_announced ${dropId}`, async () => (await import("./kinds")).queueDropAnnounced(dropId))
}

/** A sale or a stock edit lowered these variants: saved pieces now down to 1–3 (saved_low_stock). */
export function promoStockFell(variantIds: string[]) {
  if (!variantIds.length) return
  const ids = [...new Set(variantIds)]
  detached("saved_low_stock", async () => (await import("./kinds")).queueSavedLowStock(ids))
}

/** The nightly close wrote chart editions: on the one that closes a week, the top 3 of each city (charts). */
export function promoChartsClosed(writes: SnapshotWrite[]) {
  if (!writes.length) return
  detached("charts", async () => (await import("./kinds")).queueChartPromos(writes))
}

/** Resolves when every detached promo hook started so far has finished (tests). */
export async function promoHooksIdle() {
  while (pending.size) await Promise.allSettled([...pending])
}
