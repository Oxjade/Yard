import XCTest
@testable import Yard

// Activity (Core/Activity): what an event looks like, how events are put together and sent, the
// seconds a piece was in front, the cards that count as seen, and what "Not for me", the Personal
// picks switch, Clear my activity, signing in and signing out change. Nothing here reaches a server.

/// Stands in for POST /api/activity.
private actor ActivitySink {
    private(set) var batches: [[ActivityEvent]] = []
    private let answer: ActivityRecorder.Answer

    init(answer: ActivityRecorder.Answer = .done) {
        self.answer = answer
    }

    func take(_ events: [ActivityEvent]) -> ActivityRecorder.Answer {
        batches.append(events)
        return answer
    }

    var productIds: [String] { batches.flatMap { $0 }.compactMap(\.productId) }
    var seconds: [Int] { batches.flatMap { $0 }.compactMap(\.seconds) }
}

private extension ActivityRecorder {
    /// Waits until everything recorded so far is sent.
    func flushed() async {
        await withCheckedContinuation { (over: CheckedContinuation<Void, Never>) in
            flush(then: { over.resume() })
        }
    }

    static func silent() -> ActivityRecorder {
        ActivityRecorder(send: { _ in .done }, isEnabled: false)
    }
}

final class ActivityEventTests: XCTestCase {
    /// 2026-12-23T16:20:05Z.
    private let moment = Date(timeIntervalSince1970: 1_798_042_805)

    private func json(_ event: ActivityEvent) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(event)) as? [String: Any])
    }

    func testAProductViewSaysHowLongFromWhereAndWhen() throws {
        let view = try json(.productView("p_1", seconds: 14, source: .forYou, at: moment))
        XCTAssertEqual(Set(view.keys), ["kind", "productId", "seconds", "source", "at"])
        XCTAssertEqual(view["kind"] as? String, "product_view")
        XCTAssertEqual(view["productId"] as? String, "p_1")
        XCTAssertEqual(view["seconds"] as? Int, 14)
        XCTAssertEqual(view["source"] as? String, "for_you")
        XCTAssertEqual(view["at"] as? String, "2026-12-23T16:20:05Z")
    }

    func testWhatIsNotKnownIsLeftOut() throws {
        let view = try json(.productView("p_1", seconds: 3, source: nil, at: moment))
        XCTAssertEqual(Set(view.keys), ["kind", "productId", "seconds", "at"])
        let search = try json(.search("silver ring", results: nil, categorySlug: nil, at: moment))
        XCTAssertEqual(Set(search.keys), ["kind", "query", "source", "at"])
    }

    func testSecondsStopAtTenMinutes() throws {
        XCTAssertEqual(ActivityEvent.productView("p_1", seconds: 4_000, source: nil).seconds, 600)
    }

    func testTheOtherKinds() throws {
        let search = try json(.search("silver ring", results: 12, categorySlug: "jewelry", at: moment))
        XCTAssertEqual(search["kind"] as? String, "search")
        XCTAssertEqual(search["results"] as? Int, 12)
        XCTAssertEqual(search["categorySlug"] as? String, "jewelry")
        let brand = try json(.shareBrand("b_1", at: moment))
        XCTAssertEqual(brand["kind"] as? String, "share")
        XCTAssertEqual(brand["brandId"] as? String, "b_1")
        XCTAssertNil(brand["productId"])
        XCTAssertEqual(try json(.opinion(.moreLikeThis, productId: "p_1"))["kind"] as? String, "more_like_this")
        XCTAssertEqual(try json(.opinion(.notForMe, productId: "p_1"))["kind"] as? String, "not_for_me")
        XCTAssertEqual(try json(.opinion(.undoNotForMe, productId: "p_1"))["kind"] as? String, "undo_not_for_me")
    }

    func testHomesTabsAreTheirOwnSources() {
        XCTAssertEqual(HomeTab.forYou.activitySource, .forYou)
        XCTAssertEqual(HomeTab.following.activitySource, .home)
    }
}

final class ActivityQueueTests: XCTestCase {
    func testAtMostFiftyEventsInOneRequest() {
        var queue = ActivityQueue()
        for index in 0..<120 { queue.add(.seen("p_\(index)", source: .shop)) }
        let batches = queue.takeBatches()
        XCTAssertEqual(batches.map(\.count), [50, 50, 20])
        XCTAssertEqual(batches.flatMap { $0 }.compactMap(\.productId), (0..<120).map { "p_\($0)" })
        XCTAssertTrue(queue.isEmpty)
        XCTAssertTrue(queue.takeBatches().isEmpty)
    }

