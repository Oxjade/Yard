import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { computeCharges, DEFAULT_CHARGES } from "../../lib/charges"
import { COURIER_UNPRICED } from "../shipping/courier-core"
import { chargesConfigForClient, clientProtocolOf, isClientVersion, LEGACY_APP_CHECKOUT_REFUSAL, legacyAppCheckoutRefusal, LEGACY_COURIER_REFUSAL, legacyCourierRefusal, parseLegacyAppCheckout } from "./client-protocol"

const app = (v?: string) => new Headers(v === undefined ? {} : { "X-Yard-Client": v })
const browser = (v: string) => new Headers({ "X-Yard-Client": v, "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors" })
const priced = (h: Headers, legacy: "refuse" | "waive" = "waive") => computeCharges({ itemsMinor: 1_000_000, deliveryMinor: 150_000, currency: "NGN", country: "NG", config: chargesConfigForClient(DEFAULT_CHARGES, clientProtocolOf(h), legacy) })

describe("client protocol (X-Yard-Client)", () => {
  it("the shipped apps (native, X-Yard-Client: 1) are legacy; while waived: no service fee, no VAT, total = items + delivery", () => {
    assert.deepEqual(clientProtocolOf(app("1")), { version: 1, legacyApp: true })
    const c = priced(app("1"))
    assert.equal(c.serviceFeeMinor, 0)
    assert.equal(c.vatMinor, 0)
    assert.equal(c.vatRateBps, 0)
    assert.equal(c.totalMinor, 1_150_000)
    assert.deepEqual(chargesConfigForClient(DEFAULT_CHARGES, clientProtocolOf(app("1")), "waive"), { vatRateBps: 0, buyerFeeBps: 0, buyerFeeMinMinor: 0, buyerFeeMaxMinor: 0 })
    assert.equal(legacyAppCheckoutRefusal(clientProtocolOf(app("1")), "waive"), null)
  })
  it("refuse (the default): a legacy app's checkout is refused, and it is told the real charges", () => {
    assert.equal(parseLegacyAppCheckout(undefined).mode, "refuse")
    assert.equal(legacyAppCheckoutRefusal(clientProtocolOf(app("1")), "refuse"), LEGACY_APP_CHECKOUT_REFUSAL)
    assert.doesNotMatch(LEGACY_APP_CHECKOUT_REFUSAL, /VAT/)
    assert.equal(chargesConfigForClient(DEFAULT_CHARGES, clientProtocolOf(app("1")), "refuse"), DEFAULT_CHARGES)
    assert.equal(priced(app("1"), "refuse").serviceFeeMinor, 20_000)
    for (const h of [app(), app("2"), browser("1"), browser("2")]) assert.equal(legacyAppCheckoutRefusal(clientProtocolOf(h), "refuse"), null, JSON.stringify([...h]))
  })
  it("YARD_LEGACY_APP_CHECKOUT: refuse or waive, blank = refuse, anything else is a problem", () => {
    assert.deepEqual(parseLegacyAppCheckout(""), { mode: "refuse", problem: null })
    assert.deepEqual(parseLegacyAppCheckout(" Waive "), { mode: "waive", problem: null })
    assert.deepEqual(parseLegacyAppCheckout("refuse"), { mode: "refuse", problem: null })
    const bad = parseLegacyAppCheckout("off")
    assert.equal(bad.mode, "refuse")
    assert.match(bad.problem ?? "", /YARD_LEGACY_APP_CHECKOUT/)
  })
  it("no header, X-Yard-Client: 2 or higher, or a browser: charged as configured", () => {
    for (const h of [app(), app("2"), app("3"), app("10"), browser("2"), browser("1")]) {
      assert.equal(clientProtocolOf(h).legacyApp, false, JSON.stringify([...h]))
      const c = priced(h)
      assert.equal(c.serviceFeeMinor, 20_000) // 2% of ₦10,000
      assert.equal(c.vatMinor, 0) // VAT is off (YARD_VAT_BPS turns it on)
      assert.equal(c.totalMinor, 1_150_000 + 20_000)
      assert.equal(chargesConfigForClient(DEFAULT_CHARGES, clientProtocolOf(h), "waive"), DEFAULT_CHARGES)
    }
  })
  it("only exactly \"1\" is legacy", () => {
    for (const v of ["01", "1.0", "1,1", "true", ""]) assert.equal(clientProtocolOf(app(v)).legacyApp, false, v)
  })
  it("the CSRF check takes versions 1–999", () => {
    for (const v of ["1", "2", "9", "10", "999"]) assert.equal(isClientVersion(v), true, v)
    for (const v of [null, undefined, "", "0", "01", "1000", "-1", "2.0", "x", "2 2"]) assert.equal(isClientVersion(v), false, String(v))
    assert.equal(clientProtocolOf(app("2")).version, 2)
    assert.equal(clientProtocolOf(app("abc")).version, null)
  })
})

describe("legacy app delivery choice for a courier brand", () => {
  const legacy = clientProtocolOf(app("1"))
  const current = clientProtocolOf(app("2"))
  const rates = { courier: { "c:kwik:kwik": {} } }
  it("a parcel service for a courier brand is refused with the update message", () => {
    for (const q of [rates, { courierPending: true }, { reason: COURIER_UNPRICED }]) {
      assert.equal(legacyCourierRefusal(legacy, q, { service: "standard" }), LEGACY_COURIER_REFUSAL)
      assert.equal(legacyCourierRefusal(legacy, q, { service: "express" }), LEGACY_COURIER_REFUSAL)
    }
    assert.equal(legacyCourierRefusal(legacy, rates, { service: "standard", option: "c:gigl:gigl" }), LEGACY_COURIER_REFUSAL, "a courier key that wasn't quoted")
  })
  it("store pickup, a quoted courier key, and brands not shipping by courier are unaffected", () => {
    assert.equal(legacyCourierRefusal(legacy, rates, { service: "pickup" }), null)
    assert.equal(legacyCourierRefusal(legacy, rates, { service: "standard", option: "c:kwik:kwik" }), null)
    assert.equal(legacyCourierRefusal(legacy, {}, { service: "standard" }), null)
    assert.equal(legacyCourierRefusal(legacy, { reason: "This brand doesn't deliver to your country." }, { service: "express" }), null)
  })
  it("never for current clients (they keep the existing refusal)", () => {
    for (const q of [rates, { courierPending: true }, { reason: COURIER_UNPRICED }]) assert.equal(legacyCourierRefusal(current, q, { service: "standard" }), null)
  })
})
