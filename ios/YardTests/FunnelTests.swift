import XCTest
@testable import Yard

// The funnel (Core/Activity/Funnel.swift): each step once per run, short codes for errors, and the
// exact shape POST /api/funnel takes (an extra field is refused).

/// Stands in for POST /api/funnel.
private actor FunnelSink {
    private(set) var events: [FunnelEvent] = []
    private let answer: ActivityRecorder.Answer

    init(answer: ActivityRecorder.Answer = .done) {
        self.answer = answer
    }

    func take(_ event: FunnelEvent) -> ActivityRecorder.Answer {
        events.append(event)
        return answer
    }

    var names: Set<String> { Set(events.map(\.name)) }
}

final class FunnelRunTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 0)

    func testAStepCountsOncePerRun() {
        var run = FunnelRun()
        XCTAssertTrue(run.takesStep("bag", at: start))
        XCTAssertFalse(run.takesStep("bag", at: start.addingTimeInterval(60)))
        XCTAssertTrue(run.takesStep("contact", at: start.addingTimeInterval(120)))
    }

    func testComingBackAfterHalfAnHourIsANewRun() {
        var run = FunnelRun()
        XCTAssertTrue(run.takesStep("bag", at: start))
        XCTAssertFalse(run.takesStep("bag", at: start.addingTimeInterval(29 * 60)))
        // Half an hour from the last thing that happened, not from the start.
        XCTAssertFalse(run.takesStep("bag", at: start.addingTimeInterval(58 * 60)))
        XCTAssertTrue(run.takesStep("bag", at: start.addingTimeInterval(88 * 60)))
    }

    func testTheSameErrorCountsOnceInTenSeconds() {
        var run = FunnelRun()
        XCTAssertTrue(run.takesError("place_order_failed", detail: "http_409", at: start))
        XCTAssertFalse(run.takesError("place_order_failed", detail: "http_409", at: start.addingTimeInterval(9)))
        XCTAssertTrue(run.takesError("place_order_failed", detail: "http_422", at: start.addingTimeInterval(9)))
        XCTAssertTrue(run.takesError("place_order_failed", detail: "http_409", at: start.addingTimeInterval(20)))
    }

    func testDetailsAreCodesAndNeverMessages() {
        XCTAssertEqual(Funnel.detail(for: APIError(status: 409, code: "conflict", message: "Only 2 left.")), "http_409")
        XCTAssertEqual(Funnel.detail(for: APIError.network(URLError(.notConnectedToInternet))), "offline")
        XCTAssertEqual(Funnel.detail(for: APIError(status: -1, code: "decoding", message: "Something went wrong.")), "other")
        XCTAssertEqual(Funnel.detail(for: URLError(.badURL)), "other")
    }

    func testACheckoutThatEndedWithoutAPayment() {
        XCTAssertEqual(CheckoutModel.unpaidCode("failed"), "payment_failed")
        XCTAssertEqual(CheckoutModel.unpaidCode("expired"), "checkout_expired")
        for status in ["pending_payment", "paid", "review", ""] {
            XCTAssertNil(CheckoutModel.unpaidCode(status), status)
        }
    }

    func testASlowQuote() {
        XCTAssertNil(Funnel.slowQuote(4.9))
        XCTAssertEqual(Funnel.slowQuote(5), "over_5s")
        XCTAssertEqual(Funnel.slowQuote(9.9), "over_5s")
        XCTAssertEqual(Funnel.slowQuote(12), "over_10s")
    }

    func testOnlyTheFieldsTheServerKnows() throws {
        func json(_ event: FunnelEvent) throws -> [String: String] {
            try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(event)) as? [String: String])
        }
        let step = try json(FunnelEvent(flow: .sellerSetup, kind: .step, name: "brand", path: "/studio/onboarding"))
        XCTAssertEqual(step, ["flow": "seller_setup", "kind": "step", "name": "brand", "path": "/studio/onboarding"])
        let error = try json(FunnelEvent(flow: .checkout, kind: .error, name: "place_order_failed", detail: "http_409", path: "/checkout"))
        XCTAssertEqual(error, ["flow": "checkout", "kind": "error", "name": "place_order_failed", "detail": "http_409", "path": "/checkout"])
    }

    func testTheShortApplicationsQuestionsAreTheWebsitesSteps() {
        XCTAssertEqual(SellerApplicationForm.Step.allCases.map(\.funnelStep), [.brand, nil, .brand, .business, .publish])
    }
}

@MainActor
final class FunnelTests: XCTestCase {
    private func makeFunnel(_ sink: FunnelSink) -> Funnel {
        Funnel(send: { await sink.take($0) })
    }

    /// Waits for `count` events, then a moment longer for any that shouldn't have come.
    private func events(_ sink: FunnelSink, _ count: Int) async -> [FunnelEvent] {
        for _ in 0..<100 {
            let arrived = await sink.events.count
            if arrived >= count { break }
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
        try? await Task.sleep(nanoseconds: 50_000_000)
        return await sink.events
    }

    func testTheBagCountsOnce() async {
        let sink = FunnelSink()
        let funnel = makeFunnel(sink)
        funnel.checkout(.bag)
        funnel.checkout(.bag)
        let sent = await events(sink, 1)
        XCTAssertEqual(sent, [FunnelEvent(flow: .checkout, kind: .step, name: "bag", path: "/bag")])
    }

    func testReachingAPartOfThePageMeansTheOnesBeforeIt() async {
        let sink = FunnelSink()
        let funnel = makeFunnel(sink)
        funnel.checkoutReached(.contact)
        funnel.checkoutReached(.shipping)
        // The address was cleared again: nothing more to say.
        funnel.checkoutReached(.address)
        let sent = await events(sink, 3)
        XCTAssertEqual(sent.count, 3)
        XCTAssertEqual(Set(sent.map(\.name)), ["contact", "address", "shipping"])
        XCTAssertEqual(Set(sent.map(\.path)), ["/checkout"])
    }

    func testANewRunAfterTheOrder() async {
        let sink = FunnelSink()
        let funnel = makeFunnel(sink)
        funnel.checkout(.bag)
        funnel.checkoutFinished()
        funnel.checkout(.bag)
        let sent = await events(sink, 2)
        XCTAssertEqual(sent.map(\.name), ["bag", "bag"])
    }

    func testSellerSetupEndsWhenItIsSent() async {
        let sink = FunnelSink()
        let funnel = makeFunnel(sink)
        funnel.sellerSetupOpened()
        funnel.sellerSetupReached(.business)
        funnel.sellerSetupReached(.publish)
        funnel.sellerSetup(.submitted)
        let sent = await events(sink, 4)
        XCTAssertEqual(sent.count, 4)
        let names = await sink.names
        XCTAssertEqual(names, ["brand", "business", "publish", "submitted"])
        XCTAssertEqual(Set(sent.map(\.flow)), [.sellerSetup])
    }

    func testAnOlderServerEndsIt() async {
        let sink = FunnelSink(answer: .notThere)
        let funnel = makeFunnel(sink)
        funnel.checkout(.bag)
        _ = await events(sink, 1)
        funnel.checkout(.contact)
        let sent = await events(sink, 1)
        XCTAssertEqual(sent.map(\.name), ["bag"])
    }
}
