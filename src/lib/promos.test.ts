import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { CurrencyCode } from "@/config/markets"
import { convert } from "@/lib/money"
import { choosePromos, linePaidMinor, normalizePromoCodes, paidForPieces, promoDay, promoLabel, promoLineDiscounts, promoStatus, type PromoCandidate, type PromoLine, type PromoRule } from "./promos"

const rule = (over: Partial<PromoRule> = {}): PromoRule => ({ discountType: "percentage", value: 10, currency: "NGN", scope: "all", collectionIds: [], productIds: [], ...over })
const line = (id: string, lineMinor: number, over: Partial<PromoLine> = {}): PromoLine => ({ variantId: `v_${id}`, productId: `p_${id}`, lineMinor, ...over })
const promo = (over: Partial<PromoCandidate> = {}): PromoCandidate => ({ ...rule(), id: "pc_1", brandId: "b_1", code: "WELCOME10", paused: false, startsOn: "2026-12-01", endsOn: null, usageLimit: null, used: 0, oncePerCustomer: false, usedByCustomer: false, today: "2026-12-29", ...over })
const sum = (n: number[]) => n.reduce((a, b) => a + b, 0)

/** A small fixed sequence, so a failure can be run again. */
function numbers(seed: number) {
  let s = seed
  return (max: number) => {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    return s % max
  }
}

describe("codes as they are typed", () => {
  it("capitals, no spaces, each once, in order", () => {
    assert.deepEqual(normalizePromoCodes([" welcome10 ", "SAVE 20", "Welcome10", "", "  "]), ["WELCOME10", "SAVE20"])
    assert.deepEqual(normalizePromoCodes(undefined), [])
  })
})

describe("what a code takes off", () => {
  it("a percentage comes off each line, rounded half up", () => {
    assert.deepEqual(promoLineDiscounts(rule(), [line("a", 2_500_000), line("b", 1_005), line("c", 4)], "NGN"), [250_000, 101, 0])
    assert.deepEqual(promoLineDiscounts(rule({ value: 90 }), [line("a", 1)], "NGN"), [1])
  })
  it("only the lines it is for", () => {
    const lines = [line("a", 1000, { collectionIds: ["c_1"] }), line("b", 1000, { collectionIds: ["c_2"] }), line("c", 1000)]
    assert.deepEqual(promoLineDiscounts(rule({ scope: "collection", collectionIds: ["c_1"] }), lines, "NGN"), [100, 0, 0])
    assert.deepEqual(promoLineDiscounts(rule({ scope: "products", productIds: ["p_b", "p_c"] }), lines, "NGN"), [0, 100, 100])
    assert.deepEqual(promoLineDiscounts(rule({ discountType: "fixed", value: 500, scope: "products", productIds: ["p_b"] }), lines, "NGN"), [0, 500, 0])
    assert.deepEqual(promoLineDiscounts(rule({ discountType: "fixed", value: 500, scope: "products", productIds: ["p_gone"] }), lines, "NGN"), [0, 0, 0])
  })
  it("a fixed amount is split over the lines and adds up exactly", () => {
    const off = promoLineDiscounts(rule({ discountType: "fixed", value: 1000 }), [line("a", 3333), line("b", 3333), line("c", 3334)], "NGN")
    assert.equal(sum(off), 1000)
    assert.deepEqual(off, [333, 333, 334])
  })
  it("a fixed amount bigger than the pieces takes 90% of them, never more", () => {
    const off = promoLineDiscounts(rule({ discountType: "fixed", value: 5_000_000 }), [line("a", 1_000_000), line("b", 500_001)], "NGN")
    assert.equal(sum(off), 1_350_000)
    assert.ok(off[0] <= 1_000_000 && off[1] <= 500_001)
    assert.deepEqual(promoLineDiscounts(rule({ discountType: "fixed", value: 500 }), [line("a", 1)], "NGN"), [0])
  })
  it("a fixed amount is converted to the checkout's currency", () => {
    const usd = convert(1_000_000, "NGN", "USD")
    assert.ok(usd > 0)
    assert.equal(sum(promoLineDiscounts(rule({ discountType: "fixed", value: 1_000_000 }), [line("a", 100_000), line("b", 55_555)], "USD")), usd)
  })
  it("whatever the numbers: whole, never below zero, never more than the line, exact in total", () => {
    const next = numbers(7)
    for (let i = 0; i < 2000; i++) {
      const lines = Array.from({ length: 1 + next(6) }, (_, k) => line(String(k), next(5_000_000)))
      const pct = promoLineDiscounts(rule({ value: 1 + next(90) }), lines, "NGN")
      const value = 1 + next(4_000_000)
      const fixed = promoLineDiscounts(rule({ discountType: "fixed", value }), lines, "NGN")
      for (const off of [pct, fixed]) off.forEach((d, k) => assert.ok(Number.isSafeInteger(d) && d >= 0 && d <= lines[k].lineMinor, `line ${k}: ${d} of ${lines[k].lineMinor}`))
      const total = sum(lines.map((l) => l.lineMinor))
      assert.equal(sum(fixed), Math.min(value, Math.floor((total * 90) / 100)))
    }
  })
  it("its label", () => {
    assert.equal(promoLabel(rule()), "10% off")
    assert.equal(promoLabel(rule({ discountType: "fixed", value: 250_000 })), "₦2,500 off")
  })
})

