import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { haversineKm } from "../../lib/around/gazetteer"
import { exactPoint, formatKm, locationPoint, placePoint, roundKm, trackingDistance, trackingStage } from "./order-distance"
import { parseWebhookBody } from "./providers/shipbubble-core"

/* "How far away is your order" (docs/SHIPPING.md › Distance): pure, no I/O. */

const surulere = exactPoint(6.4969, 3.3537)!
const lekki = exactPoint(6.4478, 3.4723)!
const brand = "Lagos Static"

describe("order distance: points", () => {
  it("haversine: Lagos to Abuja is about 520 km; a point to itself is 0", () => {
    const km = haversineKm(6.5244, 3.3792, 9.0765, 7.3986)
    assert.ok(km > 510 && km < 540, String(km))
    assert.equal(haversineKm(6.5, 3.3, 6.5, 3.3), 0)
  })
  it("rounding: under 10 km to one decimal, else whole km", () => {
    assert.equal(roundKm(4.26), 4.3)
    assert.equal(roundKm(0.02), 0.1, "never 0 km")
    assert.equal(roundKm(9.94), 9.9)
    assert.equal(roundKm(12.4), 12)
    assert.equal(roundKm(349.6), 350)
    assert.equal(formatKm(4.3), "4.3 km")
    assert.equal(formatKm(1204), "1,204 km")
  })
  it("the provider's coordinates are precise; bad ones are ignored", () => {
    assert.deepEqual(exactPoint(6.4969, 3.3537), { lat: 6.4969, lng: 3.3537, precise: true, citySlug: "lagos" })
    assert.equal(exactPoint(null, 3), null)
    assert.equal(exactPoint(95, 3), null)
  })
  it("the gazetteer places an address by neighbourhood, else city, in its country (approximate)", () => {
    assert.deepEqual(placePoint({ city: "Lagos", line: "4 Admiralty Way, Lekki Phase 1", country: "NG" }), { lat: 6.4478, lng: 3.4723, precise: false, citySlug: "lagos" })
    assert.deepEqual(placePoint({ city: "Lagos", line: "12 Some Street", country: "NG" }), { lat: 6.5244, lng: 3.3792, precise: false, citySlug: "lagos" })
    assert.equal(placePoint({ city: "Ibadan", country: "NG" })?.citySlug, "ibadan")
    assert.equal(placePoint({ city: "Yaba", country: "NG" })?.citySlug, "lagos", "a neighbourhood typed as the city")
    assert.equal(placePoint({ city: "Smalltown", line: "1 Road", country: "NG" }), null, "unknown places get no point, not a guess")
    assert.equal(placePoint({ city: "Lagos", country: "GH" }), null, "never a city in another country")
  })
  it("a courier's location words place the parcel at city level", () => {
    assert.equal(locationPoint("IBADAN HUB", "NG")?.citySlug, "ibadan")
    assert.equal(locationPoint("Sorting centre", "NG"), null)
    assert.equal(locationPoint(null, "NG"), null)
  })
  it("tracking answers carry the parcel's coordinates when the newest event has them", () => {
    const raw = JSON.stringify({ event: "shipment.status.changed", order_id: "SB-1", status: "in_transit", events: [{ location: "Lagos" }, { location: "Ibadan hub", latitude: 7.3775, longitude: 3.947 }] })
    const u = parseWebhookBody(raw)
    assert.equal(u.location, "Ibadan hub")
    assert.deepEqual([u.locationLat, u.locationLng], [7.3775, 3.947])
    const words = parseWebhookBody(JSON.stringify({ order_id: "SB-1", status: "in_transit", events: [{ location: "Ibadan" }] }))
    assert.deepEqual([words.locationLat, words.locationLng], [null, null])
  })
})

