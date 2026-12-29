import XCTest
@testable import Yard

// Pay against a stand-in server (CheckoutModel.pay): a retry of the same checkout sends the same
// key, and promo codes are never lost on the way without a word. What each code takes off, and the
// line's other states, are in PromoCodeTests.swift.

/// Answers POST /api/checkout/promo and POST /api/checkout, and keeps what was sent.
private final class CheckoutStubProtocol: URLProtocol {
    typealias Answer = (status: Int, body: String)

    static var promo: ([String]) -> Answer = { _ in (status: 404, body: "{}") }
    static var start: () -> Answer = { (status: 503, body: "{}") }
    static var promoAsks: [[String]] = []
    static var starts: [[String: Any]] = []

    static func reset() {
        promo = { _ in (status: 404, body: "{}") }
        start = { (status: 503, body: "{}") }
        promoAsks = []
        starts = []
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let sent = (try? JSONSerialization.jsonObject(with: CheckoutStubProtocol.body(of: request))) as? [String: Any] ?? [:]
        let answer: Answer
        switch request.url?.path ?? "" {
        case "/api/checkout/promo":
            let codes = sent["codes"] as? [String] ?? []
            CheckoutStubProtocol.promoAsks.append(codes)
            answer = CheckoutStubProtocol.promo(codes)
        case "/api/checkout":
            CheckoutStubProtocol.starts.append(sent)
            answer = CheckoutStubProtocol.start()
        default:
            answer = (status: 404, body: "{}")
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: answer.status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(answer.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    /// URLSession hands a protocol the body as a stream.
    private static func body(of request: URLRequest) -> Data {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while true {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count > 0 else { return data }
            data.append(contentsOf: buffer[0..<count])
        }
    }
}

@MainActor
final class CheckoutPayTests: XCTestCase {
    private typealias Server = CheckoutStubProtocol

    private let rateLimited: Server.Answer = (status: 429, body: #"{"error":{"code":"rate_limited","message":"Too many tries. Wait a moment and try again."}}"#)
    private let unavailable: Server.Answer = (status: 503, body: #"{"error":{"code":"unavailable","message":"Try again."}}"#)
    private let paid: Server.Answer = (status: 200, body: #"{"id":"co_1","status":"paid","currency":"NGN","totalMinor":3870000}"#)

    /// Paying keeps the city for the next quote.
    private var savedCity: String?

    override func setUp() async throws {
        savedCity = BagMarkets.shipToCity
        forget()
    }

    override func tearDown() async throws {
        BagMarkets.shipToCity = savedCity
        forget()
    }

    private func forget() {
        CheckoutStubProtocol.reset()
        CheckoutPromoSupport.isKnownThere = false
        CheckoutPromoSupport.keptCodes = []
        BagCheckoutOptions.cached = nil
        CheckoutDraft.clear()
    }

    /// One piece of ₦35,000 from each shop, ₦3,000 delivery each, everything filled in.
    private func ready(shops: [String] = ["b1"]) async throws -> CheckoutModel {
        let lines = shops.map { #"{"variantId":"v_\#($0)","productId":"p_\#($0)","brandId":"\#($0)","title":"Tee","qty":1,"available":4,"unitMinor":3500000,"lineMinor":3500000,"status":"ok","brandName":"Shop \#($0)"}"# }
        let groups = shops.map { #"{"brandId":"\#($0)","variantIds":["v_\#($0)"],"subtotalMinor":3500000}"# }
        let json = #"{"id":"cart_1","currency":"NGN","itemCount":\#(shops.count),"subtotalMinor":\#(3_500_000 * shops.count),"issues":[],"lines":[\#(lines.joined(separator: ","))],"groups":[\#(groups.joined(separator: ","))]}"#
        let cart = try JSONDecoder().decode(Cart.self, from: Data(json.utf8))
        let quotes = shops.map { BagGroupQuote(brandId: $0, brandName: "Shop \($0)", options: [BagQuoteOption(service: "standard", label: "Standard", priceMinor: 300_000, currency: "NGN")]) }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [CheckoutStubProtocol.self]
        let m = CheckoutModel(quotes: BagQuoteLoader.preview(cart: cart, quotes: quotes), api: APIClient(session: URLSession(configuration: config)))
        // Not there: only its currency (naira) and payments being open matter here.
        await m.loadOptions()
        m.country = "NG"
        m.displayCurrency = "NGN"
        m.name = "Ada Obi"
        m.phone = "0803 123 4567"
        m.line1 = "12 Allen Avenue"
        m.line2 = "Flat 3"
        m.city = "Ikeja"
        m.region = "Lagos"
        XCTAssertNil(m.shippingBlock)
        XCTAssertEqual(m.localErrors, [:])
        return m
    }

    /// A server where each code takes this much off one shop's piece. One code per shop: the one that
    /// saves more counts.
    private func codes(_ off: [(shop: String, code: String, minor: Int)], refusal: String = "This code has been used up.") {
        Server.promo = { asked in
            var applied: [String] = []
            var counted: Set<String> = []
            for shop in Set(off.map { $0.shop }).sorted() {
                guard let best = off.filter({ $0.shop == shop && asked.contains($0.code) }).max(by: { $0.minor < $1.minor }) else { continue }
                counted.insert(best.code)
                applied.append(#"{"brandId":"\#(shop)","brandName":"Shop \#(shop)","code":"\#(best.code)","label":"10% off","discountMinor":\#(best.minor)}"#)
            }
            let refused = asked.filter { !counted.contains($0) }.map { code -> String in
                let message = off.contains { $0.code == code } ? "Only one code per shop. \(counted.sorted().first ?? "") saves you more." : refusal
                return #"{"code":"\#(code)","message":"\#(message)"}"#
            }
            return (status: 200, body: #"{"applied":[\#(applied.joined(separator: ","))],"refused":[\#(refused.joined(separator: ","))]}"#)
        }
    }

    private func apply(_ code: String, to m: CheckoutModel) async {
        m.promoSupportAnswered(status: 405)
        m.openPromo()
        m.typePromo(code)
        await m.applyPromo()
    }

    private var keys: [String] { Server.starts.compactMap { $0["idempotencyKey"] as? String } }

    // MARK: The key

    /// Without sorted keys the encoder writes the same values in many orders.
    func testTheSameDetailsAlwaysReadTheSame() {
        let shipTo = BagStartCheckoutBody.ShipTo(name: "Ada Obi", line1: "12 Allen Avenue", city: "Ikeja, Lagos", postalCode: nil, country: "NG", phone: "+234 8031234567")
        let body = BagStartCheckoutBody(idempotencyKey: "", currency: "NGN", shipTo: shipTo, shipping: [], expectedTotalMinor: nil, paymentMethod: nil, promoCodes: ["WELCOME10"])
        var read: Set<String?> = []
        // Kept, so every round starts from other memory: that is what the order hangs on.
        var held: [[String: Int]] = []
        for i in 0..<200 {
            read.insert(CheckoutModel.signature(body))
            held.append(["a\(i)": i, "b": i, "c": i])
        }
        XCTAssertEqual(held.count, 200)
        XCTAssertEqual(read.count, 1)
        XCTAssertNotNil(read.first ?? nil)
    }

    func testARetryOfTheSameCheckoutSendsTheSameKey() async throws {
        let m = try await ready(shops: ["b1", "b2"])
        Server.start = { [unavailable] in unavailable }
        var held: [[String: Int]] = []
        for i in 0..<8 {
            await m.pay()
            held.append(["a\(i)": i, "b": i, "c": i])
        }
        XCTAssertEqual(held.count, 8)
        XCTAssertEqual(keys.count, 8)
        XCTAssertEqual(Set(keys).count, 1, "the same details are the same checkout")
        m.line1 = "14 Allen Avenue"
        await m.pay()
        XCTAssertNotEqual(keys.last, keys.first, "another address is another checkout")
    }

    /// The payment went through meanwhile, so the server has emptied the cart and used the code up:
    /// a retry must reach the checkout it paid, not ask about the code.
    func testARetryKeepsItsCodeWithoutAskingAgain() async throws {
        let m = try await ready()
        codes([(shop: "b1", code: "WELCOME10", minor: 350_000)])
        await apply("WELCOME10", to: m)
        Server.start = { [unavailable] in unavailable }
        await m.pay()
        let asked = Server.promoAsks.count
        XCTAssertEqual(asked, 2, "applied, and once more before a new checkout")

        codes([])
        Server.start = { [paid] in paid }
        await m.pay()
        XCTAssertEqual(Server.promoAsks.count, asked)
        XCTAssertEqual(Set(keys).count, 1)
        XCTAssertEqual(Server.starts.last?["promoCodes"] as? [String], ["WELCOME10"])
        XCTAssertEqual(m.completedCheckoutId, "co_1")
        XCTAssertNil(m.placeError)
    }

    // MARK: Codes that couldn't be checked

    func testAKeptCodeThatCannotBeCheckedStopsTheOrder() async throws {
        codes([(shop: "b1", code: "WELCOME10", minor: 350_000)])
        await apply("WELCOME10", to: try await ready())

        // Back from the bag: a new checkout, and the server can't answer about the code.
        Server.promo = { [rateLimited] _ in rateLimited }
        Server.start = { [paid] in paid }
        let m = try await ready()
        await m.recheckPromos()
        await m.pay()
        XCTAssertTrue(Server.starts.isEmpty, "never placed at the full price without a word")
        XCTAssertEqual(m.placeError, "Your promo code couldn't be checked. Try again, or remove it.")
        XCTAssertTrue(m.promosUnchecked)

        // It answers again: the lower total shows before anything is paid.
        codes([(shop: "b1", code: "WELCOME10", minor: 350_000)])
        await m.pay()
        XCTAssertTrue(Server.starts.isEmpty)
        XCTAssertEqual(m.placeError, "Your total changed. Check it, then slide to pay.")
        XCTAssertEqual(m.promoDiscountMinor, 350_000)
        await m.pay()
        XCTAssertEqual(Server.starts.last?["promoCodes"] as? [String], ["WELCOME10"])
        XCTAssertEqual(Server.starts.last?["expectedTotalMinor"] as? Int, m.totalMinor)
    }

    func testACodeThatCannotBeCheckedCanBeTakenOff() async throws {
        CheckoutPromoSupport.keptCodes = ["WELCOME10"]
        Server.promo = { [rateLimited] _ in rateLimited }
        Server.start = { [paid] in paid }
        let m = try await ready()
        await m.pay()
        XCTAssertTrue(Server.starts.isEmpty)
        m.removePromo("WELCOME10")
        XCTAssertFalse(m.promosUnchecked)
        await m.pay()
        XCTAssertEqual(Server.starts.count, 1)
        XCTAssertNil(Server.starts.last?["promoCodes"])
        XCTAssertEqual(m.completedCheckoutId, "co_1")
    }

    func testAKeptCodeThatNoLongerWorksIsSaidBeforePaying() async throws {
        CheckoutPromoSupport.keptCodes = ["WELCOME10"]
        codes([], refusal: "This code has ended.")
        Server.start = { [paid] in paid }
        let m = try await ready()
        await m.pay()
        XCTAssertTrue(Server.starts.isEmpty, "the total is the same, but they count on the code")
        XCTAssertEqual(m.placeError, "This code has ended.")
        XCTAssertEqual(m.promoDraft, "WELCOME10")
        await m.pay()
        XCTAssertEqual(Server.starts.count, 1, "said once")
    }

    func testAPricedCodeIsNotHeldUpByAFailedCheck() async throws {
        let m = try await ready()
        codes([(shop: "b1", code: "WELCOME10", minor: 350_000)])
        await apply("WELCOME10", to: m)
        Server.promo = { [rateLimited] _ in rateLimited }
        Server.start = { [paid] in paid }
        await m.pay()
        XCTAssertEqual(Server.starts.last?["promoCodes"] as? [String], ["WELCOME10"], "the server checks it and the total itself")
        XCTAssertEqual(m.completedCheckoutId, "co_1")
    }

    func testSignedOutWithAKeptCodeAsksToSignIn() async throws {
        CheckoutPromoSupport.keptCodes = ["WELCOME10"]
        Server.promo = { _ in (status: 401, body: #"{"error":{"code":"unauthorized","message":"Sign in to continue."}}"#) }
        let m = try await ready()
        await m.recheckPromos()
        XCTAssertFalse(m.needsSignIn, "asked in the background it says nothing")
        XCTAssertFalse(m.promosUnchecked)
        await m.pay()
        XCTAssertTrue(m.needsSignIn)
        XCTAssertEqual(m.placeError, "Sign in again to continue with your order.")
        XCTAssertTrue(Server.starts.isEmpty)
    }

    // MARK: Better codes

    func testAWordTwoShopsBothUseIsSentOnce() async throws {
        let m = try await ready(shops: ["b1", "b2"])
        codes([(shop: "b1", code: "SAVE10", minor: 350_000), (shop: "b2", code: "SAVE10", minor: 100_000)])
        await apply("SAVE10", to: m)
        XCTAssertEqual(m.promoRows, [PromoCodes.Row(code: "SAVE10", discountMinor: 450_000)])
        XCTAssertEqual(m.promoDiscountMinor, 450_000)
        XCTAssertFalse(m.canAddPromo, "both shops have their code")
        Server.start = { [paid] in paid }
        await m.pay()
        XCTAssertEqual(Server.starts.last?["promoCodes"] as? [String], ["SAVE10"])
    }

    func testABetterCodeTakesThePlaceOfAnotherWithoutANote() async throws {
        let m = try await ready(shops: ["b1", "b2"])
        codes([(shop: "b1", code: "WELCOME10", minor: 350_000), (shop: "b1", code: "SAVE20", minor: 700_000)])
        await apply("WELCOME10", to: m)
        await apply("SAVE20", to: m)
        XCTAssertEqual(m.promoCodes, ["SAVE20"])
        XCTAssertNil(m.promoMessage)
        XCTAssertFalse(m.promoOpen)
    }

    func testABetterCodeLeftInTheFieldIsNotAnError() async throws {
        let m = try await ready(shops: ["b1", "b2"])
        codes([(shop: "b1", code: "WELCOME10", minor: 350_000), (shop: "b1", code: "SAVE20", minor: 700_000)])
        await apply("WELCOME10", to: m)
        m.openPromo()
        m.typePromo("SAVE20")
        await m.pay()
        XCTAssertEqual(m.placeError, "Your total changed. Check it, then slide to pay.")
        XCTAssertEqual(m.promoCodes, ["SAVE20"])
        XCTAssertTrue(Server.starts.isEmpty)
    }
}