describe("giving back what was paid", () => {
  it("one piece at a time gives back exactly the line", () => {
    const l = { qty: 3, unitMinor: 1000, discountMinor: 100 }
    const back = [0, 1, 2].map((returnedQty) => paidForPieces({ ...l, returnedQty }, 1))
    assert.deepEqual(back, [967, 967, 966])
    assert.equal(sum(back), linePaidMinor(l))
  })
  it("a line with no discount gives back its price", () => {
    assert.equal(paidForPieces({ qty: 4, unitMinor: 700, returnedQty: 1 }, 2), 1400)
    assert.equal(paidForPieces({ qty: 4, unitMinor: 700, discountMinor: null }, 4), 2800)
  })
  it("however the returns are split up, together they give back what was paid", () => {
    const next = numbers(11)
    for (let i = 0; i < 2000; i++) {
      const qty = 1 + next(12)
      const unitMinor = next(900_000)
      const discountMinor = next(qty * unitMinor + 1)
      let returnedQty = 0
      let back = 0
      while (returnedQty < qty) {
        const count = 1 + next(qty - returnedQty)
        const paid = paidForPieces({ qty, unitMinor, discountMinor, returnedQty }, count)
        assert.ok(paid >= 0)
        back += paid
        returnedQty += count
      }
      assert.equal(back, qty * unitMinor - discountMinor)
    }
  })
})

describe("the shop's word for a code", () => {
  const p = { paused: false, startsOn: "2026-12-10", endsOn: "2026-12-20", usageLimit: 5, used: 0 }
  it("both days count", () => {
    assert.equal(promoStatus(p, "2026-12-09"), "scheduled")
    assert.equal(promoStatus(p, "2026-12-10"), "active")
    assert.equal(promoStatus(p, "2026-12-20"), "active")
    assert.equal(promoStatus(p, "2026-12-21"), "ended")
    assert.equal(promoStatus({ ...p, used: 5 }, "2026-12-15"), "used_up")
    assert.equal(promoStatus({ ...p, paused: true }, "2026-12-15"), "paused")
    assert.equal(promoStatus({ ...p, endsOn: null, usageLimit: null, used: 900 }, "2030-01-01"), "active")
  })
  it("the day it starts, with the year when it's far off", () => {
    assert.equal(promoDay("2027-01-04", "2026-12-29"), "4 January")
    assert.equal(promoDay("2028-01-04", "2026-12-29"), "4 January 2028")
  })
})

