import XCTest
@testable import Yard

// Faults and experience (Core/Quality): how long a screen took and how long it was in front, one visit
// per visit, what counts as a problem and what doesn't, how reports are put together and cleaned, and
// how a crash is told at the next start. Nothing here reaches a server.

/// Stands in for POST /api/quality.
private actor QualitySink {
    private(set) var batches: [QualityBatch] = []
    private let answer: QualityRecorder.Answer

    init(answer: QualityRecorder.Answer = .done) {
        self.answer = answer
    }

    func take(_ batch: QualityBatch) -> QualityRecorder.Answer {
        batches.append(batch)
        return answer
    }

    var visits: [QualityVisit] { batches.flatMap(\.visits) }
    var problems: [QualityProblem] { batches.flatMap(\.problems) }
}

private extension QualityRecorder {
    /// Waits until everything recorded so far is sent.
    func flushed() async {
        await withCheckedContinuation { (over: CheckedContinuation<Void, Never>) in
            flush(then: { over.resume() })
        }
    }
}

private func makeRecorder(_ sink: QualitySink, notes: QualityNotes? = nil) -> QualityRecorder {
    QualityRecorder(send: { await sink.take($0) }, interval: 600, app: "1.4.0 (12)", notes: notes)
}

// MARK: - One visit

final class ScreenVisitTests: XCTestCase {
    private let block = UUID()
    private let other = UUID()

    private func makeVisit(_ content: ScreenContent) -> ScreenVisit {
        ScreenVisit(screen: QualityScreen(id: 1, path: "/shop", content: content), level: 0)
    }

    private func end(_ visit: ScreenVisit, at time: TimeInterval) -> QualityVisit? {
        visit.end(at: time)
        return visit.close()
    }

    func testAScreenWithoutPlaceholdersIsThereAtOnce() {
        let visit = makeVisit(ScreenContent())
        visit.start(at: 100)
        XCTAssertEqual(end(visit, at: 124.2), QualityVisit(path: "/shop", ms: 0, seconds: 24, bad: []))
    }

    func testItIsThereWhenTheLastPlaceholderWent() {
        let content = ScreenContent()
        let visit = makeVisit(content)
        visit.start(at: 100)
        content.placeholders = [block]
        visit.look(at: 100.02)
        // The next part starts to load right after the first: still the same wait.
        content.placeholders = []
        visit.look(at: 101)
        content.placeholders = [other]
        visit.look(at: 101.2)
        content.placeholders = []
        visit.look(at: 101.83)
        // Long after it: a filter was changed.
        content.placeholders = [block]
        visit.look(at: 110)
        XCTAssertEqual(end(visit, at: 120)?.ms, 1830)
        XCTAssertFalse(visit.isSlow)
    }

    func testLeavingBeforeItWasThereIsUnknown() {
        let content = ScreenContent()
        content.placeholders = [block]
        let visit = makeVisit(content)
        visit.start(at: 100)
        XCTAssertEqual(end(visit, at: 103), QualityVisit(path: "/shop", ms: nil, seconds: 3, bad: []))
        XCTAssertFalse(visit.isSlow)
    }

    func testLeavingAfterALongWaitSaysHowLong() {
        let content = ScreenContent()
        content.placeholders = [block]
        let visit = makeVisit(content)
        visit.start(at: 100)
        XCTAssertEqual(end(visit, at: 105.5)?.ms, 5500)
        XCTAssertTrue(visit.isSlow)
    }

    func testComingBackIsNotOpeningItAgain() {
        let content = ScreenContent()
        let first = makeVisit(content)
        first.start(at: 100)
        XCTAssertEqual(end(first, at: 101)?.ms, 0)
        let second = makeVisit(content)
        second.start(at: 200)
        XCTAssertEqual(end(second, at: 210), QualityVisit(path: "/shop", ms: nil, seconds: 10, bad: []))
    }

    func testTimeUnderASheetCountsForNothing() {
        let content = ScreenContent()
        content.placeholders = [block]
        let visit = makeVisit(content)
        visit.start(at: 100)
        visit.pause(at: 101)
        visit.start(at: 160)
        content.placeholders = []
        visit.look(at: 161.5)
        XCTAssertEqual(end(visit, at: 163), QualityVisit(path: "/shop", ms: 2500, seconds: 4, bad: []))
    }

    func testContentThatCameWhileCoveredIsThere() {
        let content = ScreenContent()
        content.placeholders = [block]
        let visit = makeVisit(content)
        visit.start(at: 100)
        visit.pause(at: 101)
        content.placeholders = []
        visit.start(at: 160)
        XCTAssertEqual(end(visit, at: 170)?.ms, 1000)
    }

    func testTheLimits() {
        let content = ScreenContent()
        content.placeholders = [block]
        let visit = makeVisit(content)
        visit.start(at: 0)
        XCTAssertEqual(end(visit, at: 9000), QualityVisit(path: "/shop", ms: 120_000, seconds: 3600, bad: []))
    }

    func testAScreenThatWasOnlyPassedIsNoVisit() {
        let content = ScreenContent()
        let passed = makeVisit(content)
        passed.start(at: 100)
        XCTAssertNil(end(passed, at: 100.25))
        // It has not been opened either: the next time it is.
        let opened = makeVisit(content)
        opened.start(at: 200)
        XCTAssertEqual(end(opened, at: 200.35), QualityVisit(path: "/shop", ms: 0, seconds: 0, bad: []))
        // Unless something went wrong on it.
        let broken = makeVisit(ScreenContent())
        broken.start(at: 100)
        XCTAssertTrue(broken.takes(QualityProblem(kind: .photo, path: "/shop")))
        XCTAssertEqual(end(broken, at: 100.05)?.bad, [.photo])
    }