    func testAtMostSixteenKilobytesInOneRequest() throws {
        // 80 characters of three bytes each: fifty of these don't fit in one request.
        let words = String(repeating: "\u{8863}", count: 80)
        let events = (0..<100).map { ActivityEvent.search(words, results: $0, categorySlug: nil) }
        let batches = ActivityQueue.batches(events)
        XCTAssertGreaterThan(batches.count, 2)
        XCTAssertEqual(batches.flatMap { $0 }, events)
        for batch in batches {
            XCTAssertLessThanOrEqual(batch.count, 50)
            XCTAssertLessThanOrEqual(try JSONEncoder().encode(ActivityBatch(events: batch)).count, 16 * 1024)
        }
    }

    func testALongerLookReplacesTheShorterOne() {
        var queue = ActivityQueue()
        queue.add(.seen("p_1", source: .shop))
        queue.add(.seen("p_2", source: .shop))
        queue.add(.productView("p_1", seconds: 3, source: .shop))
        queue.add(.productView("p_1", seconds: 9, source: .shop))
        XCTAssertEqual(queue.events.map(\.kind), [.seen, .productView])
        XCTAssertEqual(queue.events.map(\.productId), ["p_2", "p_1"])
        XCTAssertEqual(queue.events.last?.seconds, 9)
    }

    func testItNeverGrowsWithoutEnd() {
        var queue = ActivityQueue()
        for index in 0..<1_000 { queue.add(.seen("p_\(index)", source: .shop)) }
        XCTAssertEqual(queue.events.count, ActivityQueue.maxWaiting)
    }

    func testTheSameWordsAreOneSearchForTenMinutes() {
        var memory = SearchMemory()
        let start = Date(timeIntervalSince1970: 0)
        XCTAssertEqual(memory.words("  Silver RING ", at: start), "silver ring")
        XCTAssertNil(memory.words("silver ring", at: start.addingTimeInterval(60)))
        XCTAssertEqual(memory.words("silver rings", at: start.addingTimeInterval(60)), "silver rings")
        XCTAssertEqual(memory.words("silver ring", at: start.addingTimeInterval(601)), "silver ring")
        XCTAssertNil(memory.words(" a ", at: start))
        XCTAssertEqual(memory.words(String(repeating: "x", count: 200), at: start)?.count, 80)
        memory.removeAll()
        XCTAssertEqual(memory.words("silver ring", at: start.addingTimeInterval(602)), "silver ring")
    }
}

final class ActivityRecorderTests: XCTestCase {
    private func makeRecorder(_ sink: ActivitySink, interval: TimeInterval = 60) -> ActivityRecorder {
        ActivityRecorder(send: { await sink.take($0) }, interval: interval)
    }

    func testEventsWaitAndGoTogether() async {
        let sink = ActivitySink()
        let recorder = makeRecorder(sink)
        recorder.record(.seen("p_1", source: .shop))
        recorder.record(.seen("p_2", source: .shop))
        recorder.recordSearch("Silver ring", results: 12)
        recorder.recordSearch("silver ring", results: 12)
        await recorder.flushed()
        let batches = await sink.batches
        XCTAssertEqual(batches.count, 1)
        XCTAssertEqual(batches.first?.map(\.kind), [.seen, .seen, .search])
        XCTAssertEqual(batches.first?.last?.query, "silver ring")
    }

    func testTheyGoByThemselvesAfterTheInterval() async throws {
        let sink = ActivitySink()
        let recorder = makeRecorder(sink, interval: 0.05)
        recorder.record(.seen("p_1", source: .shop))
        var sent = 0
        // Up to half a minute: the first tests on a simulator that just started can wait seconds for their turn.
        for _ in 0..<1_500 where sent == 0 {
            try await Task.sleep(nanoseconds: 20_000_000)
            sent = await sink.batches.count
        }
        XCTAssertEqual(sent, 1)
    }

    func testNothingWaitingSendsNothing() async {
        let sink = ActivitySink()
        await makeRecorder(sink).flushed()
        let batches = await sink.batches
        XCTAssertTrue(batches.isEmpty)
    }

    func testDropEmptiesIt() async {
        let sink = ActivitySink()
        let recorder = makeRecorder(sink)
        recorder.record(.seen("p_1", source: .shop))
        recorder.recordSearch("silver ring", results: 12)
        recorder.drop()
        await recorder.flushed()
        let dropped = await sink.batches
        XCTAssertTrue(dropped.isEmpty)
        // It goes on collecting, and the same words count again for whoever is next.
        recorder.recordSearch("silver ring", results: 12)
        await recorder.flushed()
        let batches = await sink.batches
        XCTAssertEqual(batches.count, 1)
    }

