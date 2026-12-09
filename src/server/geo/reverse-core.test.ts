import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { keepCoordsIfSamePlace } from "../../components/market/checkout/rules"
import { quoteBody } from "../../lib/api/contracts/shipping"
import { reverseBody } from "../../lib/api/contracts/geo"
import { CourierError } from "../shipping/providers/courier-types"
import { validateAddressBody, validateWithCoordsFallback } from "../shipping/providers/shipbubble-core"
import { CELL_DEG, cellOf, createLru, createThrottle, gazetteerAddress, gazetteerCitiesWithoutRegion, geocoderMode, mapNominatim, nominatimUrl, nominatimUserAgent, normaliseRegion, QueueFull, validCoords } from "./reverse-core"

/* Fixtures shaped like Nominatim's jsonv2 /reverse answers (addressdetails=1). */
const LAGOS = {
  place_id: 1,
  lat: "6.4969",
  lon: "3.3537",
  display_name: "12, Bode Thomas Street, Surulere, Lagos State, 101283, Nigeria",
  address: { house_number: "12", road: "Bode Thomas Street", suburb: "Surulere", county: "Surulere", state: "Lagos State", "ISO3166-2-lvl4": "NG-LA", postcode: "101283", country: "Nigeria", country_code: "ng" },
}
const LAGOS_NO_NUMBER = { address: { road: "Admiralty Way", neighbourhood: "Lekki Phase 1", county: "Eti Osa", state: "Lagos State", country: "Nigeria", country_code: "ng" } }
const ABUJA = { address: { road: "Aminu Kano Crescent", suburb: "Wuse II", city: "Abuja", state: "Federal Capital Territory", postcode: "904101", country: "Nigeria", country_code: "ng" } }
const AREA_ONLY = { address: { suburb: "Garki", city: "Abuja", state: "FCT", country_code: "ng" } }

describe("Nominatim → address fields", () => {
  it("Lagos: number + road, then the area; no city in the answer → the state's city", () => {
    assert.deepEqual(mapNominatim(LAGOS), { line1: "12 Bode Thomas Street, Surulere", city: "Lagos", region: "Lagos", postcode: "101283", country: "NG", approximate: false })
  })
  it("Lagos without a house number keeps the road and the neighbourhood", () => {
    assert.deepEqual(mapNominatim(LAGOS_NO_NUMBER), { line1: "Admiralty Way, Lekki Phase 1", city: "Lagos", region: "Lagos", postcode: null, country: "NG", approximate: false })
  })
  it("Abuja: the city stays, the state is checkout's 'Federal Capital Territory'", () => {
    assert.deepEqual(mapNominatim(ABUJA), { line1: "Aminu Kano Crescent, Wuse II", city: "Abuja", region: "Federal Capital Territory", postcode: "904101", country: "NG", approximate: false })
  })
  it("no road → the area alone, approximate; FCT alias normalised", () => {
    assert.deepEqual(mapNominatim(AREA_ONLY), { line1: "Garki", city: "Abuja", region: "Federal Capital Territory", postcode: null, country: "NG", approximate: true })
  })
  it("missing fields stay null; an area equal to the city isn't repeated", () => {
    assert.deepEqual(mapNominatim({ address: { suburb: "Ibadan", city: "Ibadan", state: "Oyo State", country_code: "ng" } }), { line1: null, city: "Ibadan", region: "Oyo", postcode: null, country: "NG", approximate: true })
    assert.deepEqual(mapNominatim({ address: { country_code: "gh", state: "Greater Accra Region" } }), { line1: null, city: null, region: "Greater Accra", postcode: null, country: "GH", approximate: true })
  })
  it("errors and empty answers → null", () => {
    assert.equal(mapNominatim({ error: "Unable to geocode" }), null)
    assert.equal(mapNominatim({ address: {} }), null)
    assert.equal(mapNominatim(null), null)
    assert.equal(mapNominatim("nope"), null)
    assert.equal(mapNominatim([LAGOS]), null)
  })
  it("ignores non-string junk and trims long values", () => {
    const r = mapNominatim({ address: { road: 42, city: "  Port   Harcourt ", state: "Rivers State", country_code: "NGA" } })
    assert.deepEqual(r, { line1: null, city: "Port Harcourt", region: "Rivers", postcode: null, country: null, approximate: true })
  })
  it("region names", () => {
    assert.equal(normaliseRegion("Lagos State", "NG"), "Lagos")
    assert.equal(normaliseRegion("FCT", "NG"), "Federal Capital Territory")
    assert.equal(normaliseRegion("Federal Capital Territory", "NG"), "Federal Capital Territory")
    assert.equal(normaliseRegion("Akwa Ibom State", "NG"), "Akwa Ibom")
    assert.equal(normaliseRegion("Western Cape", "ZA"), "Western Cape")
    assert.equal(normaliseRegion(null, "NG"), null)
  })
})

