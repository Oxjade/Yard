import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { courierAddressLine } from "./address-line"

describe("courierAddressLine", () => {
  it("always has city, state and country", () => {
    assert.equal(courierAddressLine({ address: "Unilag Shopping Complex, Akoka", city: "Lagos", country: "NG" }), "Unilag Shopping Complex, Akoka, Lagos, Nigeria")
    assert.equal(courierAddressLine({ address: "5 Aba Road", city: "Port Harcourt", state: "", country: "NG" }), "5 Aba Road, Port Harcourt, Rivers, Nigeria")
    assert.equal(courierAddressLine({ address: "12 Bode Thomas St, Surulere", city: "Ikeja", state: "Lagos", country: "NG" }), "12 Bode Thomas St, Surulere, Ikeja, Lagos, Nigeria")
  })
  it("doesn't repeat what the street already says", () => {
    assert.equal(courierAddressLine({ address: "1 Allen Ave, Ikeja, Lagos", city: "Lagos", state: "Lagos", country: "NG" }), "1 Allen Ave, Ikeja, Lagos, Nigeria")
  })
})