    func testShutItCollectsNothing() async {
        let sink = ActivitySink()
        let recorder = makeRecorder(sink)
        recorder.record(.seen("p_1", source: .shop))
        recorder.setGate(.shut)
        recorder.record(.seen("p_2", source: .shop))
        recorder.recordSearch("silver ring", results: 12)
        await recorder.flushed()
        let whileShut = await sink.batches
        XCTAssertTrue(whileShut.isEmpty)
        // Open again, only what comes after it goes; the search made meanwhile wasn't kept either.
        recorder.setGate(.open)
        recorder.record(.seen("p_3", source: .shop))
        recorder.recordSearch("silver ring", results: 12)
        await recorder.flushed()
        let batches = await sink.batches
        XCTAssertEqual(batches.map { $0.map(\.kind) }, [[.seen, .search]])
        XCTAssertEqual(batches.first?.first?.productId, "p_3")
    }

    func testHeldItKeepsWhatHappensUntilItOpens() async throws {
        let sink = ActivitySink()
        let recorder = ActivityRecorder(send: { await sink.take($0) }, interval: 0.05, gate: .held)
        recorder.record(.seen("p_1", source: .shop))
        await recorder.flushed()
        try await Task.sleep(nanoseconds: 150_000_000)
        let whileHeld = await sink.batches
        XCTAssertTrue(whileHeld.isEmpty)
        recorder.setGate(.open)
        var sent = 0
        for _ in 0..<1_500 where sent == 0 {
            try await Task.sleep(nanoseconds: 20_000_000)
            sent = await sink.batches.count
        }
        let ids = await sink.productIds
        XCTAssertEqual(ids, ["p_1"])
    }

    func testAnOlderServerEndsIt() async {
        let sink = ActivitySink(answer: .notThere)
        let recorder = makeRecorder(sink)
        for index in 0..<120 { recorder.record(.seen("p_\(index)", source: .shop)) }
        await recorder.flushed()
        recorder.record(.seen("p_200", source: .shop))
        await recorder.flushed()
        // The first request was refused: the two after it, and what came later, were never sent.
        let batches = await sink.batches
        XCTAssertEqual(batches.count, 1)
    }
}

final class ViewClockTests: XCTestCase {
    func testOnlyTheTimeInFrontCounts() {
        var clock = ViewClock()
        clock.start(at: 10)
        clock.pause(at: 14.4)
        XCTAssertEqual(clock.secondsToSend(), 4)
        // The app was away from 14.4 to 100.
        clock.start(at: 100)
        XCTAssertTrue(clock.isRunning)
        clock.pause(at: 103)
        XCTAssertEqual(clock.secondsToSend(), 7)
        XCTAssertNil(clock.secondsToSend(), "nothing new to say")
    }

    func testUnderASecondIsNotALook() {
        var clock = ViewClock()
        clock.start(at: 0)
        clock.pause(at: 0.9)
        XCTAssertNil(clock.secondsToSend())
        clock.start(at: 5)
        clock.pause(at: 5.3)
        XCTAssertEqual(clock.secondsToSend(), 1)
    }

    func testStartingTwiceIsStartingOnce() {
        var clock = ViewClock()
        clock.start(at: 0)
        clock.start(at: 5)
        clock.pause(at: 8)
        clock.pause(at: 20)
        XCTAssertEqual(clock.secondsToSend(), 8)
    }

    func testTenMinutesAtMost() {
        var clock = ViewClock()
        clock.start(at: 0)
        clock.pause(at: 3_600)
        XCTAssertEqual(clock.secondsToSend(), 600)
        clock.start(at: 4_000)
        clock.pause(at: 5_000)
        XCTAssertNil(clock.secondsToSend())
    }
}

@MainActor
final class ProductViewTimerTests: XCTestCase {
    private final class Uptime {
        var now: TimeInterval = 0
        init() {}
    }

    private let sink = ActivitySink()

    /// Looks at p_1 for `seconds` and leaves.
    private func look(_ timer: ProductViewTimer, _ uptime: Uptime, seconds: TimeInterval) {
        timer.front(true, productId: "p_1", source: .shop)
        uptime.now += seconds
        timer.front(false, productId: "p_1", source: .shop)
    }

    func testComingBackMakesItOneLongerLook() async {
        let uptime = Uptime()
        let recorder = ActivityRecorder(send: { [sink] in await sink.take($0) }, interval: 60)
        let timer = ProductViewTimer(recorder: recorder, picks: PersonalPicks(recorder: recorder), uptime: { uptime.now })
        look(timer, uptime, seconds: 5)
        await recorder.flushed()
        uptime.now += 100
        look(timer, uptime, seconds: 3)
        await recorder.flushed()
        let seconds = await sink.seconds
        XCTAssertEqual(seconds, [5, 8])
    }

