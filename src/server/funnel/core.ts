/**
 * The pure parts of funnel events (no server-only, so the tests run them as they are): the device
 * type from the request headers, the stored page path, and the event row a valid body becomes.
 */
import type { FunnelDevice } from "../../lib/funnel"

/** phone, tablet or desktop, from the user agent (and Sec-CH-UA-Mobile when the browser sends it). */
export function deviceOf(userAgent: string | null, chMobile: string | null = null): FunnelDevice {
  const ua = userAgent ?? ""
  if (/iPad|Tablet|PlayBook|Silk|Kindle/i.test(ua)) return "tablet"
  // Android tablets leave "Mobile" out of the user agent; Android phones include it.
  if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return "tablet"
  if (chMobile === "?1") return "phone"
  if (/Mobi|iPhone|iPod|Android|Windows Phone|Opera Mini/i.test(ua)) return "phone"
  return "desktop"
}

/** The page's path only (no query, no fragment, no host), at most 120 characters, or null. */
export function cleanPath(path: string | undefined | null): string | null {
  if (!path || typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) return null
  const bare = path.split(/[?#]/)[0]
  if (!/^\/[A-Za-z0-9/_\-.~%]*$/.test(bare)) return null
  return bare.slice(0, 120)
}
