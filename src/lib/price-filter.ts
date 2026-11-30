import { currencies, currencyCodes, type CurrencyCode } from "@/config/markets"
import { formatMoney, toMinor } from "@/lib/money"

/**
 * The shop's price filter, shared by the website, the catalogue API and (through docs/APP.md) the
 * apps. A filter is a range in major units of one currency ("₦10,000 to ₦25,000"). A product is in
 * it when its price, converted to that currency at Yard's reference rates (src/config/markets via
 * lib/money), is within the range, both ends included. Pure: it runs on the server and in the
 * browser.
 */

/** The highest bound a filter takes, in major units (any currency). */
export const PRICE_FILTER_MAX_MAJOR = 1_000_000_000

/** The currency a price filter is in when none is named: the default shopper currency. */
export const PRICE_FILTER_DEFAULT_CURRENCY: CurrencyCode = "NGN"

export type PriceRange = { min?: number; max?: number }

export const isCurrencyCode = (value: string): value is CurrencyCode => (currencyCodes as string[]).includes(value)

/** Floating error in the rate arithmetic, well under one minor unit. */
const EPS = 1e-6

/**
 * A range in major units of `from` as minor-unit bounds in `to`: the smallest and largest amount in
 * `to` whose value in `from` is within the range. The lower bound rounds up and the upper rounds
 * down, so a price just outside the range never slips in through rounding. In one currency it is
 * exact (₦10,000 → 1,000,000 kobo).
 */
export function priceBoundsIn(range: PriceRange, from: CurrencyCode, to: CurrencyCode): { minMinor?: number; maxMinor?: number } {
  const scale = 10 ** currencies[to].minor
  const rate = from === to ? 1 : currencies[to].perUsd / currencies[from].perUsd
  return {
    minMinor: range.min === undefined ? undefined : Math.max(0, Math.ceil(range.min * rate * scale - EPS)),
    maxMinor: range.max === undefined ? undefined : Math.floor(range.max * rate * scale + EPS),
  }
}

/** Whether a price (minor units of its own currency) is in a range given in major units of `cur`. */
export function priceInRange(amountMinor: number, currency: CurrencyCode, range: PriceRange, cur: CurrencyCode) {
  const { minMinor, maxMinor } = priceBoundsIn(range, cur, currency)
  return (minMinor === undefined || amountMinor >= minMinor) && (maxMinor === undefined || amountMinor <= maxMinor)
}

/** A range in major units of `from` as major units of `to`, rounded outwards to whole units for display. */
export function convertRange(range: PriceRange, from: CurrencyCode, to: CurrencyCode): PriceRange {
  if (from === to) return range
  const rate = currencies[to].perUsd / currencies[from].perUsd
  return {
    min: range.min === undefined ? undefined : Math.floor(range.min * rate + EPS),
    max: range.max === undefined ? undefined : Math.ceil(range.max * rate - EPS),
  }
}

/* ---------- presets ---------- */

/** The preset edges in naira: under ₦10k, ₦10k–25k, ₦25k–50k, ₦50k and up. */
const NGN_EDGES = [10_000, 25_000, 50_000]
/** Round numbers a preset edge snaps to (times a power of ten). */
const NICE = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]

/** The round number nearest `n` (by ratio): 6.58 → 6, 16.4 → 15, 993 → 1000. */
export function niceRound(n: number) {
  if (!(n > 0)) return 0
  const pow = 10 ** Math.floor(Math.log10(n))
  let best = NICE[0] * pow
  for (const k of NICE) if (Math.abs(Math.log((k * pow) / n)) < Math.abs(Math.log(best / n))) best = k * pow
  return best
}

/**
 * The four quick ranges for a currency, in its major units. Naira keeps its own round edges; any
 * other currency gets the same edges converted and snapped to round numbers (≈ $6, $15, $30), so
 * every shopper is offered the same bands of the same catalogue.
 */
export function pricePresets(currency: CurrencyCode): PriceRange[] {
  const edges: number[] = []
  for (const edge of NGN_EDGES) {
    const converted = currency === "NGN" ? edge : niceRound((edge / currencies.NGN.perUsd) * currencies[currency].perUsd)
    if (converted > (edges.at(-1) ?? 0)) edges.push(converted)
  }
  return [{ max: edges[0] }, ...edges.slice(1).map((max, i) => ({ min: edges[i], max })), { min: edges.at(-1) }]
}

/* ---------- labels ---------- */

/** One bound, short: "₦10K", "$15", "£2.50". */
export function priceBoundLabel(major: number, currency: CurrencyCode) {
  return formatMoney(toMinor(major, currency), currency, { compact: major >= 1000 })
}

/**
 * The label of a range in `currency`: "Under ₦10K" (a preset's open bottom), "₦10K–₦25K",
 * "₦50K+", or for a typed range "Up to ₦8K" / "From ₦12K".
 */
export function priceRangeLabel(range: PriceRange, currency: CurrencyCode) {
  const { min, max } = range
  if (min !== undefined && max !== undefined) return `${priceBoundLabel(min, currency)}–${priceBoundLabel(max, currency)}`
  const preset = pricePresets(currency)
  if (max !== undefined) return preset.some((p) => p.min === undefined && p.max === max) ? `Under ${priceBoundLabel(max, currency)}` : `Up to ${priceBoundLabel(max, currency)}`
  if (min !== undefined) return preset.some((p) => p.max === undefined && p.min === min) ? `${priceBoundLabel(min, currency)}+` : `From ${priceBoundLabel(min, currency)}`
  return ""
}

/* ---------- parsing ---------- */

/**
 * One bound as typed in a URL or a field: digits with an optional decimal part (at most the
 * currency's minor digits), thousands separators and spaces ignored. Undefined when empty;
 * null when malformed, negative or above the cap.
 */
export function parsePriceBound(value: string | null | undefined, currency: CurrencyCode): number | undefined | null {
  if (value == null) return undefined
  const v = value.replace(/[\s,_]/g, "")
  if (v === "") return undefined
  const minorDigits = currencies[currency].minor
  const re = minorDigits ? new RegExp(`^\\d{1,10}(?:\\.\\d{1,${minorDigits}})?$`) : /^\d{1,10}$/
  if (!re.test(v)) return null
  const n = Number(v)
  return Number.isFinite(n) && n <= PRICE_FILTER_MAX_MAJOR ? n : null
}
