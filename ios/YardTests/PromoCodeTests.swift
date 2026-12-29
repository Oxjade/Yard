import XCTest
@testable import Yard

// Promo codes at checkout (PromoCodes.swift, CheckoutModel.swift): code cleaning, the server's
// answer with and without its optional parts, the discount in the total and the service fee
// (src/lib/charges.ts on the pieces after the discount), and the rows on orders.

private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}

final class PromoCodeRulesTests: XCTestCase {
    func testCleansACodeAsTyped() {
        XCTAssertEqual(PromoCodes.clean("welcome10"), "WELCOME10")
        XCTAssertEqual(PromoCodes.clean("  Welcome 10 \n"), "WELCOME10")
        XCTAssertEqual(PromoCodes.clean("save\u{00A0}20"), "SAVE20", "a no-break space from a paste")
        XCTAssertEqual(PromoCodes.clean("   "), "")
    }

    func testWhatCanBeACode() {
        XCTAssertTrue(PromoCodes.isCode("ABC"))
        XCTAssertTrue(PromoCodes.isCode("WELCOME10"))
        XCTAssertTrue(PromoCodes.isCode("A2345678901234567890"), "20 characters")
        XCTAssertFalse(PromoCodes.isCode("AB"))
        XCTAssertFalse(PromoCodes.isCode("A23456789012345678901"), "21 characters")
        XCTAssertFalse(PromoCodes.isCode("SAVE-20"))
        XCTAssertFalse(PromoCodes.isCode("SÀLE20"))
        XCTAssertFalse(PromoCodes.isCode("٣٤٥"), "only the digits 0 to 9")
        XCTAssertFalse(PromoCodes.isCode("save20"), "cleaned first")
        XCTAssertFalse(PromoCodes.isCode(""))
    }

    func testTheRow() {
        let price = Formatters.price(minor: 250_000, currency: "NGN")
        XCTAssertEqual(PromoCodes.rowTitle("WELCOME10"), "Promo WELCOME10")
        XCTAssertEqual(PromoCodes.rowTitle(["WELCOME10", "SAVE20"]), "Promo WELCOME10, SAVE20")
        XCTAssertEqual(PromoCodes.rowTitle(nil), "Promo code", "a discount whose code isn't named")
        XCTAssertEqual(PromoCodes.amountText(250_000, currency: "NGN"), "−" + price)
        let row = PromoCodes.row(codes: ["WELCOME10"], discountMinor: 250_000, currency: "NGN")
        XCTAssertEqual(row?.title, "Promo WELCOME10")
        XCTAssertEqual(row?.amount, "−" + price)
        XCTAssertNil(PromoCodes.row(codes: ["WELCOME10"], discountMinor: 0, currency: "NGN"), "no row when nothing came off")
    }

    func testTheDiscountIsNeverMoreThanThePieces() {
        let a = AppliedPromo(brandId: "b1", brandName: "Acme", code: "A10", label: "10% off", discountMinor: 250_000)
        let b = AppliedPromo(brandId: "b2", brandName: "Northside", code: "B20", label: "20% off", discountMinor: 100_000)
        XCTAssertEqual(PromoCodes.discount([a, b], subtotalMinor: 2_500_000), 350_000)
        XCTAssertEqual(PromoCodes.discount([a, b], subtotalMinor: 300_000), 300_000)
        XCTAssertEqual(PromoCodes.discount([], subtotalMinor: 2_500_000), 0)
        XCTAssertEqual(PromoCodes.discount([a], subtotalMinor: 0), 0)
    }

