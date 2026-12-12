import { inLaunchOffer } from "@/lib/commission"
import "server-only"
import { and, count, eq, gt, inArray, isNull, lte } from "drizzle-orm"
import { withTx, type Executor, type Tx } from "../db"
import { brands } from "../db/schema"
import { ledgerBrandSettings, ledgerOrderMoney, ledgerTransactions } from "../db/schema/ledger"
import { log } from "../log"
import { ledgerConfig, type BrandTier } from "./config"
import { assertCurrency, bpsOf, brandAccount, isMinor, LedgerError, move, platformAccount, post, type Leg } from "./core"
import { handlingRefundPart } from "./courier-handling"

/**
 * The LEDGER contract postings: payment captured, refund, order completed, and the reserve
 * release job. All take the caller's transaction and are idempotent per business id.
 */

/** The brand's tier: an admin override, else trusted (verified + N completed orders), standard (verified) or new. */
export async function brandTier(tx: Executor, brandId: string): Promise<BrandTier> {
  const [s] = await tx.select({ tier: ledgerBrandSettings.tierOverride }).from(ledgerBrandSettings).where(eq(ledgerBrandSettings.brandId, brandId))
  if (s?.tier) return s.tier as BrandTier
  const [b] = await tx.select({ verified: brands.verified }).from(brands).where(eq(brands.id, brandId))
  if (!b?.verified) return "new"
  const [c] = await tx
    .select({ n: count() })
    .from(ledgerOrderMoney)
    .where(and(eq(ledgerOrderMoney.brandId, brandId), eq(ledgerOrderMoney.status, "completed")))
  return (c?.n ?? 0) >= ledgerConfig.trustedAfterCompletedOrders ? "trusted" : "standard"
}

export async function commissionBpsFor(tx: Executor, brandId: string): Promise<number> {
  const [s] = await tx.select({ bps: ledgerBrandSettings.commissionBpsOverride }).from(ledgerBrandSettings).where(eq(ledgerBrandSettings.brandId, brandId))
  if (s?.bps !== null && s?.bps !== undefined) return s.bps
  return inLaunchOffer() ? 0 : ledgerConfig.commissionBps
}

/**
 * A captured payment for one brand order. Commission (site config, 5%, or the brand's override)
 * goes to platform_commission; the brand's net is split between brand_pending and brand_reserve
 * by tier. Provider clearing is debited with the gross. Idempotent per (paymentId, orderId).
 * The shopper charges on the order (src/lib/charges.ts) are Yard's, never the brand's: VAT goes to
 * vat_payable (owed to the tax authority) and the buyer service fee to platform_service_fees.
 */
