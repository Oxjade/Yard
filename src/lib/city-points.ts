import { cities, fold } from "./around/gazetteer"

/**
 * City pickup points (docs/SHIPPING.md › City pickup points): Yard's own pickup address per city (a
 * postal or courier office an admin types in), used as a brand's courier pickup address until the
 * brand shares its own spot, so its shoppers get live courier prices straight away. The rules here
 * are pure (no I/O, no server-only) so Admin, Studio, the server and the tests share them.
 */

/** Who set a brand's pickup address (courier_settings.source; db/schema/courier.ts PICKUP_SOURCES). */
export type PickupSource = "brand" | "yard" | "link" | "city_default"

/**
 * The matching key of a city name: the gazetteer's city slug when the words name a city, one of its
 * aliases or one of its neighbourhoods ("Lagos", "Eko", "Ikeja", "Lekki Phase 1" → lagos; "FCT",
 * "Wuse 2" → abuja), else the words as a slug ("Owerri" → owerri). Empty words → "".
 */
export function cityKey(name: string | null | undefined, country?: string | null): string {
  const f = fold(name ?? "")
  if (!f) return ""
  const inCountry = cities.filter((c) => !country || c.country === country)
  for (const c of inCountry) {
    if (fold(c.name) === f || c.slug === f.replace(/ /g, "-") || c.aliases.some((a) => fold(a) === f)) return c.slug
  }
  for (const c of inCountry) {
    if (c.neighbourhoods.some((h) => fold(h.name) === f || h.slug === f.replace(/ /g, "-") || h.aliases.some((a) => fold(a) === f))) return c.slug
  }
  return f.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60)
}

/** A city point as the rules need it. `verified`: the connected courier service has validated it (address code). */
export type CityPointLite = { id: string; citySlug: string; city: string; country: string; verified: boolean }

/** A brand as the rules need it: where it ships from (shipping profile) and its own city (brand profile). */
export type CityDefaultCandidate = {
  /** The shipping profile's origin city and country (null: no shipping settings yet). */
  originCity: string | null
  originCountry: string | null
  /** The brand profile's city (brands.city) and its slug (brands.city_slug). */
  city: string | null
  citySlug: string | null
  /** The brand's saved pickup address, if any: its source. */
  pickupSource: PickupSource | null
  /** Countries the courier service collects in. */
  originCountries: readonly string[]
  /** Suspended or closed brands are never set up. */
  active: boolean
}

export type CityDefaultSkip = "has_address" | "no_profile" | "outside_area" | "no_point" | "point_unverified" | "inactive"

/** The city point a brand would ship from (by its shipping origin city, else its profile city), or null. */
export function matchCityPoint<P extends CityPointLite>(b: Pick<CityDefaultCandidate, "originCity" | "originCountry" | "city" | "citySlug">, points: readonly P[]): P | null {
  const country = b.originCountry ?? null
  const keys = [cityKey(b.originCity, country), cityKey(b.city, country), b.citySlug ? cityKey(b.citySlug.replace(/-/g, " "), country) : ""].filter(Boolean)
  for (const k of keys) {
    const hit = points.find((p) => p.citySlug === k && (!country || p.country === country))
    if (hit) return hit
  }
  return null
}

/**
 * Whether Yard's city point is applied to a brand, and which. Only a brand with NO pickup address
 * gets one: a brand-set, Yard-set or link-set address is never overwritten, and a brand already on
 * a city point keeps it. The brand needs shipping settings in the courier area (so the point makes
 * it ready at once) and a point for its city that the courier service has verified. An unknown city
 * is skipped, never guessed.
 */
export function cityDefaultDecision<P extends CityPointLite>(b: CityDefaultCandidate, points: readonly P[]): { apply: P } | { skip: CityDefaultSkip } {
  if (!b.active) return { skip: "inactive" }
  if (b.pickupSource) return { skip: "has_address" }
  if (!b.originCountry) return { skip: "no_profile" }
  if (!b.originCountries.includes(b.originCountry)) return { skip: "outside_area" }
  const p = matchCityPoint(b, points)
  if (!p) return { skip: "no_point" }
  if (!p.verified) return { skip: "point_unverified" }
  return { apply: p }
}

/** Why a brand wasn't given a city point, in Admin's words. */
export const cityDefaultSkipLabels: Record<CityDefaultSkip, string> = {
  has_address: "has its own pickup address",
  no_profile: "no shipping settings yet",
  outside_area: "ships from outside the courier area",
  no_point: "no pickup point for its city",
  point_unverified: "its city's point isn't verified",
  inactive: "suspended or closed",
}

/** "Using Lagos pickup point": how Admin lists a brand on a city point. */
export const cityPointLabel = (city: string) => `Using ${city} pickup point`

/**
 * The bulk action's confirm line, from the per-city counts the server sends first:
 * "Lagos: 4 brands · Abuja: 1 brand". Cities with no brand are left out.
 */
export function perCityLine(rows: { city: string; brands: number }[]): string {
  return rows
    .filter((r) => r.brands > 0)
    .map((r) => `${r.city}: ${r.brands === 1 ? "1 brand" : `${r.brands} brands`}`)
    .join(" · ")
}

/**
 * The booking guard's version of a city pickup: Studio sends it back with "Book pickup" to confirm
 * the brand saw this exact point. A different value (the point moved, or the brand saved its own
 * address meanwhile) refuses the booking, so a rider is never booked to an address the brand
 * didn't see.
 */
export const cityPickupVersion = (s: { cityPointId: string | null; updatedAt: Date | string }) => `${s.cityPointId ?? "none"}:${new Date(s.updatedAt).getTime()}`

/** Whether "Book pickup" may go ahead: always for a brand's own address; for a city point only with the confirmed version. */
export function cityPickupConfirmed(s: { source: string; cityPointId: string | null; updatedAt: Date | string } | null, confirm: string | undefined): boolean {
  if (!s || s.source !== "city_default") return true
  return confirm === cityPickupVersion(s)
}
