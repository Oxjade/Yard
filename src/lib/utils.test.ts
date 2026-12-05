import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { possessive } from "./utils"

describe("possessive", () => {
  it("adds 's, or an apostrophe alone after a final s (the payment provider's name)", () => {
    assert.equal(possessive("Paystack"), "Paystack's")
    assert.equal(possessive("Bachs"), "Bachs'")
    assert.equal(possessive(" Bachs "), "Bachs'")
    assert.equal(possessive("ATLAS"), "ATLAS'")
  })
})
