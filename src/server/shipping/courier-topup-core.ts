import { ymdIn } from "./courier-core"

/**
 * Courier wallet top-ups, the rules with no I/O (docs/SHIPPING.md › Courier wallet top-ups),
 * shared by booking, the scheduler, the Bachs webhook and the tests.
 *
 * Yard pays couriers from its prepaid Shipbubble wallet and keeps that wallet near empty: when a
 * brand books a pickup and the wallet can't cover it, Yard sends exactly that order's courier money
 * from its Bachs balance to the wallet's funding account (one Bachs payout), then books the pickup
 * by itself once the wallet shows the credit.
 */

/** Top-up states that may still move money (or may already have): never start another one for the shipment beside them. */
export const TOPUP_IN_FLIGHT = ["creating", "unknown", "pending", "processing"] as const
const inFlight = (s: string) => (TOPUP_IN_FLIGHT as readonly string[]).includes(s)

/** How long a sent payout's outcome is left alone before Yard asks Bachs (the request may still be on its way). */
export const RECONCILE_AFTER_MS = 60_000
/** Sends of one payout (same reference and Idempotency-Key) before a person has to look. */
export const MAX_SEND_ATTEMPTS = 3
/** How long Yard waits for Shipbubble to credit a completed payout to the wallet. */
export const WALLET_WAIT_MS = 2 * 3600_000
/** A payout Bachs still hasn't finished after this long: the pickup goes back to the brand and Admin is told. */
export const PAYOUT_SLOW_MS = 6 * 3600_000

export const FUNDING_MESSAGE = "Arranging courier payment — pickup books automatically in a few minutes."

/** The Lagos day a top-up counts against for the daily cap. */
export const topupDay = (nowMs: number) => ymdIn("Africa/Lagos", nowMs)

export type ExistingTopup = { status: string; amountMinor: number }

export type FundingPlan =
  | { kind: "book"; why: "off" | "wallet_unknown" | "wallet_covers" | "already_funded" | "nothing_to_fund" }
  | { kind: "wait" }
  | { kind: "topup"; amountMinor: number; attempt: number }
  | { kind: "refuse"; code: "review"; message: string }

/**
 * What "Book pickup" does with the courier wallet:
 *  - top-ups off or not set up, nothing collected, or the wallet couldn't be read → book as before
 *    (never send money on a guess; the courier refuses a booking the wallet can't pay);
 *  - the wallet covers this order's courier money plus the absorb margin → book now;
 *  - a top-up for this shipment is still in flight → wait for it (no second payout);
 *  - one Yard couldn't confirm → refuse until a person checks it;
 *  - the courier money already went to the wallet → book (the wallet just hasn't caught up, or it was spent);
 *  - otherwise → one top-up of exactly the courier money collected on the order.
 */
export function fundingPlan(input: { enabled: boolean; ready: boolean; walletMinor: number | null; collectedMinor: number; marginMinor: number; existing: ExistingTopup[] }): FundingPlan {
  if (!input.enabled || !input.ready) return { kind: "book", why: "off" }
  if (input.collectedMinor <= 0) return { kind: "book", why: "nothing_to_fund" }
  if (input.walletMinor === null) return { kind: "book", why: "wallet_unknown" }
  if (input.walletMinor >= input.collectedMinor + Math.max(0, input.marginMinor)) return { kind: "book", why: "wallet_covers" }
  if (input.existing.some((t) => t.status === "needs_review")) return { kind: "refuse", code: "review", message: "Yard is checking the last courier payment for this order before sending another. Yard's team has been told; try again later or add tracking by hand." }
  if (input.existing.some((t) => inFlight(t.status))) return { kind: "wait" }
  const sent = input.existing.filter((t) => t.status === "completed").reduce((s, t) => s + t.amountMinor, 0)
  if (sent >= input.collectedMinor) return { kind: "book", why: "already_funded" }
  return { kind: "topup", amountMinor: input.collectedMinor - sent, attempt: input.existing.length + 1 }
}

export type TopupRefusal = { code: "per_order_cap" | "daily_cap" | "balance_unknown" | "balance_low" | "amount"; message: string; admin: string }

/**
 * The safety checks before a payout is sent (null = send it):
 *  - never more than the courier money collected on the order, across every top-up for it;
 *  - at most YARD_COURIER_TOPUP_DAILY_MAX_MINOR a Lagos day across all top-ups;
 *  - Yard's Bachs NGN available balance must cover the amount plus the payout fee.
 */
