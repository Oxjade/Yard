import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { SeoProductInput, SeoShippingOption } from "./json-ld"
import { META_DESCRIPTION_MAX } from "./meta"
import { shippingOptions, type ShippingZoneRow } from "./shipping"
import { brandPageCopy, deliveryLine, placeName, productFacts, productMetaDescription } from "./page-copy"

const now = new Date("2026-11-22T12:00:00Z")
const ng: SeoShippingOption = { countries: ["NG"], rateMinor: 250_000, currency: "NGN", handling: [1, 2], transit: [2, 5] }
const abroad: SeoShippingOption = { countries: ["GH", "GB"], rateMinor: 2_500_000, currency: "NGN", handling: [1, 2], transit: [5, 10] }

const product = (over: Partial<SeoProductInput> = {}): SeoProductInput => ({
  slug: "heavy-hoodie",
  name: "Heavy Hoodie",
  description: "450gsm loopback cotton, imported word for word from the brand's other shop.",
  images: [{ src: "/api/media/m1" }],
  currency: "NGN",
  priceMinor: 4_500_000,
  category: { slug: "streetwear", name: "Streetwear" },
  subcategory: "Hoodies",
  variants: [
    { sku: "HH-S", options: { Size: "S" }, priceMinor: 4_500_000, available: 3 },
    { sku: "HH-M", options: { Size: "M" }, priceMinor: 4_500_000, available: 0 },
  ],
  brand: { name: "Lagos Static", handle: "lagos-static", city: "Lagos", country: "NG" },
  forSale: true,
  releaseAt: null,
  shipping: [ng],
  ...over,
})

describe("places and delivery", () => {
  it("names the country, with the city when there is one", () => {
    assert.equal(placeName("Abuja", "NG"), "Abuja, Nigeria")
    assert.equal(placeName(null, "NG"), "Nigeria")
    assert.equal(placeName("", null), "")
  })
  it("says how fast the brand delivers at home, then how far it reaches", () => {
    assert.equal(deliveryLine([ng], "NG"), "Delivered across Nigeria in 3–7 business days.")
    assert.equal(deliveryLine([ng, abroad], "NG"), "Delivered across Nigeria in 3–7 business days, and to 2 other countries.")
    assert.equal(deliveryLine([abroad], "NG"), "Delivered to Ghana and the United Kingdom.")
    assert.equal(deliveryLine([], "NG"), null)
    // Priced by courier at checkout: the days still read the same.
    assert.equal(deliveryLine([{ ...ng, rateMinor: null }], "NG"), "Delivered across Nigeria in 3–7 business days.")
  })
})

describe("brand storefront copy", () => {
  it("writes an intro from the brand's facts and keeps its own words in the description", () => {
    const c = brandPageCopy({ name: "Ascension", categories: ["Streetwear"], city: "Abuja", country: "NG", productCount: 3, forSale: true, shipping: [ng], ownWords: "Rise Beyond the ordinary" })
    assert.equal(c.title, "Ascension — shop on Yard")
    assert.equal(c.intro, "Shop Ascension on Yard: streetwear from Abuja, Nigeria. 3 pieces, delivered across Nigeria in 3–7 business days.")
    assert.equal(c.description, `${c.intro} Rise Beyond the ordinary`)
    assert.ok(c.description.length <= META_DESCRIPTION_MAX)
  })
  it("never says a brand that isn't selling can be bought, and leaves out facts it doesn't have", () => {
    const c = brandPageCopy({ name: "Oyin", categories: [], productCount: 1, forSale: false, shipping: [ng] })
    assert.equal(c.intro, "Oyin on Yard. 1 piece to browse. Oyin isn't selling on Yard yet.")
    assert.equal(brandPageCopy({ name: "Oyin", categories: [], productCount: 0, forSale: true }).intro, "Shop Oyin on Yard.")
  })
  it("cuts a long description to a snippet", () => {
    const c = brandPageCopy({ name: "Clay", categories: ["Home"], country: "GH", productCount: 12, forSale: true, ownWords: "word ".repeat(80) })
    assert.ok(c.description.length <= META_DESCRIPTION_MAX)
    assert.ok(c.description.startsWith("Shop Clay on Yard: home from Ghana. 12 pieces."))
  })
})

