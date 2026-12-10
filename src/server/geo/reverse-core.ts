import { cities, nearestArea } from "../../lib/around/gazetteer"

/**
 * Reverse geocoding, the pure half ("Use my current location" on the checkout address and the
 * Studio pickup address): coordinate checks, the cache cell, OpenStreetMap Nominatim's answer
 * mapped to Yard's address fields, the gazetteer fallback and the one-request-a-second queue.
 * No I/O and no server-only, so tests run it with fixtures shaped like Nominatim's answers.
 *
 * Nominatim (https://nominatim.org/release-docs/latest/api/Reverse/, usage policy
 * https://operations.osmfoundation.org/policies/nominatim/): GET /reverse?format=jsonv2&lat&lon&addressdetails=1
 * → { display_name, address: { house_number, road, neighbourhood, suburb, quarter, city, town,
 * village, municipality, county, state, postcode, country_code } }, or { error: "Unable to geocode" }.
 */

export type ReverseAddress = {
  /** Street and number, then the area ("12 Bode Thomas Street, Surulere"); null when unknown. */
  line1: string | null
  city: string | null
  /** State / region / county, in the words checkout's lists use ("Lagos", "Federal Capital Territory"). */
  region: string | null
  postcode: string | null
  /** ISO 3166-1 alpha-2, upper case. */
  country: string | null
  /** True when there's no street (only the area or city is known): the shopper must type the street. */
  approximate: boolean
}

/** A finite latitude/longitude pair in range, and not the 0,0 "unknown" placeholder. */
export function validCoords(lat: unknown, lng: unknown): boolean {
  return typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)
}

/** The cache cell size in degrees: 0.0005° is about 55 m of latitude (less of longitude away from the equator). */
export const CELL_DEG = 0.0005

/**
 * The cache cell for a point: coordinates snapped to a 0.0005° grid (about 50 m). Everyone in the
 * same cell shares one answer, and Nominatim is asked about the cell's centre, never the exact fix.
 */
export function cellOf(lat: number, lng: number): { key: string; lat: number; lng: number } {
  const i = Math.round(lat / CELL_DEG)
  const j = Math.round(lng / CELL_DEG)
  // toFixed keeps 0.1 + 0.2 noise out of the request and the key.
  return { key: `${i}:${j}`, lat: Number((i * CELL_DEG).toFixed(4)), lng: Number((j * CELL_DEG).toFixed(4)) }
}

