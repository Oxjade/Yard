/**
 * The pure parts of recording activity (no server-only, so the tests run them as they are): reading
 * a batch that may come from any app version, the search words that are kept, what a search names,
 * and price bands.
 */
import { currencies, type CurrencyCode } from "../../config/markets"
import { ACTIVITY_MAX_EVENTS, ACTIVITY_MAX_FEW, ACTIVITY_MAX_QUERY, ACTIVITY_MAX_SECONDS, ACTIVITY_SENT_KINDS, ACTIVITY_SOURCES, type ActivitySentKind, type ActivitySource } from "../../lib/activity"
import { convert } from "../../lib/money"

/** One usable event of a batch. */
export type CleanEvent = {
  kind: ActivitySentKind
  at: Date
  productId: string | null
  brandId: string | null
  query: string | null
  results: number | null
  categorySlug: string | null
  seconds: number | null
  source: ActivitySource | null
}

/** An app that was offline may send what happened up to this long ago; anything older counts as now. */
export const MAX_AGE_MS = 48 * 3600_000
const MAX_AHEAD_MS = 5 * 60_000
const ID = /^[A-Za-z0-9_-]{1,80}$/
const SLUG = /^[a-z0-9-]{1,40}$/

const idOf = (v: unknown) => (typeof v === "string" && ID.test(v) ? v : null)
const wholeOf = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(max, Math.round(v)) : null)

/** The search words as they are kept: one line, trimmed, lower case, at most 80 characters; null when nothing is left. */
export function cleanQuery(v: unknown): string | null {
  if (typeof v !== "string") return null
  const q = v.slice(0, 400).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().toLowerCase()
  return [...q].slice(0, ACTIVITY_MAX_QUERY).join("").trim() || null
}

function whenOf(v: unknown, now: Date): Date {
  const t = typeof v === "string" && v.length <= 40 ? Date.parse(v) : typeof v === "number" ? v : NaN
  if (!Number.isFinite(t) || t > now.getTime() + MAX_AHEAD_MS || t < now.getTime() - MAX_AGE_MS) return now
  return new Date(Math.min(t, now.getTime()))
}

/**
 * The usable events of a batch, at most 50, with at most the last five searches and the last five
 * shares. Anything else in it (an unknown kind, a missing or malformed id, a field this version
 * doesn't know) is skipped or read as empty, never an error, so one bad event can't lose the rest.
 */
export function readBatch(events: readonly unknown[], now = new Date()): CleanEvent[] {
  const out: CleanEvent[] = []
  for (const raw of events.slice(0, ACTIVITY_MAX_EVENTS)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue
    const e = raw as Record<string, unknown>
    const kind = ACTIVITY_SENT_KINDS.find((k) => k === e.kind)
    if (!kind) continue
    const productId = idOf(e.productId)
    const brandId = idOf(e.brandId)
    const query = kind === "search" ? cleanQuery(e.query) : null
    if (kind === "search" ? !query : kind === "share" ? !productId && !brandId : !productId) continue
    out.push({
      kind,
      at: whenOf(e.at, now),
      productId: kind === "search" ? null : productId,
      brandId: kind === "share" ? brandId : null,
      query,
      results: kind === "search" ? wholeOf(e.results, 1_000_000) : null,
      categorySlug: kind === "search" && typeof e.categorySlug === "string" && SLUG.test(e.categorySlug) ? e.categorySlug : null,
      seconds: kind === "product_view" ? wholeOf(e.seconds, ACTIVITY_MAX_SECONDS) : null,
      source: ACTIVITY_SOURCES.find((s) => s === e.source) ?? null,
    })
  }
  const after = (i: number) => out.slice(i + 1).filter((x) => x.kind === out[i].kind).length
  return out.filter((e, i) => (e.kind !== "search" && e.kind !== "share") || after(i) < ACTIVITY_MAX_FEW)
}

const words = (s: string) => ` ${s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `

/** Categories and brands ready to look a search up in: normalised once, not for every search. */
export type SearchIndex = { categories: { id: string; names: string[]; size: number }[]; brands: { id: string; names: string[]; size: number }[] }

/** Prepares the names a search can hit (each entry's own, and its slug or handle), the longest name first. */
export function searchIndex(categories: readonly { slug: string; name: string }[], brands: readonly { id: string; name: string; handle: string }[]): SearchIndex {
  const entry = (id: string, name: string, other: string) => ({ id, names: [...new Set([words(name), words(other)])].filter((w) => w.trim() !== ""), size: name.length })
  const bySize = (a: { size: number }, b: { size: number }) => b.size - a.size
  return { categories: categories.map((c) => entry(c.slug, c.name, c.slug)).sort(bySize), brands: brands.map((b) => entry(b.id, b.name, b.handle)).sort(bySize) }
}

/**
 * The category and brand a search names ("lagos loom shirt" names Lagos Loom; "jewelry" the
 * category). Whole words only, the longest name first, and never a name shorter than three letters
 * unless it is the whole search.
 */
export function searchNames(query: string, index: SearchIndex): { categorySlug: string | null; brandId: string | null } {
  const q = words(query)
  // Every name has a space on each side.
  const named = (w: string) => q === w || (w.length >= 5 && q.includes(w))
  const first = (list: SearchIndex["brands"]) => list.find((x) => x.names.some(named))?.id ?? null
  return { categorySlug: first(index.categories), brandId: first(index.brands) }
}

/** The upper ends of the price bands, in naira: under 15,000, 40,000, 100,000, 250,000, and above. */
export const PRICE_BANDS_NGN = [15_000, 40_000, 100_000, 250_000] as const

/** A piece's price band, 1 (lowest) to 5, at Yard's reference rates; null for a currency Yard doesn't know. */
export function priceBand(priceMinor: number, currency: string): number | null {
  if (!(currency in currencies) || !Number.isFinite(priceMinor)) return null
  const naira = convert(priceMinor, currency as CurrencyCode, "NGN") / 10 ** currencies.NGN.minor
  const i = PRICE_BANDS_NGN.findIndex((top) => naira < top)
  return i === -1 ? PRICE_BANDS_NGN.length + 1 : i + 1
}