describe("product page copy", () => {
  it("puts Yard's facts before the imported description", () => {
    const d = productMetaDescription(product(), { now })
    assert.ok(d.startsWith("Heavy Hoodie by Lagos Static, hoodies from Lagos, Nigeria. NGN 45,000, in stock. Delivered across Nigeria in 3–7 business days. 450gsm"), d)
    assert.ok(d.length <= META_DESCRIPTION_MAX)
  })
  it("says sold out, and never offers a piece whose brand isn't selling", () => {
    assert.match(productMetaDescription(product({ variants: [{ sku: "A", options: {}, priceMinor: 4_500_000, available: 0 }] }), { now }), /NGN 45,000, sold out\./)
    const off = productMetaDescription(product({ forSale: false }), { now })
    assert.match(off, /NGN 45,000\. Lagos Static isn't selling on Yard yet\./)
    assert.doesNotMatch(off, /Delivered/)
  })
  it("lists the piece's facts, with the shipping origin over the brand's city", () => {
    const facts = productFacts(product({ variants: [{ sku: "A", options: {}, priceMinor: 3_000_000, available: 1 }, { sku: "B", options: {}, priceMinor: 4_500_000, available: 1 }] }), { shipsFrom: { city: "Ikeja", country: "NG" }, now })
    assert.deepEqual(
      facts.map((f) => [f.label, f.value]),
      [
        ["Brand", "Lagos Static"],
        ["Category", "Streetwear › Hoodies"],
        ["Price", "From NGN 30,000"],
        ["Availability", "In stock"],
        ["Ships from", "Ikeja, Nigeria"],
        ["Delivery", "Delivered across Nigeria in 3–7 business days."],
        ["Returns", "At least 7 days on orders delivered in Nigeria"],
      ],
    )
    assert.equal(facts[0].href, "/brands/lagos-static")
    assert.equal(facts[1].href, "/categories/streetwear")
  })
  it("leaves delivery and returns out while the brand isn't selling", () => {
    const labels = productFacts(product({ forSale: false }), { now }).map((f) => f.label)
    assert.deepEqual(labels, ["Brand", "Category", "Price", "Availability", "Ships from"])
  })
})

describe("delivery copy stays inside Yard's delivery area", () => {
  // A brand with zones for Nigeria and Ghana, while Yard delivers within Nigeria only (YARD_DELIVERY_COUNTRIES=NG).
  const zones: ShippingZoneRow[] = [
    { enabled: true, countries: ["NG"], methods: [{ service: "standard", enabled: true, transitMin: 2, transitMax: 5, rates: [{ minSubtotalMinor: 0, amountMinor: 250_000, currency: "NGN" }] }] },
    { enabled: true, countries: ["GH"], methods: [{ service: "standard", enabled: true, transitMin: 5, transitMax: 10, rates: [{ minSubtotalMinor: 0, amountMinor: 2_500_000, currency: "NGN" }] }] },
  ]
  const shipping = shippingOptions(zones, 4_500_000, "NGN", [1, 2], ["NG"])
  const noGhana = (text: string) => assert.ok(!/Ghana|other countr/.test(text), text)

  it("the brand intro and description promise Nigeria only", () => {
    const c = brandPageCopy({ name: "Ascension", categories: ["Streetwear"], city: "Abuja", country: "NG", productCount: 3, forSale: true, shipping })
    assert.equal(c.intro, "Shop Ascension on Yard: streetwear from Abuja, Nigeria. 3 pieces, delivered across Nigeria in 3–7 business days.")
    noGhana(c.description)
  })
  it("the product meta description and facts block promise Nigeria only", () => {
    const p = product({ shipping })
    noGhana(productMetaDescription(p, { now }))
    const facts = productFacts(p, { now })
    assert.equal(facts.find((f) => f.label === "Delivery")?.value, "Delivered across Nigeria in 3–7 business days.")
    facts.forEach((f) => noGhana(f.value))
  })
  it("a brand that only set zones outside the area makes no delivery claim", () => {
    const abroadOnly = shippingOptions([zones[1]], 4_500_000, "NGN", [1, 2], ["NG"])
    assert.deepEqual(abroadOnly, [])
    assert.equal(deliveryLine(abroadOnly, "GH"), null)
    assert.equal(productFacts(product({ shipping: abroadOnly, brand: { name: "Clay", handle: "clay", city: "Accra", country: "GH" } }), { now }).find((f) => f.label === "Delivery"), undefined)
  })
  it("with Ghana added to the area, the same zones say so", () => {
    const both = shippingOptions(zones, 4_500_000, "NGN", [1, 2], ["NG", "GH"])
    assert.equal(deliveryLine(both, "NG"), "Delivered across Nigeria in 3–7 business days, and to Ghana.")
  })
})
