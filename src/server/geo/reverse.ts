import "server-only"
import { getEnv } from "../env"
import { log } from "../log"
import { cellOf, createLru, createThrottle, gazetteerAddress, geocoderMode, mapNominatim, nominatimUrl, nominatimUserAgent, QueueFull, type ReverseAddress } from "./reverse-core"

/**
 * POST /api/geo/reverse's engine: a device location → an address to prefill (checkout's delivery
 * address, Studio's courier pickup address). Free first: OpenStreetMap Nominatim, asked at most once
 * a second for the whole server, about the ~50 m cell's centre rather than the exact fix, with an
 * identifying User-Agent (their usage policy). Answers are cached per cell, so repeat taps and
 * neighbours cost nothing. Nominatim off (YARD_GEOCODER=off), busy or failing → Yard's gazetteer
 * (city and neighbourhood only). Coordinates are never logged.
 */

export const NOMINATIM_BASE = "https://nominatim.openstreetmap.org"
const TIMEOUT_MS = 6_000
/** A street's name and number barely change: a week per cell, up to 20,000 cells (a few MB). */
const cache = createLru<ReverseAddress | null>(20_000, 7 * 86_400_000)
/** 1.1 s between calls (policy: at most 1/s); 20 waiting at most (~22 s), then the gazetteer answers. */
export const nominatimThrottle = createThrottle({ gapMs: 1_100, maxQueue: 20 })
const inflight = new Map<string, Promise<ReverseAddress | null>>()

export function userAgent() {
  const origin = getEnv().publicOrigin
  let host = "yard.example"
  try {
    host = new URL(origin).hostname.replace(/^www\./, "")
  } catch {
    /* keep the placeholder */
  }
  const support = (process.env.YARD_SUPPORT_EMAIL ?? "").trim() || `support@${host}`
  return nominatimUserAgent(origin, support)
}

async function askNominatim(lat: number, lng: number): Promise<ReverseAddress | null> {
  return nominatimThrottle.run(async () => {
    const res = await fetch(nominatimUrl(NOMINATIM_BASE, lat, lng), {
      headers: { "User-Agent": userAgent(), Accept: "application/json", "Accept-Language": "en" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    })
    if (!res.ok) throw new Error(`Nominatim answered ${res.status}`)
    return mapNominatim(await res.json())
  })
}

export type ReverseResult = ReverseAddress & { source: "nominatim" | "gazetteer" }

/** The address at a point, or null when neither Nominatim nor the gazetteer knows the place. */
export async function reverseGeocode(lat: number, lng: number): Promise<ReverseResult | null> {
  const cell = cellOf(lat, lng)
  const fallback = (): ReverseResult | null => {
    const g = gazetteerAddress(lat, lng)
    return g ? { ...g, source: "gazetteer" } : null
  }
  if (geocoderMode(process.env.YARD_GEOCODER) === "off") return fallback()

  const cached = cache.get(cell.key)
  if (cached !== undefined) return cached ? { ...cached, source: "nominatim" } : fallback()

  let p = inflight.get(cell.key)
  if (!p) {
    p = askNominatim(cell.lat, cell.lng)
      .then((r) => {
        cache.set(cell.key, r)
        return r
      })
      .finally(() => inflight.delete(cell.key))
    inflight.set(cell.key, p)
  }
  try {
    const r = await p
    // Nominatim knew nothing here (sea, desert): the gazetteer may still name the city.
    return r ? { ...r, source: "nominatim" } : fallback()
  } catch (e) {
    // Not cached: the next tap tries Nominatim again. No coordinates in the log.
    if (e instanceof QueueFull) log.once("geo:reverse-busy", "warn", "[yard] geo: reverse geocoder queue full, answering from the gazetteer")
    else log.warn(`[yard] geo: Nominatim reverse lookup failed, answering from the gazetteer: ${e instanceof Error ? e.message : String(e)}`)
    return fallback()
  }
}