    func testWhatWasLookedAtBeforeAResetIsNotSentAfterIt() async {
        let uptime = Uptime()
        let recorder = ActivityRecorder(send: { [sink] in await sink.take($0) }, interval: 60)
        let picks = PersonalPicks(recorder: recorder)
        let timer = ProductViewTimer(recorder: recorder, picks: picks, uptime: { uptime.now })
        picks.settingChanged(isOn: false)
        look(timer, uptime, seconds: 60)
        // "Turn it on in Settings", and back to the same screen.
        picks.settingChanged(isOn: true)
        look(timer, uptime, seconds: 2)
        await recorder.flushed()
        let seconds = await sink.seconds
        XCTAssertEqual(seconds, [2])
    }

    func testAResetWhileTheScreenIsInFront() async {
        let uptime = Uptime()
        let recorder = ActivityRecorder(send: { [sink] in await sink.take($0) }, interval: 60)
        let picks = PersonalPicks(recorder: recorder)
        let timer = ProductViewTimer(recorder: recorder, picks: picks, uptime: { uptime.now })
        picks.sessionAnswered(shopperId: "u_1")
        timer.front(true, productId: "p_1", source: .shop)
        uptime.now += 30
        // The session ended elsewhere: the thirty seconds were u_1's.
        picks.sessionAnswered(shopperId: nil)
        timer.startOverIfReset()
        uptime.now += 4
        timer.front(false, productId: "p_1", source: .shop)
        await recorder.flushed()
        let seconds = await sink.seconds
        XCTAssertEqual(seconds, [4])
    }
}

/// What the root puts over a screen stops it from counting (`FrontScreen`).
@MainActor
final class RootCoverTests: XCTestCase {
    func testTheRootsSheetAndTheNotificationsPrompt() {
        let center = YardPushCenter.shared
        let before = center.primingReason
        defer { center.primingReason = before }
        center.primingReason = nil
        let router = Router()
        XCTAssertFalse(RootCover.isUp(router: router, session: nil, studio: nil))
        router.sheet = .signIn
        XCTAssertTrue(RootCover.isUp(router: router, session: nil, studio: nil))
        router.sheet = nil
        center.primingReason = .follow
        XCTAssertTrue(RootCover.isUp(router: router, session: nil, studio: nil))
    }

    func testWhatBringsYouToYard() throws {
        let center = YardPushCenter.shared
        let before = center.primingReason
        defer { center.primingReason = before }
        center.primingReason = nil
        let name = "root.cover.tests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let studio = StudioStore(gate: StudioSessionGate(switcher: { _ in StudioSwitchResult(profile: nil) }), preferences: StudioPreferences(defaults: defaults))
        let session = SessionStore.preview()
        studio.sync(shopper: session.shopper)
        XCTAssertTrue(RootCover.isUp(router: Router(), session: session, studio: studio))
        studio.recordRole(.shop)
        XCTAssertFalse(RootCover.isUp(router: Router(), session: session, studio: studio))
    }
}

final class SeenVisitTests: XCTestCase {
    func testACardCountsOnceAfterASecond() {
        var visit = SeenVisit()
        visit.front(true, at: 0)
        visit.show("a", at: 0)
        XCTAssertEqual(visit.nextDue(), 1)
        XCTAssertEqual(visit.seen(at: 0.5), [])
        XCTAssertEqual(visit.seen(at: 1), ["a"])
        XCTAssertNil(visit.nextDue())
        // Scrolled away and back: the same visit.
        visit.hide("a")
        visit.show("a", at: 5)
        XCTAssertNil(visit.nextDue())
        XCTAssertEqual(visit.seen(at: 9), [])
    }

    func testACardThatLeavesInTimeIsNotSeen() {
        var visit = SeenVisit()
        visit.front(true, at: 0)
        visit.show("a", at: 0)
        visit.hide("a")
        XCTAssertNil(visit.nextDue())
        XCTAssertEqual(visit.seen(at: 3), [])
    }

    func testACoveredScreenStopsTheSecond() {
        var visit = SeenVisit()
        visit.front(true, at: 0)
        visit.show("a", at: 0)
        visit.front(false, at: 0.5)
        XCTAssertNil(visit.nextDue())
        XCTAssertEqual(visit.seen(at: 30), [])
        visit.front(true, at: 30)
        XCTAssertEqual(visit.seen(at: 30.5), [])
        XCTAssertEqual(visit.seen(at: 31), ["a"])
    }

