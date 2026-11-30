import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { brandGapMessage, checkoutCountryField, locationElsewhereMessage } from "../components/market/checkout/rules"
import type { QuoteGroupDto } from "./api/contracts/shipping"
import { priceCart } from "./cart"
import { products } from "./data/products"
import {
  deliveryAreaLine,
  deliveryAreaNames,
  deliveryAreaReason,
  deliveryCountriesFrom,
  deliveryCountryFor,
  deliveryRefusal,
  deliversTo,
  parseDeliveryCountries,
} from "./delivery-area"

describe("delivery area: the setting", () => {
  it("defaults to Nigeria", () => {
    assert.deepEqual(parseDeliveryCountries(undefined), { countries: ["NG"], invalid: [] })
    assert.deepEqual(parseDeliveryCountries(""), { countries: ["NG"], invalid: [] })
    assert.deepEqual(parseDeliveryCountries(" , "), { countries: ["NG"], invalid: [] })
  })

  it("reads a comma list, upper-cases, de-duplicates and keeps the order", () => {
    assert.deepEqual(parseDeliveryCountries("ng, gh,NG").countries, ["NG", "GH"])
  })

  it("drops codes that aren't Yard markets, and falls back to Nigeria when nothing valid is left", () => {
    assert.deepEqual(parseDeliveryCountries("NG,XX,CA"), { countries: ["NG"], invalid: ["XX", "CA"] })
    assert.deepEqual(parseDeliveryCountries("XX"), { countries: ["NG"], invalid: ["XX"] })
    assert.deepEqual(parseDeliveryCountries("GH"), { countries: ["GH"], invalid: [] })
  })

  it("treats a missing list from an older server as Nigeria", () => {
    assert.deepEqual(deliveryCountriesFrom(undefined), ["NG"])
    assert.deepEqual(deliveryCountriesFrom([]), ["NG"])
    assert.deepEqual(deliveryCountriesFrom(["NG", "GH"]), ["NG", "GH"])
  })
})

describe("delivery area: the words", () => {
  it("one country reads 'within Nigeria'", () => {
    assert.equal(deliveryAreaReason(["NG"]), "Yard delivers within Nigeria only for now.")
    assert.equal(deliveryAreaLine(["NG"]), "Delivers within Nigeria only for now")
    assert.equal(deliveryAreaNames(["NG"]), "Nigeria")
  })

  it("several read 'to Nigeria and Ghana'", () => {
    assert.equal(deliveryAreaReason(["NG", "GH"]), "Yard delivers to Nigeria and Ghana only for now.")
    assert.equal(deliveryAreaReason(["NG", "GH", "KE"]), "Yard delivers to Nigeria, Ghana and Kenya only for now.")
    assert.equal(deliveryAreaLine(["NG", "GH"]), "Delivers to Nigeria and Ghana only for now")
    assert.equal(deliveryAreaNames(["NG", "GH"]), "Nigeria or Ghana")
  })

  it("takes 'the' where English does", () => {
    assert.equal(deliveryAreaReason(["GB"]), "Yard delivers within the United Kingdom only for now.")
  })

  it("an empty list reads as the default", () => {
    assert.equal(deliveryAreaReason([]), "Yard delivers within Nigeria only for now.")
  })
})

describe("delivery area: the server's refusal", () => {
  it("refuses a checkout outside the area with 409 and the reason on the country field", () => {
    assert.deepEqual(deliveryRefusal("US", ["NG"]), {
      status: 409,
      code: "conflict",
      message: "Yard delivers within Nigeria only for now.",
      fields: { "shipTo.country": "Yard delivers within Nigeria only for now." },
    })
    assert.equal(deliveryRefusal("GH", ["NG"])?.message, "Yard delivers within Nigeria only for now.")
  })

  it("lets Nigeria through unchanged", () => {
    assert.equal(deliveryRefusal("NG", ["NG"]), null)
    assert.equal(deliveryRefusal("GH", ["NG", "GH"]), null)
    assert.equal(deliversTo(["NG"], "NG"), true)
    assert.equal(deliversTo(["NG"], "US"), false)
  })
})

