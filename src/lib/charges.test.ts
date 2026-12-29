import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { convert } from "./money"
import { bpsHalfUp, chargesConfigFrom, computeCharges, DEFAULT_CHARGES, retiredVatLine, serviceFeeFor, splitProRata, vatApplies, vatForPartialRefund, vatLabel, vatNote } from "./charges"

/** VAT switched on (YARD_VAT_BPS=750), as it was for orders placed before it was turned off. */
const cfg = { ...DEFAULT_CHARGES, vatRateBps: 750 }

describe("checkout charges: VAT and the buyer service fee", () => {
  it("charges no VAT by default: ₦25,000 item + ₦3,000 delivery to Lagos is items, delivery and the fee", () => {
    const c = computeCharges({ itemsMinor: 2_500_000, deliveryMinor: 300_000, currency: "NGN", country: "NG", config: DEFAULT_CHARGES })
    assert.equal(DEFAULT_CHARGES.vatRateBps, 0)
    assert.equal(c.vatMinor, 0)
    assert.equal(c.vatRateBps, 0)
    assert.equal(c.totalMinor, 2_850_000)
    // And the bag and checkout have nothing to say about it.
    for (const applies of [true, false]) assert.equal(vatNote(applies, DEFAULT_CHARGES.vatRateBps), null)
  })

  it("prices the worked example with VAT on: ₦25,000 item + ₦3,000 delivery to Lagos", () => {
    const c = computeCharges({ itemsMinor: 2_500_000, deliveryMinor: 300_000, currency: "NGN", country: "NG", config: cfg })
    assert.equal(c.serviceFeeMinor, 50_000) // 2% = ₦500
    assert.equal(c.vatRateBps, 750)
    assert.equal(c.vatMinor, 191_250) // 7.5% of (₦25,000 + ₦500) = ₦1,912.50; delivery not in the base
    assert.equal(c.totalMinor, 2_500_000 + 300_000 + 50_000 + 191_250)
  })

  it("rounds half up, once per line", () => {
    assert.equal(bpsHalfUp(1, 5000), 1) // 0.5 → 1
    assert.equal(bpsHalfUp(3, 5000), 2) // 1.5 → 2
    assert.equal(bpsHalfUp(1, 4999), 0)
    assert.equal(bpsHalfUp(1_000_001, 750), 75_000) // 75000.075 → 75000
    assert.equal(bpsHalfUp(1_000_007, 750), 75_001) // 75000.525 → 75001
    // VAT on items + fee, rounded on the sum (not per part)
    const c = computeCharges({ itemsMinor: 1_234_567, deliveryMinor: 0, currency: "NGN", country: "NG", config: cfg })
    assert.equal(c.serviceFeeMinor, 24_691) // 24691.34 → 24691
    assert.equal(c.vatMinor, bpsHalfUp(1_234_567 + 24_691, 750)) // 94444.35 → 94444
    assert.equal(c.vatMinor, 94_444)
    assert.ok(Number.isInteger(c.totalMinor))
  })

  it("stays exact for very large amounts", () => {
    assert.equal(bpsHalfUp(9_000_000_000_000_000, 750), 675_000_000_000_000)
  })

  it("clamps the fee to the minimum and the maximum", () => {
    assert.equal(serviceFeeFor(100_000, "NGN", cfg), 10_000) // ₦1,000 × 2% = ₦20 → ₦100 min
    assert.equal(serviceFeeFor(500_000, "NGN", cfg), 10_000) // exactly the min
    assert.equal(serviceFeeFor(12_500_000, "NGN", cfg), 250_000) // exactly the max
    assert.equal(serviceFeeFor(50_000_000, "NGN", cfg), 250_000) // ₦500,000 × 2% = ₦10,000 → ₦2,500 max
    assert.equal(serviceFeeFor(0, "NGN", cfg), 0) // nothing bought, no fee
  })

  it("converts the NGN min/max into the checkout currency", () => {
    const minUsd = convert(10_000, "NGN", "USD")
    const maxUsd = convert(250_000, "NGN", "USD")
    assert.equal(serviceFeeFor(100, "USD", cfg), minUsd)
    assert.equal(serviceFeeFor(10_000_000, "USD", cfg), maxUsd)
    assert.equal(serviceFeeFor(5_000, "USD", cfg), Math.min(maxUsd, Math.max(minUsd, 100))) // $50 × 2% = $1
  })

  it("charges VAT only for delivery in Nigeria in NGN", () => {
    assert.equal(vatApplies("NG", "NGN", cfg), true)
    assert.equal(vatApplies("GH", "NGN", cfg), false)
    assert.equal(vatApplies("NG", "USD", cfg), false)
    assert.equal(vatApplies(null, "NGN", cfg), false)
    const gh = computeCharges({ itemsMinor: 10_000, deliveryMinor: 2_000, currency: "GHS", country: "GH", config: cfg })
    assert.equal(gh.vatMinor, 0)
    assert.equal(gh.vatRateBps, 0)
    assert.equal(gh.totalMinor, 10_000 + 2_000 + gh.serviceFeeMinor)
  })

  it("store pickup: no delivery, same VAT rule", () => {
    const c = computeCharges({ itemsMinor: 2_500_000, deliveryMinor: 0, currency: "NGN", country: "NG", config: cfg })
    assert.equal(c.vatMinor, 191_250)
    assert.equal(c.totalMinor, 2_741_250)
  })

  it("turns each charge off at 0", () => {
    const noVat = computeCharges({ itemsMinor: 2_500_000, deliveryMinor: 300_000, currency: "NGN", country: "NG", config: { ...cfg, vatRateBps: 0 } })
    assert.equal(noVat.vatMinor, 0)
    assert.equal(noVat.vatRateBps, 0)
    assert.equal(noVat.serviceFeeMinor, 50_000)
    const noFee = computeCharges({ itemsMinor: 2_500_000, deliveryMinor: 300_000, currency: "NGN", country: "NG", config: { ...cfg, buyerFeeBps: 0 } })
    assert.equal(noFee.serviceFeeMinor, 0)
    assert.equal(noFee.vatMinor, 187_500) // VAT on the items alone
    const neither = computeCharges({ itemsMinor: 2_500_000, deliveryMinor: 300_000, currency: "NGN", country: "NG", config: { ...cfg, buyerFeeBps: 0, vatRateBps: 0 } })
    assert.equal(neither.totalMinor, 2_800_000)
  })

  it("splits across brand orders with parts that sum exactly", () => {
    assert.deepEqual(splitProRata(100, [1, 1, 1]), [34, 33, 33])
    assert.deepEqual(splitProRata(10, [3, 3, 4]), [3, 3, 4])
    assert.deepEqual(splitProRata(50_000, [2_000_000, 500_000]), [40_000, 10_000])
    assert.deepEqual(splitProRata(7, [0, 0]), [7, 0])
    assert.deepEqual(splitProRata(0, [5, 6]), [0, 0])
    assert.deepEqual(splitProRata(1, [1, 3]), [0, 1]) // the larger remainder gets the unit
    for (let seed = 1; seed < 200; seed++) {
      const weights = Array.from({ length: (seed % 5) + 1 }, (_, i) => ((seed * 7919 + i * 104_729) % 9_999_991) + 1)
      const total = (seed * 15_485_863) % 1_000_003
      const parts = splitProRata(total, weights)
      assert.equal(parts.reduce((s, p) => s + p, 0), total)
      const sum = weights.reduce((s, w) => s + w, 0)
      parts.forEach((p, i) => assert.ok(Math.abs(p - (total * weights[i]) / sum) < 1))
    }
  })

  it("refunds VAT pro rata to refunded items on a partial refund, never the fee's VAT", () => {
    const order = { subtotalMinor: 2_500_000, serviceFeeMinor: 50_000, vatMinor: 191_250 }
    // ₦10,000 of the ₦25,000 items back: VAT on ₦10,000 = ₦750
    assert.equal(vatForPartialRefund(order, 1_000_000), 75_000)
    // all items back as a partial (fee kept): VAT on the items only
    assert.equal(vatForPartialRefund(order, 2_500_000), 187_500)
    assert.equal(vatForPartialRefund(order, 2_500_000, 150_000), 41_250) // never more than what's left
    assert.equal(vatForPartialRefund({ ...order, vatMinor: 0 }, 1_000_000), 0)
  })

  it("reads and validates the environment", () => {
    assert.deepEqual(chargesConfigFrom({}), { config: DEFAULT_CHARGES, problems: [] })
    const ok = chargesConfigFrom({ YARD_VAT_BPS: "0", YARD_BUYER_FEE_BPS: " 150 ", YARD_BUYER_FEE_MIN_MINOR: "5000", YARD_BUYER_FEE_MAX_MINOR: "" })
    assert.deepEqual(ok.config, { vatRateBps: 0, buyerFeeBps: 150, buyerFeeMinMinor: 5_000, buyerFeeMaxMinor: 250_000 })
    assert.deepEqual(ok.problems, [])
    for (const bad of [{ YARD_VAT_BPS: "7.5" }, { YARD_VAT_BPS: "-1" }, { YARD_VAT_BPS: "6000" }, { YARD_BUYER_FEE_BPS: "2%" }, { YARD_BUYER_FEE_MIN_MINOR: "300000" }]) {
      const r = chargesConfigFrom(bad)
      assert.equal(r.problems.length, 1, JSON.stringify(bad))
      assert.deepEqual(r.config, DEFAULT_CHARGES)
    }
  })

  it("VAT: only YARD_VAT_BPS turns it on; the live server's old YARD_VAT_RATE_BPS=750 is ignored, with one boot line", () => {
    assert.deepEqual(chargesConfigFrom({ YARD_VAT_BPS: "750" }).config, cfg)
    assert.deepEqual(chargesConfigFrom({ YARD_VAT_BPS: "  " }).config, DEFAULT_CHARGES)
    for (const old of ["750", "0", "", "7.5%"]) assert.deepEqual(chargesConfigFrom({ YARD_VAT_RATE_BPS: old }), { config: DEFAULT_CHARGES, problems: [] })
    assert.match(retiredVatLine({ YARD_VAT_RATE_BPS: "750" }) ?? "", /YARD_VAT_RATE_BPS isn't read any more: no VAT is charged/)
    for (const quiet of [{}, { YARD_VAT_RATE_BPS: "" }, { YARD_VAT_RATE_BPS: "0" }]) assert.equal(retiredVatLine(quiet), null)
  })

  it("labels the VAT line", () => {
    assert.equal(vatLabel(750), "VAT (7.5%)")
    assert.equal(vatLabel(1000), "VAT (10%)")
    assert.equal(vatLabel(1234), "VAT (12.34%)")
  })
})