describe("which codes count", () => {
  const lines = [
    { ...line("a", 1_000_000), brandId: "b_1" },
    { ...line("b", 500_000), brandId: "b_1" },
    { ...line("c", 800_000), brandId: "b_2" },
  ]
  const choose = (codes: string[], candidates: PromoCandidate[], currency: CurrencyCode = "NGN") => choosePromos({ codes, candidates, lines, currency })

  it("a code takes off its own shop's pieces only", () => {
    const r = choose(["WELCOME10"], [promo()])
    assert.deepEqual(r.applied, [{ promoId: "pc_1", brandId: "b_1", code: "WELCOME10", label: "10% off", discountMinor: 150_000, lines: [{ variantId: "v_a", discountMinor: 100_000 }, { variantId: "v_b", discountMinor: 50_000 }] }])
    assert.deepEqual(r.refused, [])
    assert.equal(r.discountMinor, 150_000)
  })
  it("two shops, a code each", () => {
    const r = choose(["WELCOME10", "SAVE20"], [promo(), promo({ id: "pc_2", brandId: "b_2", code: "SAVE20", value: 20 })])
    assert.deepEqual(r.applied.map((a) => [a.brandId, a.code, a.discountMinor]), [["b_1", "WELCOME10", 150_000], ["b_2", "SAVE20", 160_000]])
    assert.equal(r.discountMinor, 310_000)
  })
  it("two codes for one shop: the one that saves more, whichever came first", () => {
    const both = [promo(), promo({ id: "pc_2", code: "SAVE20", value: 20 })]
    for (const codes of [["WELCOME10", "SAVE20"], ["SAVE20", "WELCOME10"]]) {
      const r = choose(codes, both)
      assert.deepEqual(r.applied.map((a) => a.code), ["SAVE20"])
      assert.deepEqual(r.refused, [{ code: "WELCOME10", reason: "weaker", message: "Only one code per shop. SAVE20 saves you more." }])
    }
  })
  it("two that save the same: the first one typed", () => {
    const r = choose(["SAME10", "WELCOME10"], [promo(), promo({ id: "pc_2", code: "SAME10" })])
    assert.deepEqual(r.applied.map((a) => a.code), ["SAME10"])
    assert.equal(r.refused[0].message, "Only one code per shop. SAME10 saves you as much.")
  })
  it("the same word at two shops works at both, and isn't refused when it only works at one", () => {
    const at2 = promo({ id: "pc_2", brandId: "b_2" })
    assert.equal(choose(["WELCOME10"], [promo(), at2]).applied.length, 2)
    const r = choose(["WELCOME10"], [promo(), { ...at2, endsOn: "2026-12-02" }])
    assert.deepEqual(r.applied.map((a) => a.brandId), ["b_1"])
    assert.deepEqual(r.refused, [])
  })
  it("why a code isn't used, in its own words", () => {
    const said = (over: Partial<PromoCandidate>) => choose(["WELCOME10"], [promo(over)]).refused.map((r) => r.message)
    assert.deepEqual(choose(["NOPE"], [promo()]).refused, [{ code: "NOPE", reason: "unknown", message: "That code doesn't work for the shops in your cart." }])
    assert.deepEqual(said({ paused: true }), ["That code doesn't work for the shops in your cart."])
    assert.deepEqual(said({ startsOn: "2027-01-04" }), ["This code starts on 4 January."])
    assert.deepEqual(said({ endsOn: "2026-12-28" }), ["This code has ended."])
    assert.deepEqual(said({ usageLimit: 3, used: 3 }), ["This code has been used up."])
    assert.deepEqual(said({ oncePerCustomer: true, usedByCustomer: true }), ["You've already used this code."])
    assert.deepEqual(said({ scope: "products", productIds: ["p_other"] }), ["This code isn't for the pieces in your cart."])
    assert.deepEqual(said({ usedByCustomer: true }), [], "used before, but not once per customer")
  })
})
