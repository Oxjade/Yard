import XCTest
@testable import Yard

// For you, made yours (Features/Home/HomeInterests.swift, HomeFreshness.swift and
// Features/Auth/InterestsView.swift): the picks read from the `AuthOnboarding` keys, the
// `interests=`/`looks=` query, the 400 retry without them before `sort=new`, when For you starts
// over, the "Make For You yours" card's 14-day "Not now", and Your interests' words. Mirrors the
// Android HomeInterestsTest and InterestsEditingTest (same cases).

@MainActor
final class HomeInterestsTests: XCTestCase {
    private let day: TimeInterval = 86_400
    private let now: TimeInterval = 1_800_000_000

    private func line(_ query: [URLQueryItem]) -> [String] {
        query.map { "\($0.name)=\($0.value ?? "")" }
    }

    // MARK: Picks

    func testPicksDropBlanksAndRepeatsAndKeepTheirOrder() {
        let picks: HomePicks = HomePicks(interests: ["tops", " ", "outerwear", "tops", " bags "], looks: ["vintage", "", "vintage", "luxury"])
        XCTAssertEqual(picks.interests, ["tops", "outerwear", "bags"])
        XCTAssertEqual(picks.looks, ["vintage", "luxury"])
        XCTAssertFalse(picks.isEmpty)
        XCTAssertTrue(HomePicks.empty.isEmpty)
        XCTAssertTrue(HomePicks(interests: [" "], looks: [""]).isEmpty)
        XCTAssertFalse(HomePicks(interests: [], looks: ["minimalist"]).isEmpty)
    }

    func testPicksReadTheStoredCommaStrings() {
        let picks: HomePicks = HomePicks(storedInterests: "tops,,outerwear,tops", storedLooks: "")
        XCTAssertEqual(picks, HomePicks(interests: ["tops", "outerwear"], looks: []))
        XCTAssertEqual(HomePicks(storedInterests: "", storedLooks: ""), HomePicks.empty)
    }

    func testStoredPicksComeFromTheWelcomeKeys() {
        let name: String = "home.interests.tests.\(UUID().uuidString)"
        let defaults: UserDefaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        XCTAssertEqual(HomePicks.stored(defaults), HomePicks.empty)

        defaults.set("tops,bags", forKey: AuthOnboarding.interestsKey)
        defaults.set("vintage", forKey: AuthOnboarding.aestheticsKey)
        XCTAssertEqual(HomePicks.stored(defaults), HomePicks(interests: ["tops", "bags"], looks: ["vintage"]))
        defaults.removePersistentDomain(forName: name)
    }

    // MARK: Query

    func testForYouQueryCarriesThePicksAfterThePage() {
        let picks: HomePicks = HomePicks(interests: ["tops", "outerwear"], looks: ["vintage", "avant-garde"])
        let query: [URLQueryItem] = HomeFeedOrder.forYouQuery(seed: 42, offset: 24, limit: 24, fresh: true, picks: picks)
        XCTAssertEqual(line(query), ["sort=fresh", "seed=42", "limit=24", "offset=24", "interests=tops,outerwear", "looks=vintage,avant-garde"])
    }

    func testForYouQueryLeavesOutEmptyPicks() {
        let onlyLooks: [URLQueryItem] = HomeFeedOrder.forYouQuery(seed: 7, offset: 0, limit: 24, fresh: true, picks: HomePicks(interests: [], looks: ["luxury"]))
        XCTAssertEqual(line(onlyLooks), ["sort=fresh", "seed=7", "limit=24", "offset=0", "looks=luxury"])
        let onlyInterests: [URLQueryItem] = HomeFeedOrder.forYouQuery(seed: 7, offset: 0, limit: 24, fresh: true, picks: HomePicks(interests: ["tops"], looks: []))
        XCTAssertEqual(line(onlyInterests), ["sort=fresh", "seed=7", "limit=24", "offset=0", "interests=tops"])
        let none: [URLQueryItem] = HomeFeedOrder.forYouQuery(seed: 7, offset: 0, limit: 24, fresh: true, picks: HomePicks.empty)
        XCTAssertEqual(line(none), ["sort=fresh", "seed=7", "limit=24", "offset=0"])
        XCTAssertEqual(none, HomeFeedOrder.forYouQuery(seed: 7, offset: 0, limit: 24, fresh: true))
    }

    func testForYouQueryWithSortNewNeverCarriesPicks() {
        let picks: HomePicks = HomePicks(interests: ["tops"], looks: ["vintage"])
        let query: [URLQueryItem] = HomeFeedOrder.forYouQuery(seed: 42, offset: 0, limit: 24, fresh: false, picks: picks)
        XCTAssertEqual(line(query), ["sort=new", "limit=24", "offset=0"])
    }

    // MARK: 400 retry

    func testA400WithPicksRetriesWithoutThemBeforeSortNew() {
        let picks: HomePicks = HomePicks(interests: ["tops"], looks: ["vintage"])
        let first: HomeForYouRequest = HomeForYouRequest(fresh: true, picks: picks)

        let second: HomeForYouRequest? = HomeFeedOrder.retryAfterBadRequest(first)
        XCTAssertEqual(second, HomeForYouRequest(fresh: true, picks: HomePicks.empty))

        let third: HomeForYouRequest? = second.flatMap { HomeFeedOrder.retryAfterBadRequest($0) }
        XCTAssertEqual(third, HomeForYouRequest(fresh: false, picks: HomePicks.empty))

        XCTAssertNil(third.flatMap { HomeFeedOrder.retryAfterBadRequest($0) })
    }

