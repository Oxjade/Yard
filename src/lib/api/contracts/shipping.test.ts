import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { courierSettingsBody } from "./shipping"

describe("pickup contact name", () => {
  it("is optional and takes any text (the server cleans it for the courier)", () => {
    const base = { phone: "+2348000000000", address: "12 Bode Thomas St", city: "Lagos", country: "NG", parcelWeightGrams: 500, parcelLengthCm: 30, parcelWidthCm: 25, parcelHeightCm: 10 }
    for (const contactName of [undefined, "", "Ada", "Unilag Shopping Complex", "Shop 12 & Co"]) assert.ok(courierSettingsBody.safeParse({ ...base, contactName }).success, String(contactName))
  })
})

describe("pickup email", () => {
  const base = { contactName: "Ada Okafor", phone: "+2348000000000", address: "12 Bode Thomas St", city: "Lagos", country: "NG", parcelWeightGrams: 500, parcelLengthCm: 30, parcelWidthCm: 25, parcelHeightCm: 10 }
  it("is optional: empty or missing is fine, a bad one is refused", () => {
    for (const email of [undefined, "", "a@example.test"]) {
      const r = courierSettingsBody.safeParse({ ...base, email })
      assert.ok(r.success || !r.error.issues.some((i) => i.path[0] === "email"), String(email))
    }
    const bad = courierSettingsBody.safeParse({ ...base, email: "nope" })
    assert.ok(!bad.success && bad.error.issues.some((i) => i.path[0] === "email"))
  })
})
