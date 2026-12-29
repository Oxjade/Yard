import "server-only"
import { and, asc, eq, gt, inArray, isNotNull, lte, or, sql } from "drizzle-orm"
import { db } from "../db"
import { checkouts, payments } from "../db/schema/payments"
import { log } from "../log"
import { yard } from "../state"
import { keepForMoney, verifyPayment } from "./checkout"
import { getProvider } from "./providers"
import { ASK_CLOSED_MS, ASK_REVIEW_MS, askDue, FIRST_ASK_MS, type Asking } from "./settle-core"

/**
 * A payment is confirmed even when nobody tells Yard (docs/BACHS.md › When a payment is confirmed):
 * no webhook, and a buyer who paid and closed the page. Every minute Yard asks the provider about the
 * payments that could have come in, and applies the answer exactly as the webhook would (the same
 * event store and applyCharge, so whoever is first wins and the others change nothing):
 *  - checkouts waiting for a payment whose page was opened (settle-core.ts says when);
 *  - checkouts that ended without one in the last 24 hours: a payment found there is a late capture
 *    (the orders stay cancelled, the money goes back, the buyer is told);
 *  - payments held for review: the provider may have settled them.
 */

/** At most this many questions a run, this many at once. */
const PER_RUN = 40
const AT_ONCE = 4

type Due = { paymentId: string; reference: string; asking: Asking; checkout: typeof checkouts.$inferSelect }

/** When each payment was last asked about, in this process only: a restart asks again, which costs nothing. */
const askedAt = () => ((yard.slots ??= {}).paymentsAsked ??= new Map<string, number>()) as Map<string, number>

export async function settlePending(opts: { now?: Date } = {}): Promise<{ asked: number; paid: number; skipped?: true }> {
  const provider = getProvider().kind
  if (provider === "stub") return { asked: 0, paid: 0 }
  const slots = (yard.slots ??= {})
  if (slots.paymentsSettling) return { asked: 0, paid: 0, skipped: true }
  slots.paymentsSettling = true
  try {
    const now = opts.now ?? new Date()
    const asked = askedAt()
    // Buyers waiting for their order first (after a restart everything that ended today is due at once);
    // of those, the longest unasked, so a busy minute never leaves the same payment out twice.
    const last = (c: Due) => asked.get(c.paymentId) ?? null
    const due = (await candidates(provider, now))
      .filter((c) => askDue(c.asking, last(c), now.getTime()))
      .sort((a, b) => Number(b.asking.kind === "open") - Number(a.asking.kind === "open") || (last(a) ?? 0) - (last(b) ?? 0))
      .slice(0, PER_RUN)
    let paid = 0
    const queue = [...due]
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (let c = queue.shift(); c; c = queue.shift()) {
          asked.set(c.paymentId, now.getTime())
          if (await ask(c)) paid++
        }
      }),
    )
    for (const [id, at] of asked) if (now.getTime() - at > ASK_REVIEW_MS) asked.delete(id)
    if (paid) log.info(`[yard] payments: ${paid} confirmed by asking the provider (${due.length} asked)`)
    return { asked: due.length, paid }
  } finally {
    slots.paymentsSettling = false
  }
}

/** Asks about one payment; true when it turned out paid. The provider not answering is for the next run. */
async function ask(c: Due): Promise<boolean> {
  try {
    const r = await verifyPayment(c.reference)
    if (c.asking.kind === "open" && r.processing) await keepForMoney(c.checkout)
    return r.status === "success"
  } catch {
    return false // verifyPayment logged why
  }
}

async function candidates(provider: string, now: Date): Promise<Due[]> {
  const d = await db()
  const ago = (ms: number) => new Date(now.getTime() - ms)
  const rows = await d
    .select({ co: checkouts, pay: { id: payments.id, reference: payments.reference, status: payments.status, updatedAt: payments.updatedAt } })
    .from(checkouts)
    .innerJoin(payments, eq(payments.checkoutId, checkouts.id))
    .where(
      and(
        eq(payments.provider, provider),
        isNotNull(payments.accessCode),
        or(
          // Past its hold a checkout belongs to expireCheckouts, which asks before it ends one.
          and(eq(checkouts.status, "pending_payment"), gt(checkouts.expiresAt, now), eq(payments.status, "initialized"), lte(payments.updatedAt, ago(FIRST_ASK_MS))),
          and(inArray(checkouts.status, ["expired", "failed"]), gt(checkouts.expiresAt, ago(ASK_CLOSED_MS)), inArray(payments.status, ["initialized", "abandoned", "failed"])),
          and(eq(checkouts.status, "review"), eq(payments.status, "review"), gt(payments.updatedAt, ago(ASK_REVIEW_MS))),
        ),
      ),
    )
    .orderBy(sql`${checkouts.status} <> 'pending_payment'`, asc(payments.updatedAt))
    .limit(1000)
  return rows.map(({ co, pay }) => {
    const asking: Asking = co.status === "pending_payment" ? { kind: "open", since: pay.updatedAt.getTime() } : co.status === "review" ? { kind: "review", since: pay.updatedAt.getTime() } : { kind: "closed", since: co.updatedAt.getTime() }
    return { paymentId: pay.id, reference: pay.reference, asking, checkout: co }
  })
}
