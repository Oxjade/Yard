import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { promotionCreateBody, promotionUpdateBody, type PromotionDto } from "@/lib/api/contracts/promotions"
import { fromPromotionDto, promotionChanges, promotionCreateRequest } from "./live-promotion-form"

const dto: PromotionDto = {
  id: "promo_1",
  code: "WELCOME10",
  note: "Newsletter",
  discountType: "percentage",
  value: 10,
  scope: "products",
  collectionIds: [],
  productIds: ["p_1", "p_2"],
  startsOn: "2027-01-04",
  endsOn: null,
  usageLimit: 50,
  oncePerCustomer: true,
  paused: false,
  used: 3,
  savedMinor: 250_000,
  salesMinor: 2_250_000,
  currency: "NGN",
  status: "scheduled",
  createdAt: "2026-12-29T09:00:00.000Z",
}

describe("Studio › Promotions: server codes and the form", () => {
  it("shows a server code as a typed code with its note", () => {
    const p = fromPromotionDto(dto, "b_1")
    assert.equal(p.kind, "code")
    assert.equal(p.code, "WELCOME10")
    assert.equal(p.title, "Newsletter")
    assert.equal(p.used, 3)
  })

  it("creates with a body the server accepts", () => {
    const body = promotionCreateBody.parse(promotionCreateRequest(fromPromotionDto(dto, "b_1")))
    assert.equal(body.code, "WELCOME10")
    assert.deepEqual(body.productIds, ["p_1", "p_2"])
    assert.equal(body.usageLimit, 50)
    assert.equal(body.paused, false)
  })

  it("an edit sends only what changed", () => {
    const before = fromPromotionDto(dto, "b_1")
    assert.deepEqual(promotionChanges(before, before), {})
    const changes = promotionChanges(before, { ...before, title: "For January", endsOn: "2027-01-31" })
    assert.deepEqual(changes, { note: "For January", endsOn: "2027-01-31" })
    assert.deepEqual(promotionUpdateBody.parse(changes), changes)
    assert.deepEqual(promotionChanges(before, { ...before, usageLimit: null }), { usageLimit: null })
  })
})
