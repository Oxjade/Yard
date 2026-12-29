import type { CurrencyCode } from "@/config/markets"
import type { AppliedPromoDto, PromoPreviewResponse } from "@/lib/api/contracts/promotions"
import type { CartLine } from "@/lib/stores/cart"

/*
 * The checkout's promo codes, pure (use-promo-codes.ts holds them in React). The server prices
 * them on its copy of the bag; an answer counts only for the bag it was asked for.
 */

export type PromoState = {
  applied: AppliedPromoDto[]
  /** The bag (bagKey) `applied` was priced for: with another one, the amounts are being asked for again. */
  pricedFor: string
  /** The field: shown, what is typed in it, and what is wrong with it. */
  open: boolean
  text: string
  error: string | null
}

/** What the checkout draft keeps of it. */
export type SavedPromos = Pick<PromoState, "applied" | "pricedFor">

export const initialPromos = (saved?: SavedPromos | null): PromoState => ({ applied: saved?.applied ?? [], pricedFor: saved?.pricedFor ?? "", open: false, text: "", error: null })

/** The bag as the codes are priced for it: pieces, quantities and currency, in any order. */
export function bagKey(lines: readonly Pick<CartLine, "variantId" | "quantity">[], currency: CurrencyCode): string {
  return [currency, ...lines.map((l) => `${l.variantId}:${l.quantity}`).sort()].join("|")
}

/** The codes in use, each once, in a fixed order (they are part of what the attempt key stands for). */
export const promoCodesOf = (applied: readonly AppliedPromoDto[]): string[] => [...new Set(applied.map((a) => a.code))].sort()

/** One row per code: a word two shops both use is one code to the shopper. */
export function promosByCode(applied: readonly AppliedPromoDto[]): { code: string; discountMinor: number; shops: string[] }[] {
  return promoCodesOf(applied).map((code) => {
    const of = applied.filter((a) => a.code === code)
    return { code, discountMinor: of.reduce((s, a) => s + a.discountMinor, 0), shops: of.map((a) => a.brandName) }
  })
}

/** Variant → what the codes take off its line, for priceCart. */
export function lineDiscounts(applied: readonly AppliedPromoDto[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const a of applied) for (const l of a.lines) out[l.variantId] = (out[l.variantId] ?? 0) + l.discountMinor
  return out
}

/**
 * The server's answer. `typed`: the code the shopper just sent from the field, null for a re-check.
 * A typed code that works closes the field (a weaker one of the same shop leaves without a word); one
 * that doesn't stays in the field with the reason. A re-check that takes a code off opens the field
 * with that code and the reason in it, so a total never goes up without saying why.
 */
export function settlePromos(state: PromoState, answer: PromoPreviewResponse, pricedFor: string, typed: string | null): PromoState {
  const next = { ...state, applied: answer.applied, pricedFor }
  if (typed !== null) {
    const refused = answer.refused.find((r) => r.code === typed)
    return refused ? { ...next, open: true, text: typed, error: refused.message } : { ...next, open: false, text: "", error: null }
  }
  const inUse = promoCodesOf(state.applied)
  const lost = answer.refused.find((r) => inUse.includes(r.code))
  // What the shopper is typing right now is left alone.
  return lost ? { ...next, open: true, text: state.text || lost.code, error: lost.message } : next
}

export const withoutPromo = (state: PromoState, code: string): PromoState => ({ ...state, applied: state.applied.filter((a) => a.code !== code) })