export async function postPaymentCaptured(
  tx: Tx,
  input: { paymentId: string; orderId: string; brandId: string; currency: string; grossMinor: number; courierShippingMinor?: number; courierHandlingMinor?: number; vatMinor?: number; serviceFeeMinor?: number },
): Promise<void> {
  assertCurrency(input.currency)
  if (!isMinor(input.grossMinor) || input.grossMinor <= 0) throw new LedgerError("grossMinor must be a positive integer")
  const courier = input.courierShippingMinor ?? 0
  if (!isMinor(courier) || courier < 0 || courier > input.grossMinor) throw new LedgerError("courierShippingMinor must be an integer between 0 and the gross")
  const handling = input.courierHandlingMinor ?? 0
  if (!isMinor(handling) || handling < 0 || handling > courier) throw new LedgerError("courierHandlingMinor must be an integer between 0 and courierShippingMinor")
  const vat = input.vatMinor ?? 0
  const fee = input.serviceFeeMinor ?? 0
  if (!isMinor(vat) || vat < 0 || !isMinor(fee) || fee < 0 || courier + vat + fee > input.grossMinor) throw new LedgerError("vatMinor and serviceFeeMinor must be non-negative integers that fit in the gross")
  const [already] = await tx.select().from(ledgerOrderMoney).where(eq(ledgerOrderMoney.orderId, input.orderId))
  if (already) {
    if (already.paymentId !== input.paymentId) {
      // A second capture for the same order: never credit the brand twice. Reconciliation reports
      // the extra charge as missing_in_ledger so finance can refund it.
      log.error(`[yard] ledger: order ${input.orderId} already captured by ${already.paymentId}; ignoring capture ${input.paymentId}`)
    }
    return
  }
  const [brand] = await tx.select({ id: brands.id }).from(brands).where(eq(brands.id, input.brandId))
  if (!brand) throw new LedgerError(`unknown brand ${input.brandId}`)

  const commissionBps = await commissionBpsFor(tx, input.brandId)
  const tier = await brandTier(tx, input.brandId)
  const reserveBps = ledgerConfig.reserves[tier].bps
  // A live courier rate (docs/SHIPPING.md), VAT and the service fee are Yard's: they never reach
  // the brand, and commission is taken on the brand's part only (its items and own shipping).
  const brandGross = input.grossMinor - courier - vat - fee
  const commission = Math.min(brandGross, bpsOf(brandGross, commissionBps))
  const net = brandGross - commission
  const reserve = Math.min(net, bpsOf(net, reserveBps))
  const pending = net - reserve
  const c = input.currency

  const legs: Leg[] = [
    { account: platformAccount("provider_clearing", c), direction: "debit", amount: input.grossMinor },
    { account: platformAccount("platform_commission", c), direction: "credit", amount: commission },
    { account: brandAccount(input.brandId, "brand_pending", c), direction: "credit", amount: pending },
    { account: brandAccount(input.brandId, "brand_reserve", c), direction: "credit", amount: reserve },
    // The courier's price is courier money (the courier wallet pays it out); Yard's handling charge on top is Yard revenue.
    { account: platformAccount("shipping_collected", c), direction: "credit", amount: courier - handling },
    { account: platformAccount("platform_courier_handling", c), direction: "credit", amount: handling },
    { account: platformAccount("vat_payable", c), direction: "credit", amount: vat },
    { account: platformAccount("platform_service_fees", c), direction: "credit", amount: fee },
  ]
  const res = await post(tx, {
    kind: "payment_captured",
    idempotencyKey: `capture:${input.paymentId}:${input.orderId}`,
    currency: c,
    brandId: input.brandId,
    orderId: input.orderId,
    paymentId: input.paymentId,
    memo: "Payment captured",
    legs,
  })
  if (res.duplicate) return
  await tx.insert(ledgerOrderMoney).values({
    orderId: input.orderId,
    brandId: input.brandId,
    currency: c,
    paymentId: input.paymentId,
    grossMinor: input.grossMinor,
    commissionMinor: commission,
    commissionBps,
    tier,
    reserveBps,
    pendingMinor: pending,
    reserveMinor: reserve,
    courierShippingMinor: courier,
    courierHandlingMinor: handling,
    vatMinor: vat,
    serviceFeeMinor: fee,
  })
}

/**
 * A refund on a captured order. Commission comes back pro rata (all of what's left on a full
 * refund); the brand's share is taken from the order's pending amount, then its reserve, then the
 * brand's available balance (which may go negative and nets against future sales). Never over-
 * refunds: a refund past the captured gross throws. Idempotent per refundId.
 * `vatMinor`: the VAT part of a partial refund (ORDERS works it out: the VAT on the refunded
 * items), taken from vat_payable. A full refund returns all of the VAT and the service fee.
 */
