/*
 * Forward geocoding, the pure parts (forward.ts does the calls): an address line → a point, so the
 * courier service gets coordinates and places the address exactly instead of guessing from words.
 * Not "server-only": URLs and parsing only, so the unit tests can import it.
 */

export type ForwardPoint = { lat: number; lng: number; formatted: string | null; precise: boolean }

const inRange = (lat: number, lng: number) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)

/** The cache key: case, spacing and punctuation don't make a new lookup. */
export const forwardKey = (text: string, country: string) => `${country.toUpperCase()}:${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()}`

/** Google Geocoding API, limited to the country (components) and biased to it (region). */
export const googleGeocodeUrl = (text: string, country: string, key: string) =>
  `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(text)}&components=country:${encodeURIComponent(country.toUpperCase())}&region=${encodeURIComponent(country.toLowerCase())}&key=${encodeURIComponent(key)}`

/**
 * The first result's point, or null for ZERO_RESULTS or a malformed answer. `precise` is false
 * when Google only found the area (APPROXIMATE, or a locality / state rather than a place).
 * Other statuses (REQUEST_DENIED, OVER_QUERY_LIMIT…) throw: the key or the quota needs a look.
 */
export function mapGoogleGeocode(json: unknown): ForwardPoint | null {
  const j = json as { status?: string; error_message?: string; results?: { formatted_address?: string; types?: string[]; geometry?: { location?: { lat?: number; lng?: number }; location_type?: string } }[] }
  if (j?.status === "ZERO_RESULTS") return null
  if (j?.status !== "OK") throw new Error(`Google geocoding answered ${j?.status ?? "nothing"}${j?.error_message ? `: ${j.error_message}` : ""}`)
  const r = j.results?.[0]
  const lat = Number(r?.geometry?.location?.lat)
  const lng = Number(r?.geometry?.location?.lng)
  if (!r || !inRange(lat, lng)) return null
  const broad = (r.types ?? []).some((t) => t === "country" || t === "administrative_area_level_1" || t === "administrative_area_level_2" || t === "locality")
  return { lat, lng, formatted: r.formatted_address ?? null, precise: r.geometry?.location_type !== "APPROXIMATE" && !broad }
}

/** Nominatim search (OpenStreetMap), one result, limited to the country. */
export const nominatimSearchUrl = (base: string, text: string, country: string) =>
  `${base.replace(/\/+$/, "")}/search?format=jsonv2&limit=1&countrycodes=${encodeURIComponent(country.toLowerCase())}&q=${encodeURIComponent(text)}`

export function mapNominatimSearch(json: unknown): ForwardPoint | null {
  const r = Array.isArray(json) ? (json[0] as { lat?: string; lon?: string; display_name?: string; addresstype?: string; place_rank?: number } | undefined) : undefined
  const lat = Number(r?.lat)
  const lng = Number(r?.lon)
  if (!r || !inRange(lat, lng)) return null
  // place_rank: 16 is a city, 26+ a street or a building.
  return { lat, lng, formatted: r.display_name ?? null, precise: (r.place_rank ?? 0) >= 26 }
}
