import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { AppliedPromoDto, PromoPreviewResponse } from "@/lib/api/contracts/promotions"
import { bagKey, initialPromos, lineDiscounts, promoCodesOf, promosByCode, settlePromos, withoutPromo } from "./promo-state"

const applied = (code: string, brandId: string, lines: [string, number][]): AppliedPromoDto => ({
  brandId,
  brandName: `Shop ${brandId}`,
  code,
  label: "10% off",
  discountMinor: lines.reduce((s, [, d]) => s + d, 0),
  lines: lines.map(([variantId, discountMinor]) => ({ variantId, discountMinor })),
})
const answer = (list: AppliedPromoDto[], refused: PromoPreviewResponse["refused"] = []): PromoPreviewResponse => ({ applied: list, refused, discountMinor: list.reduce((s, a) => s + a.discountMinor, 0) })

const A = applied("WELCOME10", "b_1", [["v_1", 200], ["v_2", 50]])
const B = applied("SAVE5", "b_2", [["v_3", 100]])

describe("checkout promo codes", () => {
  it("knows a bag by its pieces, quantities and currency, whatever their order", () => {
    const x = { variantId: "v_1", quantity: 1 }
    const y = { variantId: "v_2", quantity: 2 }
    assert.equal(bagKey([x, y], "NGN"), bagKey([y, x], "NGN"))
    assert.notEqual(bagKey([x, y], "NGN"), bagKey([x], "NGN"))
    assert.notEqual(bagKey([x, y], "NGN"), bagKey([x, { ...y, quantity: 3 }], "NGN"))
    assert.notEqual(bagKey([x], "NGN"), bagKey([x], "USD"))
  })

  it("adds up what the codes take off each line, and shows a code two shops use once", () => {
    const both = [A, applied("WELCOME10", "b_3", [["v_4", 70]]), B]
    assert.deepEqual(lineDiscounts(both), { v_1: 200, v_2: 50, v_3: 100, v_4: 70 })
    assert.deepEqual(promoCodesOf(both), ["SAVE5", "WELCOME10"])
    assert.deepEqual(promosByCode(both), [
      { code: "SAVE5", discountMinor: 100, shops: ["Shop b_2"] },
      { code: "WELCOME10", discountMinor: 320, shops: ["Shop b_1", "Shop b_3"] },
    ])
  })

  it("closes the field when the typed code works, a weaker one of the same shop leaving quietly", () => {
    const before = { ...initialPromos({ applied: [A], pricedFor: "k" }), open: true, text: "better" }
    const after = settlePromos(before, answer([applied("BETTER", "b_1", [["v_1", 900]])], [{ code: "WELCOME10", message: "Only one code per shop. BETTER saves you more." }]), "k", "BETTER")
    assert.deepEqual(promoCodesOf(after.applied), ["BETTER"])
    assert.deepEqual([after.open, after.text, after.error], [false, "", null])
  })

  it("keeps a refused code in the field with the reason, and the codes that work", () => {
    const after = settlePromos({ ...initialPromos({ applied: [A], pricedFor: "k" }), open: true, text: "nope1" }, answer([A], [{ code: "NOPE1", message: "That code doesn't work for the shops in your cart." }]), "k", "NOPE1")
    assert.deepEqual(after.applied, [A])
    assert.deepEqual([after.open, after.text, after.error], [true, "NOPE1", "That code doesn't work for the shops in your cart."])
  })

  it("a re-check that takes a code off says why, in the field", () => {
    const after = settlePromos(initialPromos({ applied: [A, B], pricedFor: "old" }), answer([B], [{ code: "WELCOME10", message: "This code has ended." }]), "new", null)
    assert.deepEqual(after.applied, [B])
    assert.equal(after.pricedFor, "new")
    assert.deepEqual([after.open, after.text, after.error], [true, "WELCOME10", "This code has ended."])
  })

  it("a re-check that changes nothing leaves the field alone", () => {
    const typing = { ...initialPromos({ applied: [A], pricedFor: "k" }), open: true, text: "SAV" }
    assert.deepEqual(settlePromos(typing, answer([A]), "k", null), typing)
  })

  it("takes a code off everywhere it was used", () => {
    assert.deepEqual(withoutPromo(initialPromos({ applied: [A, applied("WELCOME10", "b_3", [["v_4", 70]]), B], pricedFor: "k" }), "WELCOME10").applied, [B])
  })
})
