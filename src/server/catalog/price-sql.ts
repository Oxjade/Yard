import { and, eq, gte, lte, or, type SQL } from "drizzle-orm"
import { currencyCodes, type CurrencyCode } from "@/config/markets"
import { convert, toMajor } from "@/lib/money"
import { isCurrencyCode, priceBoundsIn, type PriceRange } from "@/lib/price-filter"
import { catalogProducts } from "../db/schema/catalog"

/**
 * The catalogue's price filter in SQL. A product's price is its own currency's minor units
 * (catalog_products.price_minor, the price its card shows), so the range (major units of `cur`) is
 * turned into bounds in each catalogue currency and OR'd: one plain comparison per currency, no
 * per-row conversion. A product in a currency Yard doesn't know never matches a price filter.
 */
export function priceRangeSql(range: PriceRange, cur: CurrencyCode): SQL | undefined {
  if (range.min === undefined && range.max === undefined) return undefined
  return or(
    ...currencyCodes.map((code) => {
      const { minMinor, maxMinor } = priceBoundsIn(range, cur, code)
      return and(
        eq(catalogProducts.currency, code),
        minMinor === undefined ? undefined : gte(catalogProducts.priceMinor, minMinor),
        maxMinor === undefined ? undefined : lte(catalogProducts.priceMinor, maxMinor),
      )
    }),
  )
}

/** The `priceRange` facet: the lowest and highest price of a listing, in `cur`. */
export type PriceRangeFacet = {
  currency: CurrencyCode
  /** Minor units of `currency` at Yard's reference rates. */
  minMinor: number
  maxMinor: number
  /** Whole major units containing them (min rounded down, max up): slider bounds. */
  min: number
  max: number
}

/** Folds per-currency lowest and highest prices (minor units of each) into one facet in `cur`. */
export function priceRangeFacet(rows: { currency: string; lo: number | null; hi: number | null }[], cur: CurrencyCode): PriceRangeFacet | null {
  let lo = Infinity
  let hi = -Infinity
  for (const r of rows) {
    if (!isCurrencyCode(r.currency) || r.lo == null || r.hi == null) continue
    lo = Math.min(lo, convert(Number(r.lo), r.currency, cur))
    hi = Math.max(hi, convert(Number(r.hi), r.currency, cur))
  }
  if (!Number.isFinite(lo)) return null
  return { currency: cur, minMinor: lo, maxMinor: hi, min: Math.floor(toMajor(lo, cur)), max: Math.ceil(toMajor(hi, cur)) }
}
