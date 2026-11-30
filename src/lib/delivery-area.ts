import { countries, countryCodes, type CountryCode } from "@/config/markets"

/**
 * Where Yard delivers (docs/APP.md "Delivery area"). One server setting, YARD_DELIVERY_COUNTRIES
 * (default NG), decides it; the server refuses quotes and checkouts for anywhere else and tells the
 * web checkout and the apps through GET /api/checkout/options `deliveryCountries`. Browsing,
 * wishlists, follows and the bag keep working for every market: only the delivery address has to
 * be inside the area. Pure (no "server-only"), so the browser, the server and `tsx --test` share it.
 */

/** Yard's delivery area until the setting says otherwise. */
export const DEFAULT_DELIVERY_COUNTRIES: readonly CountryCode[] = ["NG"]

const isCountryCode = (c: string): c is CountryCode => (countryCodes as string[]).includes(c)

/**
 * YARD_DELIVERY_COUNTRIES, read: comma separated ISO codes from src/config/markets.ts, upper-cased,
 * de-duplicated, in the order given. Unknown codes are dropped (and listed in `invalid`); nothing
 * valid left means the default (Nigeria).
 */
export function parseDeliveryCountries(raw: string | null | undefined): { countries: CountryCode[]; invalid: string[] } {
  const listed = (raw ?? "")
    .split(",")
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean)
  const invalid = listed.filter((c) => !isCountryCode(c))
  const valid = listed.filter(isCountryCode).filter((c, i, a) => a.indexOf(c) === i)
  return { countries: valid.length ? valid : [...DEFAULT_DELIVERY_COUNTRIES], invalid }
}

/** A list from the server (GET /api/checkout/options), checked; missing or empty means the default. */
export function deliveryCountriesFrom(list: readonly string[] | null | undefined): CountryCode[] {
  return parseDeliveryCountries((list ?? []).join(",")).countries
}

/** Country names that take "the" inside a sentence ("within the United Kingdom"). */
const takesArticle = new Set<CountryCode>(["GB", "US"])
const inSentence = (c: CountryCode) => (takesArticle.has(c) ? `the ${countries[c].name}` : countries[c].name)
const andList = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`)

/** "within Nigeria" for one country, "to Nigeria and Ghana" for several. */
export function deliveryAreaPhrase(list: readonly CountryCode[]): string {
  const names = (list.length ? list : DEFAULT_DELIVERY_COUNTRIES).map(inSentence)
  return names.length === 1 ? `within ${names[0]}` : `to ${andList(names)}`
}

/** "Nigeria", "Nigeria or Ghana": where a checkout address has to be. */
export function deliveryAreaNames(list: readonly CountryCode[]): string {
  const names = (list.length ? list : DEFAULT_DELIVERY_COUNTRIES).map(inSentence)
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`
}

/** The reason every refusal gives: "Yard delivers within Nigeria only for now." */
export function deliveryAreaReason(list: readonly CountryCode[]): string {
  return `Yard delivers ${deliveryAreaPhrase(list)} only for now.`
}

/** The short delivery line for the bag and a product page: "Delivers within Nigeria only for now". */
export function deliveryAreaLine(list: readonly CountryCode[]): string {
  return `Delivers ${deliveryAreaPhrase(list)} only for now`
}

/** Whether Yard delivers to this country. */
export function deliversTo(list: readonly string[], country: string): boolean {
  return list.includes(country)
}

/** The country checkout delivers to: the shopper's own when Yard delivers there, else the first in the area. */
export function deliveryCountryFor(country: CountryCode, list: readonly CountryCode[]): CountryCode {
  const area = list.length ? list : DEFAULT_DELIVERY_COUNTRIES
  return area.includes(country) ? country : area[0]
}

/**
 * What the server answers a checkout (or order registration) to a country outside the area:
 * 409 with the reason on the address's country field, before anything is priced, held or charged.
 * Null when Yard delivers there.
 */
export function deliveryRefusal(country: string, list: readonly CountryCode[]): { status: 409; code: "conflict"; message: string; fields: Record<string, string> } | null {
  if (deliversTo(list, country)) return null
  const message = deliveryAreaReason(list)
  return { status: 409, code: "conflict", message, fields: { "shipTo.country": message } }
}
