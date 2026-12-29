import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { QuoteGroupDto } from "./api/contracts/shipping"
import { priceCart } from "./cart"
import { computeCharges, type ChargesConfig } from "./charges"
import { products } from "./data/products"

/* Promo codes in the bag's arithmetic (checkout only): the same numbers the server charges. */

const config: ChargesConfig = { vatRateBps: 0, buyerFeeBps: 200, buyerFeeMinMinor: 10_000, buyerFeeMaxMinor: 250_000 }
const p = products.find((x) => x.status === "published" && x.brandSummary?.forSale !== false && x.variants.length > 1)!
const lines = [
  { productId: p.id, variantId: p.variants[0].id, quantity: 2 },
  { productId: p.id, variantId: p.variants[1].id, quantity: 1 },
] as Parameters<typeof priceCart>[0]
const before = priceCart(lines, "NG", "NGN", null, undefined, config)
const g = before.groups[0]
const quotes: Record<string, QuoteGroupDto> = {
  [g.brand.id]: {
    brandId: g.brand.id,
    brand: { id: g.brand.id, name: g.brand.name, originCity: "Lagos", originCountry: "NG", timeZone: "Africa/Lagos", cutoffLocal: "14:00", workdays: 31 },
    handling: [1, 2],
    subtotal: { amount: g.subtotal, currency: "NGN" },
    options: [{ methodId: "m", service: "standard", label: "Standard", available: true, price: { amount: 150_000, currency: "NGN" }, free: false, freeOver: { amount: g.subtotal + 1, currency: "NGN" }, transit: [1, 3], providerId: "manual", guaranteed: false }],
    unavailable: false,
    quoteToken: "q1.x.y",
  },
}

describe("the bag with promo codes", () => {
  const discounts = { [lines[0].variantId]: 100_000, [lines[1].variantId]: 25_000 }

  it("keeps the price before the code and takes the discount off the total and the service fee's base", () => {
    const bag = priceCart(lines, "NG", "NGN", quotes, undefined, config, discounts)
    assert.equal(bag.subtotal, before.subtotal)
    assert.equal(bag.discount, 125_000)
    const charged = computeCharges({ itemsMinor: before.subtotal - 125_000, deliveryMinor: 150_000, currency: "NGN", country: "NG", config })
    assert.equal(bag.serviceFee, charged.serviceFeeMinor)
    assert.equal(bag.total, charged.totalMinor)
    assert.equal(bag.totalBeforeShipping, charged.totalMinor - 150_000)
  })

  it("the delivery quote still fits, and its free-delivery limit counts the price before the code", () => {
    const bag = priceCart(lines, "NG", "NGN", quotes, undefined, config, discounts)
    assert.equal(bag.groups[0].shippingKnown, true)
    assert.equal(bag.groups[0].toFreeShipping, 1)
  })

  it("nothing changes without a code, and a line never goes below nothing", () => {
    const plain = priceCart(lines, "NG", "NGN", quotes, undefined, config)
    assert.equal(plain.discount, 0)
    assert.equal(plain.total, priceCart(lines, "NG", "NGN", quotes, undefined, config, {}).total)
    const all = priceCart(lines, "NG", "NGN", quotes, undefined, config, { [lines[0].variantId]: Number.MAX_SAFE_INTEGER })
    assert.equal(all.discount, all.groups[0].lines[0].total)
  })
})