export async function postRefund(tx: Tx, input: { refundId: string; orderId: string; brandId: string; currency: string; amountMinor: number; vatMinor?: number }): Promise<void> {
  assertCurrency(input.currency)
  if (!isMinor(input.amountMinor) || input.amountMinor <= 0) throw new LedgerError("amountMinor must be a positive integer")
  const [om] = await tx.select().from(ledgerOrderMoney).where(eq(ledgerOrderMoney.orderId, input.orderId)).for("update")
  if (!om) throw new LedgerError(`order ${input.orderId} has no captured payment in the ledger`)
  if (om.brandId !== input.brandId) throw new LedgerError("refund brand doesn't match the order")
  if (om.currency !== input.currency) throw new LedgerError("refund currency doesn't match the order")

  // Idempotency first, so a replay after a full refund is a no-op rather than an over-refund error.
  const key = `refund:${input.refundId}`
  const [dup] = await tx.select({ id: ledgerTransactions.id }).from(ledgerTransactions).where(eq(ledgerTransactions.idempotencyKey, key))
  if (dup) return

  const remaining = om.grossMinor - om.refundedMinor
  if (input.amountMinor > remaining) throw new LedgerError(`refund ${input.amountMinor} exceeds the refundable ${remaining}`)
  const full = input.amountMinor === remaining
  // Courier shipping (Yard's) comes back last: a refund takes the brand's part first, and only what
  // is left over comes out of shipping_collected (a full refund returns the shipping too). The VAT
  // part of a partial refund comes from vat_payable; the service fee only goes back on a full refund.
  const split = splitRefund(om, input.amountMinor, input.vatMinor ?? 0)
  const brandAmount = split.brandMinor
  const shippingBack = split.shippingMinor
  const vatBack = split.vatMinor
  const feeBack = split.serviceFeeMinor
  // Shipping comes back as courier money first, then Yard's handling charge (all of both on a full refund).
  const handlingBack = handlingRefundPart(om, shippingBack)
  const commissionLeft = om.commissionMinor - om.commissionRefundedMinor
  const brandGross = om.grossMinor - om.courierShippingMinor - om.vatMinor - om.serviceFeeMinor
  const commissionBack = split.brandFull ? commissionLeft : brandGross > 0 ? Math.min(commissionLeft, Math.round((brandAmount * om.commissionMinor) / brandGross)) : 0
  const brandShare = brandAmount - commissionBack
  const fromPending = Math.min(om.pendingMinor, brandShare)
  const fromReserve = Math.min(om.reserveReleasedAt ? 0 : om.reserveMinor, brandShare - fromPending)
  const fromAvailable = brandShare - fromPending - fromReserve
  const c = input.currency

  await post(tx, {
    kind: "refund",
    idempotencyKey: key,
    currency: c,
    brandId: om.brandId,
    orderId: om.orderId,
    paymentId: om.paymentId,
    refundId: input.refundId,
    memo: full ? "Full refund" : "Partial refund",
    legs: [
      { account: platformAccount("platform_commission", c), direction: "debit", amount: commissionBack },
      { account: brandAccount(om.brandId, "brand_pending", c), direction: "debit", amount: fromPending },
      { account: brandAccount(om.brandId, "brand_reserve", c), direction: "debit", amount: fromReserve },
      { account: brandAccount(om.brandId, "brand_available", c), direction: "debit", amount: fromAvailable },
      { account: platformAccount("shipping_collected", c), direction: "debit", amount: shippingBack - handlingBack },
      { account: platformAccount("platform_courier_handling", c), direction: "debit", amount: handlingBack },
      { account: platformAccount("vat_payable", c), direction: "debit", amount: vatBack },
      { account: platformAccount("platform_service_fees", c), direction: "debit", amount: feeBack },
      { account: platformAccount("provider_clearing", c), direction: "credit", amount: input.amountMinor },
    ],
  })
  await tx
    .update(ledgerOrderMoney)
    .set({
      refundedMinor: om.refundedMinor + input.amountMinor,
      courierShippingRefundedMinor: om.courierShippingRefundedMinor + shippingBack,
      vatRefundedMinor: om.vatRefundedMinor + vatBack,
      serviceFeeRefundedMinor: om.serviceFeeRefundedMinor + feeBack,
      commissionRefundedMinor: om.commissionRefundedMinor + commissionBack,
      pendingMinor: om.pendingMinor - fromPending,
      reserveMinor: om.reserveMinor - fromReserve,
      status: full ? "refunded" : om.status,
    })
    .where(eq(ledgerOrderMoney.orderId, om.orderId))
}

