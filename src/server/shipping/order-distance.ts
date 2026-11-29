import { cities, fold, haversineKm, nearestArea } from "../../lib/around/gazetteer"

/**
 * "How far away is your order" (docs/SHIPPING.md), with no I/O: the order page's distance notice,
 * from the best points Yard has, shared by the delivery DTO and the tests.
 *
 * Points come from, best first:
 *  - the courier provider's own coordinates (address validation for the brand's pickup address and
 *    the shopper's address; a tracking event that carries them for the parcel): `precise`;
 *  - Yard's gazetteer (src/lib/around/gazetteer.ts), for the neighbourhood or city an address or a
 *    tracking location names: approximate (about ±1 km for a neighbourhood, a city's centre for a
 *    city). No paid geocoder is ever called.
 *
 * Every distance is a straight line, never a live position: until a courier reports where the
 * parcel is, it is measured from the brand's pickup point, and the copy says so.
 */

export type GeoPoint = { lat: number; lng: number; precise: boolean; /** The gazetteer city the point is in or named, when known. */ citySlug: string | null }

export type TrackingStage = "preparing" | "on_the_way" | "out_for_delivery"

export type TrackingDistance = {
  stage: TrackingStage
  /** Straight-line km to the shopper's address, rounded (under 10 km to 0.1, else whole km). Null for "in your city" and out for delivery without a parcel position. */
  distanceKm: number | null
  /** What it's measured from: the brand's pickup point, or where the courier last reported the parcel. */
  distanceFrom: "pickup" | "parcel" | null
  /** At least one end is a neighbourhood or city centre, not a geocoded address. */
  approximate: boolean
  /** Both ends are in the same city and the distance would mean nothing at city level. */
  sameCity: boolean
  /** The courier's words for where the parcel was last seen (when distanceFrom is "parcel"). */
  parcelLocation: string | null
  /** The sentence the website shows; the apps may show it as is or build their own from the fields. */
  message: string
}

const valid = (lat: unknown, lng: unknown): lat is number => typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180

/** The gazetteer city a precise point falls in (within 40 km of its centre), for the same-city check. */
const cityAt = (lat: number, lng: number) => nearestArea(lat, lng, 40, "city")?.slug ?? null

/** A geocoded point (the provider's coordinates). Null when either is missing or out of range. */
export function exactPoint(lat: number | null | undefined, lng: number | null | undefined): GeoPoint | null {
  if (!valid(lat, lng)) return null
  return { lat, lng: lng as number, precise: true, citySlug: cityAt(lat, lng as number) }
}

const words = (s: string) => ` ${fold(s)} `
const names = (x: { name: string; aliases: string[] }) => [x.name, ...x.aliases].map(fold).filter((n) => n.length >= 2)

/**
 * The gazetteer point for an address: a neighbourhood its words name ("12 Admiralty Way, Lekki"),
 * else the city ("Lagos"), in its country. Approximate; null when the gazetteer doesn't know the
 * place (a small town), so no distance is shown rather than a wrong one.
 */
export function placePoint(a: { city?: string | null; line?: string | null; country?: string | null }): GeoPoint | null {
  const country = (a.country ?? "").toUpperCase()
  const city = fold(a.city ?? "")
  const text = words([a.line, a.city].filter(Boolean).join(" "))
  const inCountry = cities.filter((c) => !country || c.country === country)
  // The city by its own field first, then any city the words name.
  const byField = city ? inCountry.find((c) => names(c).includes(city) || c.neighbourhoods.some((h) => names(h).includes(city))) : undefined
  const candidates = byField ? [byField, ...inCountry.filter((c) => c !== byField)] : inCountry
  for (const c of candidates) {
    const hood = c.neighbourhoods.find((h) => names(h).some((n) => text.includes(` ${n} `)))
    if (hood && (c === byField || !byField)) return { lat: hood.lat, lng: hood.lng, precise: false, citySlug: c.slug }
  }
  if (byField) return { lat: byField.lat, lng: byField.lng, precise: false, citySlug: byField.slug }
  const named = inCountry.find((c) => names(c).some((n) => text.includes(` ${n} `)))
  return named ? { lat: named.lat, lng: named.lng, precise: false, citySlug: named.slug } : null
}

/** A courier's location words ("Ibadan hub", "LAGOS - IKEJA") as an approximate point, in the shopper's country first. */
export function locationPoint(text: string | null | undefined, country?: string | null): GeoPoint | null {
  if (!text?.trim()) return null
  return placePoint({ line: text, country }) ?? (country ? placePoint({ line: text }) : null)
}