    func testTheAnswer() throws {
        let answer = try decode(CheckoutPromoAnswer.self, #"""
        { "applied": [ { "brandId": "b1", "brandName": "Acme Studio", "code": "WELCOME10", "label": "10% off", "discountMinor": 250000,
                         "lines": [ { "variantId": "v1", "discountMinor": 250000 } ] } ],
          "refused": [ { "code": "OLD20", "message": "This code has ended." } ], "discountMinor": 250000 }
        """#)
        XCTAssertEqual(answer.applied, [AppliedPromo(brandId: "b1", brandName: "Acme Studio", code: "WELCOME10", label: "10% off", discountMinor: 250_000)])
        XCTAssertEqual(answer.refused, [RefusedPromo(code: "OLD20", message: "This code has ended.")])
        XCTAssertEqual(answer.refusedMessage(naming: false), "This code has ended.", "the server's own words")
        XCTAssertEqual(answer.refusedMessage(naming: true), "OLD20: This code has ended.")
    }

    func testTheAnswerWithPartsMissing() throws {
        let empty = try decode(CheckoutPromoAnswer.self, "{}")
        XCTAssertEqual(empty, CheckoutPromoAnswer(applied: [], refused: []))
        XCTAssertNil(empty.refusedMessage(naming: true))
        // An entry without a code is left out; one with only a code still counts.
        let odd = try decode(CheckoutPromoAnswer.self, #"{"applied":[{"discountMinor":100},{"code":"A10","discountMinor":-5}],"refused":[{"code":"B20"}]}"#)
        XCTAssertEqual(odd.applied.map { $0.code }, ["A10"])
        XCTAssertEqual(odd.applied.first?.discountMinor, 0)
        XCTAssertEqual(odd.refused.first?.message, PromoCodes.unknownCode)
        let two = CheckoutPromoAnswer(applied: [], refused: [RefusedPromo(code: "A10", message: "This code has ended."), RefusedPromo(code: "B20", message: "This code has been used up.")])
        XCTAssertEqual(two.refusedMessage(naming: false), "A10: This code has ended.\nB20: This code has been used up.")
    }

    func testWhetherTheServerTakesCodes() {
        // Asked with a GET: 405 where the call exists (it only takes POST), 404 on an older server.
        XCTAssertEqual(CheckoutPromoSupport.isThere(getStatus: 405), true)
        XCTAssertEqual(CheckoutPromoSupport.isThere(getStatus: 200), true)
        XCTAssertEqual(CheckoutPromoSupport.isThere(getStatus: 404), false)
        for unsure in [0, 401, 429, 500, 503] { XCTAssertNil(CheckoutPromoSupport.isThere(getStatus: unsure)) }
        XCTAssertTrue(CheckoutPromoSupport.isMissing(postStatus: 404))
        XCTAssertTrue(CheckoutPromoSupport.isMissing(postStatus: 405))
        for there in [0, 400, 401, 409, 429, 500] { XCTAssertFalse(CheckoutPromoSupport.isMissing(postStatus: there)) }
    }

    func testBodies() throws {
        let promo = String(decoding: try JSONEncoder().encode(CheckoutPromoBody(currency: "NGN", codes: ["A10"])), as: UTF8.self)
        XCTAssertTrue(promo.contains(#""codes":["A10"]"#))
        let shipTo = BagStartCheckoutBody.ShipTo(name: "Ada Obi", line1: "12 Herbert Macaulay Way", city: "Yaba, Lagos", postalCode: nil, country: "NG", phone: "+234 8031234567")
        var body = BagStartCheckoutBody(idempotencyKey: "k", currency: "NGN", shipTo: shipTo, shipping: [], expectedTotalMinor: 1, paymentMethod: "card")
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(body), as: UTF8.self).contains("promoCodes"), "left out without a code: an older server's body is strict")
        body.promoCodes = ["A10"]
        XCTAssertTrue(String(decoding: try JSONEncoder().encode(body), as: UTF8.self).contains(#""promoCodes":["A10"]"#))
    }
}

// MARK: - Orders and checkouts

final class PromoOrderDecodingTests: XCTestCase {
    func testOrderWithAndWithoutACode() throws {
        let with = try decode(OrderSummary.self, #"{"id":"or_1","currency":"NGN","subtotalMinor":2250000,"discountMinor":250000,"promoCode":"WELCOME10","shippingMinor":300000,"serviceFeeMinor":45000,"totalMinor":2595000}"#)
        XCTAssertEqual(with.discountMinor, 250_000)
        XCTAssertEqual(with.promoCode, "WELCOME10")
        XCTAssertEqual(with.subtotalBeforeDiscountMinor, 2_500_000)
        // The rows add up to the total.
        XCTAssertEqual(with.subtotalBeforeDiscountMinor - with.discountMinor + with.shippingMinor + with.serviceFeeMinor + with.vatMinor, with.totalMinor)
        let without = try decode(OrderSummary.self, #"{"id":"or_2","currency":"NGN","subtotalMinor":2500000,"shippingMinor":300000,"totalMinor":2800000}"#)
        XCTAssertEqual(without.discountMinor, 0)
        XCTAssertNil(without.promoCode)
        XCTAssertEqual(without.subtotalBeforeDiscountMinor, 2_500_000)
        let null = try decode(OrderSummary.self, #"{"id":"or_3","currency":"NGN","subtotalMinor":100,"discountMinor":0,"promoCode":null}"#)
        XCTAssertNil(null.promoCode)
    }

    func testCheckoutWithAndWithoutCodes() throws {
        let with = try decode(OrderCheckout.self, #"{"id":"co_1","status":"paid","currency":"NGN","subtotalMinor":2250000,"discountMinor":250000,"promoCodes":["WELCOME10"],"shippingMinor":0,"totalMinor":2295000}"#)
        XCTAssertEqual(with.discountMinor, 250_000)
        XCTAssertEqual(with.promoCodes, ["WELCOME10"])
        let objects = try decode(OrderCheckout.self, #"{"id":"co_1","discountMinor":250000,"promoCodes":[{"code":"WELCOME10","discountMinor":250000},{"brandId":"b1"},7]}"#)
        XCTAssertEqual(objects.promoCodes, ["WELCOME10"], "a list of objects reads too")
        let without = try decode(OrderCheckout.self, #"{"id":"co_2","status":"paid","currency":"NGN","subtotalMinor":100,"totalMinor":100}"#)
        XCTAssertEqual(without.discountMinor, 0)
        XCTAssertEqual(without.promoCodes, [])
        let started = try decode(BagCheckout.self, #"{"id":"co_3","currency":"NGN","subtotalMinor":2250000,"discountMinor":250000,"promoCodes":["WELCOME10"],"totalMinor":2295000}"#)
        XCTAssertEqual(started.discountMinor, 250_000)
        XCTAssertEqual(started.promoCodes, ["WELCOME10"])
        XCTAssertEqual(try decode(BagCheckout.self, #"{"id":"co_4","totalMinor":100}"#).promoCodes, [])
    }

    func testStudioOrderWithAndWithoutACode() throws {
        let with = try decode(StudioOrderSummary.self, #"{"id":"or_1","currency":"NGN","subtotalMinor":2250000,"discountMinor":250000,"promoCode":"WELCOME10","shippingMinor":300000,"totalMinor":2550000}"#)
        XCTAssertEqual(with.discountMinor, 250_000)
        XCTAssertEqual(with.promoCode, "WELCOME10")
        XCTAssertEqual(with.itemsBeforeDiscountMinor, 2_500_000)
        let without = try decode(StudioOrderSummary.self, #"{"id":"or_2","currency":"NGN","subtotalMinor":2500000}"#)
        XCTAssertEqual(without.discountMinor, 0)
        XCTAssertNil(without.promoCode)
        XCTAssertEqual(without.itemsBeforeDiscountMinor, 2_500_000)
    }
}

// MARK: - The checkout's total

@MainActor
final class PromoCheckoutTests: XCTestCase {
    override func setUp() async throws {
        CheckoutPromoSupport.isKnownThere = false
        CheckoutPromoSupport.keptCodes = []
    }

    override func tearDown() async throws {
        CheckoutPromoSupport.isKnownThere = false
        CheckoutPromoSupport.keptCodes = []
    }

    /// Two pieces from one shop: ₦25,000 and 2 × ₦5,000, delivery ₦3,000.
    private let cartJSON = #"""
    { "id": "cart_1", "currency": "NGN", "itemCount": 3, "subtotalMinor": 3500000, "issues": [], "removedSample": 0,
      "lines": [ { "variantId": "v1", "productId": "p1", "brandId": "b1", "title": "Tee", "qty": 1, "available": 4, "unitMinor": 2500000, "lineMinor": 2500000, "status": "ok", "brandName": "Acme Studio" },
                 { "variantId": "v2", "productId": "p2", "brandId": "b1", "title": "Cap", "qty": 2, "available": 4, "unitMinor": 500000, "lineMinor": 1000000, "status": "ok", "brandName": "Acme Studio" } ],
      "groups": [ { "brandId": "b1", "variantIds": ["v1", "v2"], "subtotalMinor": 3500000 } ] }
    """#

    private func model() throws -> CheckoutModel {
        let cart = try decode(Cart.self, cartJSON)
        let quote = BagGroupQuote(brandId: "b1", brandName: "Acme Studio", options: [BagQuoteOption(service: "standard", label: "Standard", priceMinor: 300_000, currency: "NGN")])
        let m = CheckoutModel(quotes: BagQuoteLoader.preview(cart: cart, quotes: [quote]))
        m.country = "NG"
        return m
    }

    private func applied(_ code: String, _ minor: Int) -> AppliedPromo {
        AppliedPromo(brandId: "b1", brandName: "Acme Studio", code: code, label: "10% off", discountMinor: minor)
    }

    func testTheTotalAndTheFeeAreWorkedOutAfterTheDiscount() throws {
        let m = try model()
        // 2% of ₦35,000 before a code.
        XCTAssertEqual(m.charges?.serviceFeeMinor, 70_000)
        XCTAssertEqual(m.totalMinor, 3_500_000 + 300_000 + 70_000)
        m.takePromos(CheckoutPromoAnswer(applied: [applied("WELCOME10", 350_000)]))
        XCTAssertEqual(m.promoDiscountMinor, 350_000)
        XCTAssertEqual(m.itemsMinor, 3_150_000)
        // 2% of ₦31,500 after it; delivery stays whole.
        XCTAssertEqual(m.charges?.serviceFeeMinor, 63_000)
        XCTAssertEqual(m.charges?.deliveryMinor, 300_000)
        XCTAssertEqual(m.totalMinor, 3_150_000 + 300_000 + 63_000)
        // Exactly the server's steps on the discounted pieces.
        XCTAssertEqual(m.charges, Charges.compute(itemsMinor: 3_150_000, deliveryMinor: 300_000, currency: "NGN", country: "NG", config: .defaults))
        // The slider's amount is that total, the one Pay sends as `expectedTotalMinor`.
        let bar = PayBarState.make(phase: .idle, paymentsClosed: false, optionsReady: true, shippingBlock: nil, totalMinor: m.totalMinor, currency: "NGN")
        XCTAssertEqual(bar, .ready(amount: Formatters.price(minor: 3_513_000, currency: "NGN")))
        m.removePromo("WELCOME10")
        XCTAssertEqual(m.promoDiscountMinor, 0)
        XCTAssertEqual(m.totalMinor, 3_500_000 + 300_000 + 70_000)
    }

    func testTheFeesLowestAmountAppliesAfterTheDiscount() {
        // ₦6,000 of pieces, ₦2,000 off: 2% of ₦4,000 is ₦80, and the fee is never under ₦100.
        let c = Charges.compute(itemsMinor: 600_000 - 200_000, deliveryMinor: 0, currency: "NGN", country: "NG", config: .defaults)
        XCTAssertEqual(c.serviceFeeMinor, 10_000)
        XCTAssertEqual(c.totalMinor, 410_000)
    }

    func testVatIsWorkedOutAfterTheDiscountToo() {
        let config = ChargesConfig(vatRateBps: 750, buyerFeeBps: 200, buyerFeeMinMinor: 10_000, buyerFeeMaxMinor: 250_000)
        let c = Charges.compute(itemsMinor: 3_150_000, deliveryMinor: 300_000, currency: "NGN", country: "NG", config: config)
        XCTAssertEqual(c.vatMinor, Charges.bpsHalfUp(3_150_000 + 63_000, 750))
    }

    func testAnAnswerInAnotherCurrencyDoesNotCount() throws {
        let m = try model()
        m.takePromos(CheckoutPromoAnswer(applied: [applied("WELCOME10", 230)]), for: "USD|v1:2500000,v2:1000000")
        XCTAssertEqual(m.promoDiscountMinor, 0)
        XCTAssertTrue(m.promos.isEmpty, "until it is asked again in the checkout's currency")
        XCTAssertEqual(m.promoCodes, ["WELCOME10"])
    }

    func testARefusedCodeGoesBackIntoTheField() throws {
        let m = try model()
        m.takePromos(CheckoutPromoAnswer(applied: [applied("WELCOME10", 350_000)]))
        // The cart changed and the code no longer works: the discount goes, the reason shows.
        m.takePromos(CheckoutPromoAnswer(applied: [], refused: [RefusedPromo(code: "WELCOME10", message: "This code has ended.")]))
        XCTAssertEqual(m.promoDiscountMinor, 0)
        XCTAssertEqual(m.promoCodes, [])
        XCTAssertTrue(m.promoOpen)
        XCTAssertEqual(m.promoDraft, "WELCOME10")
        XCTAssertEqual(m.promoMessage, "This code has ended.")
        m.typePromo("WELCOME1")
        XCTAssertNil(m.promoMessage, "typing clears the message")
    }

    func testARefusalWhileAnotherCodeIsBeingTyped() throws {
        let m = try model()
        m.openPromo()
        m.typePromo("save")
        m.takePromos(CheckoutPromoAnswer(applied: [], refused: [RefusedPromo(code: "WELCOME10", message: "This code has ended.")]))
        XCTAssertEqual(m.promoDraft, "save", "what they type stays")
        XCTAssertEqual(m.promoMessage, "WELCOME10: This code has ended.")
    }

    func testSomethingThatCannotBeACodeIsNotAsked() async throws {
        let m = try model()
        m.openPromo()
        m.typePromo("no!")
        await m.applyPromo()
        XCTAssertEqual(m.promoMessage, PromoCodes.unknownCode)
        XCTAssertFalse(m.promoChecking)
        m.typePromo("  ")
        await m.applyPromo()
        XCTAssertNil(m.promoMessage, "an empty field does nothing")
    }

    func testTheLineShowsOnlyWhenTheServerTakesCodes() throws {
        let m = try model()
        XCTAssertFalse(m.canAddPromo, "not before it is known")
        m.promoSupportAnswered(status: 404)
        XCTAssertFalse(m.canAddPromo)
        m.promoSupportAnswered(status: 405)
        XCTAssertTrue(m.canAddPromo)
        XCTAssertTrue(try model().takesPromos, "the next checkout knows at once")
        // One code per shop, and this bag has one shop.
        m.takePromos(CheckoutPromoAnswer(applied: [applied("WELCOME10", 350_000)]))
        XCTAssertFalse(m.canAddPromo)
        // The call isn't there after all: the line and the code go.
        m.promosFailed(APIError(status: 405, code: "http_405", message: "Something went wrong. Try again."))
        XCTAssertFalse(m.takesPromos)
        XCTAssertEqual(m.promoDiscountMinor, 0)
        XCTAssertNil(m.promoMessage)
    }

    private let tooMany = APIError(status: 429, code: "rate_limited", message: "Too many tries. Wait a moment and try again.")

    func testAFailedCheckKeepsTheCode() throws {
        let m = try model()
        m.takePromos(CheckoutPromoAnswer(applied: [applied("WELCOME10", 350_000)]))
        m.promosFailed(tooMany)
        XCTAssertEqual(m.promoDiscountMinor, 350_000, "still priced for this bag")
        XCTAssertFalse(m.promosUnchecked)
        XCTAssertNil(m.promoMessage, "nothing is wrong with what is in the field")
    }

    func testCodesAreKeptForTheNextTimeCheckoutOpens() throws {
        let m = try model()
        m.promoSupportAnswered(status: 405)
        m.takePromos(CheckoutPromoAnswer(applied: [applied("WELCOME10", 350_000)]))
        XCTAssertFalse(m.promosPending)
        XCTAssertEqual(m.promoRows, [PromoCodes.Row(code: "WELCOME10", discountMinor: 350_000)])

        let again = try model()
        XCTAssertEqual(again.promoCodes, ["WELCOME10"])
        XCTAssertEqual(again.promoDiscountMinor, 0, "nothing counts until the server has priced it again")
        XCTAssertTrue(again.promosPending)
        XCTAssertEqual(again.promoRows, [PromoCodes.Row(code: "WELCOME10", discountMinor: nil)], "there to be seen, and to be taken off")
        XCTAssertFalse(again.canAddPromo, "the one shop in the bag has its code")
        XCTAssertFalse(again.promosUnchecked, "nothing has gone wrong yet")
        again.promosFailed(tooMany)
        XCTAssertTrue(again.promosUnchecked)
        m.removePromo("WELCOME10")
        XCTAssertEqual(try model().promoCodes, [])
    }

    func testACodePricedForAnotherBagHasNoPrice() throws {
        let m = try model()
        m.takePromos(CheckoutPromoAnswer(applied: [applied("WELCOME10", 250_000)]), for: "NGN|v1:2500000")
        XCTAssertEqual(m.promoDiscountMinor, 0)
        XCTAssertTrue(m.promosPending)
    }

    func testAWordTwoShopsBothUseIsOneRow() {
        let north = AppliedPromo(brandId: "b2", brandName: "Northside", code: "SAVE10", label: "10% off", discountMinor: 100_000)
        let rows = PromoCodes.rows(["SAVE10", "TEE"], applied: [applied("SAVE10", 350_000), north, AppliedPromo(brandId: "b3", brandName: "Tees", code: "TEE", label: "₦500 off", discountMinor: 50_000)])
        XCTAssertEqual(rows, [PromoCodes.Row(code: "SAVE10", discountMinor: 450_000), PromoCodes.Row(code: "TEE", discountMinor: 50_000)])
    }

    func testThePiecesDecideWhenTheCodesArePricedAgain() throws {
        let m = try model()
        XCTAssertEqual(m.promoKey, "NGN|v1:2500000,v2:1000000")
    }
}
