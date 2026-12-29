import type { CurrencyCode } from "@/config/markets"
import type { PROMO_CODE_SCOPES, PROMO_CODE_STATUSES, PROMO_CODE_TYPES } from "@/lib/api/contracts/enums"
import { bpsHalfUp, splitProRata } from "@/lib/charges"
import { convert, formatMoney } from "@/lib/money"

/**
 * Promo codes (docs/APP.md › Promo codes): the rules, pure and shared by the server (which decides)
 * and the screens (which only show). A shop makes a code and pays for it: the discount comes off
 * the shop's pieces, never off delivery, and the free-delivery limits are judged on the price before
 * the code. The service fee is worked out on the pieces after it.
 *
 * THE MONEY RULE: `subtotalMinor` (checkout, order, brand group) is the pieces AFTER the discount,
 * `discountMinor` says how much came off, `unitMinor` stays the full price. So
 *   sum(qty × unit − line discount) = subtotal, and
 *   subtotal + delivery + VAT + service fee = total.
 * All amounts are integer minor units; every split adds up exactly.
 */

export type PromoCodeType = (typeof PROMO_CODE_TYPES)[number]
export type PromoCodeScope = (typeof PROMO_CODE_SCOPES)[number]
export type PromoCodeStatus = (typeof PROMO_CODE_STATUSES)[number]

/** Codes a shopper may use in one checkout (one per shop). */
export const MAX_PROMO_CODES = 10
/** A percentage code takes at least 1% and at most this. */
export const MAX_PROMO_PERCENT = 90
export const PROMO_CODE_PATTERN = /^[A-Z0-9]{3,20}$/

/** As it is stored and compared: capitals, no spaces. "welcome 10" → "WELCOME10". */
export function normalizePromoCode(raw: string): string {
  return raw.replace(/\s+/g, "").toUpperCase()
}

/** The codes of a request: tidied, empties dropped, each once, in the order they were typed. */
export function normalizePromoCodes(raw: readonly string[] | undefined): string[] {
  return [...new Set((raw ?? []).map(normalizePromoCode).filter(Boolean))]
}

/* ---------- What a code covers and takes off ---------- */

export type PromoRule = {
  discountType: PromoCodeType
  /** Percentage (1–90), or a fixed amount in `currency`'s minor units. */
  value: number
  /** What a fixed amount is in: the brand's currency. */
  currency: CurrencyCode
  scope: PromoCodeScope
  collectionIds: readonly string[]
  productIds: readonly string[]
}

/** One line of the bag, priced in the checkout's currency. `collectionIds`: the shop's collections the product is in. */
export type PromoLine = { variantId: string; productId: string; lineMinor: number; collectionIds?: readonly string[] }

export function promoCovers(rule: Pick<PromoRule, "scope" | "collectionIds" | "productIds">, line: Pick<PromoLine, "productId" | "collectionIds">): boolean {
  if (rule.scope === "all") return true
  if (rule.scope === "products") return rule.productIds.includes(line.productId)
  return !!line.collectionIds?.some((id) => rule.collectionIds.includes(id))
}

/**
 * What the code takes off each line (0 for a line it doesn't cover), in the checkout's currency.
 * Percentage: per line, rounded half up. Fixed: the amount converted to the checkout's currency, at
 * most 90% of the lines it covers, split over them in proportion; the parts add up to it exactly.
 * Never more than the line.
 */
export function promoLineDiscounts(rule: PromoRule, lines: readonly PromoLine[], currency: CurrencyCode): number[] {
  const covered = lines.map((l) => (promoCovers(rule, l) ? l.lineMinor : 0))
  if (rule.discountType === "percentage") return covered.map((minor) => Math.min(minor, bpsHalfUp(minor, rule.value * 100)))
  const total = covered.reduce((s, v) => s + v, 0)
  if (total <= 0) return covered.map(() => 0)
  const most = Number((BigInt(total) * BigInt(MAX_PROMO_PERCENT)) / BigInt(100))
  return splitProRata(Math.min(convert(rule.value, rule.currency, currency), most), covered)
}

/** "10% off", or "₦2,500 off" in the checkout's currency. */
export function promoLabel(rule: Pick<PromoRule, "discountType" | "value" | "currency">, currency: CurrencyCode = rule.currency): string {
  return rule.discountType === "percentage" ? `${rule.value}% off` : `${formatMoney(convert(rule.value, rule.currency, currency), currency)} off`
}

/** The discount's own row under Subtotal: "Promo WELCOME10". Its amount shows with a minus. */
export const promoRowLabel = (code?: string | null): string => (code ? `Promo ${code}` : "Promo code")

/* ---------- Partial returns ---------- */

/** What was paid for a line's pieces: `returnedQty` = pieces already given back. */
export type PaidLine = { qty: number; unitMinor: number; discountMinor?: number | null; returnedQty?: number }

/** What was paid for the whole line: qty × unit − its discount. */
export function linePaidMinor(l: Pick<PaidLine, "qty" | "unitMinor" | "discountMinor">): number {
  return l.qty * l.unitMinor - (l.discountMinor ?? 0)
}

/**
 * What was paid for the next `count` pieces of a line that come back. The line's discount is shared
 * over its pieces by a running total, so however the returns are split up, together they give back
 * exactly what was paid.
 */
export function paidForPieces(l: PaidLine, count: number): number {
  const discount = l.discountMinor ?? 0
  const from = l.returnedQty ?? 0
  const upTo = (pieces: number) => (l.qty > 0 ? Number((BigInt(discount) * BigInt(pieces)) / BigInt(l.qty)) : 0)
  return count * l.unitMinor - (upTo(from + count) - upTo(from))
}

/* ---------- When a code works ---------- */