describe("delivery area: checkout's country", () => {
  it("starts on the shopper's country when Yard delivers there, else the first in the area", () => {
    assert.equal(deliveryCountryFor("US", ["NG"]), "NG")
    assert.equal(deliveryCountryFor("NG", ["NG"]), "NG")
    assert.equal(deliveryCountryFor("GH", ["NG", "GH"]), "GH")
    assert.equal(deliveryCountryFor("US", []), "NG")
  })

  it("one country is a fixed value with the note; several are a picker of just those", () => {
    assert.deepEqual(checkoutCountryField(["NG"]), { options: ["NG"], fixed: "NG", note: "Yard delivers within Nigeria only for now." })
    const two = checkoutCountryField(["NG", "GH"])
    assert.deepEqual(two.options, ["NG", "GH"])
    assert.equal(two.fixed, null)
    assert.match(two.note, /^Yard delivers to Nigeria and Ghana only for now\. /)
  })

  it("a brand's own gap inside the area keeps 'doesn't ship to'", () => {
    assert.equal(brandGapMessage("Lagos Uniform", "NG", ["NG"]), "Lagos Uniform doesn't ship to Nigeria. Remove its pieces to continue.")
    assert.equal(brandGapMessage("Lagos Uniform", "NG", ["NG", "GH"]), "Lagos Uniform doesn't ship to Nigeria. Remove its pieces or change the delivery country.")
  })

  it("Use my current location abroad says where Yard delivers instead of 'change the country above'", () => {
    assert.equal(locationElsewhereMessage("US", "NG", ["NG"]), "Your location is in United States, not Nigeria. Yard delivers within Nigeria only for now. Type the delivery address in Nigeria instead.")
    assert.equal(locationElsewhereMessage(null, "NG", ["NG"]), "Your location is outside Nigeria. Yard delivers within Nigeria only for now. Type the delivery address in Nigeria instead.")
    assert.equal(locationElsewhereMessage("GH", "NG", ["NG", "GH"]), "Your location is in Ghana, not Nigeria. Change the country above if you're sending it there, or type your address.")
  })
})

describe("delivery area: the bag", () => {
  const p = products.find((x) => x.status === "published" && x.brandSummary?.forSale !== false && x.variants.length)!
  const line = { productId: p.id, variantId: p.variants[0].id, quantity: 1 } as Parameters<typeof priceCart>[0][number]
  const base = priceCart([line], "US", "USD")
  const group = base.groups[0]
  const quote = (over: Partial<QuoteGroupDto>): Record<string, QuoteGroupDto> => ({
    [group.brand.id]: {
      brandId: group.brand.id,
      brand: { id: group.brand.id, name: group.brand.name, originCity: "Lagos", originCountry: "NG", timeZone: "Africa/Lagos", cutoffLocal: "14:00", workdays: 31 },
      handling: [1, 2],
      subtotal: { amount: group.subtotal, currency: "USD" },
      options: [{ methodId: "none", service: "standard", label: "Standard", available: false, price: { amount: 0, currency: "USD" }, free: false, transit: [0, 0], providerId: "manual", guaranteed: false }],
      unavailable: true,
      quoteToken: "q1.x.y",
      ...over,
    },
  })

  it("outside the area: one friendly line, nothing blocked", () => {
    const bag = priceCart([line], "US", "USD", quote({ reason: "Yard delivers within Nigeria only for now.", outsideDelivery: { countries: ["NG"] } }))
    assert.equal(bag.outsideDelivery, "Delivers within Nigeria only for now")
    assert.equal(bag.blocked.length, 0)
    assert.equal(bag.groups[0].unavailable, false)
    assert.equal(bag.shipping, null)
    assert.equal(bag.notForSaleBlock, null)
  })

  it("a brand's own gap inside the area still blocks with 'Doesn't ship to'", () => {
    const bag = priceCart([line], "NG", "USD", quote({ reason: "Doesn't ship to Nigeria" }))
    assert.equal(bag.outsideDelivery, null)
    assert.equal(bag.blocked.length, 1)
    assert.equal(bag.blocked[0].reason, "Doesn't ship to Nigeria")
  })
})
