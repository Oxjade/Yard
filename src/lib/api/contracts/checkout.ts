import type { ChargesConfig } from "@/lib/charges"
export type StartCheckoutRequest = {
  idempotencyKey: string
  currency: string
  shipTo: {
    name: string
    line1: string
    line2?: string
    city: string
    region?: string
    postalCode?: string
    country: string
    phone?: string
    /** A landmark near the door (a bus stop, church or junction), for the rider. Kept on the order. */
    landmark?: string
    /** The device location, when the address was filled from it ("Use my current location"): sent to the courier, not stored on the order. Both or neither. */
    lat?: number
    lng?: number
  }
  /** `option`: the chosen option's key when it isn't the service itself (a live courier rate, "c:{courier}:{service}"). */
  shipping: { brandId: string; service: "standard" | "express" | "pickup"; option?: string }[]
  /** Includes the promo codes' discount. */
  expectedTotalMinor?: number
  /** At most 10; one per shop counts. A code that no longer works: 409 with field `promoCodes` and the sentence to show. */
  promoCodes?: string[]
  /** How the shopper chose to pay; the provider's hosted page (Paystack or Bachs) offers that method. Card details are typed only there. */
  paymentMethod?: "card" | "bank_transfer" | "ussd" | "mobile_money"
}

export type CheckoutStartResponse = {
  id: string
  status: string
  reference: string | null
  currency: string
  /** The pieces after any promo codes. */
  subtotalMinor: number
  /** What the promo codes took off the pieces (already out of subtotalMinor), and the codes. Absent from an older server: none. */
  discountMinor?: number
  promoCodes?: string[]
  shippingMinor: number
  /** VAT and Yard's buyer service fee for the whole checkout (0 on older checkouts or servers). */
  vatMinor?: number
  vatRateBps?: number
  serviceFeeMinor?: number
  totalMinor: number
  orderIds: string[]
  groups: unknown
  createdAt: string
  expiresAt: string
  paidAt: string | null
  failureReason: string | null
  payment: {
    id: string
    provider: "paystack" | "bachs" | "stub"
    status: string
    reference: string
    authorizationUrl: string | null
    accessCode: string | null
    publicKey: string | null
    stub: boolean
    message: string | null
    /** How it was paid, as the provider reported it once paid ("card", "bank_transfer", "ussd"…). */
    channel: string | null
    /** Only on a verify answer while pending: Paystack's own status. "abandoned" = left without paying, nothing charged. */
    providerStatus?: string | null
  } | null
}

export type CheckoutOrderSummary = {
  id: string
  reference: string
  groupReference: string
  checkoutId: string | null
  /** `logoSrc`: the brand's public logo (/api/media/<id>), or null for its initials. */
  brand: { id: string; name: string; handle: string; logoSrc?: string | null }
  placedAt: string
  currency: string
  /** The pieces after the shop's promo code. */
  subtotalMinor: number
  /** What the shop's promo code took off (already out of subtotalMinor), and the code. Absent from an older server: none. */
  discountMinor?: number
  promoCode?: string | null
  shippingMinor: number
  /** This order's share of the checkout's VAT and buyer service fee (Yard's, not the brand's). */
  vatMinor?: number
  vatRateBps?: number
  serviceFeeMinor?: number
  totalMinor: number
  refundedMinor: number
  itemCount: number
  states: { merchant: string; payment: string; fulfilment: string; return: string; dispute: string }
  service: string
}

export type CheckoutOrdersPage = { items: CheckoutOrderSummary[]; nextCursor: string | null }
/** GET /api/checkout/options: how this deployment takes payments. */
/** `provider`: whose hosted page takes the payment (absent from an older server: treat as Paystack). */
/** `charges`: VAT and the buyer service fee the server charges (src/lib/charges.ts); absent from an older server. */
/** `deliveryCountries`: where Yard delivers (YARD_DELIVERY_COUNTRIES, src/lib/delivery-area.ts); absent from an older server: ["NG"]. */
export type CheckoutOptions = { mode: "off" | "stub" | "test" | "live"; provider?: "paystack" | "bachs" | "stub" | "off"; currencies: string[]; charges?: ChargesConfig; deliveryCountries?: string[] }
