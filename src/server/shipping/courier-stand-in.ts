import { cityKey } from "../../lib/city-points"
import { stateOfAddress } from "./courier-fallback"

/**
 * Courier prices for a Nigerian brand with no verified pickup address of its own (docs/SHIPPING.md ›
 * Brands without a verified pickup address): pure, no I/O and no server-only, so tests run it as it
 * is. courier-quote.ts courierOptionsFor does the I/O.
 *
 * A brand shipping from Nigeria never waits for its own address before its shoppers get courier
 * prices. While it has none (no pickup address, one the courier service hasn't verified, or no
 * shipping settings yet), checkout quotes live from a STAND-IN sender: Yard's verified city pickup
 * point in the brand's state. With no such point, Yard's own courier price by state
 * (courier-fallback.ts), the brand's state as the sender's. Nothing is written to the brand's
 * courier settings: the stand-in only prices. The order's courier choice is marked (`standIn`), so
 * booking never reuses that quote's request token (its sender is Yard's point) and re-quotes from
 * the brand's own verified address instead.
 */

/** What an order keeps about a price quoted from a stand-in sender (CourierChoice.standIn). */
export type CourierStandIn =
  /** Quoted live from Yard's verified pickup point in the brand's state. */
  | { kind: "city_point"; cityPointId: string; state: string }
  /** No point in the brand's state: Yard's own courier price by state (`state` null when Yard couldn't tell the brand's). */
  | { kind: "state"; state: string | null }

/** A verified Yard city pickup point, as the rule needs it. */
export type StandInPoint = { id: string; city: string; citySlug: string; state: string; country: string; providerAddressCode: string }

/**
 * Where the brand says it is, best first: its saved pickup address (even unverified: the brand
 * typed it most recently), its shipping profile's origin city, its brand profile's city and slug.
 */
export type BrandPlaces = {
  settings?: { state?: string | null; city?: string | null } | null
  originCity?: string | null
  city?: string | null
  citySlug?: string | null
}

const texts = (b: BrandPlaces) => [b.settings?.city, b.originCity, b.city, b.citySlug?.replace(/-/g, " ")].filter((x): x is string => !!x && !!x.trim())

/** The brand's Nigerian state from the first of its places that names one ("Yaba" → Lagos, "Wuse 2, Abuja" → FCT), else null. */
export function brandState(b: BrandPlaces): string | null {
  if (b.settings) {
    const s = stateOfAddress({ state: b.settings.state, city: b.settings.city })
    if (s) return s
  }
  for (const city of [b.originCity, b.city, b.citySlug?.replace(/-/g, " ")]) {
    const s = city ? stateOfAddress({ city }) : null
    if (s) return s
  }
  return null
}

/** The brand's city in its own words (the first place it gave), for Yard's own price and the product page's days. */
export const brandCity = (b: BrandPlaces) => texts(b)[0]?.trim() ?? ""

/** A point's state: its own state field when it names one, else the state its city is in ("Ikeja" → Lagos). */
export const pointState = (p: Pick<StandInPoint, "state" | "city">) => stateOfAddress({ state: p.state, city: p.city })

/**
 * The verified point a brand is priced from: one in the brand's state (Nigeria only), preferring
 * the point for the brand's own city (Warri over Asaba for a Warri brand), else the first by city
 * name. Null when Yard can't tell the brand's state or has no point there.
 */
export function standInPointFor<P extends StandInPoint>(b: BrandPlaces, points: readonly P[]): { point: P; state: string } | null {
  const state = brandState(b)
  if (!state) return null
  const inState = points.filter((p) => p.country === "NG" && !!p.providerAddressCode && pointState(p) === state).sort((x, y) => x.city.localeCompare(y.city))
  if (!inState.length) return null
  const keys = new Set(texts(b).flatMap((t) => [t, ...t.split(",")]).map((t) => cityKey(t, "NG")).filter(Boolean))
  return { point: inState.find((p) => keys.has(p.citySlug)) ?? inState[0], state }
}
