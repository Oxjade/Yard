import XCTest
@testable import Yard

// The port of src/lib/charges.ts (Core/Models/Charges.swift), mirroring src/lib/charges.test.ts,
// and the checkout's courier quote state (BagAPI.swift, CheckoutModel.swift).

private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}

final class ChargesTests: XCTestCase {
    /// A server with a VAT rate (the defaults have none).
    private let cfg = ChargesConfig(vatRateBps: 750, buyerFeeBps: 200, buyerFeeMinMinor: 10_000, buyerFeeMaxMinor: 250_000)

    func testNoVatByDefault() {
        let d = ChargesConfig.defaults
        XCTAssertEqual(d, ChargesConfig(vatRateBps: 0, buyerFeeBps: 200, buyerFeeMinMinor: 10_000, buyerFeeMaxMinor: 250_000))
        // ₦25,000 item + ₦3,000 delivery to Lagos: 2% of the item, nothing else.
        let c = Charges.compute(itemsMinor: 2_500_000, deliveryMinor: 300_000, currency: "NGN", country: "NG", config: d)
        XCTAssertEqual(c.serviceFeeMinor, 50_000)
        XCTAssertEqual(c.vatRateBps, 0)
        XCTAssertEqual(c.vatMinor, 0)
        XCTAssertEqual(c.totalMinor, 2_850_000)
        XCTAssertNil(Charges.vatNote(applies: c.vatRateBps > 0, configuredBps: d.vatRateBps), "no words about VAT either")
    }

    func testWorkedExampleLagosWithVat() {
        // ₦25,000 item + ₦3,000 delivery to Lagos
        let c = Charges.compute(itemsMinor: 2_500_000, deliveryMinor: 300_000, currency: "NGN", country: "NG", config: cfg)
        XCTAssertEqual(c.serviceFeeMinor, 50_000) // 2% = ₦500
        XCTAssertEqual(c.vatRateBps, 750)
        XCTAssertEqual(c.vatMinor, 191_250) // 7.5% of (₦25,000 + ₦500); delivery not in the base
        XCTAssertEqual(c.totalMinor, 2_500_000 + 300_000 + 50_000 + 191_250)
    }

    func testRoundsHalfUpOncePerLine() {
        XCTAssertEqual(Charges.bpsHalfUp(1, 5000), 1)
        XCTAssertEqual(Charges.bpsHalfUp(3, 5000), 2)
        XCTAssertEqual(Charges.bpsHalfUp(1, 4999), 0)
        XCTAssertEqual(Charges.bpsHalfUp(1_000_001, 750), 75_000)
        XCTAssertEqual(Charges.bpsHalfUp(1_000_007, 750), 75_001)
        let c = Charges.compute(itemsMinor: 1_234_567, deliveryMinor: 0, currency: "NGN", country: "NG", config: cfg)
        XCTAssertEqual(c.serviceFeeMinor, 24_691)
        XCTAssertEqual(c.vatMinor, Charges.bpsHalfUp(1_234_567 + 24_691, 750))
        XCTAssertEqual(c.vatMinor, 94_444)
    }

    func testStaysExactForVeryLargeAmounts() {
        XCTAssertEqual(Charges.bpsHalfUp(9_000_000_000_000_000, 750), 675_000_000_000_000)
        XCTAssertEqual(Charges.bpsHalfUp(9_000_000_000_000_000, 10_000), 9_000_000_000_000_000)
    }

    func testClampsTheFee() {
        XCTAssertEqual(Charges.serviceFee(itemsMinor: 100_000, currency: "NGN", config: cfg), 10_000)
        XCTAssertEqual(Charges.serviceFee(itemsMinor: 500_000, currency: "NGN", config: cfg), 10_000)
        XCTAssertEqual(Charges.serviceFee(itemsMinor: 12_500_000, currency: "NGN", config: cfg), 250_000)
        XCTAssertEqual(Charges.serviceFee(itemsMinor: 50_000_000, currency: "NGN", config: cfg), 250_000)
        XCTAssertEqual(Charges.serviceFee(itemsMinor: 0, currency: "NGN", config: cfg), 0)
    }

