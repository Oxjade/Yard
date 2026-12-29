import type { CurrencyCode } from "@/config/markets"
import { convert } from "@/lib/money"

/**
 * What a shopper pays on top of the pieces and their delivery (docs/APP.md › Checkout money):
 *
 *  - Service fee: Yard's buyer fee, YARD_BUYER_FEE_BPS of the items subtotal (after discounts),
 *    clamped to [YARD_BUYER_FEE_MIN_MINOR, YARD_BUYER_FEE_MAX_MINOR]. The min/max are NGN minor
 *    units, converted to the checkout currency when it isn't NGN. One fee per checkout.
 *  - VAT: OFF unless YARD_VAT_BPS is set (7.5% = 750). When it's on: only orders delivered in
 *    Nigeria (NG) and charged in NGN. The VAT base is the items subtotal plus the service fee.
 *    Delivery (the brand's rates or a courier's price, store pickup = 0) is a pass-through charge and
 *    is NOT in the VAT base. Orders placed while it was on keep, show and refund the VAT they paid.
 *
 * Neither is a brand's earning: the ledger books VAT as vat_payable (a liability Yard remits) and
 * the fee as platform_service_fees (Yard's revenue). Commission stays on the items only.
 *
 * Pure and shared: the server computes the charged amount with it, the bag and checkout compute the
 * same numbers for display (and the expected total the server checks). All amounts are integer
 * minor units; each charge line is rounded half up once; no floats reach a final amount.
 */

export type ChargesConfig = {
  /** VAT rate in basis points (750 = 7.5%). 0 turns VAT off. */
  vatRateBps: number
  /** Buyer service fee in basis points of the items subtotal (200 = 2%). 0 turns the fee off. */
  buyerFeeBps: number
  /** Smallest fee, NGN minor units (10000 = ₦100). */
  buyerFeeMinMinor: number
  /** Largest fee, NGN minor units (250000 = ₦2,500). */
  buyerFeeMaxMinor: number
}

export const DEFAULT_CHARGES: ChargesConfig = { vatRateBps: 0, buyerFeeBps: 200, buyerFeeMinMinor: 10_000, buyerFeeMaxMinor: 250_000 }

/** VAT is charged only on orders delivered here, in this currency. */
export const VAT_COUNTRY = "NG"
export const VAT_CURRENCY = "NGN"
/** The currency the fee's min/max are configured in. */
export const FEE_BASE_CURRENCY = "NGN"

const ENV_KEYS = {
  vatRateBps: "YARD_VAT_BPS",
  buyerFeeBps: "YARD_BUYER_FEE_BPS",
  buyerFeeMinMinor: "YARD_BUYER_FEE_MIN_MINOR",
  buyerFeeMaxMinor: "YARD_BUYER_FEE_MAX_MINOR",
} as const satisfies Record<keyof ChargesConfig, string>

/** The old name of YARD_VAT_BPS. Not read any more: live servers still carry 750 in it, and VAT is off. */
export const RETIRED_VAT_KEY = "YARD_VAT_RATE_BPS"

/** The boot line for a server that still sets the retired name to a rate (env.ts logs it once); null otherwise. */
export function retiredVatLine(env: Record<string, string | undefined>): string | null {
  const raw = env[RETIRED_VAT_KEY]?.trim()
  if (!raw || /^0+$/.test(raw)) return null
  return `[yard] ${RETIRED_VAT_KEY} isn't read any more: no VAT is charged. Delete the line, or set ${ENV_KEYS.vatRateBps} to charge VAT.`
}

/**
 * Reads the four YARD_* settings (unset or blank = the default). Each must be a whole number: the
 * rates 0–10000 bps (VAT at most 5000), the min/max 0 or more with min ≤ max. A bad value is listed
 * in `problems` (fatal in production, see env.ts) and the default is used.
 */