    func testA400WithoutPicksFallsStraightBackToSortNew() {
        let request: HomeForYouRequest = HomeForYouRequest(fresh: true, picks: HomePicks.empty)
        XCTAssertEqual(HomeFeedOrder.retryAfterBadRequest(request), HomeForYouRequest(fresh: false, picks: HomePicks.empty))
        XCTAssertNil(HomeFeedOrder.retryAfterBadRequest(HomeForYouRequest(fresh: false, picks: HomePicks.empty)))
    }

    // MARK: Starting over

    func testForYouStartsOverOnlyWhenThePicksDiffer() {
        let picks: HomePicks = HomePicks(interests: ["tops"], looks: [])
        XCTAssertFalse(HomeFeedOrder.picksChanged(loadedWith: nil, now: picks))
        XCTAssertFalse(HomeFeedOrder.picksChanged(loadedWith: picks, now: HomePicks(interests: ["tops", " "], looks: [""])))
        XCTAssertTrue(HomeFeedOrder.picksChanged(loadedWith: HomePicks.empty, now: picks))
        XCTAssertTrue(HomeFeedOrder.picksChanged(loadedWith: picks, now: HomePicks.empty))
        XCTAssertTrue(HomeFeedOrder.picksChanged(loadedWith: picks, now: HomePicks(interests: ["tops"], looks: ["vintage"])))
    }

    func testModelNotAskedForYetNeverStartsOver() {
        let name: String = "home.interests.tests.\(UUID().uuidString)"
        let model: HomeFeedModel = HomeFeedModel(
            tab: .forYou,
            seen: HomeSeenStore(defaults: UserDefaults(suiteName: name)!),
            makeSeed: { 7 },
            picks: { HomePicks(interests: ["tops"], looks: []) }
        )
        XCTAssertNil(model.requestedPicks)
        XCTAssertFalse(model.picksChanged(now: HomePicks(interests: ["bags"], looks: [])))
        UserDefaults(suiteName: name)?.removePersistentDomain(forName: name)
    }

    // MARK: "Make For You yours" card

    func testCardShowsWithoutPicksUntilNotNow() {
        XCTAssertTrue(HomeInterestsPrompt.shouldShow(picks: HomePicks.empty, dismissedAt: 0, now: now))
        XCTAssertFalse(HomeInterestsPrompt.shouldShow(picks: HomePicks(interests: ["tops"], looks: []), dismissedAt: 0, now: now))
        XCTAssertFalse(HomeInterestsPrompt.shouldShow(picks: HomePicks(interests: [], looks: ["vintage"]), dismissedAt: 0, now: now))
    }

    func testNotNowHidesTheCardForFourteenDays() {
        XCTAssertFalse(HomeInterestsPrompt.shouldShow(picks: HomePicks.empty, dismissedAt: now, now: now))
        XCTAssertFalse(HomeInterestsPrompt.shouldShow(picks: HomePicks.empty, dismissedAt: now - 13 * day, now: now))
        XCTAssertFalse(HomeInterestsPrompt.shouldShow(picks: HomePicks.empty, dismissedAt: now - 14 * day + 1, now: now))
        XCTAssertTrue(HomeInterestsPrompt.shouldShow(picks: HomePicks.empty, dismissedAt: now - 14 * day, now: now))
        XCTAssertTrue(HomeInterestsPrompt.shouldShow(picks: HomePicks.empty, dismissedAt: now - 30 * day, now: now))
        // Picks saved later still hide it, whatever the dismissal.
        XCTAssertFalse(HomeInterestsPrompt.shouldShow(picks: HomePicks(interests: ["tops"], looks: []), dismissedAt: now - 30 * day, now: now))
    }

    func testCardWords() {
        XCTAssertEqual(HomeInterestsPrompt.title, "Make For You yours")
        XCTAssertEqual(HomeInterestsPrompt.message, "Pick what you're into and we'll show more of it.")
        XCTAssertEqual(HomeInterestsPrompt.pickTitle, "Pick")
        XCTAssertEqual(HomeInterestsPrompt.notNowTitle, "Not now")
        XCTAssertEqual(HomeInterestsPrompt.snooze, 14 * day)
    }

    // MARK: Your interests

    func testEditorSavesOnlyWhenThePicksChange() {
        XCTAssertFalse(InterestsEditing.hasChanges(categories: [], looks: [], storedInterests: "", storedLooks: ""))
        XCTAssertFalse(InterestsEditing.hasChanges(categories: ["bags", "tops"], looks: ["vintage"], storedInterests: "tops,bags", storedLooks: "vintage"))
        XCTAssertTrue(InterestsEditing.hasChanges(categories: ["tops"], looks: [], storedInterests: "", storedLooks: ""))
        XCTAssertTrue(InterestsEditing.hasChanges(categories: ["tops"], looks: [], storedInterests: "tops", storedLooks: "vintage"))
        XCTAssertTrue(InterestsEditing.hasChanges(categories: [], looks: [], storedInterests: "tops", storedLooks: ""))
    }

    func testEditorSavedToastAndSettingsRowValue() {
        XCTAssertEqual(InterestsEditing.savedMessage(picks: 3), "Saved. For you now leads with what you picked.")
        XCTAssertEqual(InterestsEditing.savedMessage(picks: 0), "Saved. For you shows a bit of everything for now.")
        XCTAssertEqual(InterestsEditing.rowValue(storedInterests: "", storedLooks: ""), "Not set")
        XCTAssertEqual(InterestsEditing.rowValue(storedInterests: "", storedLooks: "vintage"), "1 pick")
        XCTAssertEqual(InterestsEditing.rowValue(storedInterests: "tops,bags,tops", storedLooks: "vintage"), "3 picks")
        XCTAssertEqual(InterestsEditing.title, "Your interests")
    }
}