    func testConvertsTheNGNBoundsIntoTheCheckoutCurrency() {
        let minUsd = StaticFX.convert(10_000, from: "NGN", to: "USD")
        let maxUsd = StaticFX.convert(250_000, from: "NGN", to: "USD")
        XCTAssertEqual(minUsd, 7) // ₦100 ≈ $0.07 at the static rate
        XCTAssertEqual(maxUsd, 164)
        XCTAssertEqual(Charges.serviceFee(itemsMinor: 100, currency: "USD", config: cfg), minUsd)
        XCTAssertEqual(Charges.serviceFee(itemsMinor: 10_000_000, currency: "USD", config: cfg), maxUsd)
        XCTAssertEqual(Charges.serviceFee(itemsMinor: 5_000, currency: "USD", config: cfg), min(maxUsd, max(minUsd, 100)))
    }

    func testVatOnlyForNigeriaInNaira() {
        XCTAssertTrue(Charges.vatApplies(country: "NG", currency: "NGN", config: cfg))
        XCTAssertFalse(Charges.vatApplies(country: "GH", currency: "NGN", config: cfg))
        XCTAssertFalse(Charges.vatApplies(country: "NG", currency: "USD", config: cfg))
        XCTAssertFalse(Charges.vatApplies(country: nil, currency: "NGN", config: cfg))
        let gh = Charges.compute(itemsMinor: 10_000, deliveryMinor: 2_000, currency: "GHS", country: "GH", config: cfg)
        XCTAssertEqual(gh.vatMinor, 0)
        XCTAssertEqual(gh.vatRateBps, 0)
        XCTAssertEqual(gh.totalMinor, 10_000 + 2_000 + gh.serviceFeeMinor)
    }

    func testStorePickup() {
        let c = Charges.compute(itemsMinor: 2_500_000, deliveryMinor: 0, currency: "NGN", country: "NG", config: cfg)
        XCTAssertEqual(c.vatMinor, 191_250)
        XCTAssertEqual(c.totalMinor, 2_741_250)
    }

    func testEachChargeTurnsOffAtZero() {
        let noVat = Charges.compute(itemsMinor: 2_500_000, deliveryMinor: 300_000, currency: "NGN", country: "NG", config: ChargesConfig(vatRateBps: 0, buyerFeeBps: 200, buyerFeeMinMinor: 10_000, buyerFeeMaxMinor: 250_000))
        XCTAssertEqual(noVat.vatMinor, 0)
        XCTAssertEqual(noVat.vatRateBps, 0)
        XCTAssertEqual(noVat.serviceFeeMinor, 50_000)
        let noFee = Charges.compute(itemsMinor: 2_500_000, deliveryMinor: 300_000, currency: "NGN", country: "NG", config: ChargesConfig(vatRateBps: 750, buyerFeeBps: 0, buyerFeeMinMinor: 10_000, buyerFeeMaxMinor: 250_000))
        XCTAssertEqual(noFee.serviceFeeMinor, 0)
        XCTAssertEqual(noFee.vatMinor, 187_500)
        let neither = Charges.compute(itemsMinor: 2_500_000, deliveryMinor: 300_000, currency: "NGN", country: "NG", config: ChargesConfig(vatRateBps: 0, buyerFeeBps: 0, buyerFeeMinMinor: 10_000, buyerFeeMaxMinor: 250_000))
        XCTAssertEqual(neither.totalMinor, 2_800_000)
    }

    func testSplitsWithPartsThatSumExactly() {
        XCTAssertEqual(Charges.splitProRata(100, [1, 1, 1]), [34, 33, 33])
        XCTAssertEqual(Charges.splitProRata(10, [3, 3, 4]), [3, 3, 4])
        XCTAssertEqual(Charges.splitProRata(50_000, [2_000_000, 500_000]), [40_000, 10_000])
        XCTAssertEqual(Charges.splitProRata(7, [0, 0]), [7, 0])
        XCTAssertEqual(Charges.splitProRata(0, [5, 6]), [0, 0])
        XCTAssertEqual(Charges.splitProRata(1, [1, 3]), [0, 1])
        for seed in 1..<200 {
            let weights = (0..<((seed % 5) + 1)).map { i in ((seed * 7919 + i * 104_729) % 9_999_991) + 1 }
            let total = (seed * 15_485_863) % 1_000_003
            let parts = Charges.splitProRata(total, weights)
            XCTAssertEqual(parts.reduce(0, +), total)
            let sum = Double(weights.reduce(0, +))
            for (i, p) in parts.enumerated() {
                XCTAssertLessThan(abs(Double(p) - Double(total) * Double(weights[i]) / sum), 1)
            }
        }
    }