export type PromoState = { paused: boolean; startsOn: string; endsOn: string | null; usageLimit: number | null; used: number }

/** The shop's own word for a code today (`today`: the calendar day where the shop is). */
export function promoStatus(p: PromoState, today: string): PromoCodeStatus {
  if (p.endsOn && today > p.endsOn) return "ended"
  if (p.usageLimit !== null && p.used >= p.usageLimit) return "used_up"
  if (p.paused) return "paused"
  if (today < p.startsOn) return "scheduled"
  return "active"
}

const DAY = 86_400_000
const dayFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" })
const dayYearFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })

/** "4 January"; with the year when it is nearly a year away or more. */
export function promoDay(date: string, today: string): string {
  const at = Date.parse(`${date}T12:00:00Z`)
  const far = at - Date.parse(`${today}T12:00:00Z`) > 330 * DAY
  return (far ? dayYearFormat : dayFormat).format(at)
}

/** Why a code isn't used, from the least to the closest to working. */
export const PROMO_REFUSALS = ["unknown", "ended", "not_started", "used_up", "already_used", "not_covered", "weaker"] as const
export type PromoRefusal = (typeof PROMO_REFUSALS)[number]

export const PROMO_UNKNOWN_MESSAGE = "That code doesn't work for the shops in your cart."
const FIXED_MESSAGES = {
  unknown: PROMO_UNKNOWN_MESSAGE,
  ended: "This code has ended.",
  used_up: "This code has been used up.",
  already_used: "You've already used this code.",
  not_covered: "This code isn't for the pieces in your cart.",
} as const satisfies Partial<Record<PromoRefusal, string>>

/* ---------- Which codes count ---------- */

/** A shop's code as the server read it. `used` and `usedByCustomer` leave out the shopper's own checkout that this one replaces. */
export type PromoCandidate = PromoRule &
  PromoState & {
    id: string
    brandId: string
    code: string
    oncePerCustomer: boolean
    usedByCustomer: boolean
    /** The calendar day where the shop is. */
    today: string
  }

export type AppliedPromo = { promoId: string; brandId: string; code: string; label: string; discountMinor: number; lines: { variantId: string; discountMinor: number }[] }
export type RefusedPromo = { code: string; reason: PromoRefusal; message: string }

/** Why this code can't be used at its shop at all, before looking at the pieces; null when it can. */
function closedReason(p: PromoCandidate): { reason: PromoRefusal; message: string } | null {
  // Paused looks like a code that doesn't exist: the shop's own business.
  if (p.paused) return { reason: "unknown", message: FIXED_MESSAGES.unknown }
  if (p.today < p.startsOn) return { reason: "not_started", message: `This code starts on ${promoDay(p.startsOn, p.today)}.` }
  if (p.endsOn && p.today > p.endsOn) return { reason: "ended", message: FIXED_MESSAGES.ended }
  if (p.usageLimit !== null && p.used >= p.usageLimit) return { reason: "used_up", message: FIXED_MESSAGES.used_up }
  if (p.oncePerCustomer && p.usedByCustomer) return { reason: "already_used", message: FIXED_MESSAGES.already_used }
  return null
}

/**
 * Which of the typed codes count, and what each takes off. One code per shop: with two for the same
 * shop, the one that saves more (the first typed, when they save the same). A word two shops both
 * use works at each of them. A code that counts at one shop at least is never reported as refused.
 * `codes` are normalised (normalizePromoCodes); `candidates` are the codes with those words at the
 * shops in the bag, deleted ones left out.
 */
export function choosePromos(input: { codes: readonly string[]; candidates: readonly PromoCandidate[]; lines: readonly (PromoLine & { brandId: string })[]; currency: CurrencyCode }): { applied: AppliedPromo[]; refused: RefusedPromo[]; discountMinor: number } {
  const { codes, candidates, lines, currency } = input
  const applied: AppliedPromo[] = []
  const why = new Map<string, RefusedPromo>()
  const refuse = (code: string, reason: PromoRefusal, message: string) => {
    const before = why.get(code)
    if (!before || PROMO_REFUSALS.indexOf(reason) > PROMO_REFUSALS.indexOf(before.reason)) why.set(code, { code, reason, message })
  }
  for (const brandId of new Set(lines.map((l) => l.brandId))) {
    const mine = lines.filter((l) => l.brandId === brandId)
    const working: AppliedPromo[] = []
    for (const code of codes) {
      const p = candidates.find((c) => c.brandId === brandId && c.code === code)
      if (!p) continue
      const closed = closedReason(p)
      if (closed) {
        refuse(code, closed.reason, closed.message)
        continue
      }
      const off = promoLineDiscounts(p, mine, currency)
      const discountMinor = off.reduce((s, v) => s + v, 0)
      if (discountMinor <= 0) {
        refuse(code, "not_covered", FIXED_MESSAGES.not_covered)
        continue
      }
      working.push({ promoId: p.id, brandId, code, label: promoLabel(p, currency), discountMinor, lines: mine.map((l, i) => ({ variantId: l.variantId, discountMinor: off[i] })).filter((l) => l.discountMinor > 0) })
    }
    if (!working.length) continue
    const best = working.reduce((a, b) => (b.discountMinor > a.discountMinor ? b : a))
    applied.push(best)
    for (const w of working) if (w !== best) refuse(w.code, "weaker", `Only one code per shop. ${best.code} saves you ${best.discountMinor > w.discountMinor ? "more" : "as much"}.`)
  }
  const counted = new Set(applied.map((a) => a.code))
  const refused = codes.filter((c) => !counted.has(c)).map((c) => why.get(c) ?? { code: c, reason: "unknown" as const, message: FIXED_MESSAGES.unknown })
  return { applied, refused, discountMinor: applied.reduce((s, a) => s + a.discountMinor, 0) }
}
