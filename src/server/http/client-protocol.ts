import type { ChargesConfig } from "@/lib/charges"
import { COURIER_UNPRICED } from "../shipping/courier-core"
import { fromWebBrowser } from "./human-check-core"

/**
 * Which client protocol a request speaks, from its `X-Yard-Client` header (also the CSRF header,
 * csrf.ts). No server-only import, so `tsx --test` can load it.
 *
 *  - "1": the protocol the shipped iOS/Android apps speak. They predate Yard's buyer service fee and
 *    VAT (src/lib/charges.ts): they show, and send as `expectedTotalMinor`, items + delivery only.
 *  - "2" or higher: a client that knows the charges (the website, and app builds that price them).
 *
 * A **legacy app** request is a native client (no `Sec-Fetch-*` headers, see human-check-core)
 * sending exactly "1". A browser is never a legacy app, even a stale tab still sending "1": the
 * website has always priced the charges. Nothing proves a request really is the app (the shipped
 * apps don't attest checkout), so anyone can send those headers: what a legacy-app checkout gets is
 * the owner's switch, YARD_LEGACY_APP_CHECKOUT (docs/DEPLOY.md › Checkout charges):
 *  - "refuse" (default): refused with LEGACY_APP_CHECKOUT_REFUSAL, "update the app"; every
 *    checkout pays the service fee and VAT, so a script can't skip them.
 *  - "waive": priced without the service fee and VAT, so the server never charges more than the
 *    old app showed. A stopgap only: a script sending "1" skips them too.
 */

export const CLIENT_HEADER = "x-yard-client"
/** The protocol this server speaks (the website sends it). */
export const CURRENT_CLIENT_PROTOCOL = 2

export type ClientProtocol = {
  /** The header's version, or null when it's missing or malformed. */
  version: number | null
  /** The shipped apps' protocol: no service fee or VAT is charged on their checkouts. */
  legacyApp: boolean
}

/** A protocol version the CSRF check accepts: 1–999, no leading zero. */
export const isClientVersion = (raw: string | null | undefined): raw is string => !!raw && /^[1-9][0-9]{0,2}$/.test(raw)

export function clientProtocolOf(headers: Headers): ClientProtocol {
  const raw = headers.get(CLIENT_HEADER)
  const version = isClientVersion(raw) ? Number(raw) : null
  return { version, legacyApp: raw === "1" && !fromWebBrowser(headers) }
}

/** How legacy-app checkouts are handled (YARD_LEGACY_APP_CHECKOUT): see the top of this file. */
export type LegacyAppCheckout = "refuse" | "waive"
export const LEGACY_APP_CHECKOUT_DEFAULT: LegacyAppCheckout = "refuse"

/** YARD_LEGACY_APP_CHECKOUT: blank = the default; anything but refuse/waive is a problem (fatal in production). */
export function parseLegacyAppCheckout(raw: string | undefined): { mode: LegacyAppCheckout; problem: string | null } {
  const v = raw?.trim().toLowerCase()
  if (!v) return { mode: LEGACY_APP_CHECKOUT_DEFAULT, problem: null }
  if (v === "refuse" || v === "waive") return { mode: v, problem: null }
  return { mode: LEGACY_APP_CHECKOUT_DEFAULT, problem: `YARD_LEGACY_APP_CHECKOUT must be refuse or waive (got "${raw}")` }
}

/**
 * The charges a request is priced with: none at all for a legacy app while the owner waives them,
 * the configured ones otherwise (a refused legacy app is told the real ones).
 */
export function chargesConfigForClient(config: ChargesConfig, client: ClientProtocol, legacy: LegacyAppCheckout): ChargesConfig {
  return client.legacyApp && legacy === "waive" ? { vatRateBps: 0, buyerFeeBps: 0, buyerFeeMinMinor: 0, buyerFeeMaxMinor: 0 } : config
}

/** What a legacy app is told when its checkout is refused (YARD_LEGACY_APP_CHECKOUT=refuse). */
export const LEGACY_APP_CHECKOUT_REFUSAL = "Yard now adds a service fee and VAT at checkout. Update the Yard app to place your order."

/** Null: the checkout may go ahead. Otherwise the words to refuse a legacy app's checkout with. */
export function legacyAppCheckoutRefusal(client: ClientProtocol, legacy: LegacyAppCheckout): string | null {
  return client.legacyApp && legacy === "refuse" ? LEGACY_APP_CHECKOUT_REFUSAL : null
}

/** What a legacy app is told when it picks a parcel service for a brand priced by courier. */
export const LEGACY_COURIER_REFUSAL = "This brand now prices delivery by courier — update the Yard app to order from it."

/**
 * The legacy app's words for a delivery choice it can't make: a brand that ships by courier (live
 * rates, rates pending the address, or none for this address) and a parcel service chosen without a
 * courier option key. The shipped apps only know "standard" / "express" / "pickup", so the server
 * would otherwise pick a courier price they never showed. Store pickup is unaffected. Null: allowed.
 */
export function legacyCourierRefusal(client: ClientProtocol, quote: { courier?: Record<string, unknown>; courierPending?: boolean; reason?: string }, chosen: { service: string; option?: string }): string | null {
  if (!client.legacyApp || chosen.service === "pickup") return null
  if (chosen.option && quote.courier && Object.hasOwn(quote.courier, chosen.option)) return null
  const courierBrand = (quote.courier && Object.keys(quote.courier).length > 0) || !!quote.courierPending || quote.reason === COURIER_UNPRICED
  return courierBrand ? LEGACY_COURIER_REFUSAL : null
}