    func testAProblemIsToldOnceAndTenAreEnough() {
        let visit = makeVisit(ScreenContent())
        visit.start(at: 100)
        XCTAssertTrue(visit.takes(QualityProblem(kind: .photo, path: "/shop")))
        XCTAssertFalse(visit.takes(QualityProblem(kind: .photo, path: "/shop")))
        let more = (0..<20).filter { visit.takes(QualityProblem(kind: .failed, path: "/shop", code: "http_500", api: "GET /api/a\($0)")) }
        XCTAssertEqual(more.count, 9)
        // Too many to tell, but the visit still says it.
        XCTAssertFalse(visit.takes(QualityProblem(kind: .slow, path: "/shop", code: "request")))
        XCTAssertEqual(end(visit, at: 101)?.bad, [.photo, .failed, .slow])
    }
}

final class ScreenVisitsTests: XCTestCase {
    private let home = QualityScreen(id: 1, path: "/")
    private let bag = QualityScreen(id: 2, path: "/bag")
    private let signIn = QualityScreen(id: 3, path: "/sign-in")
    private let you = QualityScreen(id: 4, path: "/you")

    private func closed(_ over: [ScreenVisit]) -> [QualityVisit] {
        over.compactMap { $0.close() }
    }

    func testASheetDoesNotEndTheVisitUnderIt() {
        var visits = ScreenVisits()
        XCTAssertTrue(visits.front(home, level: 0, at: 100).isEmpty)
        XCTAssertTrue(visits.front(signIn, level: 2, at: 110).isEmpty)
        XCTAssertEqual(visits.current?.screen.id, signIn.id)
        let sheet = closed(visits.front(home, level: 0, at: 130))
        XCTAssertEqual(sheet.map(\.path), ["/sign-in"])
        XCTAssertEqual(sheet.first?.seconds, 20)
        let all = closed(visits.leave(at: 135))
        XCTAssertEqual(all.map(\.path), ["/"])
        XCTAssertEqual(all.first?.seconds, 15)
        XCTAssertTrue(visits.pile.isEmpty)
    }

    func testAnotherTabEndsIt() {
        var visits = ScreenVisits()
        _ = visits.front(home, level: 0, at: 100)
        XCTAssertEqual(closed(visits.front(bag, level: 0, at: 103)).map(\.seconds), [3])
        XCTAssertEqual(closed(visits.front(home, level: 0, at: 107)).map(\.path), ["/bag"])
        XCTAssertEqual(closed(visits.leave(at: 108)).map(\.seconds), [1])
    }

    func testAPauseIsTheSameVisit() {
        var visits = ScreenVisits()
        _ = visits.front(home, level: 0, at: 100)
        XCTAssertTrue(visits.front(nil, level: 0, at: 104).isEmpty)
        XCTAssertTrue(visits.front(nil, level: 0, at: 105).isEmpty)
        XCTAssertTrue(visits.front(home, level: 0, at: 150).isEmpty)
        // Said twice: nothing changes.
        XCTAssertTrue(visits.front(home, level: 0, at: 151).isEmpty)
        XCTAssertEqual(closed(visits.leave(at: 156)).map(\.seconds), [10])
    }

    func testLeavingFromASheetEndsBoth() {
        var visits = ScreenVisits()
        _ = visits.front(home, level: 0, at: 100)
        _ = visits.front(signIn, level: 2, at: 105)
        XCTAssertEqual(closed(visits.leave(at: 109)).map(\.seconds), [5, 4])
    }

    func testAVisitGoesOnWhenAnotherScreenWasOnlyPassed() {
        var visits = ScreenVisits()
        _ = visits.front(home, level: 0, at: 100)
        let left = closed(visits.front(bag, level: 0, at: 110))
        XCTAssertEqual(left.map(\.seconds), [10])
        XCTAssertTrue(closed(visits.front(you, level: 0, at: 110.1)).isEmpty)
        var back: [QualityVisit] = []
        let passed = visits.front(home, level: 0, at: 110.2, takeBack: { line in
            back.append(line)
            return true
        })
        XCTAssertTrue(closed(passed).isEmpty)
        XCTAssertEqual(back, left)
        XCTAssertEqual(closed(visits.leave(at: 115)), [QualityVisit(path: "/", ms: 0, seconds: 15, bad: [])])
    }

    func testAScreenThatWasLookedAtEndsTheOneBefore() {
        // Long enough to look at it, or something went wrong on it.
        for (time, goesWrong) in [(110.4, false), (110.1, true)] {
            var visits = ScreenVisits()
            _ = visits.front(home, level: 0, at: 100)
            XCTAssertEqual(closed(visits.front(bag, level: 0, at: 110)).map(\.path), ["/"])
            if goesWrong { XCTAssertEqual(visits.current?.takes(QualityProblem(kind: .photo, path: "/bag")), true) }
            XCTAssertEqual(closed(visits.front(home, level: 0, at: time)).map(\.path), ["/bag"])
            XCTAssertEqual(closed(visits.leave(at: time + 2)), [QualityVisit(path: "/", ms: nil, seconds: 2, bad: [])])
        }
    }

    func testTwoScreensPassedCanBeTooLongAway() {
        var visits = ScreenVisits()
        _ = visits.front(home, level: 0, at: 100)
        XCTAssertEqual(closed(visits.front(bag, level: 0, at: 110)).map(\.path), ["/"])
        XCTAssertTrue(closed(visits.front(you, level: 0, at: 110.2)).isEmpty)
        XCTAssertTrue(closed(visits.front(home, level: 0, at: 110.4)).isEmpty)
        XCTAssertEqual(closed(visits.leave(at: 112.4)).map(\.seconds), [2])
    }

    func testAVisitThatWasSentIsNotContinued() {
        var visits = ScreenVisits()
        _ = visits.front(home, level: 0, at: 100)
        XCTAssertEqual(closed(visits.front(bag, level: 0, at: 110)).map(\.seconds), [10])
        XCTAssertTrue(closed(visits.front(home, level: 0, at: 110.1, takeBack: { _ in false })).isEmpty)
        XCTAssertEqual(closed(visits.leave(at: 112.1)).map(\.seconds), [2])
    }
}

