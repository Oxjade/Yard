import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { cityDefaultDecision, cityKey, cityPickupConfirmed, cityPickupVersion, cityPointLabel, matchCityPoint, perCityLine, type CityDefaultCandidate } from "./city-points"
import { cityPointActionFor, courierReadiness, PICKUP_LINK_STATUSES, pickupLinkFor, quotesLive, readinessLabel, readinessSummary } from "./courier-readiness"
import { cityDefaultPickupCopy } from "./brand-emails"

/* City pickup points (docs/SHIPPING.md › City pickup points): the pure rules. */

const lagos = { id: "ccp_lagos", citySlug: "lagos", city: "Lagos", country: "NG", verified: true }
const abuja = { id: "ccp_abuja", citySlug: "abuja", city: "Abuja", country: "NG", verified: true }
const owerri = { id: "ccp_owerri", citySlug: "owerri", city: "Owerri", country: "NG", verified: false }
const points = [lagos, abuja, owerri]
const brand = (over: Partial<CityDefaultCandidate> = {}): CityDefaultCandidate => ({ originCity: "Lagos", originCountry: "NG", city: "Lagos", citySlug: "lagos", pickupSource: null, originCountries: ["NG"], active: true, ...over })

describe("cityKey: the city a place belongs to", () => {
  it("cities, aliases and neighbourhoods read as their city; anything else as its own slug", () => {
    assert.equal(cityKey("Lagos"), "lagos")
    assert.equal(cityKey("  lagos "), "lagos")
    assert.equal(cityKey("Eko"), "lagos")
    assert.equal(cityKey("Ikeja"), "lagos")
    assert.equal(cityKey("Lekki Phase 1"), "lagos")
    assert.equal(cityKey("FCT"), "abuja")
    assert.equal(cityKey("Wuse 2"), "abuja")
    assert.equal(cityKey("Port Harcourt"), "port-harcourt")
    assert.equal(cityKey("PH"), "port-harcourt")
    assert.equal(cityKey("Owerri"), "owerri")
    assert.equal(cityKey(""), "")
    assert.equal(cityKey(null), "")
  })
})

describe("cityDefaultDecision: who gets Yard's city point", () => {
  it("a brand with no pickup address in a city with a verified point gets it", () => {
    assert.deepEqual(cityDefaultDecision(brand(), points), { apply: lagos })
    assert.deepEqual(cityDefaultDecision(brand({ originCity: "Ikeja", city: "Ikeja", citySlug: "ikeja" }), points), { apply: lagos }, "a Lagos neighbourhood is Lagos")
    assert.deepEqual(cityDefaultDecision(brand({ originCity: "Abuja", city: "Abuja", citySlug: "abuja" }), points), { apply: abuja })
  })
  it("never over an address the brand, Yard or a link set (or a city point already)", () => {
    for (const s of ["brand", "yard", "link", "city_default"] as const) assert.deepEqual(cityDefaultDecision(brand({ pickupSource: s }), points), { skip: "has_address" }, s)
  })
  it("the shipping origin city wins; the profile city is the fallback", () => {
    assert.deepEqual(cityDefaultDecision(brand({ originCity: "Abuja", city: "Lagos" }), points), { apply: abuja })
    assert.deepEqual(cityDefaultDecision(brand({ originCity: "Somewhere Else", city: "Lagos", citySlug: "lagos" }), points), { apply: lagos })
  })
  it("an unknown city is skipped, never guessed; an unverified point is never applied", () => {
    assert.deepEqual(cityDefaultDecision(brand({ originCity: "Kano", city: "Kano", citySlug: "kano" }), points), { skip: "no_point" })
    assert.deepEqual(cityDefaultDecision(brand({ originCity: "Owerri", city: "Owerri", citySlug: "owerri" }), points), { skip: "point_unverified" })
    assert.deepEqual(cityDefaultDecision(brand({ originCity: null, city: null, citySlug: null }), points), { skip: "no_point" }, "no city at all")
  })
  it("needs shipping settings in the courier area, and an active brand", () => {
    assert.deepEqual(cityDefaultDecision(brand({ originCountry: null }), points), { skip: "no_profile" })
    assert.deepEqual(cityDefaultDecision(brand({ originCountry: "GH", originCity: "Accra", city: "Accra", citySlug: "accra" }), points), { skip: "outside_area" })
    assert.deepEqual(cityDefaultDecision(brand({ active: false }), points), { skip: "inactive" })
  })
  it("a point in another country never matches", () => {
    assert.equal(matchCityPoint({ originCity: "Lagos", originCountry: "GH", city: "Lagos", citySlug: "lagos" }, points), null)
  })
})