    func testCardsShownBeforeTheScreenIsInFrontStartThen() {
        var visit = SeenVisit()
        visit.show("a", at: 0)
        XCTAssertEqual(visit.seen(at: 5), [])
        visit.front(true, at: 5)
        XCTAssertEqual(visit.seen(at: 6), ["a"])
    }

    func testTheNextVisitCountsAgain() {
        var visit = SeenVisit()
        visit.front(true, at: 0)
        visit.show("a", at: 0)
        XCTAssertEqual(visit.seen(at: 1), ["a"])
        visit.front(false, at: 2)
        visit.begin()
        visit.front(true, at: 10)
        XCTAssertEqual(visit.seen(at: 11), ["a"])
    }

    func testHalfOfACard() {
        let screen = CGRect(x: 0, y: 0, width: 393, height: 852)
        XCTAssertTrue(SeenVisit.isHalfOnScreen(CGRect(x: 0, y: -50, width: 100, height: 100), screen: screen))
        XCTAssertFalse(SeenVisit.isHalfOnScreen(CGRect(x: 0, y: -51, width: 100, height: 100), screen: screen))
        XCTAssertTrue(SeenVisit.isHalfOnScreen(CGRect(x: 343, y: 10, width: 100, height: 100), screen: screen))
        XCTAssertFalse(SeenVisit.isHalfOnScreen(CGRect(x: 0, y: 900, width: 100, height: 100), screen: screen))
        XCTAssertFalse(SeenVisit.isHalfOnScreen(CGRect(x: 0, y: 0, width: 100, height: 0), screen: screen))
    }
}

@MainActor
final class PersonalPicksTests: XCTestCase {
    private let notFound = APIError(status: 404, code: "not_found", message: "Not found.")

    func testAPieceMarkedNotForMeLeavesTheListsOnScreen() {
        let picks = PersonalPicks(recorder: .silent())
        let products = Array(PreviewFixtures.products.prefix(3))
        let loaded = Date(timeIntervalSince1970: 1_000)
        picks.hide("prd_1", at: loaded.addingTimeInterval(5))
        XCTAssertEqual(picks.visible(products, loadedAt: loaded).map(\.id), ["prd_0", "prd_2"])
        // A list loaded after it shows what the server sent.
        XCTAssertEqual(picks.visible(products, loadedAt: loaded.addingTimeInterval(9)).count, 3)
        // Home hides it for good.
        XCTAssertEqual(picks.visible(products).count, 2)
        picks.unhide("prd_1")
        XCTAssertEqual(picks.visible(products, loadedAt: loaded).count, 3)
    }

    func testTheSwitchStartsForYouOver() {
        let picks = PersonalPicks(recorder: .silent())
        picks.hide("prd_1")
        picks.settingChanged(isOn: true)
        XCTAssertEqual(picks.feedResets, 1)
        XCTAssertTrue(picks.isHidden("prd_1"))
        picks.settingChanged(isOn: false)
        XCTAssertEqual(picks.feedResets, 2)
        XCTAssertFalse(picks.isHidden("prd_1"))
    }

    // MARK: Who is signed in, and their switch

    /// Stands in for GET /api/activity/settings: answers in order, then the last one again.
    private actor Switch {
        private(set) var reads: Int = 0
        private var answers: [Result<Bool, APIError>]

        init(_ answers: [Result<Bool, APIError>]) {
            self.answers = answers
        }

        func read() throws -> Bool {
            reads += 1
            let answer = answers[0]
            if answers.count > 1 { answers.removeFirst() }
            return try answer.get()
        }
    }

    /// A recorder that waits for the first session answer, as the app's does.
    private func waitingRecorder(_ sink: ActivitySink) -> ActivityRecorder {
        ActivityRecorder(send: { await sink.take($0) }, interval: 60, gate: .held)
    }

    /// The session answered, and the switch was read when it had to be.
    private func answer(_ picks: PersonalPicks, _ shopperId: String?) async {
        picks.sessionAnswered(shopperId: shopperId)
        await picks.settingRead?.value
    }