// MARK: - What is sent

final class QualityBatchTests: XCTestCase {
    private func json<T: Encodable>(_ value: T) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) as? [String: Any])
    }

    func testEveryFieldIsAlwaysThere() throws {
        let visit = try json(QualityVisit(path: "/products/boxy-tee", ms: nil, seconds: 24, bad: [.failed]))
        XCTAssertEqual(Set(visit.keys), ["path", "ms", "seconds", "bad"])
        XCTAssertTrue(visit["ms"] is NSNull)
        XCTAssertEqual(visit["seconds"] as? Int, 24)
        XCTAssertEqual(visit["bad"] as? [String], ["failed"])

        let problem = try json(QualityProblem(kind: .crash, path: "/bag", code: "sigtrap", place: "Yard.x1a2b", killed: true))
        XCTAssertEqual(Set(problem.keys), ["kind", "path", "code", "api", "message", "where", "killed"])
        XCTAssertEqual(problem["kind"] as? String, "crash")
        XCTAssertEqual(problem["where"] as? String, "Yard.x1a2b")
        XCTAssertEqual(problem["killed"] as? Bool, true)
        XCTAssertTrue(problem["api"] is NSNull)
        XCTAssertTrue(problem["message"] is NSNull)
    }

    func testABatchHoldsTwentyOfEach() throws {
        let visits = (0..<45).map { QualityVisit(path: "/drops/\($0)", ms: 1, seconds: 2, bad: []) }
        let problems = (0..<21).map { QualityProblem(kind: .failed, path: "/bag", code: "http_500", api: "GET /api/a\($0)") }
        let batches = QualityBatch.batches(app: "1.4.0 (12)", visits: visits, problems: problems)
        XCTAssertEqual(batches.flatMap(\.visits), visits)
        XCTAssertEqual(batches.flatMap(\.problems), problems)
        for batch in batches {
            XCTAssertLessThanOrEqual(batch.visits.count, 20)
            XCTAssertLessThanOrEqual(batch.problems.count, 20)
            XCTAssertEqual(batch.app, "1.4.0 (12)")
        }
        let body = try json(XCTUnwrap(batches.first))
        XCTAssertEqual(Set(body.keys), ["app", "visits", "problems"])
        XCTAssertTrue(QualityBatch.batches(app: "1.4.0 (12)", visits: [], problems: []).isEmpty)
    }

    func testABatchIsNeverOverEightKilobytes() throws {
        let long = String(repeating: "a/", count: 80)
        let visits = (0..<40).map { QualityVisit(path: "/brands/\(long)\($0)", ms: 1, seconds: 2, bad: [.failed, .slow]) }
        let problems = (0..<40).map { QualityProblem(kind: .crash, path: "/\(long)", message: String(repeating: "é", count: 190) + "\($0)") }
        let batches = QualityBatch.batches(app: "1.4.0 (12)", visits: visits, problems: problems)
        XCTAssertEqual(batches.flatMap(\.visits).count, 40)
        XCTAssertEqual(batches.flatMap(\.problems).count, 40)
        for batch in batches {
            XCTAssertLessThanOrEqual(try JSONEncoder().encode(batch).count, 8 * 1024)
        }
        // One that can never fit goes, the others stay.
        let huge = QualityVisit(path: "/" + String(repeating: "x", count: 9000), ms: nil, seconds: 1, bad: [])
        XCTAssertEqual(QualityBatch.batches(app: "1", visits: [huge, visits[0]], problems: []).flatMap(\.visits), [visits[0]])
    }
}

final class QualityWordsTests: XCTestCase {
    func testAMessageKeepsTheProgramsWords() {
        XCTAssertEqual(
            QualityWords.message("-[YardThing count]: unrecognized selector sent to instance 0x600003a1c2e0"),
            "-[YardThing count]: unrecognized selector sent to instance …"
        )
        XCTAssertEqual(QualityWords.message("index 5 beyond bounds [0 .. 3]"), "index 5 beyond bounds [0 .. 3]")
        XCTAssertEqual(QualityWords.message("Can't add  self\nas subview"), "Can't add self as subview")
    }

