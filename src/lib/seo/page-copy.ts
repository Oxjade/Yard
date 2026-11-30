/**
 * The words a brand storefront and a product page add for search engines, written from facts Yard
 * holds (category, city and country, number of pieces, the brand's own delivery zones and times,
 * price and availability), so every page carries text of its own beyond the brand's tagline or a
 * description imported from the brand's other shop. Honest by construction: a sentence is only
 * written when its fact is known, and nothing here promises what the payment setup doesn't do.
 * Pure (relative imports only), so `tsx --test` checks it.
 */
import { countries } from "../../config/markets"
import { availabilityOf, categoryPath, priceLabel, type SeoProductInput, type SeoShippingOption } from "./json-ld"
import { META_DESCRIPTION_MAX } from "./meta"
import { yardPolicies } from "./policies"
import { plainText } from "./url"

/** "Nigeria" for "NG"; an unknown code as it is. */
export const countryName = (code: string | null | undefined) => (code ? (countries[code as keyof typeof countries]?.name ?? code) : "")

/** "Abuja, Nigeria", "Nigeria", "Abuja" or "". */
export function placeName(city: string | null | undefined, country: string | null | undefined) {
  return [city?.trim(), countryName(country?.trim())].filter(Boolean).join(", ")
}

/** A country as it reads mid-sentence: "the United Kingdom", "Nigeria". */
const inSentence = (code: string | null | undefined) => (code === "GB" || code === "US" ? `the ${countryName(code)}` : countryName(code))

const andList = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`)

const dayRange = (min: number, max: number) => (min === max ? `${min} business day${min === 1 ? "" : "s"}` : `${min}–${max} business days`)

/**
 * Where and how fast the brand delivers, from its own zones (shippingOptions): the zone that covers
 * its home country first ("Delivered across Nigeria in 3–7 business days"), then how many other
 * countries it reaches. Null when the brand set no delivery zone with a rate.
 */
export function deliveryLine(options: SeoShippingOption[] | undefined, homeCountry: string | null | undefined): string | null {
  const list = options ?? []
  if (!list.length) return null
  const home = homeCountry ? list.find((o) => o.countries.includes(homeCountry)) : undefined
  const others = new Set(list.flatMap((o) => o.countries).filter((c) => c !== homeCountry))
  const abroad = others.size ? others.size === 1 ? inSentence([...others][0]) : `${others.size} other countries` : ""
  if (home) {
    const days = dayRange(home.handling[0] + home.transit[0], home.handling[1] + home.transit[1])
    return `Delivered across ${inSentence(homeCountry)} in ${days}${abroad ? `, and to ${abroad}` : ""}.`
  }
  return `Delivered to ${andList([...others].slice(0, 3).map(inSentence))}${others.size > 3 ? ` and ${others.size - 3} more` : ""}.`
}

/** Cut joined sentences to one meta description, at a word boundary. */
const snippet = (...parts: (string | null | undefined)[]) => plainText(parts.filter((p) => p?.trim()).join(" "), META_DESCRIPTION_MAX)

/* ---------- Brand storefront ---------- */

export type BrandPageFacts = {
  name: string
  /** Category names, most important first ("Streetwear", "Fashion"). */
  categories: string[]
  city?: string | null
  country?: string | null
  /** Public pieces the storefront lists. */
  productCount: number
  /** False while the brand isn't selling yet (a founding brand not claimed yet). */
  forSale: boolean
  /** The brand's own delivery options (shippingOptions), for "Delivered across Nigeria in …". */
  shipping?: SeoShippingOption[]
  /** The brand's own words (tagline or intro): kept after Yard's facts. */
  ownWords?: string | null
}

/**
 * The storefront's intro, its meta description and its title:
 * "Shop Ascension on Yard: streetwear from Abuja, Nigeria. 3 pieces, delivered across Nigeria in 3–7 business days."
 */
export function brandPageCopy(b: BrandPageFacts): { title: string; intro: string; description: string } {
  const what = b.categories.length ? andList(b.categories.slice(0, 3).map((c) => c.toLowerCase())) : ""
  const where = placeName(b.city, b.country)
  const about = [what, where ? `from ${where}` : ""].filter(Boolean).join(" ")
  const lead = b.forSale ? `Shop ${b.name} on Yard` : `${b.name} on Yard`
  const first = `${lead}${about ? `: ${about}` : ""}.`
  const pieces = b.productCount > 0 ? `${b.productCount} ${b.productCount === 1 ? "piece" : "pieces"}` : ""
  let second = ""
  if (!b.forSale) second = `${pieces ? `${pieces} to browse. ` : ""}${b.name} isn't selling on Yard yet.`
  else {
    const delivery = deliveryLine(b.shipping, b.country)
    const lower = delivery ? delivery.charAt(0).toLowerCase() + delivery.slice(1) : ""
    second = pieces && lower ? `${pieces}, ${lower}` : pieces ? `${pieces}.` : (delivery ?? "")
  }
  const intro = [first, second].filter(Boolean).join(" ")
  const own = plainText(b.ownWords, 400)
  return { title: `${b.name} — shop on Yard`, intro, description: snippet(intro, own) }
}

