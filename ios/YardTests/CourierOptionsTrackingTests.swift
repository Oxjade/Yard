import XCTest
@testable import Yard

// Yard's Standard / Express courier picks at checkout (BagAPI.swift) and the order-tracking distance
// notice (OrderModels.swift OrderTrackingDistance, OrderDetail.distanceNotice), per docs/APP.md
// "Courier delivery: Standard / Express, and how far away is your order".

private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}

final class CourierOptionMappingTests: XCTestCase {
    private let answer = #"""
    { "groups": [ { "brandId": "b1", "brand": { "id": "b1", "name": "Lagos Static" }, "unavailable": false, "courierAtCheckout": true,
        "options": [
          { "service": "standard", "label": "Standard", "available": true, "price": { "amount": 260000, "currency": "NGN" }, "free": false,
            "transit": [2, 4], "key": "c:gig:standard", "estimate": { "arrivalFrom": "2026-12-02", "arrivalTo": "2026-12-04" },
            "courier": { "name": "GIG Logistics", "image": "https://cdn.example.com/gig.png", "eta": "2-4 working days", "expiresAt": "2026-11-29T12:00:00.000Z" } },
          { "service": "express", "label": "Express", "available": true, "price": { "amount": 450000, "currency": "NGN" }, "free": false,
            "transit": [1, 1], "key": "c:kwik:same_day",
            "courier": { "name": "Kwik", "image": null, "eta": "  ", "expiresAt": "2026-11-29T12:00:00.000Z" } },
          { "service": "pickup", "label": "Lagos Static, Yaba", "available": true, "price": { "amount": 0, "currency": "NGN" }, "free": true, "transit": [0, 0], "key": "pickup" }
        ] } ] }
    """#

    func testStandardAndExpressAreTitledByYardWithTheCourierSecondary() throws {
        let q = try XCTUnwrap(try decode(BagShippingQuoteResponse.self, answer).groups.first)
        let standard = q.options[0], express = q.options[1], pickup = q.options[2]
        XCTAssertEqual(standard.title, "Standard")
        XCTAssertEqual(standard.viaText, "via GIG Logistics")
        XCTAssertEqual(standard.courier?.imageURL?.absoluteString, "https://cdn.example.com/gig.png")
        XCTAssertEqual(standard.detailNote, "2-4 working days")
        XCTAssertNotNil(standard.arrivalText)
        XCTAssertEqual(standard.priceMinor, 260_000)
        XCTAssertEqual(express.title, "Express")
        XCTAssertEqual(express.viaText, "via Kwik")
        XCTAssertNil(express.courier?.imageURL, "no logo: only the name shows")
        XCTAssertEqual(express.detailNote, "1 business day in transit", "a blank courier ETA falls back to the transit days")
        XCTAssertEqual(pickup.title, "Lagos Static, Yaba")
        XCTAssertNil(pickup.viaText)
    }

    func testPlacingSendsServiceAndKeyAndTheKeyDecides() throws {
        let q = try XCTUnwrap(try decode(BagShippingQuoteResponse.self, answer).groups.first)
        XCTAssertEqual(q.option(for: nil)?.optionKey, "c:gig:standard", "the default is Standard")
        let express = try XCTUnwrap(q.option(for: "c:kwik:same_day"))
        let choice = BagStartCheckoutBody.Choice(brandId: "b1", option: express)
        let json = try XCTUnwrap(try JSONSerialization.jsonObject(with: JSONEncoder().encode(choice)) as? [String: String])
        XCTAssertEqual(json, ["brandId": "b1", "service": "express", "option": "c:kwik:same_day"])
    }

    func testAKeyNoLongerOfferedFallsBackSoTheShopperChoosesAgain() throws {
        // After a 409 "A delivery option changed. Choose again." the re-quote no longer has the old key.
        let q = try XCTUnwrap(try decode(BagShippingQuoteResponse.self, answer).groups.first)
        XCTAssertEqual(q.option(for: "c:dhl:express")?.optionKey, "c:gig:standard")
    }

    func testBrandOwnRatesHaveNoCourierLine() throws {
        let o = try decode(BagQuoteOption.self, #"{"service":"express","label":"Express","available":true,"priceMinor":1500,"currency":"GBP","free":false,"transit":[1,2]}"#)
        XCTAssertEqual(o.title, "Express")
        XCTAssertNil(o.viaText)
        XCTAssertNil(o.detailNote)
        XCTAssertEqual(o.optionKey, "express")
    }
}

final class OrderTrackingDistanceTests: XCTestCase {
    private func order(merchant: String, fulfilment: String = "unfulfilled", delivery: String) throws -> OrderDetail {
        let json = #"""
        { "order": { "id": "o1", "reference": "YD-1", "currency": "NGN", "totalMinor": 100,
          "states": { "merchant": "\#(merchant)", "payment": "paid", "fulfilment": "\#(fulfilment)" },
          "lines": [], "timeline": [], "delivery": \#(delivery) } }
        """#
        return try decode(OrderDetailResponse.self, json).order
    }

    private let pickupTracking = #"""
    { "service": "standard", "events": [], "tracking": { "stage": "preparing", "distanceKm": 12, "distanceFrom": "pickup",
      "approximate": true, "sameCity": false, "parcelLocation": null, "message": "Your order is about 12 km away, at Lagos Static's pickup point" } }
    """#

    func testDecodesTheTrackingDistance() throws {
        let o = try order(merchant: "paid", delivery: pickupTracking)
        let t = try XCTUnwrap(o.delivery?.tracking)
        XCTAssertEqual(t.stage, "preparing")
        XCTAssertEqual(t.distanceKm, 12)
        XCTAssertEqual(t.distanceFrom, "pickup")
        XCTAssertTrue(t.approximate)
        XCTAssertFalse(t.sameCity)
        XCTAssertNil(t.parcelLocation)
        XCTAssertEqual(o.distanceNotice?.message, "Your order is about 12 km away, at Lagos Static's pickup point")
        XCTAssertEqual(t.note, "As the crow flies from the pickup point, by city. Updates when the courier reports where it is.")
    }

    func testNotes() {
        XCTAssertEqual(OrderTrackingDistance(stage: "preparing", distanceKm: 4.3, distanceFrom: "pickup", message: "m").note,
                       "As the crow flies from the pickup point. Updates when the courier reports where it is.")
        XCTAssertEqual(OrderTrackingDistance(stage: "on_the_way", distanceKm: 80, distanceFrom: "parcel", parcelLocation: "Ibadan hub", message: "m").note,
                       "As the crow flies, from the courier's last update.")
        XCTAssertEqual(OrderTrackingDistance(stage: "on_the_way", distanceKm: 80, distanceFrom: "parcel", approximate: true, message: "m").note,
                       "As the crow flies, from the courier's last update (by city).")
        XCTAssertNil(OrderTrackingDistance(stage: "out_for_delivery", message: "Out for delivery — on its way to you").note)
    }

    func testParcelTrackingKeepsTheCourierLocation() throws {
        let o = try order(merchant: "shipped", fulfilment: "shipped", delivery: #"""
        { "events": [], "tracking": { "stage": "on_the_way", "distanceKm": 118, "distanceFrom": "parcel", "approximate": false, "sameCity": false,
          "parcelLocation": "Ibadan hub", "message": "Your order is about 118 km away (last reported in Ibadan hub)" } }
        """#)
        XCTAssertEqual(o.distanceNotice?.parcelLocation, "Ibadan hub")
        XCTAssertEqual(o.distanceNotice?.message, "Your order is about 118 km away (last reported in Ibadan hub)")
    }

    func testNullMissingOrMalformedShowsNothing() throws {
        XCTAssertNil(try order(merchant: "paid", delivery: #"{ "events": [], "tracking": null }"#).distanceNotice)
        XCTAssertNil(try order(merchant: "paid", delivery: #"{ "events": [] }"#).distanceNotice, "older servers")
        XCTAssertNil(try order(merchant: "paid", delivery: #"{ "events": [], "tracking": "x" }"#).distanceNotice)
        XCTAssertNil(try order(merchant: "paid", delivery: #"{ "events": [], "tracking": { "stage": "preparing", "message": " " } }"#).distanceNotice)
        XCTAssertNil(try order(merchant: "paid", delivery: "null").distanceNotice)
    }

    func testHiddenOnceDeliveredOrCancelled() throws {
        XCTAssertNotNil(try order(merchant: "processing", delivery: pickupTracking).distanceNotice)
        XCTAssertNil(try order(merchant: "delivered", fulfilment: "delivered", delivery: pickupTracking).distanceNotice)
        XCTAssertNil(try order(merchant: "cancelled", delivery: pickupTracking).distanceNotice)
        XCTAssertNil(try order(merchant: "refunded", delivery: pickupTracking).distanceNotice)
        XCTAssertNil(try order(merchant: "shipped", fulfilment: "delivered", delivery: pickupTracking).distanceNotice)
    }
}