describe("gazetteer fallback", () => {
  it("names the Lagos neighbourhood and city, approximate", () => {
    assert.deepEqual(gazetteerAddress(6.4975, 3.354), { line1: "Surulere", city: "Lagos", region: "Lagos", postcode: null, country: "NG", approximate: true })
  })
  it("Abuja → Federal Capital Territory", () => {
    const r = gazetteerAddress(9.06, 7.4)
    assert.equal(r?.city, "Abuja")
    assert.equal(r?.region, "Federal Capital Territory")
    assert.equal(r?.line1, null)
  })
  it("nothing near → null", () => assert.equal(gazetteerAddress(-60, -40), null))
  it("every Nigerian gazetteer city has a state", () => assert.deepEqual(gazetteerCitiesWithoutRegion(), []))
})

describe("coordinates", () => {
  it("validCoords: finite, in range, not 0,0", () => {
    assert.equal(validCoords(6.5, 3.35), true)
    assert.equal(validCoords(-90, 180), true)
    for (const [a, b] of [[91, 0], [0, 181], [Number.NaN, 3], [6, Number.POSITIVE_INFINITY], [0, 0], ["6.5", 3]] as const) assert.equal(validCoords(a, b), false, `${a},${b}`)
  })
  it("reverseBody: numbers only, range, both, not 0,0, no extras", () => {
    assert.equal(reverseBody.safeParse({ lat: 6.4969, lng: 3.3537 }).success, true)
    for (const bad of [{ lat: 91, lng: 3 }, { lat: 6, lng: -181 }, { lat: "6.5", lng: 3 }, { lat: 6 }, { lat: 0, lng: 0 }, { lat: 6, lng: 3, uid: "x" }, { lat: Number.NaN, lng: 3 }]) {
      assert.equal(reverseBody.safeParse(bad).success, false, JSON.stringify(bad))
    }
  })
  it("quote address: optional lat/lng, both or neither", () => {
    const base = { to: "NG", currency: "NGN", groups: [{ brandId: "b1", lines: [{ productId: "p1", variantId: "v1", qty: 1 }] }] }
    const address = { name: "Ada", phone: "+234 8031234567", line1: "12 Bode Thomas St", city: "Lagos" }
    assert.equal(quoteBody.safeParse({ ...base, address }).success, true)
    assert.equal(quoteBody.safeParse({ ...base, address: { ...address, lat: 6.4969, lng: 3.3537 } }).success, true)
    assert.equal(quoteBody.safeParse({ ...base, address: { ...address, lat: 6.4969 } }).success, false)
    assert.equal(quoteBody.safeParse({ ...base, address: { ...address, lat: 6.4969, lng: 200 } }).success, false)
  })
  it("cache cells are ~50 m: neighbours share a key, 100 m apart don't", () => {
    const a = cellOf(6.49701, 3.35351)
    const b = cellOf(6.49708, 3.35358) // ~11 m away, same cell
    const c = cellOf(6.4979, 3.35351) // ~100 m north
    assert.equal(a.key, b.key)
    assert.notEqual(a.key, c.key)
    assert.equal(CELL_DEG, 0.0005)
    // The geocoder is asked about the cell's centre, within half a cell of the fix.
    assert.ok(Math.abs(a.lat - 6.49701) <= CELL_DEG / 2 && Math.abs(a.lng - 3.35351) <= CELL_DEG / 2)
    assert.deepEqual([a.lat, a.lng], [6.497, 3.3535])
    assert.equal(cellOf(-1.29213, 36.82194).key, cellOf(-1.2922, 36.822).key)
  })
})

describe("one request a second", () => {
  it("spaces calls by the gap, in order, across failures", async () => {
    let t = 0
    const starts: number[] = []
    const th = createThrottle({ gapMs: 1000, maxQueue: 10, now: () => t, sleep: async (ms) => void (t += ms) })
    const results = await Promise.allSettled([1, 2, 3].map((n) => th.run(async () => (starts.push(t), n === 2 ? Promise.reject(new Error("boom")) : n))))
    assert.deepEqual(starts, [0, 1000, 2000])
    assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected", "fulfilled"])
    assert.equal(th.pending, 0)
  })
  it("a full queue refuses at once", async () => {
    let release!: () => void
    const th = createThrottle({ gapMs: 0, maxQueue: 2 })
    const first = th.run(() => new Promise<void>((r) => (release = r)))
    const second = th.run(async () => undefined)
    await assert.rejects(th.run(async () => undefined), QueueFull)
    release()
    await Promise.all([first, second])
    await th.run(async () => undefined) // room again
  })
})

describe("cache", () => {
  it("expires after the TTL and evicts the least recently used", () => {
    let t = 0
    const c = createLru<string>(2, 100, () => t)
    c.set("a", "A")
    c.set("b", "B")
    assert.equal(c.get("a"), "A") // a is now the most recent
    c.set("c", "C") // evicts b
    assert.equal(c.get("b"), undefined)
    assert.equal(c.get("a"), "A")
    t = 101
    assert.equal(c.get("a"), undefined)
  })
})

