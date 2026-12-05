import XCTest
@testable import Yard

// Home feed freshness (Features/Home/HomeFreshness.swift): the seeded brand-tile shuffle, seen
// pieces first-unseen ordering, the seen record's 500 / 3-day trim, the 15-minute staleness and
// the sort=fresh → sort=new fallback. Mirrors the Android HomeFreshnessTest (same vectors).

@MainActor
final class HomeFreshnessTests: XCTestCase {
    private let letters: [String] = ["a", "b", "c", "d", "e", "f", "g", "h"]

    // MARK: Seeded shuffle

    func testSeededShuffleMatchesTheSharedVectors() {
        // Same SplitMix64 + Fisher–Yates as Android: the same seed gives the same order on both.
        XCTAssertEqual(HomeFeedOrder.seededShuffle(letters, seed: 0).joined(), "cfadegbh")
        XCTAssertEqual(HomeFeedOrder.seededShuffle(letters, seed: 1).joined(), "edchfgab")
        XCTAssertEqual(HomeFeedOrder.seededShuffle(letters, seed: 42).joined(), "dbgceahf")
        XCTAssertEqual(HomeFeedOrder.seededShuffle(letters, seed: 2_147_483_647).joined(), "bfdcageh")
    }

    func testSeededShuffleIsAStablePermutation() {
        for seed in [0, 7, 99, 123_456, HomeFeedOrder.maxSeed] {
            let once: [String] = HomeFeedOrder.seededShuffle(letters, seed: seed)
            XCTAssertEqual(once, HomeFeedOrder.seededShuffle(letters, seed: seed))
            XCTAssertEqual(once.sorted(), letters)
        }
        XCTAssertNotEqual(HomeFeedOrder.seededShuffle(letters, seed: 1), HomeFeedOrder.seededShuffle(letters, seed: 2))
        XCTAssertEqual(HomeFeedOrder.seededShuffle([String](), seed: 5), [])
        XCTAssertEqual(HomeFeedOrder.seededShuffle(["only"], seed: 5), ["only"])
    }

    func testRandomSeedStaysInTheServerRange() {
        for _ in 0..<200 {
            let seed: Int = HomeFeedOrder.randomSeed()
            XCTAssertGreaterThanOrEqual(seed, 0)
            XCTAssertLessThanOrEqual(seed, 2_147_483_647)
        }
    }

    // MARK: Seen first

    func testSeenFirstPutsUnseenFirstAndKeepsEachGroupsOrder() {
        let ids: [String] = ["p1", "p2", "p3", "p4", "p5", "p6"]
        let ordered: [String] = HomeFeedOrder.seenFirst(ids, seen: ["p1", "p4", "p9"], id: { $0 })
        XCTAssertEqual(ordered, ["p2", "p3", "p5", "p6", "p1", "p4"])
        XCTAssertEqual(HomeFeedOrder.seenFirst(ids, seen: [], id: { $0 }), ids)
        XCTAssertEqual(HomeFeedOrder.seenFirst(ids, seen: Set(ids), id: { $0 }), ids)
        XCTAssertEqual(HomeFeedOrder.seenFirst([String](), seen: ["p1"], id: { $0 }), [])
    }

    // MARK: Seen record

    func testTrimForgetsOldEntriesAndKeepsTheNewest500() {
        let now: Date = Date(timeIntervalSince1970: 1_800_000_000)
        let day: Double = 24 * 60 * 60
        var entries: [String: Double] = [
            "fresh": now.timeIntervalSince1970 - 60,
            "two-days": now.timeIntervalSince1970 - 2 * day,
            "almost-three": now.timeIntervalSince1970 - 2.9 * day,
            "too-old": now.timeIntervalSince1970 - 3.1 * day,
        ]
        let trimmed: [String: Double] = HomeSeenLog.trimmed(entries, now: now)
        XCTAssertEqual(Set(trimmed.keys), ["fresh", "two-days", "almost-three"])

        entries = [:]
        for i in 0..<600 {
            // id-0 is the oldest, id-599 the newest; all within the last 3 days.
            entries["id-\(i)"] = now.timeIntervalSince1970 - Double(600 - i)
        }
        let capped: [String: Double] = HomeSeenLog.trimmed(entries, now: now)
        XCTAssertEqual(capped.count, 500)
        XCTAssertNil(capped["id-99"])
        XCTAssertNotNil(capped["id-100"])
        XCTAssertNotNil(capped["id-599"])
    }