type RefundableOrderMoney = {
  grossMinor: number
  refundedMinor: number
  courierShippingMinor: number
  courierShippingRefundedMinor: number
  vatMinor?: number
  vatRefundedMinor?: number
  serviceFeeMinor?: number
  serviceFeeRefundedMinor?: number
}

/**
 * How a refund splits between the brand's part of the order and Yard's money on it: courier
 * shipping, VAT and the service fee. Everything that's left (a full refund) returns all of it.
 * Otherwise: the given VAT part (`vatMinor`, the VAT on the refunded items) first, then the brand's
 * part, then courier shipping, then any VAT left, then the service fee (only reached by a partial
 * refund bigger than the brand's part and the shipping together).
 */
export function splitRefund(om: RefundableOrderMoney, amountMinor: number, vatMinor = 0) {
  const vat = om.vatMinor ?? 0
  const fee = om.serviceFeeMinor ?? 0
  const vatLeft = vat - (om.vatRefundedMinor ?? 0)
  const feeLeft = fee - (om.serviceFeeRefundedMinor ?? 0)
  const shippingLeft = om.courierShippingMinor - om.courierShippingRefundedMinor
  const brandGross = om.grossMinor - om.courierShippingMinor - vat - fee
  const brandRefunded = om.refundedMinor - om.courierShippingRefundedMinor - (om.vatRefundedMinor ?? 0) - (om.serviceFeeRefundedMinor ?? 0)
  const brandLeft = Math.max(0, brandGross - brandRefunded)
  const allLeft = brandLeft + shippingLeft + vatLeft + feeLeft
  if (amountMinor > allLeft) throw new LedgerError("refund exceeds what's left of the order")
  if (amountMinor === allLeft) return { brandMinor: brandLeft, shippingMinor: shippingLeft, vatMinor: vatLeft, serviceFeeMinor: feeLeft, brandFull: true }
  let rest = amountMinor
  const take = (most: number) => {
    const n = Math.max(0, Math.min(rest, most))
    rest -= n
    return n
  }
  const vatFirst = take(Math.min(vatMinor, vatLeft))
  const brandMinor = take(brandLeft)
  const shippingMinor = take(shippingLeft)
  const vatMore = take(vatLeft - vatFirst)
  const serviceFeeMinor = take(feeLeft)
  return { brandMinor, shippingMinor, vatMinor: vatFirst + vatMore, serviceFeeMinor, brandFull: brandMinor === brandLeft }
}

/**
 * Yard's courier wallet paid for a booked pickup (docs/SHIPPING.md): Dr shipping_spent, Cr
 * courier_wallet, in the provider's currency. Nothing touches the brand's accounts or the payment
 * provider's clearing account. Idempotent per booking: the shipment's first booking by its id, a
 * booking again after the courier cancelled (`rebookAttempt`: the shipment's attempt number, which
 * each claim raises) by its id and that attempt, so every pickup Yard paid for is in the ledger.
 */
export async function postCourierBooked(tx: Tx, input: { shipmentId: string; orderId: string; brandId: string; currency: string; costMinor: number; rebookAttempt?: number; actor?: { kind: "brand" | "admin" | "system"; id?: string | null } }): Promise<void> {
  assertCurrency(input.currency)
  if (!isMinor(input.costMinor) || input.costMinor < 0) throw new LedgerError("costMinor must be a non-negative integer")
  if (input.rebookAttempt !== undefined && (!Number.isSafeInteger(input.rebookAttempt) || input.rebookAttempt < 1)) throw new LedgerError("rebookAttempt must be a positive integer")
  if (input.costMinor === 0) return
  const rebook = input.rebookAttempt !== undefined
  await post(tx, {
    kind: "courier_booked",
    idempotencyKey: rebook ? `courier:${input.shipmentId}:${input.rebookAttempt}` : `courier:${input.shipmentId}`,
    currency: input.currency,
    brandId: input.brandId,
    orderId: input.orderId,
    memo: rebook ? `Courier pickup booked again (attempt ${input.rebookAttempt})` : "Courier pickup booked",
    actor: input.actor,
    legs: [
      { account: platformAccount("shipping_spent", input.currency), direction: "debit", amount: input.costMinor },
      { account: platformAccount("courier_wallet", input.currency), direction: "credit", amount: input.costMinor },
    ],
  })
}

