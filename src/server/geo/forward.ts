import "server-only"
import { log } from "../log"
import { createLru, geocoderMode, QueueFull } from "./reverse-core"
import { forwardKey, googleGeocodeUrl, mapGoogleGeocode, mapNominatimSearch, nominatimSearchUrl, type ForwardPoint } from "./forward-core"
import { NOMINATIM_BASE, nominatimThrottle, userAgent } from "./reverse"

/**
 * An address line → a point (forward-core.ts), so Shipbubble gets coordinates with the words.
 * Google Geocoding when GOOGLE_MAPS_API_KEY is set (10,000 free lookups a month, then about $5 per
 * 1,000), else OpenStreetMap Nominatim (free; at most one call a second for the whole server,
 * shared with reverse.ts). Answers, misses included, are cached a week per address, so cost
 * follows new addresses, not traffic. Never throws: no point is just no point. Addresses are
 * never logged.
 *
 * `maxWaitMs` (checkout): how long the caller waits. Past it the answer is null for this request,
 * while the lookup carries on and is cached, so the shopper's next price check has the point.
 * Nominatim's one-a-second queue never holds delivery prices up for longer than that.
 */

const TIMEOUT_MS = 5_000
const cache = createLru<ForwardPoint | null>(20_000, 7 * 86_400_000)
const inflight = new Map<string, Promise<ForwardPoint | null>>()

export const googleMapsKey = () => (process.env.GOOGLE_MAPS_API_KEY ?? "").trim()

async function ask(text: string, country: string, key: string): Promise<ForwardPoint | null> {
  if (key) {
    const res = await fetch(googleGeocodeUrl(text, country, key), { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" })
    if (!res.ok) throw new Error(`Google geocoding answered HTTP ${res.status}`)
    return mapGoogleGeocode(await res.json())
  }
  return nominatimThrottle.run(async () => {
    const res = await fetch(nominatimSearchUrl(NOMINATIM_BASE, text, country), {
      headers: { "User-Agent": userAgent(), Accept: "application/json", "Accept-Language": "en" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    })
    if (!res.ok) throw new Error(`Nominatim answered ${res.status}`)
    return mapNominatimSearch(await res.json())
  })
}

export async function forwardGeocode(text: string, country: string, opts: { maxWaitMs?: number } = {}): Promise<ForwardPoint | null> {
  // Tests never reach a third party (the courier tests run against a local mock).
  if (process.env.NODE_ENV === "test") return null
  const key = googleMapsKey()
  if (!key && geocoderMode(process.env.YARD_GEOCODER) === "off") return null
  if (!text.trim()) return null
  const k = `${key ? "g" : "n"}:${forwardKey(text, country)}`
  const cached = cache.get(k)
  if (cached !== undefined) return cached
  let p = inflight.get(k)
  if (!p) {
    p = ask(text, country, key)
      .then((r) => {
        cache.set(k, r)
        return r
      })
      .finally(() => inflight.delete(k))
    inflight.set(k, p)
  }
  try {
    if (!opts.maxWaitMs) return await p
    const wait = opts.maxWaitMs
    // Past the wait: null now; the lookup still finishes (its failure logged once below) and caches.
    p.catch(() => undefined)
    return await Promise.race([p, new Promise<null>((resolve) => setTimeout(() => resolve(null), wait).unref?.())])
  } catch (e) {
    if (e instanceof QueueFull) log.once("geo:forward-busy", "warn", "[yard] geo: forward geocoder queue full, going without a point")
    else log.once(`geo:forward-failed:${key ? "google" : "nominatim"}`, "warn", `[yard] geo: forward geocoding failed, going without a point: ${e instanceof Error ? e.message : String(e)}`)
    return null
  }
}