    func testSeenStorePersistsMarksAndForgetsOldOnes() {
        let name: String = "home.seen.tests.\(UUID().uuidString)"
        let defaults: UserDefaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        let store: HomeSeenStore = HomeSeenStore(defaults: defaults)
        XCTAssertTrue(store.seenIds().isEmpty)

        store.markSeen("prd_1")
        store.markSeen("prd_2")
        store.markSeen("prd_old", at: Date(timeIntervalSinceNow: -4 * 24 * 60 * 60))
        XCTAssertEqual(store.seenIds(), ["prd_1", "prd_2"])
        store.flush()

        let reopened: HomeSeenStore = HomeSeenStore(defaults: defaults)
        XCTAssertEqual(reopened.seenIds(), ["prd_1", "prd_2"])
        XCTAssertEqual(reopened.seenIds(now: Date(timeIntervalSinceNow: 4 * 24 * 60 * 60)), [])

        reopened.clear()
        XCTAssertTrue(HomeSeenStore(defaults: defaults).seenIds().isEmpty)
        defaults.removePersistentDomain(forName: name)
    }

    // MARK: Staleness

    func testStaleAfterFifteenMinutes() {
        let loaded: Date = Date(timeIntervalSince1970: 1_800_000_000)
        XCTAssertFalse(HomeFeedOrder.isStale(loadedAt: nil, now: loaded))
        XCTAssertFalse(HomeFeedOrder.isStale(loadedAt: loaded, now: loaded))
        XCTAssertFalse(HomeFeedOrder.isStale(loadedAt: loaded, now: loaded.addingTimeInterval(14 * 60 + 59)))
        XCTAssertTrue(HomeFeedOrder.isStale(loadedAt: loaded, now: loaded.addingTimeInterval(15 * 60)))
        XCTAssertTrue(HomeFeedOrder.isStale(loadedAt: loaded, now: loaded.addingTimeInterval(3 * 60 * 60)))
    }

    func testModelIsNotStaleBeforeItLoads() {
        let name: String = "home.seen.tests.\(UUID().uuidString)"
        let model: HomeFeedModel = HomeFeedModel(tab: .forYou, seen: HomeSeenStore(defaults: UserDefaults(suiteName: name)!), makeSeed: { 7 })
        XCTAssertNil(model.lastLoadedAt)
        XCTAssertFalse(model.isStale(now: Date(timeIntervalSinceNow: 24 * 60 * 60)))
        UserDefaults(suiteName: name)?.removePersistentDomain(forName: name)
    }

    // MARK: sort=fresh fallback

    func testFallsBackToNewOnlyOnA400() {
        XCTAssertTrue(HomeFeedOrder.shouldFallBackToNew(APIError(status: 400, code: "validation", message: "Invalid sort.")))
        XCTAssertFalse(HomeFeedOrder.shouldFallBackToNew(APIError(status: 500, code: "server_error", message: "Boom")))
        XCTAssertFalse(HomeFeedOrder.shouldFallBackToNew(APIError(status: 429, code: "rate_limited", message: "Slow down")))
        XCTAssertFalse(HomeFeedOrder.shouldFallBackToNew(APIError(status: 0, code: "network", message: "Offline")))
        XCTAssertFalse(HomeFeedOrder.shouldFallBackToNew(CancellationError()))
    }

    func testForYouQueryCarriesTheSeedOnlyWithFresh() {
        let fresh: [URLQueryItem] = HomeFeedOrder.forYouQuery(seed: 42, offset: 24, limit: 24, fresh: true)
        XCTAssertEqual(fresh.map { "\($0.name)=\($0.value ?? "")" }, ["sort=fresh", "seed=42", "limit=24", "offset=24"])
        let fallback: [URLQueryItem] = HomeFeedOrder.forYouQuery(seed: 42, offset: 0, limit: 24, fresh: false)
        XCTAssertEqual(fallback.map { "\($0.name)=\($0.value ?? "")" }, ["sort=new", "limit=24", "offset=0"])
    }
}
