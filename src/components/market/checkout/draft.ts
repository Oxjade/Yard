import type { AddressDraft, ContactDraft, PaymentDraft } from "./rules"
import type { SavedPromos } from "./promo-state"
import type { ShippingChoice } from "./shipping"

/*
 * The checkout draft: what the shopper has typed so far, kept for this tab only
 * (sessionStorage), so a reload or a trip back to the bag doesn't lose it. Only the payment
 * method is kept: card details are typed on Paystack's page, never on Yard. Storage can be unavailable (private mode,
 * blocked site data), so every access is guarded and the checkout works without it.
 */

const KEY = "nocturne-checkout-draft"
const VERSION = 1

export type CheckoutDraft = {
  /** The account the draft belongs to: another sign-in on this tab starts fresh. */
  owner: string
  step: number
  furthest: number
  contact: ContactDraft
  address: AddressDraft
  shipping: Record<string, ShippingChoice>
  payment: PaymentDraft
  /** The promo codes in use and what they took off; checked again before they count (use-promo-codes.ts). */
  promo?: SavedPromos
  /**
   * The checkout attempt's idempotency key (§6.5): a retry after a reload, when the first answer
   * was lost, registers nothing new and returns the same server group.
   */
  idempotencyKey?: string
  /**
   * The checkout this draft was last sent to the payment provider for. Its confirmation clears the
   * draft only when this still matches, so opening an older paid confirmation leaves a newer
   * draft alone. Any later edit rewrites the draft without it.
   */
  placedGroupId?: string
}

export function readCheckoutDraft(owner: string): CheckoutDraft | null {
  try {
    const raw = window.sessionStorage.getItem(KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { v?: number; draft?: CheckoutDraft }
    if (parsed.v !== VERSION || !parsed.draft || parsed.draft.owner !== owner) return null
    return parsed.draft
  } catch {
    return null
  }
}

export function writeCheckoutDraft(draft: CheckoutDraft) {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify({ v: VERSION, draft }))
  } catch {
    // Storage full or blocked: the checkout carries on without a saved draft.
  }
}

/**
 * Leaving for the payment provider's page: the address, contact and choices stay, so a payment
 * that fails or is cancelled doesn't send the shopper back to an empty form. Only the attempt key
 * goes: that checkout has its answer, and placing the order again starts a fresh checkout (which
 * replaces the unpaid one) instead of returning a closed one. The draft remembers which checkout
 * it was placed as, so that checkout's confirmation can clear it once the payment is confirmed
 * (clearCheckoutDraftFor). A draft that belongs to another account is left as it is.
 */
export function keepCheckoutDraftForRetry(owner: string, groupId: string) {
  try {
    const raw = window.sessionStorage.getItem(KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as { v?: number; draft?: CheckoutDraft }
    if (parsed.v !== VERSION || !parsed.draft || parsed.draft.owner !== owner) return
    const draft: CheckoutDraft = { ...parsed.draft, placedGroupId: groupId }
    delete draft.idempotencyKey
    window.sessionStorage.setItem(KEY, JSON.stringify({ v: VERSION, draft }))
  } catch {
    // Storage blocked: nothing was kept to begin with.
  }
}

/** A confirmed payment for this checkout: clears the draft only if it was placed as this checkout. */
export function clearCheckoutDraftFor(groupId: string) {
  try {
    const raw = window.sessionStorage.getItem(KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as { v?: number; draft?: CheckoutDraft }
    if (parsed.v === VERSION && parsed.draft?.placedGroupId === groupId) window.sessionStorage.removeItem(KEY)
  } catch {
    // Nothing to clear.
  }
}

export function clearCheckoutDraft() {
  try {
    window.sessionStorage.removeItem(KEY)
  } catch {
    // Nothing to clear.
  }
}