    func testNothingIsSentWhileItIsOff() async {
        let sink = ActivitySink()
        let recorder = waitingRecorder(sink)
        let picks = PersonalPicks(recorder: recorder)
        await answer(picks, "u_1")
        recorder.record(.seen("p_1", source: .shop))
        picks.settingChanged(isOn: false)
        // Still signed in, still looking around.
        recorder.record(.seen("p_2", source: .shop))
        recorder.record(.shareProduct("p_2", source: .product))
        recorder.recordSearch("silver ring", results: 12)
        await recorder.flushed()
        // The app comes back: the same person, the same switch.
        await answer(picks, "u_1")
        recorder.record(.seen("p_3", source: .shop))
        await recorder.flushed()
        let whileOff = await sink.batches
        XCTAssertTrue(whileOff.isEmpty)
        picks.settingChanged(isOn: true)
        recorder.record(.seen("p_4", source: .shop))
        await recorder.flushed()
        let ids = await sink.productIds
        XCTAssertEqual(ids, ["p_4"])
    }

    func testTheSwitchIsReadOnceBeforeAnythingIsSent() async {
        let sink = ActivitySink()
        let recorder = waitingRecorder(sink)
        let setting = Switch([.success(true)])
        let picks = PersonalPicks(recorder: recorder, readSetting: { try await setting.read() })
        recorder.record(.seen("p_1", source: .shop))
        await recorder.flushed()
        let beforeItIsKnown = await sink.batches
        XCTAssertTrue(beforeItIsKnown.isEmpty)
        await answer(picks, "u_1")
        await answer(picks, "u_1")
        await recorder.flushed()
        let ids = await sink.productIds
        XCTAssertEqual(ids, ["p_1"])
        let reads = await setting.reads
        XCTAssertEqual(reads, 1)
    }

    func testOffSinceBeforeTheAppStarted() async {
        let sink = ActivitySink()
        let recorder = waitingRecorder(sink)
        let picks = PersonalPicks(recorder: recorder, readSetting: { false })
        recorder.record(.seen("p_1", source: .shop))
        await answer(picks, "u_1")
        recorder.record(.seen("p_2", source: .shop))
        await recorder.flushed()
        let batches = await sink.batches
        XCTAssertTrue(batches.isEmpty)
    }

    func testAnUnreadSwitchHoldsEverythingAndIsAskedAgain() async {
        let sink = ActivitySink()
        let recorder = waitingRecorder(sink)
        let setting = Switch([.failure(APIError(status: 0, code: "network", message: "You're offline.")), .success(true)])
        let picks = PersonalPicks(recorder: recorder, readSetting: { try await setting.read() })
        await answer(picks, "u_1")
        recorder.record(.seen("p_1", source: .shop))
        await recorder.flushed()
        let unread = await sink.batches
        XCTAssertTrue(unread.isEmpty)
        await answer(picks, "u_1")
        await recorder.flushed()
        let ids = await sink.productIds
        XCTAssertEqual(ids, ["p_1"])
    }

    func testALateAnswerAboutSomeoneElsesSwitchIsIgnored() async {
        let sink = ActivitySink()
        let recorder = waitingRecorder(sink)
        // u_1's switch is off, but the answer comes only after u_2, whose switch is on, signed in.
        let late = Late([false, true])
        let picks = PersonalPicks(recorder: recorder, readSetting: { await late.answer() })
        picks.sessionAnswered(shopperId: "u_1")
        let first = picks.settingRead
        while await late.asked < 1 { await Task.yield() }
        picks.sessionAnswered(shopperId: "u_2")
        let second = picks.settingRead
        while await late.asked < 2 { await Task.yield() }
        recorder.record(.seen("p_1", source: .shop))
        await late.open()
        await first?.value
        await second?.value
        await recorder.flushed()
        let ids = await sink.productIds
        XCTAssertEqual(ids, ["p_1"])
    }

    func testSigningOutTakesWhatWaitsWithIt() async {
        let sink = ActivitySink()
        let recorder = waitingRecorder(sink)
        let picks = PersonalPicks(recorder: recorder, readSetting: { false })
        await answer(picks, "u_1")
        picks.settingChanged(isOn: true)
        picks.hide("prd_1")
        recorder.record(.seen("p_1", source: .shop))
        picks.signingOut()
        recorder.record(.seen("p_2", source: .shop))
        picks.signedOut()
        XCTAssertFalse(picks.isHidden("prd_1"))
        // Signed out there is no switch; it goes once the session says so too.
        recorder.record(.seen("p_3", source: .shop))
        await recorder.flushed()
        let before = await sink.batches
        XCTAssertTrue(before.isEmpty)
        await answer(picks, nil)
        await recorder.flushed()
        let ids = await sink.productIds
        XCTAssertEqual(ids, ["p_3"])
    }

    func testWhatWasDoneSignedOutWaitsForTheNewAccountsSwitch() async {
        let sink = ActivitySink()
        let recorder = waitingRecorder(sink)
        let picks = PersonalPicks(recorder: recorder, readSetting: { false })
        await answer(picks, nil)
        recorder.record(.seen("p_1", source: .shop))
        picks.signedIn()
        await recorder.flushed()
        await answer(picks, "u_1")
        await recorder.flushed()
        let batches = await sink.batches
        XCTAssertTrue(batches.isEmpty)
    }