type Json = Record<string, unknown>
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().replace(/\s+/g, " ").slice(0, 120) : null)
const same = (a: string | null, b: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase()

/** Nigeria's states as checkout lists them: Nominatim says "Lagos State", "FCT" or "Federal Capital Territory". */
const NG_STATE_ALIASES: Record<string, string> = { fct: "Federal Capital Territory", abuja: "Federal Capital Territory", "abuja federal capital territory": "Federal Capital Territory", nassarawa: "Nasarawa", "akwa-ibom": "Akwa Ibom" }

/** "Lagos State" → "Lagos", "Greater Accra Region" → "Greater Accra", "FCT" → "Federal Capital Territory". */
export function normaliseRegion(raw: string | null, country: string | null): string | null {
  if (!raw) return null
  const alias = country === "NG" ? NG_STATE_ALIASES[raw.toLowerCase().replace(/[.,]/g, "").trim()] : undefined
  if (alias) return alias
  if (/^federal capital territory$/i.test(raw)) return "Federal Capital Territory"
  const stripped = raw.replace(/\s+(state|region|province|county)$/i, "").trim()
  return stripped || raw
}

/**
 * Nominatim's jsonv2 answer → Yard's address fields. Nigerian addresses: house number + road, then
 * the area (neighbourhood / suburb / quarter) → line1; city / town / village, else the LGA (county)
 * → city; state → region. Null when the answer has no address at all.
 */
export function mapNominatim(json: unknown): ReverseAddress | null {
  const o = json && typeof json === "object" && !Array.isArray(json) ? (json as Json) : null
  if (!o || o.error) return null
  const a = o.address && typeof o.address === "object" ? (o.address as Json) : null
  if (!a) return null
  const country = text(a.country_code)?.toUpperCase() ?? null
  const cc = country && /^[A-Z]{2}$/.test(country) ? country : null
  const road = text(a.road) ?? text(a.pedestrian) ?? text(a.footway) ?? text(a.residential)
  const number = text(a.house_number)
  const town = text(a.city) ?? text(a.town) ?? text(a.village) ?? text(a.municipality)
  // Lagos is often mapped without a city: the LGA (county) is the area people name, and the city is the state's.
  const lga = text(a.county) ?? text(a.state_district)
  const area = text(a.neighbourhood) ?? text(a.suburb) ?? text(a.quarter) ?? text(a.city_district) ?? (town ? null : lga)
  const region = normaliseRegion(text(a.state), cc)
  const city = town ?? (cc === "NG" && region ? (region === "Federal Capital Territory" ? "Abuja" : region) : lga)
  // In Nigeria house numbers go before the street ("12 Bode Thomas Street").
  const street = road ? (number ? `${number} ${road}` : road) : null
  const areaPart = area && !same(area, city) && !same(area, road) ? area : null
  const line1 = [street, areaPart].filter(Boolean).join(", ") || null
  const postcode = text(a.postcode)?.slice(0, 20) ?? null
  if (!line1 && !city && !region && !cc) return null
  return { line1, city, region, postcode, country: cc, approximate: !street }
}

/** States for the gazetteer's Nigerian cities (the gazetteer itself has none), and a few elsewhere. */
const GAZETTEER_REGION: Record<string, string> = {
  lagos: "Lagos", abuja: "Federal Capital Territory", "port-harcourt": "Rivers", ibadan: "Oyo", kano: "Kano", "benin-city": "Edo", enugu: "Enugu", kaduna: "Kaduna",
  calabar: "Cross River", uyo: "Akwa Ibom", owerri: "Imo", abeokuta: "Ogun", ilorin: "Kwara", jos: "Plateau", warri: "Delta", onitsha: "Anambra", asaba: "Delta",
  akure: "Ondo", osogbo: "Osun", aba: "Abia", maiduguri: "Borno", sokoto: "Sokoto", zaria: "Kaduna", yola: "Adamawa", makurdi: "Benue", lokoja: "Kogi", awka: "Anambra",
  "ado-ekiti": "Ekiti", accra: "Greater Accra", kumasi: "Ashanti", tamale: "Northern", takoradi: "Western", "cape-coast": "Central", tema: "Greater Accra", ho: "Volta",
  johannesburg: "Gauteng", pretoria: "Gauteng", "cape-town": "Western Cape", durban: "KwaZulu-Natal", "port-elizabeth": "Eastern Cape", bloemfontein: "Free State",
}

/**
 * Yard's own gazetteer when Nominatim is off or fails: the nearest city (within 40 km) and its
 * neighbourhood as the area. Always approximate, never a street.
 */
export function gazetteerAddress(lat: number, lng: number): ReverseAddress | null {
  const hit = nearestArea(lat, lng, 40)
  if (!hit) return null
  const hood = hit.kind === "neighbourhood" && hit.km <= 5 ? hit.name : null
  const city = hit.city
  return { line1: hood, city: city.name, region: GAZETTEER_REGION[city.slug] ?? null, postcode: null, country: city.country, approximate: true }
}

/** The state a known city is in ("Lagos" → "Lagos", "Port Harcourt" → "Rivers"), or null. */
export function stateForCity(city: string, country: string): string | null {
  const slug = city.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
  const c = cities.find((x) => x.country === country && (x.slug === slug || x.name.toLowerCase() === city.trim().toLowerCase()))
  return c ? (GAZETTEER_REGION[c.slug] ?? null) : null
}

/** Every gazetteer city has a state above: a test checks new cities get one. */
export const gazetteerCitiesWithoutRegion = () => cities.filter((c) => c.country === "NG" && !GAZETTEER_REGION[c.slug]).map((c) => c.slug)

/**
 * At most one call every `gapMs` across the whole process (Nominatim: "an absolute maximum of 1
 * request per second"), in arrival order. A full queue refuses at once (`QueueFull`) instead of
 * making callers wait minutes; the caller falls back to the gazetteer.
 */
export class QueueFull extends Error {
  constructor() {
    super("The geocoder queue is full.")
    this.name = "QueueFull"
  }
}

export function createThrottle(opts: { gapMs: number; maxQueue: number; now?: () => number; sleep?: (ms: number) => Promise<void> }) {
  const now = opts.now ?? Date.now
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  let tail: Promise<unknown> = Promise.resolve()
  let lastStart = -Infinity
  let pending = 0
  return {
    get pending() {
      return pending
    },
    run<T>(fn: () => Promise<T>): Promise<T> {
      if (pending >= opts.maxQueue) return Promise.reject(new QueueFull())
      pending++
      const go = async () => {
        const wait = lastStart + opts.gapMs - now()
        if (wait > 0) await sleep(wait)
        lastStart = now()
        try {
          return await fn()
        } finally {
          pending--
        }
      }
      const p = tail.then(go, go)
      tail = p.catch(() => {})
      return p
    },
  }
}

/** A small TTL + LRU map (Map order is insertion order: a hit is re-inserted). */
export function createLru<V>(max: number, ttlMs: number, now: () => number = Date.now) {
  const m = new Map<string, { v: V; at: number }>()
  return {
    get size() {
      return m.size
    },
    get(k: string): V | undefined {
      const e = m.get(k)
      if (!e) return undefined
      m.delete(k)
      if (now() - e.at > ttlMs) return undefined
      m.set(k, e)
      return e.v
    },
    set(k: string, v: V) {
      m.delete(k)
      m.set(k, { v, at: now() })
      while (m.size > max) m.delete(m.keys().next().value as string)
    },
  }
}

/** YARD_GEOCODER: "nominatim" (default) or "off" (Yard's gazetteer only, no third party asked). */
export function geocoderMode(raw: string | undefined): "nominatim" | "off" {
  const v = (raw ?? "").trim().toLowerCase()
  return v === "off" || v === "none" || v === "false" || v === "0" ? "off" : "nominatim"
}

/** The User-Agent Nominatim's policy asks for: the application and a contact. */
export function nominatimUserAgent(origin: string, supportEmail: string) {
  return `Yard/1.0 (${origin}; ${supportEmail})`
}

export const nominatimUrl = (base: string, lat: number, lng: number) =>
  `${base.replace(/\/+$/, "")}/reverse?format=jsonv2&lat=${lat}&lon=${lng}&addressdetails=1&zoom=18&layer=address`