/**
 * A per-order courier wallet top-up that Bachs paid out (courier-topup.ts): the courier money
 * moves from Yard's Bachs balance (provider_clearing) to the courier wallet, and the Bachs payout
 * fee is Yard's expense (courier_transfer_fees, paid for by the courier handling charge).
 * Dr courier_wallet amount, Dr courier_transfer_fees fee, Cr provider_clearing amount + fee.
 * Idempotent per top-up.
 */
export async function postCourierTopup(tx: Tx, input: { topupId: string; shipmentId: string; orderId: string; brandId: string; currency: string; amountMinor: number; feeMinor: number; payoutId?: string | null }): Promise<{ duplicate: boolean }> {
  assertCurrency(input.currency)
  if (!isMinor(input.amountMinor) || input.amountMinor <= 0) throw new LedgerError("amountMinor must be a positive integer")
  if (!isMinor(input.feeMinor) || input.feeMinor < 0) throw new LedgerError("feeMinor must be a non-negative integer")
  const c = input.currency
  const r = await post(tx, {
    kind: "courier_topup",
    idempotencyKey: `courier_topup:${input.topupId}`,
    currency: c,
    brandId: input.brandId,
    orderId: input.orderId,
    memo: `Courier wallet top-up for shipment ${input.shipmentId}${input.payoutId ? ` (Bachs ${input.payoutId})` : ""}`.slice(0, 200),
    legs: [
      { account: platformAccount("courier_wallet", c), direction: "debit", amount: input.amountMinor },
      { account: platformAccount("courier_transfer_fees", c), direction: "debit", amount: input.feeMinor },
      { account: platformAccount("provider_clearing", c), direction: "credit", amount: input.amountMinor + input.feeMinor },
    ],
  })
  return { duplicate: r.duplicate }
}

/**
 * The courier money (the courier's price, without Yard's handling charge, less any of it refunded)
 * still held for an order whose brand delivered the parcel itself: 0 when Yard paid a courier for
 * it (a courier_booked posting), so the money is never both spent and passed on.
 */
async function courierMoneyLeft(tx: Tx, om: typeof ledgerOrderMoney.$inferSelect): Promise<number> {
  const handling = Math.max(0, Math.min(om.courierHandlingMinor, om.courierShippingMinor))
  const courierPart = om.courierShippingMinor - handling
  const left = courierPart - Math.min(om.courierShippingRefundedMinor, courierPart)
  if (left <= 0) return 0
  const [booked] = await tx
    .select({ id: ledgerTransactions.id })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.orderId, om.orderId), eq(ledgerTransactions.kind, "courier_booked")))
    .limit(1)
  return booked ? 0 : left
}

/**
 * The order's return window has closed: its pending share becomes available, and its reserve (if
 * any) is scheduled for release after the tier's reserve period. No-op when the order was never
 * captured, is already completed, or was fully refunded.
 * `courierShippedByHand`: the shopper paid a courier price but the brand delivered the parcel itself
 * (it recorded the shipment, and no Yard courier pickup was booked or is under way): the courier
 * money Yard holds for it (shipping_collected, less Yard's handling charge and anything refunded)
 * goes to the brand's available balance as well, with no commission, in a second posting
 * (`complete:{orderId}:courier_by_hand`). The order's courier shipping drops by that amount, so a
 * later refund takes it back from the brand, not from shipping_collected.
 */