    func testPartialRefundVat() {
        XCTAssertEqual(Charges.vatForPartialRefund(subtotalMinor: 2_500_000, serviceFeeMinor: 50_000, vatMinor: 191_250, refundItemsMinor: 1_000_000), 75_000)
        XCTAssertEqual(Charges.vatForPartialRefund(subtotalMinor: 2_500_000, serviceFeeMinor: 50_000, vatMinor: 191_250, refundItemsMinor: 2_500_000), 187_500)
        XCTAssertEqual(Charges.vatForPartialRefund(subtotalMinor: 2_500_000, serviceFeeMinor: 50_000, vatMinor: 191_250, refundItemsMinor: 2_500_000, vatRefundedMinor: 150_000), 41_250)
        XCTAssertEqual(Charges.vatForPartialRefund(subtotalMinor: 2_500_000, serviceFeeMinor: 50_000, vatMinor: 0, refundItemsMinor: 1_000_000), 0)
    }

    func testLabelsTheVatLine() {
        XCTAssertEqual(Charges.vatLabel(750), "VAT (7.5%)")
        XCTAssertEqual(Charges.vatLabel(1000), "VAT (10%)")
        XCTAssertEqual(Charges.vatLabel(1234), "VAT (12.34%)")
    }

    func testVatNote() {
        XCTAssertEqual(Charges.vatNote(applies: true, configuredBps: 750), "VAT is charged on the pieces and the service fee, not on delivery.")
        XCTAssertEqual(Charges.vatNote(applies: false, configuredBps: 750), "VAT applies only to orders delivered in Nigeria.")
        XCTAssertNil(Charges.vatNote(applies: false, configuredBps: 0))
    }

    func testProviderNameReadsWellInThePossessive() {
        XCTAssertEqual(BagMarkets.possessive("Paystack"), "Paystack's")
        XCTAssertEqual(BagMarkets.possessive(BagMarkets.providerName("bachs")), "Bachs'", "never \"Bachs's\"")
        XCTAssertEqual(BagMarkets.possessive(" Bachs "), "Bachs'")
    }

    @MainActor
    func testPaymentNoteDefaultsToPaystack() {
        let m = CheckoutModel(quotes: BagQuoteLoader.preview(cart: nil, quotes: []))
        XCTAssertEqual(m.paymentPageNote, "You pay on Paystack's secure page. Card details are typed there, never in Yard.")
    }