describe("readiness: a city point quotes like ready, shows apart", () => {
  const base = { provider: "shipbubble", originCountries: ["NG"], originCountry: "NG" }
  const verified = { provider: "shipbubble", providerAddressCode: "123", verifiedAt: new Date(), country: "NG" }
  it("city_default when the verified address is Yard's city point", () => {
    assert.equal(courierReadiness({ ...base, settings: { ...verified, source: "city_default" } }), "city_default")
    assert.equal(courierReadiness({ ...base, settings: { ...verified, source: "brand" } }), "ready")
    assert.equal(courierReadiness({ ...base, settings: { ...verified, source: "city_default", providerAddressCode: null } }), "unverified")
    assert.equal(quotesLive("city_default"), true)
    assert.equal(quotesLive("ready"), true)
    assert.equal(quotesLive("no_pickup"), false)
  })
  it("Admin's words: 'Using Lagos pickup point', counted as live prices", () => {
    assert.equal(readinessLabel({ status: "city_default", cityPoint: { city: "Lagos" } }), "Using Lagos pickup point")
    assert.equal(cityPointLabel("Abuja"), "Using Abuja pickup point")
    assert.equal(readinessLabel({ status: "ready" }), "Ready")
    const s = readinessSummary([{ status: "ready" }, { status: "city_default" }, { status: "no_pickup" }])
    assert.deepEqual({ ready: s.ready, cityDefault: s.cityDefault }, { ready: 2, cityDefault: 1 })
    assert.equal(s.line, "2 of 3 brands use live courier prices (1 from a city pickup point)")
  })
  it("a brand on a city point is still sent a location link for its exact spot", () => {
    assert.ok(PICKUP_LINK_STATUSES.includes("city_default"))
    assert.equal(pickupLinkFor({ founding: false, claimStatus: "none", status: "city_default", contacts: 1 }, "support").offered, true)
  })
  it("'Use Lagos pickup point': only with no pickup address and a matching point; the Owner role only", () => {
    assert.deepEqual(cityPointActionFor({ status: "no_pickup", cityMatch: { city: "Lagos" } }, "owner"), { offered: true, city: "Lagos" })
    const support = cityPointActionFor({ status: "no_pickup", cityMatch: { city: "Lagos" } }, "support")
    assert.ok(support.offered && /Owner/.test(support.disabledReason ?? ""))
    assert.deepEqual(cityPointActionFor({ status: "no_pickup", cityMatch: null }, "owner"), { offered: false })
    for (const status of ["unverified", "ready", "city_default"] as const) assert.deepEqual(cityPointActionFor({ status, cityMatch: { city: "Lagos" } }, "owner"), { offered: false }, status)
  })
  it("the bulk confirm counts per city", () => {
    assert.equal(perCityLine([{ city: "Lagos", brands: 4 }, { city: "Abuja", brands: 1 }, { city: "Kano", brands: 0 }]), "Lagos: 4 brands · Abuja: 1 brand")
  })
})

describe("booking guard", () => {
  const at = new Date("2026-12-02T10:00:00Z")
  const onPoint = { source: "city_default", cityPointId: "ccp_lagos", updatedAt: at }
  it("a brand's own address books as before", () => {
    assert.equal(cityPickupConfirmed({ source: "brand", cityPointId: null, updatedAt: at }, undefined), true)
    assert.equal(cityPickupConfirmed(null, undefined), true)
  })
  it("a city point books only with the version the brand saw", () => {
    assert.equal(cityPickupConfirmed(onPoint, undefined), false)
    assert.equal(cityPickupConfirmed(onPoint, "ccp_lagos:0"), false)
    assert.equal(cityPickupConfirmed(onPoint, cityPickupVersion(onPoint)), true)
    // The point moved (or was re-saved) after the brand looked: refused.
    assert.equal(cityPickupConfirmed({ ...onPoint, updatedAt: new Date(at.getTime() + 1000) }, cityPickupVersion(onPoint)), false)
  })
})

describe("the email", () => {
  it("the owner's words, the point's address and a location link", () => {
    const c = cityDefaultPickupCopy({ brand: "Lagos Static", city: "Lagos", address: "1 Test Road, Ikeja", url: "https://yard.test/pickup/x", days: 7 })
    assert.equal(c.subject, "Shoppers can now order from Lagos Static with live delivery prices")
    assert.equal(
      c.paragraphs[0],
      "To get you selling right away, we've set your deliveries to start from Yard's Lagos pickup point (1 Test Road, Ikeja). Want riders to collect from your shop instead? Tap below and share your exact spot — it takes 10 seconds.",
    )
    assert.equal(c.action?.url, "https://yard.test/pickup/x")
    assert.match(c.note ?? "", /^Link works once and expires in 7 days\./)
  })
})