/** Under 10 km to one decimal (0.1 at least), else whole km. */
export function roundKm(km: number): number {
  if (!Number.isFinite(km) || km < 0) return 0
  if (km < 10) return Math.max(0.1, Math.round(km * 10) / 10)
  return Math.round(km)
}

/** "350 km", "1,204 km", "4.2 km". */
export const formatKm = (km: number) => `${km < 10 ? km.toFixed(1) : km.toLocaleString("en-GB")} km`

/** Below this, two city-level points tell nothing (same centre, or neighbourhoods of one city). */
const CITY_NOISE_KM = 25

/**
 * The distance notice for an order, or null when there's nothing honest to show (delivered,
 * cancelled, unpaid, store pickup, or no point for one end).
 *
 *  - out for delivery: "Out for delivery — on its way to you" (with the parcel's distance when the
 *    courier gave a position);
 *  - a courier position: parcel → shopper;
 *  - otherwise: the brand's pickup point → shopper, said as such.
 * Same city at city level: "in your city" instead of a number.
 */
export function trackingDistance(input: { stage: TrackingStage | null; pickup: GeoPoint | null; receiver: GeoPoint | null; parcel?: GeoPoint | null; parcelLocation?: string | null; brandName: string }): TrackingDistance | null {
  const { stage, receiver } = input
  if (!stage || !receiver) return null
  const parcel = stage === "preparing" ? null : (input.parcel ?? null)
  const from = parcel ?? input.pickup
  const distanceFrom = parcel ? ("parcel" as const) : input.pickup ? ("pickup" as const) : null
  if (stage === "out_for_delivery") {
    const km = parcel ? roundKm(haversineKm(parcel.lat, parcel.lng, receiver.lat, receiver.lng)) : null
    return { stage, distanceKm: km, distanceFrom: parcel ? "parcel" : null, approximate: !!parcel && (!parcel.precise || !receiver.precise), sameCity: false, parcelLocation: parcel ? (input.parcelLocation ?? null) : null, message: "Out for delivery — on its way to you" }
  }
  if (!from || !distanceFrom) return null
  const approximate = !from.precise || !receiver.precise
  const raw = haversineKm(from.lat, from.lng, receiver.lat, receiver.lng)
  const sameCity = approximate && ((!!from.citySlug && from.citySlug === receiver.citySlug) || raw < 1) && raw < CITY_NOISE_KM
  const parcelLocation = distanceFrom === "parcel" ? (input.parcelLocation ?? null) : null
  if (sameCity) {
    const message = distanceFrom === "parcel" ? "Your order is in your city" : stage === "preparing" ? `${input.brandName} is sending it from your city` : "Your order is on its way from within your city"
    return { stage, distanceKm: null, distanceFrom, approximate, sameCity: true, parcelLocation, message }
  }
  const km = roundKm(raw)
  const about = `about ${formatKm(km)} away`
  const message =
    distanceFrom === "parcel"
      ? `Your order is ${about}${parcelLocation ? ` (last reported in ${parcelLocation})` : ""}`
      : stage === "preparing"
        ? `Your order is ${about}, at ${input.brandName}'s pickup point`
        : `Your order is ${about}, measured from ${input.brandName}'s pickup point`
  return { stage, distanceKm: km, distanceFrom, approximate, sameCity: false, parcelLocation, message }
}

/**
 * The stage an order's delivery is at, for the notice: null when it shouldn't show (not paid,
 * cancelled or refunded, store pickup, delivered or returned). `events` are its shipment events,
 * oldest first; `providerStatus` the courier's own last word (Shipbubble folds "out for delivery"
 * into in transit, so its words are read too).
 */
export function trackingStage(order: { paid: boolean; status: string; service: string }, events: readonly string[], providerStatus?: string | null): TrackingStage | null {
  if (!order.paid || order.service === "pickup") return null
  if (order.status === "cancelled" || order.status === "refunded" || order.status === "delivered" || order.status === "completed") return null
  if (events.some((e) => e === "delivered" || e === "returned")) return null
  const steps = events.filter((e) => e !== "exception")
  const last = steps[steps.length - 1]
  if (last === "out_for_delivery" || /out[\s_-]*for[\s_-]*delivery/i.test(providerStatus ?? "")) return "out_for_delivery"
  if (last === "shipped" || last === "in_transit") return "on_the_way"
  return "preparing"
}