    func testAMessageNamesNobody() {
        let cases: [(String, String)] = [
            (#"No value for "Ada Obi" in "names" here"#, "No value for … here"),
            ("Could not find 'Ada's bag' in bundle", "Could not find … in bundle"),
            ("Cut off inside “12 Allen Avenue", "Cut off inside …"),
            ("Sent to ada.obi@example.com twice", "Sent to … twice"),
            ("Called +234 803 123 4567 now", "Called … now"),
            ("Row 12345 is gone", "Row … is gone"),
            ("Bad address https://yard.ng/shop?q=red&size=m here", "Bad address https://yard.ng/shop… here"),
            ("File /var/mobile/Containers/Data/x.json is gone", "File … is gone"),
            ("Token yrd_9f8e7d6c5b4a39281706 expired", "Token … expired"),
            ("From 192.168.1.20 again", "From … again"),
        ]
        for (raw, clean) in cases {
            XCTAssertEqual(QualityWords.message(raw), clean, raw)
        }
    }

    func testAMessageIsShortOrNothing() {
        XCTAssertNil(QualityWords.message(nil))
        XCTAssertNil(QualityWords.message(#""Ada Obi""#))
        XCTAssertNil(QualityWords.message("  "))
        XCTAssertEqual(QualityWords.message(String(repeating: "word ", count: 100))?.count, 199)
    }

    func testCodes() {
        XCTAssertEqual(QualityWords.code("NSInvalidArgumentException"), "ns_invalid_argument_exception")
        XCTAssertEqual(QualityWords.code("NSRangeException"), "ns_range_exception")
        XCTAssertEqual(QualityWords.code("Some Thing: Else"), "some_thing_else")
        XCTAssertEqual(QualityWords.code(String(repeating: "x", count: 60))?.count, 40)
        XCTAssertNil(QualityWords.code("…"))
    }

    func testARequestIsItsMethodAndPath() {
        XCTAssertEqual(QualityWords.api(method: "get", path: "/api/cart"), "GET /api/cart")
        XCTAssertEqual(QualityWords.api(method: "PATCH", path: "/api/cart/lines/var_1a2b"), "PATCH /api/cart/lines/[id]")
        XCTAssertEqual(QualityWords.api(method: "GET", path: "/api/admin/users/usr_01HZX/orders"), "GET /api/admin/users/[id]/orders")
        XCTAssertEqual(QualityWords.api(method: "POST", path: "/api/auth/sign-out"), "POST /api/auth/sign-out")
        XCTAssertNil(QualityWords.api(method: "GET", path: "/products/boxy-tee"))
        XCTAssertEqual(QualityWords.api(method: "GET", path: "/api" + String(repeating: "/part", count: 60))?.count, 160)
    }

    func testTheVersion() {
        XCTAssertEqual(QualityWords.app(version: "1.4.0", build: "12"), "1.4.0 (12)")
        XCTAssertEqual(QualityWords.app(version: "1.4.0-béta/2", build: "12"), "1.4.0-bta2 (12)")
        XCTAssertEqual(QualityWords.app(version: "1.4.0.1234567890", build: "1234567890").count, 24)
        XCTAssertNotNil(QualityWords.thisApp.range(of: #"^[0-9A-Za-z .()_-]{1,24}$"#, options: .regularExpression))
    }
}

final class QualityPathTests: XCTestCase {
    func testScreensAreTheWebsitesPages() {
        XCTAssertEqual(AppTab.allCases.map(\.sitePath), ["/", "/shop", "/bag", "/you"])
        XCTAssertEqual(Route.product(slug: "boxy-tee", from: .forYou).sitePath, "/products/boxy-tee")
        XCTAssertEqual(Route.collection(brand: "acme", handle: "summer").sitePath, "/brands/acme/collections/summer")
        XCTAssertEqual(Route.order(id: "ord_1").sitePath, "/you/orders/ord_1")
        XCTAssertEqual(Route.legal(.dataDeletion).sitePath, "/legal/data-deletion")
        XCTAssertEqual(StudioRoute.product(id: "prd_1").sitePath, "/studio/products/prd_1")
        XCTAssertEqual(StudioRoute.thread(.support).sitePath, "/studio/support")
        XCTAssertEqual(StudioRoute.promoCodes.sitePath, "/studio/promotions")
        XCTAssertEqual(AdminRoute.payout(id: "po_1").sitePath, "/admin/finance")
    }

    func testAPathSaysNothingAboutAnyone() {
        XCTAssertEqual(Route.search(query: "red shoes for ada").sitePath, "/shop")
        XCTAssertEqual(Route.conversation(id: "con_1").sitePath, "/inbox")
        XCTAssertEqual(StudioRoute.thread(.conversation("con_1")).sitePath, "/studio/inbox")
        XCTAssertEqual(AdminRoute.user(id: "usr_1", name: "Ada Obi").sitePath, "/admin/users")
        XCTAssertEqual(AdminRoute.supportCase(id: "sup_1").sitePath, "/admin/support")
        // Never a second page, nor a query.
        XCTAssertEqual(Route.brand(handle: "a/b?c#d").sitePath, "/brands/a%2Fb%3Fc%23d")
    }
}

// MARK: - What counts as a problem

final class QualityRequestTests: XCTestCase {
    func testAnswersThatAreFaults() {
        XCTAssertEqual(QualityRequest.code(status: 500), "http_500")
        XCTAssertEqual(QualityRequest.code(status: 503), "http_503")
        XCTAssertEqual(QualityRequest.code(status: 408), "http_408")
        XCTAssertEqual(QualityRequest.code(status: 429), "http_429")
        for normal in [200, 204, 304, 400, 401, 403, 404, 409, 422] {
            XCTAssertNil(QualityRequest.code(status: normal), "\(normal)")
        }
    }

    func testNoAnswer() {
        XCTAssertEqual(QualityRequest.code(for: URLError(.timedOut)), "timeout")
        XCTAssertEqual(QualityRequest.code(for: URLError(.cannotConnectToHost)), "network")
        XCTAssertNil(QualityRequest.code(for: URLError(.cancelled)))
        XCTAssertNil(QualityRequest.code(for: CancellationError()))
        XCTAssertNil(QualityRequest.code(for: URLError(.notConnectedToInternet)))
    }

    func testTheAppsOwnSendersAreNotWatched() {
        for path in ["/api/quality", "/api/activity", "/api/activity/settings", "/api/funnel", "/api/signals", "/api/realtime/inbox"] {
            XCTAssertTrue(QualityRequest.isBackground(path), path)
        }
        for path in ["/api/app/attest/config", "/api/app/attest/challenge", "/api/app/attest/register"] {
            XCTAssertTrue(QualityRequest.isBackground(path), path)
        }
        for path in ["/api/cart", "/api/qualityish", "/api/app", "/api/app/attestation", "/api/studio/apply"] {
            XCTAssertFalse(QualityRequest.isBackground(path), path)
        }
    }
}

final class QualityRecorderTests: XCTestCase {
    private let bag = QualityScreen(id: 1, path: "/bag")
    private let shop = QualityScreen(id: 2, path: "/shop")

    private func request(_ path: String) throws -> URLRequest {
        URLRequest(url: try XCTUnwrap(URL(string: "https://yard.test\(path)")))
    }

    private func answer(_ status: Int) throws -> HTTPURLResponse {
        try XCTUnwrap(HTTPURLResponse(url: XCTUnwrap(URL(string: "https://yard.test")), statusCode: status, httpVersion: nil, headerFields: nil))
    }

    func testAVisitWithAFailedRequest() async throws {
        let sink = QualitySink()
        let recorder = makeRecorder(sink)
        recorder.front(bag, at: 100)
        for time in [101.0, 102.0] {
            recorder.watch(try request("/api/cart?x=1"), at: time)?.answered(try answer(500), at: time + 0.5)
        }
        recorder.watch(try request("/api/cart"), at: 103)?.answered(try answer(404), at: 103.5)
        recorder.front(shop, at: 124)
        await recorder.flushed()
        let visits = await sink.visits
        let problems = await sink.problems
        XCTAssertEqual(visits, [QualityVisit(path: "/bag", ms: 0, seconds: 24, bad: [.failed])])
        XCTAssertEqual(problems, [QualityProblem(kind: .failed, path: "/bag", code: "http_500", api: "GET /api/cart")])
        let app = await sink.batches.first?.app
        XCTAssertEqual(app, "1.4.0 (12)")
    }

    func testTheSameProblemOnTheNextVisitIsTold() async throws {
        let sink = QualitySink()
        let recorder = makeRecorder(sink)
        for time in [100.0, 200.0] {
            recorder.front(bag, at: time)
            recorder.watch(try request("/api/cart"), at: time)?.failed(URLError(.timedOut), at: time + 30)
            recorder.front(shop, at: time + 40)
        }
        await recorder.flushed()
        let problems = await sink.problems
        XCTAssertEqual(problems.map(\.code), ["timeout", "timeout"])
    }

    func testPassingAnotherScreenCountsNothingTwice() async throws {
        let sink = QualitySink()
        let recorder = makeRecorder(sink)
        recorder.front(bag, at: 100)
        let cart = recorder.watch(try request("/api/cart"), at: 109)
        recorder.front(shop, at: 110)
        // It failed while the other screen was passed: that belongs to the visit too.
        cart?.answered(try answer(500), at: 110.05)
        recorder.front(bag, at: 110.1)
        recorder.leave(at: 115)
        await recorder.flushed()
        let visits = await sink.visits
        let problems = await sink.problems
        XCTAssertEqual(visits, [QualityVisit(path: "/bag", ms: 0, seconds: 15, bad: [.failed])])
        XCTAssertEqual(problems.map(\.path), ["/bag"])
    }

    func testAVisitThatWasSentStaysOver() async {
        let sink = QualitySink()
        let recorder = makeRecorder(sink)
        recorder.front(bag, at: 100)
        recorder.front(shop, at: 110)
        await recorder.flushed()
        recorder.front(bag, at: 110.1)
        recorder.leave(at: 112.1)
        await recorder.flushed()
        let visits = await sink.visits
        XCTAssertEqual(visits.map(\.path), ["/bag", "/bag"])
        XCTAssertEqual(visits.map(\.seconds), [10, 2])
    }

    func testAScreenThatWasLeftIsKeptForAMoment() async throws {
        let sink = QualitySink()
        let recorder = QualityRecorder(send: { await sink.take($0) }, interval: 0)
        let start = QualityRecorder.now
        recorder.front(bag, at: 100)
        recorder.front(shop, at: 110)
        var isSent = false
        for _ in 0..<1_500 where !isSent {
            try await Task.sleep(nanoseconds: 20_000_000)
            isSent = await !sink.visits.isEmpty
        }
        XCTAssertTrue(isSent)
        XCTAssertGreaterThanOrEqual(QualityRecorder.now - start, ScreenVisit.passing)
    }

    func testASlowRequestAndASlowScreen() async throws {
        let sink = QualitySink()
        let recorder = makeRecorder(sink)
        let block = UUID()
        recorder.placeholder(block, on: shop, isShown: true, at: 100)
        recorder.front(shop, at: 100)
        recorder.watch(try request("/api/catalog/products"), at: 100)?.answered(try answer(200), at: 108.5)
        recorder.watch(try request("/api/cart"), at: 100)?.answered(try answer(200), at: 107)
        recorder.placeholder(block, on: shop, isShown: false, at: 108.6)
        recorder.leave(at: 120)
        await recorder.flushed()
        let visits = await sink.visits
        let problems = await sink.problems
        XCTAssertEqual(visits, [QualityVisit(path: "/shop", ms: 8600, seconds: 20, bad: [.slow])])
        XCTAssertEqual(Set(problems), [
            QualityProblem(kind: .slow, path: "/shop", code: "request", api: "GET /api/catalog/products"),
            QualityProblem(kind: .slow, path: "/shop", code: "screen"),
        ])
    }

    func testWhatIsNobodysProblem() async throws {
        let sink = QualitySink()
        let recorder = makeRecorder(sink)
        // No screen in front yet.
        recorder.watch(try request("/api/session"), at: 99)?.answered(try answer(500), at: 101)
        recorder.front(bag, at: 100)
        XCTAssertNil(recorder.watch(try request("/api/activity")))
        XCTAssertNil(recorder.watch(try request("/api/app/attest/config")))
        XCTAssertNil(recorder.watch(try request("/around/index.html")))
        recorder.watch(try request("/api/cart"), at: 100)?.failed(URLError(.cancelled), at: 101)
        recorder.photoFailed(URLError(.cancelled), at: 101)
        recorder.photoFailed(URLError(.networkConnectionLost), at: 101)
        recorder.setOnline(false)
        recorder.watch(try request("/api/cart"), at: 102)?.failed(URLError(.timedOut), at: 104)
        recorder.photoFailed(URLError(.badServerResponse), at: 104)
        recorder.setOnline(true)
        // The app was put away while it was on its way.
        let cut = recorder.watch(try request("/api/cart"), at: 105)
        recorder.leave(at: 106)
        recorder.front(bag, at: 200)
        cut?.failed(URLError(.networkConnectionLost), at: 201)
        recorder.leave(at: 210)
        await recorder.flushed()
        let visits = await sink.visits
        let problems = await sink.problems
        XCTAssertEqual(problems, [])
        XCTAssertEqual(visits.map(\.bad), [[], []])
    }

    func testAPhotoIsToldOnceAVisit() async {
        let sink = QualitySink()
        let recorder = makeRecorder(sink)
        recorder.front(shop, at: 100)
        for _ in 0..<5 { recorder.photoFailed(URLError(.badServerResponse), at: 101) }
        await recorder.flushed()
        let problems = await sink.problems
        XCTAssertEqual(problems, [QualityProblem(kind: .photo, path: "/shop")])
    }

    func testFiftyProblemsAnHour() async throws {
        let sink = QualitySink()
        let recorder = makeRecorder(sink)
        for visit in 0..<8 {
            let time = 100 + TimeInterval(visit) * 10
            recorder.front(visit % 2 == 0 ? bag : shop, at: time)
            for part in 0..<9 {
                let letters = String(repeating: "a", count: part + 1)
                recorder.watch(try request("/api/\(letters)"), at: time)?.answered(try answer(500), at: time + 1)
            }
            await recorder.flushed()
        }
        var count = await sink.problems.count
        XCTAssertEqual(count, 50)
        recorder.photoFailed(URLError(.badServerResponse), at: 5000)
        await recorder.flushed()
        count = await sink.problems.count
        XCTAssertEqual(count, 51)
    }

    func testAServerWithoutTheCallEndsIt() async {
        let sink = QualitySink(answer: .notThere)
        let recorder = makeRecorder(sink)
        recorder.front(bag, at: 100)
        recorder.front(shop, at: 110)
        await recorder.flushed()
        recorder.front(bag, at: 120)
        recorder.leave(at: 130)
        await recorder.flushed()
        let batches = await sink.batches
        XCTAssertEqual(batches.count, 1)
    }

    func testItGoesByItselfAfterTheInterval() async throws {
        let sink = QualitySink()
        let recorder = QualityRecorder(send: { await sink.take($0) }, interval: 0.05)
        recorder.front(bag, at: 100)
        recorder.front(shop, at: 110)
        var paths: [String] = []
        // Up to half a minute: a simulator that just started can be slow.
        for _ in 0..<1_500 where paths.isEmpty {
            try await Task.sleep(nanoseconds: 20_000_000)
            paths = await sink.visits.map(\.path)
        }
        XCTAssertEqual(paths, ["/bag"])
    }
}

// MARK: - Crashes

final class QualityCrashTests: XCTestCase {
    private var folder: URL = FileManager.default.temporaryDirectory

    override func setUp() {
        super.setUp()
        folder = FileManager.default.temporaryDirectory.appendingPathComponent("quality-\(UUID().uuidString)", isDirectory: true)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: folder)
        super.tearDown()
    }

    private var notes: QualityNotes { QualityNotes(folder: folder) }

    func testTheScreenIsOnDiskWhileItIsInFront() async {
        let recorder = makeRecorder(QualitySink(), notes: notes)
        recorder.front(QualityScreen(id: 1, path: "/bag"), at: 100)
        await recorder.flushed()
        XCTAssertEqual(notes.screen(), ScreenNote(app: "1.4.0 (12)", path: "/bag"))
        recorder.leave(at: 110)
        await recorder.flushed()
        XCTAssertNil(notes.screen())
    }

    func testAnExceptionIsToldAtTheNextStart() async {
        notes.write(CrashWatch.crash(
            name: "NSRangeException",
            reason: "index 5 beyond bounds for 'Ada Obi'",
            place: "Yard.x1a2b",
            path: "/bag",
            app: "1.3.0 (9)"
        ))
        let sink = QualitySink()
        let recorder = makeRecorder(sink, notes: notes)
        recorder.readNotes()
        await recorder.flushed()
        let batches = await sink.batches
        XCTAssertEqual(batches, [QualityBatch(app: "1.3.0 (9)", visits: [], problems: [
            QualityProblem(kind: .crash, path: "/bag", code: "ns_range_exception", message: "index 5 beyond bounds for …", place: "Yard.x1a2b", killed: true),
        ])])
        XCTAssertNil(notes.crash())
    }

    func testACrashThatDidNotArriveIsKeptForTheNextStart() async {
        notes.write(CrashWatch.crash(name: "NSRangeException", reason: nil, place: nil, path: nil, app: "1.3.0 (9)"))
        let sink = QualitySink(answer: .lost)
        let recorder = makeRecorder(sink, notes: notes)
        recorder.readNotes()
        await recorder.flushed()
        let problems = await sink.problems
        // It died with no screen in front: no visit was lost with it.
        XCTAssertEqual(problems, [QualityProblem(kind: .crash, path: "/unknown", code: "ns_range_exception")])
        XCTAssertNotNil(notes.crash())
    }

    func testWhatIOSKeptIsOnTheScreenNotedLast() async {
        notes.write(ScreenNote(app: "1.4.0 (12)", path: "/checkout"))
        let sink = QualitySink()
        let recorder = makeRecorder(sink, notes: notes)
        recorder.readNotes()
        recorder.tell(
            crashes: [
                CrashReport(app: "1.4.0 (12)", code: "sigtrap", place: "Yard.x1", isException: false),
                CrashReport(app: "1.4.0 (12)", code: "sigabrt", place: nil, isException: true),
            ],
            freezes: [FreezeReport(app: "1.4.0 (12)", place: "Yard.x2"), FreezeReport(app: "1.4.0 (12)", place: "Yard.x2")],
            at: 100
        )
        // Another one later: that screen is taken.
        recorder.tell(crashes: [CrashReport(app: "1.4.0 (12)", code: "sigsegv", place: nil, isException: false)], freezes: [], at: 101)
        await recorder.flushed()
        let problems = await sink.problems
        XCTAssertEqual(problems, [
            QualityProblem(kind: .crash, path: "/checkout", code: "sigtrap", place: "Yard.x1", killed: true),
            QualityProblem(kind: .frozen, path: "/unknown", place: "Yard.x2"),
            QualityProblem(kind: .crash, path: "/unknown", code: "sigsegv"),
        ])
    }

    func testACrashOfAnotherVersionHasNoScreen() async {
        notes.write(ScreenNote(app: "1.4.0 (12)", path: "/checkout"))
        let sink = QualitySink()
        let recorder = makeRecorder(sink, notes: notes)
        recorder.readNotes()
        recorder.tell(crashes: [CrashReport(app: "1.3.0 (9)", code: "sigtrap", place: nil, isException: false)], freezes: [], at: 100)
        await recorder.flushed()
        let batches = await sink.batches
        XCTAssertEqual(batches.map(\.app), ["1.3.0 (9)"])
        XCTAssertEqual(batches.first?.problems.first?.path, "/unknown")
        XCTAssertEqual(batches.first?.problems.first?.killed, false)
    }

    func testCodesOfACrash() {
        XCTAssertEqual(QualityDiagnostics.code(signal: 5, exception: 6), "sigtrap")
        XCTAssertEqual(QualityDiagnostics.code(signal: 31, exception: nil), "signal_31")
        XCTAssertEqual(QualityDiagnostics.code(signal: nil, exception: 1), "exc_bad_access")
        XCTAssertNil(QualityDiagnostics.code(signal: nil, exception: nil))
    }

    func testOnlyYardsOwnCodeInnermostFirst() {
        let own = QualityPlace.program
        let crash = """
        {"callStackPerThread":true,"callStacks":[
          {"threadAttributed":false,"callStackRootFrames":[{"binaryName":"\(own)","offsetIntoBinaryTextSegment":9}]},
          {"threadAttributed":true,"callStackRootFrames":[{"binaryName":"libswiftCore.dylib","offsetIntoBinaryTextSegment":7,"subFrames":[
            {"binaryName":"\(own)","offsetIntoBinaryTextSegment":255,"address":4370000000,"subFrames":[
              {"binaryName":"\(own)","offsetIntoBinaryTextSegment":256,"subFrames":[{"binaryName":"dyld","offsetIntoBinaryTextSegment":1}]}]}]}]}]}
        """
        XCTAssertEqual(CallStack.own(Data(crash.utf8)), "\(own).xff, \(own).x100")
        let hang = """
        {"callStacks":[{"callStackRootFrames":[{"binaryName":"dyld","sampleCount":5,"subFrames":[
          {"binaryName":"UIKitCore","sampleCount":1,"offsetIntoBinaryTextSegment":3},
          {"binaryName":"\(own)","sampleCount":4,"offsetIntoBinaryTextSegment":16,"subFrames":[
            {"binaryName":"\(own)","sampleCount":4,"offsetIntoBinaryTextSegment":17}]}]}]}]}
        """
        XCTAssertEqual(CallStack.own(Data(hang.utf8)), "\(own).x11, \(own).x10")
        XCTAssertNil(CallStack.own(Data("nothing".utf8)))
    }

    func testPlacesAreAtMostThree() {
        XCTAssertEqual(QualityPlace.joined(["a", "a", "b", "c", "d"]), "a, b, c")
        XCTAssertNil(QualityPlace.joined([]))
        XCTAssertNil(QualityPlace.name(binary: "UIKitCore", offset: 1))
        XCTAssertNil(QualityPlace.own([0]))
    }
}

// MARK: - Which screen is in front

@MainActor
final class ScreenWatchTests: XCTestCase {
    /// The time the watch goes by.
    private final class Clock {
        var now: TimeInterval = 100
    }

    private let clock = Clock()

    private func makeWatch(_ sink: QualitySink) -> (watch: ScreenWatch, recorder: QualityRecorder) {
        let recorder = makeRecorder(sink)
        let clock = self.clock
        return (watch: ScreenWatch(recorder: recorder, uptime: { clock.now }), recorder: recorder)
    }

    private func stage(_ place: ScreenPlace?, depth: Int = 0, phase: ScreenStage.Phase = .front) -> ScreenStage {
        ScreenStage(place: place, depth: depth, phase: phase)
    }

    func testPushingAndGoingBack() async {
        let sink = QualitySink()
        let (watch, recorder) = makeWatch(sink)
        let home = ScreenSlot(path: "/", isRoot: true)
        watch.stageChanged(to: stage(.shop(.home)))
        watch.appeared(home, in: .shop(.home))
        clock.now = 110
        let product = ScreenSlot(path: "/products/a", isRoot: false)
        watch.stageChanged(to: stage(.shop(.home), depth: 1))
        watch.appeared(product, in: .shop(.home))
        watch.disappeared(home)
        // A swipe back that is let go again: the screen under it shows for a moment.
        clock.now = 115
        watch.appeared(home, in: .shop(.home))
        watch.disappeared(home)
        clock.now = 120
        watch.stageChanged(to: stage(.shop(.home), depth: 0))
        watch.appeared(home, in: .shop(.home))
        clock.now = 121
        watch.disappeared(product)
        watch.stageChanged(to: stage(.shop(.home), phase: .paused))
        clock.now = 140
        watch.stageChanged(to: stage(.shop(.home), phase: .away))
        await recorder.flushed()
        let visits = await sink.visits
        XCTAssertEqual(visits, [
            QualityVisit(path: "/", ms: 0, seconds: 10, bad: []),
            QualityVisit(path: "/products/a", ms: 0, seconds: 10, bad: []),
            QualityVisit(path: "/", ms: nil, seconds: 1, bad: []),
        ])
    }

    func testASheetACoverAndAPrompt() async {
        let sink = QualitySink()
        let (watch, recorder) = makeWatch(sink)
        let studio = ScreenSlot(path: "/studio", isRoot: true)
        watch.stageChanged(to: stage(.studio(.home)))
        watch.appeared(studio, in: .studio(.home))
        clock.now = 102
        let add = ScreenSlot(path: "/studio/products/quick", isRoot: false)
        watch.appeared(add, in: .cover)
        clock.now = 105
        watch.disappeared(add)
        clock.now = 106
        // The notifications prompt isn't a screen.
        watch.stageChanged(to: stage(nil))
        clock.now = 150
        watch.stageChanged(to: stage(.studio(.home)))
        clock.now = 151
        let signIn = ScreenSlot(path: "/sign-in", isRoot: false)
        watch.stageChanged(to: stage(.sheet, depth: 1))
        watch.appeared(signIn, in: .sheet)
        clock.now = 158
        watch.stageChanged(to: stage(.studio(.home), phase: .away))
        await recorder.flushed()
        let visits = await sink.visits
        XCTAssertEqual(visits.map(\.path), ["/studio/products/quick", "/studio", "/sign-in"])
        XCTAssertEqual(visits.map(\.seconds), [3, 4, 7])
    }

    func testThePayoutAccountCoversStudio() async {
        let sink = QualitySink()
        let (watch, recorder) = makeWatch(sink)
        let me = ScreenSlot(path: StudioTab.me.sitePath, isRoot: true)
        watch.stageChanged(to: stage(.studio(.me)))
        watch.appeared(me, in: .studio(.me))
        clock.now = 110
        let account = ScreenSlot(path: QualityPath.payoutAccount, isRoot: false)
        let block = UUID()
        watch.placeholder(block, on: account, top: 10)
        watch.appeared(account, in: .cover)
        clock.now = 140
        watch.disappeared(account)
        clock.now = 145
        watch.stageChanged(to: stage(.studio(.me), phase: .away))
        await recorder.flushed()
        let visits = await sink.visits
        // The banks never came: they waited all that time, and Me didn't.
        XCTAssertEqual(visits, [
            QualityVisit(path: "/studio/payouts", ms: 30_000, seconds: 30, bad: [.slow]),
            QualityVisit(path: "/studio/settings", ms: 0, seconds: 15, bad: []),
        ])
    }

    func testPassingTabsCountsNothing() async {
        let sink = QualitySink()
        let (watch, recorder) = makeWatch(sink)
        for tab in AppTab.allCases { watch.appeared(ScreenSlot(path: tab.sitePath, isRoot: true), in: .shop(tab)) }
        watch.stageChanged(to: stage(.shop(.home)))
        clock.now += 10
        let switches: [(tab: AppTab, time: TimeInterval)] = [(.bag, 0.04), (.you, 0.04), (.home, 1)]
        for _ in 0..<5 {
            for (tab, time) in switches {
                watch.stageChanged(to: stage(.shop(tab)))
                clock.now += time
            }
        }
        watch.stageChanged(to: stage(.shop(.home), phase: .away))
        await recorder.flushed()
        let visits = await sink.visits
        XCTAssertEqual(visits, [QualityVisit(path: "/", ms: 0, seconds: 15, bad: [])])
    }

    func testFastTabs() async {
        let sink = QualitySink()
        let (watch, recorder) = makeWatch(sink)
        let slots: [AppTab: ScreenSlot] = Dictionary(uniqueKeysWithValues: AppTab.allCases.map { ($0, ScreenSlot(path: $0.sitePath, isRoot: true)) })
        for (tab, slot) in slots { watch.appeared(slot, in: .shop(tab)) }
        for tab in [AppTab.home, .bag, .search, .you, .home] {
            watch.stageChanged(to: stage(.shop(tab)))
            // SwiftUI may say the same thing twice.
            watch.stageChanged(to: stage(.shop(tab)))
            clock.now += 0.4
        }
        clock.now += 9.6
        watch.stageChanged(to: stage(.shop(.home), phase: .away))
        await recorder.flushed()
        let visits = await sink.visits
        XCTAssertEqual(visits.map(\.path), ["/", "/bag", "/shop", "/you", "/"])
        XCTAssertEqual(visits.last?.seconds, 10)
    }

    func testPlaceholdersOfAScreenThatWentAreNotItsContent() async throws {
        let sink = QualitySink()
        let (watch, recorder) = makeWatch(sink)
        let block = UUID()
        let shop = ScreenSlot(path: "/shop", isRoot: true)
        // A view inside can say so before the screen does.
        watch.placeholder(block, on: shop, top: 10)
        watch.stageChanged(to: stage(.shop(.search)))
        watch.appeared(shop, in: .shop(.search))
        clock.now = 102
        watch.placeholderGone(block, on: shop)
        watch.disappeared(shop)
        clock.now = 103
        watch.stageChanged(to: stage(.shop(.search), phase: .away))
        try await Task.sleep(nanoseconds: 100_000_000)
        // Back, and this time it comes.
        clock.now = 200
        watch.stageChanged(to: stage(.shop(.search)))
        watch.appeared(shop, in: .shop(.search))
        watch.placeholder(block, on: shop, top: 10)
        clock.now = 201
        watch.placeholderGone(block, on: shop)
        try await Task.sleep(nanoseconds: 100_000_000)
        clock.now = 210
        watch.stageChanged(to: stage(.shop(.search), phase: .away))
        await recorder.flushed()
        let visits = await sink.visits
        XCTAssertEqual(visits.map(\.ms), [nil, 1000])
    }

    func testAPlaceholderBelowTheScreenKeepsNobodyWaiting() async {
        let sink = QualitySink()
        let (watch, recorder) = makeWatch(sink)
        let product = ScreenSlot(path: "/products/a", isRoot: true)
        watch.stageChanged(to: stage(.shop(.home)))
        watch.appeared(product, in: .shop(.home))
        watch.placeholder(UUID(), on: product, top: 100_000)
        clock.now = 109
        watch.stageChanged(to: stage(.shop(.home), phase: .away))
        await recorder.flushed()
        let visits = await sink.visits
        XCTAssertEqual(visits.map(\.ms), [0])
    }
}
