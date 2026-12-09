import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { forwardKey, googleGeocodeUrl, mapGoogleGeocode, mapNominatimSearch, nominatimSearchUrl } from "./forward-core"

describe("forward geocoding", () => {
  it("keys ignore case, spacing and punctuation", () => {
    assert.equal(forwardKey("Unilag Shopping Complex,  Akoka", "ng"), forwardKey("unilag shopping complex akoka", "NG"))
  })
  it("builds country-limited URLs", () => {
    const g = googleGeocodeUrl("12 Bode Thomas St, Lagos", "NG", "k")
    assert.match(g, /components=country:NG/)
    assert.match(g, /address=12%20Bode%20Thomas%20St%2C%20Lagos/)
    assert.match(nominatimSearchUrl("https://n.example/", "x", "NG"), /^https:\/\/n\.example\/search\?.*countrycodes=ng/)
  })
  it("reads Google answers", () => {
    const ok = { status: "OK", results: [{ formatted_address: "University of Lagos, Akoka", types: ["establishment"], geometry: { location: { lat: 6.5158, lng: 3.3898 }, location_type: "GEOMETRIC_CENTER" } }] }
    assert.deepEqual(mapGoogleGeocode(ok), { lat: 6.5158, lng: 3.3898, formatted: "University of Lagos, Akoka", precise: true })
    const city = { status: "OK", results: [{ types: ["locality"], geometry: { location: { lat: 6.5, lng: 3.4 }, location_type: "APPROXIMATE" } }] }
    assert.equal(mapGoogleGeocode(city)?.precise, false)
    assert.equal(mapGoogleGeocode({ status: "ZERO_RESULTS", results: [] }), null)
    assert.throws(() => mapGoogleGeocode({ status: "REQUEST_DENIED", error_message: "bad key" }), /REQUEST_DENIED: bad key/)
  })
  it("reads Nominatim answers", () => {
    assert.deepEqual(mapNominatimSearch([{ lat: "6.51", lon: "3.39", display_name: "Akoka", place_rank: 30 }]), { lat: 6.51, lng: 3.39, formatted: "Akoka", precise: true })
    assert.equal(mapNominatimSearch([]), null)
    assert.equal(mapNominatimSearch([{ lat: "0", lon: "0" }]), null)
  })
})
