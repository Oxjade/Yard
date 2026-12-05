import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { parseBachsDestination } from "../payments/bachs-payouts-core"
import { bankAccountName, destinationRefusal, FALLBACK_NG_BANKS } from "./payout-banks-core"

const want = { bankCode: "058", accountNumber: "0123456789" }
const dest = (over: Record<string, unknown> = {}) =>
  parseBachsDestination({ id: "pd_abc123", account_name: "ADA  OBI ", bank_code: "058", bank_name: "Guaranty Trust Bank", account_number: "******6789", currency: "NGN", is_usable: true, ...over })

describe("payout account checked with the bank", () => {
  it("accepts a usable naira account at the bank and number that were checked", () => {
    assert.equal(destinationRefusal(dest(), want), null)
  })
  it("refuses an account the bank can't pay out to", () => {
    assert.match(destinationRefusal(dest({ is_usable: false }), want) ?? "", /couldn't confirm/)
  })
  it("refuses a check for another bank or another number", () => {
    assert.match(destinationRefusal(dest({ bank_code: "044" }), want) ?? "", /different bank/)
    assert.match(destinationRefusal(dest({ account_number: "******1111" }), want) ?? "", /different account number/)
  })
  it("refuses a non-naira account and one with no name from the bank", () => {
    assert.match(destinationRefusal(dest({ currency: "USD" }), want) ?? "", /naira/)
    assert.match(destinationRefusal(dest({ account_name: null }), want) ?? "", /didn't return a name/)
  })
  it("saves the bank's name tidied, never longer than the column allows", () => {
    assert.equal(bankAccountName("ADA  OBI "), "ADA OBI")
    assert.equal(bankAccountName("X".repeat(150)).length, 100)
  })
  it("the fallback list has CBN codes the payout body accepts", () => {
    for (const b of FALLBACK_NG_BANKS) assert.match(b.code, /^[A-Za-z0-9_-]{2,40}$/)
  })
})