export async function postOrderCompleted(tx: Tx, input: { orderId: string; brandId: string; courierShippedByHand?: boolean }): Promise<void> {
  const [om] = await tx.select().from(ledgerOrderMoney).where(eq(ledgerOrderMoney.orderId, input.orderId)).for("update")
  if (!om) {
    log.warn(`[yard] ledger: postOrderCompleted for ${input.orderId}, which has no captured payment; nothing to move`)
    return
  }
  if (om.brandId !== input.brandId) throw new LedgerError("completion brand doesn't match the order")
  if (om.status !== "captured") return
  const now = new Date()
  await post(tx, {
    kind: "order_completed",
    idempotencyKey: `complete:${om.orderId}`,
    currency: om.currency,
    brandId: om.brandId,
    orderId: om.orderId,
    paymentId: om.paymentId,
    memo: "Return window closed",
    legs: move(brandAccount(om.brandId, "brand_pending", om.currency), brandAccount(om.brandId, "brand_available", om.currency), om.pendingMinor),
  })
  const byHand = input.courierShippedByHand ? await courierMoneyLeft(tx, om) : 0
  if (byHand > 0) {
    await post(tx, {
      kind: "order_completed",
      idempotencyKey: `complete:${om.orderId}:courier_by_hand`,
      currency: om.currency,
      brandId: om.brandId,
      orderId: om.orderId,
      paymentId: om.paymentId,
      memo: "Courier money for a parcel the brand delivered itself",
      legs: move(platformAccount("shipping_collected", om.currency), brandAccount(om.brandId, "brand_available", om.currency), byHand),
    })
  }
  const days = ledgerConfig.reserves[om.tier as BrandTier]?.days ?? 0
  await tx
    .update(ledgerOrderMoney)
    .set({
      status: "completed",
      completedAt: now,
      pendingMinor: 0,
      courierShippingMinor: om.courierShippingMinor - byHand,
      reserveReleaseAt: om.reserveMinor > 0 ? new Date(now.getTime() + days * 86_400_000) : null,
      reserveReleasedAt: om.reserveMinor > 0 ? null : now,
    })
    .where(eq(ledgerOrderMoney.orderId, om.orderId))
}

/** Job: releases reserves whose hold period has passed (reserve → available), 200 orders per run, one transaction each. */
export async function releaseDueReserves(now = new Date(), only?: string[]): Promise<{ released: number }> {
  if (only && !only.length) return { released: 0 }
  const due = await withTx(async (tx) =>
    tx
      .select({ orderId: ledgerOrderMoney.orderId })
      .from(ledgerOrderMoney)
      .where(and(gt(ledgerOrderMoney.reserveMinor, 0), isNull(ledgerOrderMoney.reserveReleasedAt), lte(ledgerOrderMoney.reserveReleaseAt, now), only ? inArray(ledgerOrderMoney.orderId, only) : undefined))
      .limit(200),
  )
  let released = 0
  for (const { orderId } of due) {
    await withTx(async (tx) => {
      const [om] = await tx.select().from(ledgerOrderMoney).where(eq(ledgerOrderMoney.orderId, orderId)).for("update")
      if (!om || om.reserveReleasedAt || om.reserveMinor <= 0) return
      await post(tx, {
        kind: "reserve_released",
        idempotencyKey: `reserve:${om.orderId}`,
        currency: om.currency,
        brandId: om.brandId,
        orderId: om.orderId,
        memo: "Reserve released",
        legs: move(brandAccount(om.brandId, "brand_reserve", om.currency), brandAccount(om.brandId, "brand_available", om.currency), om.reserveMinor),
      })
      await tx.update(ledgerOrderMoney).set({ reserveMinor: 0, reserveReleasedAt: now }).where(eq(ledgerOrderMoney.orderId, om.orderId))
      released++
    })
  }
  return { released }
}