    func testSomeoneElseStartsForYouOver() async {
        let picks = PersonalPicks(recorder: .silent())
        // The first answer only says who it already was: the feed on screen is theirs.
        await answer(picks, "u_1")
        await answer(picks, "u_1")
        XCTAssertEqual(picks.feedResets, 0)
        await answer(picks, nil)
        XCTAssertEqual(picks.feedResets, 1)
        await answer(picks, nil)
        XCTAssertEqual(picks.feedResets, 1)
        picks.hide("prd_1")
        picks.signedIn()
        await answer(picks, "u_2")
        XCTAssertEqual(picks.feedResets, 2)
        // What was marked signed out joins the account.
        XCTAssertTrue(picks.isHidden("prd_1"))
        await answer(picks, "u_3")
        XCTAssertEqual(picks.feedResets, 3)
        XCTAssertFalse(picks.isHidden("prd_1"))
    }

    func testSigningInBeforeTheSessionEverAnswered() async {
        let picks = PersonalPicks(recorder: .silent())
        picks.signedIn()
        await answer(picks, "u_1")
        XCTAssertEqual(picks.feedResets, 1)
    }

    func testClearingAlsoForgetsThisPhonesSearches() {
        let before = SearchRecents.load()
        defer {
            SearchRecents.clear()
            for term in before.reversed() { SearchRecents.record(term) }
        }
        SearchRecents.record("silver ring")
        let picks = PersonalPicks(recorder: .silent())
        picks.activityCleared()
        XCTAssertTrue(SearchRecents.load().isEmpty)
        XCTAssertEqual(picks.feedResets, 1)
    }

    func testOnlyA404HidesTheFeature() {
        let picks = PersonalPicks(recorder: .silent())
        picks.note(APIError(status: 500, code: "internal", message: "Something went wrong."))
        XCTAssertTrue(picks.isSupported)
        picks.note(notFound)
        XCTAssertFalse(picks.isSupported)
    }

    // MARK: "More like this" and "Not for me"

    /// Records what was sent and answers as told.
    private actor Opinions {
        private(set) var kinds: [ActivityKind] = []
        private let failure: APIError?

        init(failure: APIError? = nil) {
            self.failure = failure
        }

        func take(_ event: ActivityEvent) throws {
            if let failure { throw failure }
            kinds.append(event.kind)
        }
    }

    func testNotForMeAndUndo() async {
        let sent = Opinions()
        let picks = PersonalPicks(recorder: .silent())
        let model = PieceOpinionModel(picks: picks, send: { try await sent.take($0) }, isPicksOn: { true })
        await model.say(.notForMe, productId: "p_1", isSignedIn: true)
        XCTAssertEqual(model.said, .less)
        XCTAssertTrue(picks.isHidden("p_1"))
        await model.say(.undoNotForMe, productId: "p_1", isSignedIn: true)
        XCTAssertNil(model.said)
        XCTAssertFalse(picks.isHidden("p_1"))
        await model.say(.moreLikeThis, productId: "p_1", isSignedIn: true)
        XCTAssertEqual(model.said, .more)
        let kinds = await sent.kinds
        XCTAssertEqual(kinds, [.notForMe, .undoNotForMe, .moreLikeThis])
    }

    func testWithPersonalPicksOffNothingIsSent() async {
        let sent = Opinions()
        let picks = PersonalPicks(recorder: .silent())
        let model = PieceOpinionModel(picks: picks, send: { try await sent.take($0) }, isPicksOn: { false })
        await model.say(.notForMe, productId: "p_1", isSignedIn: true)
        XCTAssertEqual(model.said, .off)
        XCTAssertFalse(picks.isHidden("p_1"))
        let kinds = await sent.kinds
        XCTAssertTrue(kinds.isEmpty)
        // Signed out there is no switch: it is sent.
        model.reset()
        await model.say(.notForMe, productId: "p_1", isSignedIn: false)
        XCTAssertEqual(model.said, .less)
    }

    func testAFailedOpinionChangesNothing() async {
        let sent = Opinions(failure: APIError(status: 0, code: "network", message: "You're offline."))
        let picks = PersonalPicks(recorder: .silent())
        let model = PieceOpinionModel(picks: picks, send: { try await sent.take($0) }, isPicksOn: { true })
        await model.say(.notForMe, productId: "p_1", isSignedIn: false)
        XCTAssertNil(model.said)
        XCTAssertNotNil(model.error)
        XCTAssertFalse(model.isPending)
        XCTAssertFalse(picks.isHidden("p_1"))
    }