/* ---------- Product ---------- */

const availabilityWords: Record<ReturnType<typeof availabilityOf>, string> = { InStock: "In stock", OutOfStock: "Sold out", PreOrder: "Pre-order: opens soon" }

export type ProductFact = { label: string; value: string; href?: string }

/** "NGN 45,000" or "From NGN 30,000" when variants are priced differently. */
function priceText(p: SeoProductInput) {
  const prices = p.variants.length ? p.variants.map((v) => v.priceMinor) : [p.priceMinor]
  const low = Math.min(...prices)
  return `${low === Math.max(...prices) ? "" : "From "}${priceLabel(low, p.currency)}`
}

/** Whether the piece can be bought now, as words: in stock, sold out, pre-order, or not selling yet. */
export function availabilityText(p: SeoProductInput, now = new Date()) {
  if (!p.forSale) return `${p.brand.name} isn't selling on Yard yet`
  const total = p.variants.reduce((n, v) => n + Math.max(0, v.available), 0)
  return availabilityWords[availabilityOf(p, p.variants.length ? total : 1, now)]
}

/**
 * "About this piece on Yard": the facts a product page shows under the buy box (brand, category,
 * price, availability, where it ships from, delivery and returns), server-rendered so the page holds
 * Yard's own text beside the brand's description. `shipsFrom` is the brand's shipping origin when it
 * set one, else its city and country.
 */
export function productFacts(p: SeoProductInput, opts: { shipsFrom?: { city?: string | null; country?: string | null } | null; brandHref?: string; now?: Date } = {}): ProductFact[] {
  const from = placeName(opts.shipsFrom?.city ?? p.brand.city, opts.shipsFrom?.country ?? p.brand.country)
  const home = opts.shipsFrom?.country ?? p.brand.country
  const delivery = p.forSale ? deliveryLine(p.shipping, home) : null
  const r = yardPolicies.returns
  const facts: ProductFact[] = [
    { label: "Brand", value: p.brand.name, href: opts.brandHref ?? `/brands/${encodeURIComponent(p.brand.handle)}` },
    { label: "Category", value: categoryPath(p.category, p.subcategory).replace(" > ", " › "), href: `/categories/${encodeURIComponent(p.category.slug)}` },
    { label: "Price", value: priceText(p) },
    { label: "Availability", value: availabilityText(p, opts.now) },
  ]
  if (from) facts.push({ label: "Ships from", value: from })
  if (delivery) facts.push({ label: "Delivery", value: delivery })
  if (p.forSale) facts.push({ label: "Returns", value: `At least ${r.days} days on orders delivered in ${r.countryName}`, href: r.path })
  return facts
}

/**
 * The product's meta description: Yard's facts first, then the start of the brand's own words.
 * "Heavy Hoodie by Lagos Static, streetwear from Lagos, Nigeria. NGN 45,000, in stock. Delivered
 * across Nigeria in 3–7 business days. 450gsm loopback cotton…"
 */
export function productMetaDescription(p: SeoProductInput, opts: { shipsFrom?: { city?: string | null; country?: string | null } | null; now?: Date } = {}) {
  const where = placeName(opts.shipsFrom?.city ?? p.brand.city, opts.shipsFrom?.country ?? p.brand.country)
  const what = (p.subcategory || p.category.name).toLowerCase()
  const first = `${p.name} by ${p.brand.name}, ${what}${where ? ` from ${where}` : ""}.`
  const avail = availabilityText(p, opts.now)
  const second = p.forSale ? `${priceText(p)}, ${avail.charAt(0).toLowerCase()}${avail.slice(1)}.` : `${priceText(p)}. ${avail}.`
  const delivery = p.forSale ? deliveryLine(p.shipping, opts.shipsFrom?.country ?? p.brand.country) : null
  return snippet(first, second, delivery, plainText(p.description, 400))
}