describe("provider settings", () => {
  it("YARD_GEOCODER defaults to nominatim; off turns it off", () => {
    assert.equal(geocoderMode(undefined), "nominatim")
    assert.equal(geocoderMode(""), "nominatim")
    assert.equal(geocoderMode("nominatim"), "nominatim")
    assert.equal(geocoderMode("OFF"), "off")
  })
  it("identifies Yard with a contact, and asks Nominatim the documented way", () => {
    assert.equal(nominatimUserAgent("https://yard.example", "help@yard.example"), "Yard/1.0 (https://yard.example; help@yard.example)")
    const u = new URL(nominatimUrl("https://nominatim.openstreetmap.org/", 6.497, 3.3535))
    assert.equal(u.pathname, "/reverse")
    assert.equal(u.searchParams.get("format"), "jsonv2")
    assert.equal(u.searchParams.get("lat"), "6.497")
    assert.equal(u.searchParams.get("lon"), "3.3535")
    assert.equal(u.searchParams.get("addressdetails"), "1")
  })
})

describe("Shipbubble address validation body", () => {
  const a = { name: "Ada Okafor", email: "ada@example.com", phone: "+2348031234567", address: "12 Bode Thomas St, Surulere, Lagos" }
  it("sends latitude/longitude only when the device location was used", () => {
    assert.deepEqual(validateAddressBody(a), a)
    assert.deepEqual(validateAddressBody({ ...a, lat: 6.4969, lng: 3.3537 }), { ...a, latitude: 6.4969, longitude: 3.3537 })
    assert.deepEqual(validateAddressBody({ ...a, lat: null, lng: null }), a)
    assert.deepEqual(validateAddressBody({ ...a, lat: 0, lng: 0 }), a)
  })

  const addr = { ...a, country: "NG" }
  const ok = { code: "123", formatted: "12 Bode Thomas St", lat: null, lng: null }
  it("refused with coordinates → retried once without them", async () => {
    const bodies: object[] = []
    let told = 0
    const r = await validateWithCoordsFallback(
      { ...addr, lat: 6.4969, lng: 3.3537 },
      async (body) => {
        bodies.push(body)
        if ("latitude" in body) throw new CourierError("latitude is not allowed", "refused", 422)
        return ok
      },
      () => told++,
    )
    assert.deepEqual(r, ok)
    assert.equal(told, 1)
    assert.deepEqual(bodies, [{ ...a, latitude: 6.4969, longitude: 3.3537 }, a])
  })
  it("a validation error naming lat/long also retries, even when not a 4xx", async () => {
    let calls = 0
    const r = await validateWithCoordsFallback({ ...addr, lat: 6.4969, lng: 3.3537 }, async (body) => {
      calls++
      if ("latitude" in body) throw new CourierError("Invalid longitude value", "bad_response")
      return ok
    }, () => {})
    assert.deepEqual(r, ok)
    assert.equal(calls, 2)
  })
  it("no retry for an outage, a refusal without coordinates, or a second refusal", async () => {
    let calls = 0
    await assert.rejects(
      validateWithCoordsFallback({ ...addr, lat: 6.4969, lng: 3.3537 }, async () => (calls++, Promise.reject(new CourierError("Shipbubble didn't answer (timeout)", "unavailable"))), () => {}),
      (e: unknown) => e instanceof CourierError && e.kind === "unavailable",
    )
    assert.equal(calls, 1)
    calls = 0
    await assert.rejects(validateWithCoordsFallback(addr, async () => (calls++, Promise.reject(new CourierError("Address not found", "refused", 400))), () => {}), CourierError)
    assert.equal(calls, 1)
    calls = 0
    let told = 0
    await assert.rejects(validateWithCoordsFallback({ ...addr, lat: 6.4969, lng: 3.3537 }, async () => (calls++, Promise.reject(new CourierError("Address not found", "refused", 400))), () => told++), CourierError)
    assert.equal(calls, 2)
    assert.equal(told, 1)
  })
})

describe("checkout keeps coordinates only with their place", () => {
  it("drops them when the city changes or the street is cleared", () => {
    const a = { line1: "12 Bode Thomas St", line2: "", city: "Lagos", region: "Lagos", postcode: "", landmark: "", lat: 6.4969, lng: 3.3537, geoCity: "Lagos" }
    assert.equal(keepCoordsIfSamePlace({ ...a, line1: "14 Bode Thomas St" }).lat, 6.4969)
    assert.equal(keepCoordsIfSamePlace({ ...a, city: "lagos " }).lat, 6.4969)
    assert.equal(keepCoordsIfSamePlace({ ...a, city: "Ibadan" }).lat, undefined)
    assert.equal(keepCoordsIfSamePlace({ ...a, line1: "" }).lng, undefined)
    assert.equal("geoCity" in keepCoordsIfSamePlace({ ...a, line1: "" }), false)
  })
})