export function chargesConfigFrom(env: Record<string, string | undefined>): { config: ChargesConfig; problems: string[] } {
  const problems: string[] = []
  const config = { ...DEFAULT_CHARGES }
  const limits: Record<keyof ChargesConfig, number> = { vatRateBps: 5000, buyerFeeBps: 10_000, buyerFeeMinMinor: Number.MAX_SAFE_INTEGER, buyerFeeMaxMinor: Number.MAX_SAFE_INTEGER }
  for (const key of Object.keys(ENV_KEYS) as (keyof ChargesConfig)[]) {
    const name = ENV_KEYS[key]
    const raw = env[name]?.trim()
    if (!raw) continue
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) > limits[key]) {
      problems.push(`${name} must be a whole number from 0 to ${limits[key] === Number.MAX_SAFE_INTEGER ? "a safe integer" : limits[key]} (got ${JSON.stringify(raw.slice(0, 20))})`)
      continue
    }
    config[key] = Number(raw)
  }
  if (config.buyerFeeMinMinor > config.buyerFeeMaxMinor) {
    problems.push(`YARD_BUYER_FEE_MIN_MINOR (${config.buyerFeeMinMinor}) can't be more than YARD_BUYER_FEE_MAX_MINOR (${config.buyerFeeMaxMinor})`)
    config.buyerFeeMinMinor = DEFAULT_CHARGES.buyerFeeMinMinor
    config.buyerFeeMaxMinor = DEFAULT_CHARGES.buyerFeeMaxMinor
  }
  return { config, problems }
}

/** `amount` × `bps` / 10000, rounded half up, exact (BigInt) for any safe integer amount. */
export function bpsHalfUp(amountMinor: number, bps: number): number {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) throw new RangeError("amount must be a non-negative integer")
  if (!Number.isSafeInteger(bps) || bps < 0) throw new RangeError("bps must be a non-negative integer")
  return Number((BigInt(amountMinor) * BigInt(bps) + BigInt(5000)) / BigInt(10_000))
}

/** Converts the fee's NGN min/max into `currency` (the existing static-FX helper). */
const feeBound = (amountMinor: number, currency: string) => (currency === FEE_BASE_CURRENCY ? amountMinor : convert(amountMinor, FEE_BASE_CURRENCY, currency as CurrencyCode))

/** The buyer service fee for one checkout: bps of the items subtotal, clamped to the min/max (in `currency`). */
export function serviceFeeFor(itemsMinor: number, currency: string, cfg: ChargesConfig): number {
  if (cfg.buyerFeeBps <= 0 || itemsMinor <= 0) return 0
  const raw = bpsHalfUp(itemsMinor, cfg.buyerFeeBps)
  const min = feeBound(cfg.buyerFeeMinMinor, currency)
  const max = feeBound(cfg.buyerFeeMaxMinor, currency)
  return Math.min(max, Math.max(min, raw))
}

/** Whether VAT applies: on, delivered in Nigeria, charged in NGN. */
export function vatApplies(country: string | null | undefined, currency: string, cfg: ChargesConfig): boolean {
  return cfg.vatRateBps > 0 && country === VAT_COUNTRY && currency === VAT_CURRENCY
}

export type Charges = {
  itemsMinor: number
  deliveryMinor: number
  serviceFeeMinor: number
  /** The rate actually applied (0 when VAT doesn't apply). */
  vatRateBps: number
  vatMinor: number
  /** items + delivery + service fee + VAT: what the shopper pays. */
  totalMinor: number
}

/**
 * The checkout's charges. `country` is the delivery country (null when not known yet: no VAT).
 * VAT base = items + service fee; delivery is pass-through and never in the base.
 */