describe("order distance: what the shopper sees", () => {
  const paid = { paid: true, status: "paid", service: "standard" }
  it("stage: hidden unless paid, for store pickup, and after delivery or a return", () => {
    assert.equal(trackingStage({ ...paid, paid: false }, []), null)
    assert.equal(trackingStage({ ...paid, service: "pickup" }, []), null)
    assert.equal(trackingStage({ ...paid, status: "cancelled" }, []), null)
    assert.equal(trackingStage(paid, ["shipped", "delivered"]), null)
    assert.equal(trackingStage(paid, ["shipped", "returned"]), null)
    assert.equal(trackingStage(paid, []), "preparing")
    assert.equal(trackingStage(paid, ["label_created"]), "preparing")
    assert.equal(trackingStage(paid, ["shipped"]), "on_the_way")
    assert.equal(trackingStage(paid, ["shipped", "in_transit", "exception"]), "on_the_way", "a delay keeps the last step")
    assert.equal(trackingStage(paid, ["shipped", "out_for_delivery"]), "out_for_delivery")
    assert.equal(trackingStage({ ...paid, service: "express" }, ["shipped", "in_transit"], "out_for_delivery"), "out_for_delivery", "the courier's own words")
  })
  it("pickup → shopper with precise points: whole km, said as measured from the pickup point", () => {
    const t = trackingDistance({ stage: "on_the_way", pickup: surulere, receiver: lekki, brandName: brand })!
    assert.equal(t.distanceFrom, "pickup")
    assert.equal(t.approximate, false)
    assert.equal(t.distanceKm, 14)
    assert.equal(t.message, "Your order is about 14 km away, measured from Lagos Static's pickup point")
    const before = trackingDistance({ stage: "preparing", pickup: surulere, receiver: lekki, brandName: brand })!
    assert.equal(before.message, "Your order is about 14 km away, at Lagos Static's pickup point")
  })
  it("inter-state at city level: approximate whole km", () => {
    const t = trackingDistance({ stage: "on_the_way", pickup: placePoint({ city: "Lagos", country: "NG" }), receiver: placePoint({ city: "Abuja", country: "NG" }), brandName: brand })!
    assert.equal(t.approximate, true)
    assert.equal(t.sameCity, false)
    assert.ok(t.distanceKm! > 500 && t.distanceKm! < 540 && Number.isInteger(t.distanceKm), String(t.distanceKm))
  })
  it("same city at city level: 'in your city', no number", () => {
    const t = trackingDistance({ stage: "on_the_way", pickup: placePoint({ city: "Lagos", country: "NG" }), receiver: lekki, brandName: brand })!
    assert.equal(t.sameCity, true)
    assert.equal(t.distanceKm, null)
    assert.equal(t.message, "Your order is on its way from within your city")
    assert.equal(trackingDistance({ stage: "preparing", pickup: placePoint({ city: "Lagos", country: "NG" }), receiver: placePoint({ city: "Lagos", line: "Lekki", country: "NG" }), brandName: brand })!.message, "Lagos Static is sending it from your city")
  })
  it("a courier position: parcel → shopper, with the courier's words; ignored before it ships", () => {
    const ibadan = locationPoint("Ibadan hub", "NG")
    const t = trackingDistance({ stage: "on_the_way", pickup: surulere, receiver: placePoint({ city: "Abuja", country: "NG" }), parcel: ibadan, parcelLocation: "Ibadan hub", brandName: brand })!
    assert.equal(t.distanceFrom, "parcel")
    assert.equal(t.approximate, true)
    assert.match(t.message, /^Your order is about \d+ km away \(last reported in Ibadan hub\)$/)
    const early = trackingDistance({ stage: "preparing", pickup: surulere, receiver: lekki, parcel: ibadan, brandName: brand })!
    assert.equal(early.distanceFrom, "pickup")
    const here = trackingDistance({ stage: "on_the_way", pickup: surulere, receiver: lekki, parcel: locationPoint("Lagos", "NG"), parcelLocation: "Lagos", brandName: brand })!
    assert.equal(here.message, "Your order is in your city")
  })
  it("out for delivery: no pickup-point number, the parcel's when the courier placed it", () => {
    const t = trackingDistance({ stage: "out_for_delivery", pickup: surulere, receiver: lekki, brandName: brand })!
    assert.deepEqual([t.message, t.distanceKm, t.distanceFrom], ["Out for delivery — on its way to you", null, null])
    const p = trackingDistance({ stage: "out_for_delivery", pickup: surulere, receiver: lekki, parcel: exactPoint(6.45, 3.46), brandName: brand })!
    assert.equal(p.distanceFrom, "parcel")
    assert.equal(p.distanceKm, 1.4)
  })
  it("nothing to show: no stage, or no point for the shopper or the start", () => {
    assert.equal(trackingDistance({ stage: null, pickup: surulere, receiver: lekki, brandName: brand }), null)
    assert.equal(trackingDistance({ stage: "on_the_way", pickup: surulere, receiver: null, brandName: brand }), null)
    assert.equal(trackingDistance({ stage: "on_the_way", pickup: null, receiver: lekki, brandName: brand }), null)
  })
})