    // MARK: Settings

    func testTheSwitchKeepsWhatTheServerAnswers() async throws {
        let picks = PersonalPicks(recorder: .silent())
        let model = PersonalPicksModel(picks: picks, recorder: .silent(), calls: PersonalPicksModel.Calls(load: { false }, save: { $0 }, clear: {}))
        await model.load()
        XCTAssertEqual(model.phase, .loaded)
        XCTAssertFalse(model.isOn)
        try await model.set(true)
        XCTAssertTrue(model.isOn)
        XCTAssertEqual(picks.feedResets, 1)
        try await model.clear()
        XCTAssertEqual(picks.feedResets, 2)
    }

    func testAFailedSwitchGoesBack() async {
        let picks = PersonalPicks(recorder: .silent())
        let offline = APIError(status: 0, code: "network", message: "You're offline.")
        let model = PersonalPicksModel(picks: picks, recorder: .silent(), calls: PersonalPicksModel.Calls(load: { true }, save: { _ in throw offline }, clear: { throw offline }))
        await model.load()
        do {
            try await model.set(false)
            XCTFail("the failure is for the person to read")
        } catch {}
        XCTAssertTrue(model.isOn)
        XCTAssertFalse(model.isBusy)
        do {
            try await model.clear()
            XCTFail("the failure is for the person to read")
        } catch {}
        XCTAssertEqual(picks.feedResets, 0)
    }

    func testAnAnswerFromBeforeTheSwitchMovedIsIgnored() async throws {
        let picks = PersonalPicks(recorder: .silent())
        let late = Late([true])
        let model = PersonalPicksModel(picks: picks, recorder: .silent(), calls: PersonalPicksModel.Calls(load: { await late.answer() }, save: { $0 }, clear: {}))
        await late.open()
        await model.load()
        XCTAssertTrue(model.isOn)
        // Settings shows again: it asks, and the switch is moved before the answer is there.
        await late.close()
        let again = Task { @MainActor in await model.load() }
        while await late.asked < 2 { await Task.yield() }
        try await model.set(false)
        await late.open()
        await again.value
        XCTAssertFalse(model.isOn)
    }

    /// A switch whose answer comes only while open.
    private actor Late {
        /// In the order asked; the last one again after that.
        private let answers: [Bool]
        private(set) var asked: Int = 0
        private var isOpen: Bool = false
        private var waiting: [CheckedContinuation<Void, Never>] = []

        init(_ answers: [Bool]) {
            self.answers = answers
        }

        func open() {
            isOpen = true
            for one in waiting { one.resume() }
            waiting = []
        }

        func close() {
            isOpen = false
        }

        func answer() async -> Bool {
            let isOn: Bool = answers[min(asked, answers.count - 1)]
            asked += 1
            if !isOpen {
                await withCheckedContinuation { (one: CheckedContinuation<Void, Never>) in waiting.append(one) }
            }
            return isOn
        }
    }

    func testAnOlderServerHasNoSwitch() async {
        let picks = PersonalPicks(recorder: .silent())
        let missing = notFound
        let model = PersonalPicksModel(picks: picks, recorder: .silent(), calls: PersonalPicksModel.Calls(load: { throw missing }))
        await model.load()
        XCTAssertEqual(model.phase, .failed)
        XCTAssertFalse(picks.isSupported)
    }
}

final class ActivityFeedTests: XCTestCase {
    func testPagingFollowsTheServersOffset() {
        XCTAssertEqual(HomeFeedOrder.nextOffset(24, after: 0), 24)
        XCTAssertEqual(HomeFeedOrder.nextOffset(48, after: 24), 48)
        XCTAssertNil(HomeFeedOrder.nextOffset(nil, after: 24))
        // The same page again would never end.
        XCTAssertNil(HomeFeedOrder.nextOffset(24, after: 24))
    }

    func testTheSessionSaysWhetherAnAdminIsSignedIn() throws {
        func isAdmin(_ json: String) throws -> Bool {
            try JSONDecoder().decode(Session.self, from: Data(json.utf8)).isAdmin
        }
        XCTAssertTrue(try isAdmin(#"{"shopper":null,"brand":null,"admin":{"userId":"u_1"},"sampleData":false}"#))
        XCTAssertFalse(try isAdmin(#"{"shopper":null,"brand":null,"admin":null,"sampleData":false}"#))
        XCTAssertFalse(try isAdmin(#"{"shopper":null}"#))
    }
}