export function computeCharges(input: { itemsMinor: number; deliveryMinor: number; currency: string; country: string | null | undefined; config: ChargesConfig }): Charges {
  const { itemsMinor, deliveryMinor, currency, country, config } = input
  for (const [k, v] of [["itemsMinor", itemsMinor], ["deliveryMinor", deliveryMinor]] as const) {
    if (!Number.isSafeInteger(v) || v < 0) throw new RangeError(`${k} must be a non-negative integer`)
  }
  const serviceFeeMinor = serviceFeeFor(itemsMinor, currency, config)
  const vatRateBps = vatApplies(country, currency, config) ? config.vatRateBps : 0
  // Delivery is a pass-through charge: it is not part of the VAT base.
  const vatMinor = vatRateBps ? bpsHalfUp(itemsMinor + serviceFeeMinor, vatRateBps) : 0
  return { itemsMinor, deliveryMinor, serviceFeeMinor, vatRateBps, vatMinor, totalMinor: itemsMinor + deliveryMinor + serviceFeeMinor + vatMinor }
}

/**
 * Splits `totalMinor` across parts in proportion to `weights` (largest remainder): every part is an
 * integer, the parts sum to the total exactly, and leftover units go to the largest fractional
 * remainders (ties: the earlier part). All-zero weights put everything on the first part.
 */
export function splitProRata(totalMinor: number, weights: number[]): number[] {
  if (!Number.isSafeInteger(totalMinor) || totalMinor < 0) throw new RangeError("total must be a non-negative integer")
  if (!weights.length) {
    if (totalMinor) throw new RangeError("nothing to split across")
    return []
  }
  for (const w of weights) if (!Number.isSafeInteger(w) || w < 0) throw new RangeError("weights must be non-negative integers")
  const sum = weights.reduce((s, w) => s + BigInt(w), BigInt(0))
  if (sum === BigInt(0)) return weights.map((_, i) => (i === 0 ? totalMinor : 0))
  const total = BigInt(totalMinor)
  const parts = weights.map((w) => (total * BigInt(w)) / sum)
  const rems = weights.map((w, i) => ({ i, r: (total * BigInt(w)) % sum }))
  let left = total - parts.reduce((s, p) => s + p, BigInt(0))
  rems.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1))
  for (const { i } of rems) {
    if (left <= BigInt(0)) break
    parts[i] += BigInt(1)
    left -= BigInt(1)
  }
  return parts.map(Number)
}

/**
 * The VAT that goes back with a partial refund of `refundItemsMinor` worth of items: the VAT on
 * those items (the order's VAT × items refunded / its VAT base, rounded half up), never more than
 * the VAT not yet refunded. The service fee is not refunded on a partial refund, so the VAT on it
 * stays too. A full refund returns all of the VAT and the fee instead (the order's whole total).
 */
export function vatForPartialRefund(order: { subtotalMinor: number; serviceFeeMinor: number; vatMinor: number }, refundItemsMinor: number, vatRefundedMinor = 0): number {
  if (order.vatMinor <= 0 || refundItemsMinor <= 0) return 0
  const base = order.subtotalMinor + order.serviceFeeMinor
  if (base <= 0) return 0
  const items = Math.min(refundItemsMinor, order.subtotalMinor)
  const share = Number((BigInt(order.vatMinor) * BigInt(items) * BigInt(2) + BigInt(base)) / (BigInt(2) * BigInt(base)))
  return Math.max(0, Math.min(share, order.vatMinor - vatRefundedMinor))
}

/** "VAT (7.5%)". */
export function vatLabel(rateBps: number): string {
  const pct = (rateBps / 100).toFixed(2).replace(/\.?0+$/, "")
  return `VAT (${pct}%)`
}

/**
 * The one line of copy the bag, the drawer and checkout show about VAT (null when VAT is off):
 * where it applies and what it's charged on. `applies`: VAT is priced for this destination.
 */
export function vatNote(applies: boolean, configuredBps: number): string | null {
  if (configuredBps <= 0) return null
  return applies ? "VAT is charged on the pieces and the service fee, not on delivery." : "VAT applies only to orders delivered in Nigeria."
}