    func testDecodesTheServerConfigAndFallsBack() throws {
        let opts = try decode(BagCheckoutOptions.self, #"{"mode":"live","provider":"bachs","currencies":["NGN"],"charges":{"vatRateBps":0,"buyerFeeBps":150,"buyerFeeMinMinor":5000,"buyerFeeMaxMinor":250000}}"#)
        XCTAssertEqual(opts.charges, ChargesConfig(vatRateBps: 0, buyerFeeBps: 150, buyerFeeMinMinor: 5000, buyerFeeMaxMinor: 250_000))
        let old = try decode(BagCheckoutOptions.self, #"{"mode":"live","provider":"paystack","currencies":["NGN"]}"#)
        XCTAssertEqual(old.charges, ChargesConfig.defaults)
    }

    func testOrderDtosCarryFeeAndVat() throws {
        let checkout = try decode(OrderCheckout.self, #"{"id":"co_1","status":"paid","currency":"NGN","subtotalMinor":2500000,"shippingMinor":300000,"vatMinor":191250,"vatRateBps":750,"serviceFeeMinor":50000,"totalMinor":3041250,"orderIds":[],"createdAt":"2026-11-28T10:00:00.000Z"}"#)
        XCTAssertEqual(checkout.vatMinor, 191_250)
        XCTAssertEqual(checkout.vatRateBps, 750)
        XCTAssertEqual(checkout.serviceFeeMinor, 50_000)
        let older = try decode(OrderCheckout.self, #"{"id":"co_2","status":"paid","currency":"NGN","subtotalMinor":100,"shippingMinor":0,"totalMinor":100}"#)
        XCTAssertEqual(older.vatMinor, 0)
        XCTAssertEqual(older.serviceFeeMinor, 0)
        let started = try decode(BagCheckout.self, #"{"id":"co_3","status":"pending_payment","currency":"NGN","subtotalMinor":2500000,"shippingMinor":0,"vatMinor":191250,"vatRateBps":750,"serviceFeeMinor":50000,"totalMinor":2741250}"#)
        XCTAssertEqual(started.serviceFeeMinor, 50_000)
        XCTAssertEqual(started.vatMinor, 191_250)
    }
}

// MARK: - Courier quotes

final class CourierQuoteTests: XCTestCase {
    /// POST /api/shipping/quote, a courier brand with the address in: Yard's Standard and Express
    /// picks (each via its courier) and store pickup.
    private let courierAnswer = #"""
    { "groups": [ { "brandId": "b1", "brand": { "id": "b1", "name": "Acme Studio" }, "handling": [1, 2],
        "subtotal": { "amount": 2500000, "currency": "NGN" }, "unavailable": false, "quoteToken": "q1.x.y", "courierAtCheckout": true,
        "options": [
          { "methodId": "c1", "service": "standard", "label": "Standard", "available": true, "price": { "amount": 310000, "currency": "NGN" },
            "free": false, "transit": [1, 3], "providerId": "courier:shipbubble", "guaranteed": false, "key": "c:gig:standard",
            "courier": { "name": "GIG Logistics", "image": "https://cdn.example.com/gig.png", "eta": "Within 2 days", "expiresAt": "2026-11-29T12:00:00.000Z" } },
          { "methodId": "c2", "service": "express", "label": "Express", "available": true, "price": { "amount": 520000, "currency": "NGN" },
            "free": false, "transit": [1, 1], "providerId": "courier:shipbubble", "guaranteed": false, "key": "c:dhl:express",
            "courier": { "name": "DHL", "image": null, "eta": null, "expiresAt": "2026-11-29T12:00:00.000Z" } },
          { "methodId": "p1", "service": "pickup", "label": "Acme store, Yaba", "available": true, "price": { "amount": 0, "currency": "NGN" },
            "free": true, "transit": [0, 0], "providerId": "manual", "guaranteed": false, "key": "pickup" }
        ] } ], "computedAt": "2026-11-29T11:30:00.000Z", "expiresAt": "2026-11-29T12:00:00.000Z" }
    """#

    func testDecodesLiveCourierOptions() throws {
        let r = try decode(BagShippingQuoteResponse.self, courierAnswer)
        let q = try XCTUnwrap(r.groups.first)
        XCTAssertEqual(q.brandName, "Acme Studio")
        XCTAssertTrue(q.courierAtCheckout)
        XCTAssertFalse(q.courierPending)
        XCTAssertEqual(q.options.map { $0.optionKey }, ["c:gig:standard", "c:dhl:express", "pickup"])
        XCTAssertEqual(q.options[0].priceMinor, 310_000)
        XCTAssertEqual(q.options[0].currency, "NGN")
        XCTAssertEqual(q.options[0].courier?.name, "GIG Logistics")
        XCTAssertEqual(q.options.map { $0.title }, ["Standard", "Express", "Acme store, Yaba"])
        XCTAssertEqual(q.options[0].detailNote, "Within 2 days")
        XCTAssertEqual(q.options[1].detailNote, "1 business day in transit")
        XCTAssertEqual(q.options[2].detailNote, "Collect from the brand's store")
        XCTAssertEqual(q.options.map { $0.viaText }, ["via GIG Logistics", "via DHL", nil])
        // The default is standard (the cheapest courier); a key picks exactly.
        XCTAssertEqual(q.option(for: nil)?.optionKey, "c:gig:standard")
        XCTAssertEqual(q.option(for: "c:dhl:express")?.optionKey, "c:dhl:express")
        XCTAssertEqual(q.option(for: "pickup")?.optionKey, "pickup")
        // A plain service never picks a courier rate by accident: it falls back to the default.
        XCTAssertEqual(q.option(for: "express")?.optionKey, "c:gig:standard")
    }

    func testChoiceSendsTheCourierKey() throws {
        let q = try XCTUnwrap(try decode(BagShippingQuoteResponse.self, courierAnswer).groups.first)
        let courier = BagStartCheckoutBody.Choice(brandId: "b1", option: try XCTUnwrap(q.option(for: "c:dhl:express")))
        XCTAssertEqual(courier.service, "express")
        XCTAssertEqual(courier.option, "c:dhl:express")
        let pickup = BagStartCheckoutBody.Choice(brandId: "b1", option: try XCTUnwrap(q.option(for: "pickup")))
        XCTAssertEqual(pickup.service, "pickup")
        XCTAssertNil(pickup.option)
        let json = String(decoding: try JSONEncoder().encode(pickup), as: UTF8.self)
        XCTAssertFalse(json.contains("option"), "a nil option is left out (the server's body is strict)")
    }

    func testCartQuotePendingHasNoParcelPrice() throws {
        // GET /api/cart › groups[].shipping for a courier brand before the address: pickup only, pending.
        let q = try decode(BagGroupQuote.self, #"{"brandId":"b1","brandName":"Acme Studio","unavailable":false,"courierPending":true,"options":[{"service":"pickup","label":"Acme store","available":true,"priceMinor":0,"currency":"NGN","free":true,"key":"pickup"}]}"#)
        XCTAssertTrue(q.courierPending)
        XCTAssertTrue(q.courierAtCheckout)
        XCTAssertTrue(q.isPricedAtCheckout)
        XCTAssertNil(q.option(for: nil), "no parcel price until the courier prices the address")
        XCTAssertEqual(q.option(for: "pickup")?.service, "pickup")
    }

    func testCourierFailureLeavesStorePickupOrBlocks() throws {
        let reason = "We couldn't get a courier price for this address right now. Check the address or try again in a moment."
        let withPickup = try decode(BagGroupQuote.self, #"{"brandId":"b1","brand":{"name":"Acme"},"unavailable":false,"courierAtCheckout":true,"reason":"\#(reason)","options":[{"service":"pickup","label":"Acme store","available":true,"price":{"amount":0,"currency":"NGN"},"free":true,"key":"pickup"}]}"#)
        XCTAssertEqual(withPickup.option(for: nil)?.service, "pickup", "store pickup is chosen by default")
        XCTAssertEqual(withPickup.reason, reason)
        let blocked = try decode(BagGroupQuote.self, #"{"brandId":"b1","brand":{"name":"Acme"},"unavailable":true,"courierAtCheckout":true,"reason":"\#(reason)","options":[]}"#)
        XCTAssertNil(blocked.option(for: nil))
        XCTAssertTrue(blocked.unavailable)
    }

    func testBrandOwnRatesUnchanged() throws {
        let q = try decode(BagGroupQuote.self, #"{"brandId":"b2","brandName":"Northside","unavailable":false,"options":[{"service":"standard","label":"Standard","available":true,"priceMinor":300000,"currency":"NGN","free":false},{"service":"express","label":"Express","available":true,"priceMinor":600000,"currency":"NGN","free":false}]}"#)
        XCTAssertFalse(q.courierAtCheckout)
        XCTAssertEqual(q.option(for: nil)?.optionKey, "standard")
        XCTAssertEqual(q.option(for: "express")?.optionKey, "express")
        XCTAssertNil(BagStartCheckoutBody.Choice(brandId: "b2", option: try XCTUnwrap(q.option(for: "express"))).option)
    }

    // MARK: Checkout model

    private let cartJSON = #"""
    { "id": "cart_1", "currency": "NGN", "itemCount": 1, "subtotalMinor": 2500000, "issues": [], "removedSample": 0,
      "lines": [ { "variantId": "v1", "productId": "p1", "brandId": "b1", "title": "Tee", "qty": 1, "available": 4, "unitMinor": 2500000, "lineMinor": 2500000, "status": "ok", "brandName": "Acme Studio" } ],
      "groups": [ { "brandId": "b1", "variantIds": ["v1"], "subtotalMinor": 2500000 } ] }
    """#

    @MainActor
    private func model(pending: Bool) throws -> CheckoutModel {
        let cart = try decode(Cart.self, cartJSON)
        let quote = pending
            ? BagGroupQuote(brandId: "b1", brandName: "Acme Studio", options: [], courierPending: true)
            : BagGroupQuote(brandId: "b1", brandName: "Acme Studio", options: [BagQuoteOption(service: "standard", label: "Standard", priceMinor: 300_000, currency: "NGN")])
        let m = CheckoutModel(quotes: BagQuoteLoader.preview(cart: cart, quotes: [quote]))
        m.country = "NG"
        m.name = ""
        m.phone = ""
        m.line1 = ""
        m.line2 = ""
        m.city = ""
        m.region = ""
        m.postcode = ""
        return m
    }

    @MainActor
    private func fillAddress(_ m: CheckoutModel) {
        m.name = "Ada Obi"
        m.phone = "0803 123 4567"
        m.line1 = "12 Herbert Macaulay Way"
        m.city = "Yaba"
        m.region = "Lagos"
    }

    @MainActor
    func testTotalIncludesTheFeeAndNoVat() throws {
        let m = try model(pending: false)
        XCTAssertEqual(m.shippingMinor, 300_000)
        XCTAssertEqual(m.charges?.serviceFeeMinor, 50_000)
        XCTAssertEqual(m.charges?.vatMinor, 0)
        XCTAssertEqual(m.charges?.vatRateBps, 0)
        XCTAssertEqual(m.totalMinor, 2_500_000 + 300_000 + 50_000)
        XCTAssertEqual(m.courierState(for: "b1"), .notCourier)
        XCTAssertNil(m.courierRequest, "no courier brand: nothing to ask")
    }

    @MainActor
    func testCourierBrandWaitsForTheAddress() throws {
        let m = try model(pending: true)
        XCTAssertEqual(m.courierBrandIds, ["b1"])
        XCTAssertEqual(m.courierState(for: "b1"), .waitingForAddress)
        XCTAssertNil(m.shippingMinor)
        XCTAssertNil(m.totalMinor)
        XCTAssertTrue(m.shippingAfterAddress)
        XCTAssertEqual(m.shippingBlock, "Acme Studio ships by courier, priced once your address is in.")
        // The fee is known before delivery is.
        XCTAssertEqual(m.charges?.serviceFeeMinor, 50_000)
        XCTAssertEqual(m.charges?.vatMinor, 0)
    }

    @MainActor
    func testCourierRequestCarriesTheAddressAsPaySendsIt() throws {
        let m = try model(pending: true)
        fillAddress(m)
        let body = try XCTUnwrap(m.courierRequest)
        XCTAssertEqual(body.to, "NG")
        XCTAssertEqual(body.currency, "NGN")
        XCTAssertEqual(body.groups.map { $0.brandId }, ["b1"])
        XCTAssertEqual(body.groups.first?.lines, [BagShippingQuoteBody.Line(productId: "p1", variantId: "v1", qty: 1)])
        let shipTo = try XCTUnwrap(m.shipToValue)
        XCTAssertEqual(body.address.name, shipTo.name)
        XCTAssertEqual(body.address.phone, shipTo.phone)
        XCTAssertEqual(body.address.line1, shipTo.line1)
        XCTAssertEqual(body.address.city, "Yaba, Lagos")
        XCTAssertEqual(body.address.city, shipTo.city)
        XCTAssertNil(body.address.postcode)
        XCTAssertEqual(body.address.phone, "+234 8031234567")
        XCTAssertNotNil(m.courierKey)
        // Before the courier answers, the brand is loading and Pay waits.
        XCTAssertEqual(m.courierState(for: "b1"), .loading)
        XCTAssertNotNil(m.shippingBlock)
    }
}
