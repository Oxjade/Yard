/**
 * The pure parts of funnel events (no server-only, so the tests run them as they are): the device
 * type (or app) from the request headers, the stored page path, and the event row a valid body becomes.
 */
import type { FunnelDevice } from "../../lib/funnel"

/**
 * The app a request came from, or null for a browser. The apps' own networking names itself in the
 * user agent ("Yard/12 CFNetwork/1568.100.1 Darwin/24.0.0" on iPhone, "okhttp/4.12.0" on Android);
 * no browser sends either. A build may say it outright with X-Yard-App: ios or android.
 */
export function appOf(userAgent: string | null, appHeader: string | null = null): "iphone_app" | "android_app" | null {
  if (appHeader === "ios") return "iphone_app"
  if (appHeader === "android") return "android_app"
  const ua = userAgent ?? ""
  if (/^Mozilla\//i.test(ua)) return null
  if (/\bCFNetwork\/[\d.]+ Darwin\//.test(ua)) return "iphone_app"
  if (/^okhttp\//i.test(ua)) return "android_app"
  return null
}

/** What a request came from: one of the apps, else the browser's phone, tablet or desktop. */
export const deviceFrom = (h: Headers): FunnelDevice => appOf(h.get("user-agent"), h.get("x-yard-app")) ?? deviceOf(h.get("user-agent"), h.get("sec-ch-ua-mobile"))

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