export function topupRefusal(input: { amountMinor: number; collectedMinor: number; alreadySentMinor: number; dailyUsedMinor: number; dailyMaxMinor: number; availableMinor: number | null; feeMinor: number }): TopupRefusal | null {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) return { code: "amount", message: "There's no courier money to send for this order.", admin: "nothing to send" }
  if (input.alreadySentMinor + input.amountMinor > input.collectedMinor) return { code: "per_order_cap", message: "Yard has already paid the courier money for this order into its courier wallet.", admin: "over the courier money collected on the order" }
  if (input.dailyUsedMinor + input.amountMinor > input.dailyMaxMinor) return { code: "daily_cap", message: "Yard couldn't arrange the courier payment right now. Yard's team has been told; try again later or add tracking by hand.", admin: "today's top-up limit reached" }
  if (input.availableMinor === null) return { code: "balance_unknown", message: "Yard couldn't arrange the courier payment right now. Try again in a few minutes, or add tracking by hand.", admin: "Bachs balance couldn't be read" }
  if (input.availableMinor < input.amountMinor + input.feeMinor) return { code: "balance_low", message: "Yard couldn't arrange the courier payment right now. Yard's team has been told; try again later or add tracking by hand.", admin: "Bachs balance too low" }
  return null
}

/** A refused top-up: book anyway when the wallet still covers the courier money itself (no margin), else the pickup goes back to the brand. */
export const afterRefusal = (walletMinor: number | null, collectedMinor: number): "book" | "fail" => (walletMinor !== null && walletMinor >= collectedMinor ? "book" : "fail")

export type TopupRow = { status: string; sendAttempts: number; createdAt: Date; updatedAt: Date; sentAt: Date | null; completedAt: Date | null }

/**
 * What the scheduler does with a top-up on this tick:
 *  - `reconcile`: its payout request never got a clear answer (or wasn't sent): look it up by
 *    reference at Bachs, and send it again under the same key only when Bachs has none;
 *  - `review`: still no answer after MAX_SEND_ATTEMPTS sends: a person checks;
 *  - `check_payout`: Bachs has it, ask how it's going;
 *  - `slow`: Bachs still hasn't finished it after PAYOUT_SLOW_MS (keep checking, tell people once);
 *  - `check_wallet`: paid out, wait for the wallet to show it, then book;
 *  - `wallet_timeout`: paid out but not credited within WALLET_WAIT_MS;
 *  - `skip`: nothing to do yet.
 */
export function pollAction(t: TopupRow, nowMs: number): "reconcile" | "review" | "check_payout" | "slow" | "check_wallet" | "wallet_timeout" | "skip" {
  if (t.status === "creating" || t.status === "unknown") {
    if (nowMs - t.updatedAt.getTime() < RECONCILE_AFTER_MS) return "skip"
    return t.sendAttempts >= MAX_SEND_ATTEMPTS ? "review" : "reconcile"
  }
  if (t.status === "pending" || t.status === "processing") return nowMs - (t.sentAt ?? t.createdAt).getTime() > PAYOUT_SLOW_MS ? "slow" : "check_payout"
  if (t.status === "completed") return nowMs - (t.completedAt ?? t.updatedAt).getTime() > WALLET_WAIT_MS ? "wallet_timeout" : "check_wallet"
  return "skip"
}

/** Studio's words for a shipment that went back to the brand because funding failed. */
export const FUNDING_FAILED: Record<"payout_failed" | "wallet_timeout" | "review" | "slow" | "book_failed", string> = {
  payout_failed: "Yard couldn't complete the courier payment for this pickup. Yard's team has been told; try booking again later, or add tracking by hand.",
  wallet_timeout: "The courier payment hasn't reached the courier yet. Yard's team has been told; try booking again in a little while, or add tracking by hand.",
  review: "Yard is checking the courier payment for this pickup. Yard's team has been told; try booking again later, or add tracking by hand.",
  slow: "The courier payment is taking longer than usual. Yard's team has been told; try booking again later, or add tracking by hand.",
  book_failed: "The courier payment went through, but the pickup couldn't be booked automatically. Try booking again, or add tracking by hand.",
}
