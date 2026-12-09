import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { courierSettingsBody, PICKUP_NAME_RE } from "./shipping"

/* Shipbubble refuses a sender whose name isn't a person's first and last name, so the form checks it first. */
describe("pickup contact name", () => {
  it("accepts a person's first and last name", () => {
    for (const n of ["Ada Okafor", "Chukwuemeka O'Neil", "Bola  Adé-Yemi", "Mary Jane Smith"]) assert.ok(PICKUP_NAME_RE.test(n), n)
  })
  it("refuses one word, numbers and symbols", () => {
    for (const n of ["Ada", "Shop 12 Ventures", "Ada & Co", "A1 B2", "ada@example.com"]) assert.ok(!PICKUP_NAME_RE.test(n), n)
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
