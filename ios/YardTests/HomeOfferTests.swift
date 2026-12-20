import XCTest
@testable import Yard

// The offer strip at the top of Home (Features/Home/HomeOffer.swift): reading GET
// /api/announcement (null, the seed offer, unknown fields, half or unsafe links, bad JSON), who
// sees it (dismissed id, end date, non-sellers), where its link goes, and the store dropping the
// strip on any failure. Same contract as the website and the Android app.

final class HomeOfferDecodingTests: XCTestCase {
    private func decode(_ json: String) throws -> HomeAnnouncementResponse {
        try JSONDecoder().decode(HomeAnnouncementResponse.self, from: Data(json.utf8))
    }

    func testNullAnnouncementIsNoStrip() throws {
        XCTAssertNil(try decode(#"{"announcement":null}"#).announcement)
        XCTAssertNil(try decode(#"{}"#).announcement)
    }

    func testTheSeedOfferReadsInFull() throws {
        let json: String = #"{"announcement":{"id":"ann_1","message":"Your first 3 months on us.","linkLabel":"Start selling now","linkPath":"/sell","audience":"non_sellers","endsAt":null}}"#
        let offer: HomeAnnouncement? = try decode(json).announcement
        XCTAssertEqual(offer, HomeAnnouncement(
            id: "ann_1",
            message: "Your first 3 months on us.",
            link: HomeAnnouncement.Link(label: "Start selling now", path: "/sell"),
            audience: .nonSellers,
            endsAt: nil
        ))
    }

    func testUnknownFieldsAreIgnored() throws {
        let json: String = #"{"announcement":{"id":"ann_2","message":"Hi","linkLabel":null,"linkPath":null,"audience":"everyone","endsAt":"2027-01-01T00:00:00.000Z","theme":"acid","priority":3,"extra":{"a":[1,2]}},"version":2}"#
        let offer: HomeAnnouncement? = try decode(json).announcement
        XCTAssertEqual(offer?.id, "ann_2")
        XCTAssertEqual(offer?.message, "Hi")
        XCTAssertNil(offer?.link)
        XCTAssertEqual(offer?.audience, .everyone)
        XCTAssertEqual(offer?.endsAt, "2027-01-01T00:00:00.000Z")
        XCTAssertNotNil(offer?.endsAtDate)
    }

    func testMissingIdOrEmptyMessageIsNoStrip() throws {
        XCTAssertNil(try decode(#"{"announcement":{"message":"Hi","audience":"everyone"}}"#).announcement)
        XCTAssertNil(try decode(#"{"announcement":{"id":"","message":"Hi"}}"#).announcement)
        XCTAssertNil(try decode(#"{"announcement":{"id":"a","message":"   "}}"#).announcement)
        XCTAssertNil(try decode(#"{"announcement":{"id":"a","message":null}}"#).announcement)
        XCTAssertNil(try decode(#"{"announcement":"Your first 3 months on us."}"#).announcement)
    }

    func testBadJSONFails() {
        XCTAssertThrowsError(try decode(#"[1,2,3]"#))
        XCTAssertThrowsError(try decode(#"<html>Bad gateway</html>"#))
    }

    func testMessageIsOneLine() throws {
        let offer: HomeAnnouncement? = try decode(#"{"announcement":{"id":"a","message":"  Your first\n3 months\r\n\non us.  "}}"#).announcement
        XCTAssertEqual(offer?.message, "Your first 3 months on us.")
    }

    func testAHalfLinkKeepsTheWordsWithoutALink() throws {
        let labelOnly: HomeAnnouncement? = try decode(#"{"announcement":{"id":"a","message":"Hi","linkLabel":"Start selling now","linkPath":null}}"#).announcement
        XCTAssertEqual(labelOnly?.message, "Hi")
        XCTAssertNil(labelOnly?.link)
        let pathOnly: HomeAnnouncement? = try decode(#"{"announcement":{"id":"a","message":"Hi","linkLabel":" ","linkPath":"/sell"}}"#).announcement
        XCTAssertNil(pathOnly?.link)
    }

    func testAnUnsafePathDropsTheLink() throws {
        for path in ["//evil.example/sell", "https://evil.example/sell", "sell", "javascript:alert(1)", "/\\evil.example", "/sell now"] {
            let json: String = "{\"announcement\":{\"id\":\"a\",\"message\":\"Hi\",\"linkLabel\":\"Go\",\"linkPath\":\(String(reflecting: path))}}"
            let offer: HomeAnnouncement? = try decode(json).announcement
            XCTAssertEqual(offer?.message, "Hi", path)
            XCTAssertNil(offer?.link, path)
        }
    }

    func testAudienceValues() {
        XCTAssertEqual(HomeOfferAudience(raw: "everyone"), .everyone)
        XCTAssertEqual(HomeOfferAudience(raw: "non_sellers"), .nonSellers)
        XCTAssertEqual(HomeOfferAudience(raw: nil), .everyone)
        XCTAssertEqual(HomeOfferAudience(raw: ""), .everyone)
        XCTAssertEqual(HomeOfferAudience(raw: "sellers"), .unknown("sellers"))
    }
}

final class HomeOfferRulesTests: XCTestCase {
    private let now: Date = Date(timeIntervalSince1970: 1_800_000_000)

    private func offer(id: String = "ann_1", audience: HomeOfferAudience = .everyone, endsAt: String? = nil) -> HomeAnnouncement {
        HomeAnnouncement(id: id, message: "Your first 3 months on us.", link: HomeAnnouncement.Link(label: "Start selling now", path: "/sell"), audience: audience, endsAt: endsAt)
    }

    private func iso(_ date: Date) -> String {
        ISO8601DateFormatter().string(from: date)
    }

    func testNoAnnouncementShowsNothing() {
        XCTAssertNil(HomeOfferRules.visible(nil, dismissedId: "", isSeller: false, now: now))
    }

    func testADismissedIdStaysHiddenAndANewIdShowsAgain() {
        XCTAssertNil(HomeOfferRules.visible(offer(id: "ann_1"), dismissedId: "ann_1", isSeller: false, now: now))
        XCTAssertEqual(HomeOfferRules.visible(offer(id: "ann_2"), dismissedId: "ann_1", isSeller: false, now: now)?.id, "ann_2")
        XCTAssertEqual(HomeOfferRules.visible(offer(id: "ann_1"), dismissedId: "", isSeller: false, now: now)?.id, "ann_1")
    }

    func testAnOfferPastItsEndIsHidden() {
        XCTAssertNil(HomeOfferRules.visible(offer(endsAt: iso(now.addingTimeInterval(-1))), dismissedId: "", isSeller: false, now: now))
        XCTAssertNil(HomeOfferRules.visible(offer(endsAt: iso(now)), dismissedId: "", isSeller: false, now: now))
        XCTAssertNotNil(HomeOfferRules.visible(offer(endsAt: iso(now.addingTimeInterval(3_600))), dismissedId: "", isSeller: false, now: now))
        XCTAssertNotNil(HomeOfferRules.visible(offer(endsAt: nil), dismissedId: "", isSeller: false, now: now))
    }

    func testNonSellersOffersSkipPeopleWhoAlreadySell() {
        let forNonSellers: HomeAnnouncement = offer(audience: .nonSellers)
        XCTAssertNotNil(HomeOfferRules.visible(forNonSellers, dismissedId: "", isSeller: false, now: now))
        XCTAssertNil(HomeOfferRules.visible(forNonSellers, dismissedId: "", isSeller: true, now: now))
        XCTAssertNil(HomeOfferRules.visible(forNonSellers, dismissedId: "", isSeller: nil, now: now), "waits for the session")
    }

    func testEveryoneOffersShowToSellersToo() {
        XCTAssertNotNil(HomeOfferRules.visible(offer(audience: .everyone), dismissedId: "", isSeller: true, now: now))
        XCTAssertNotNil(HomeOfferRules.visible(offer(audience: .everyone), dismissedId: "", isSeller: nil, now: now))
    }

    func testAnUnknownAudienceIsHidden() {
        XCTAssertNil(HomeOfferRules.visible(offer(audience: .unknown("sellers")), dismissedId: "", isSeller: false, now: now))
    }

    func testWhoAlreadySells() {
        let member: ShopperBrand = ShopperBrand(id: "brd_1", handle: "acme", name: "Acme Studio")
        XCTAssertEqual(HomeOfferRules.isSeller(sessionLoaded: true, shopper: nil), false)
        XCTAssertNil(HomeOfferRules.isSeller(sessionLoaded: false, shopper: nil))
        XCTAssertEqual(HomeOfferRules.isSeller(sessionLoaded: true, shopper: Shopper(id: "u_1", name: "Ada Obi", email: "ada@example.com")), false)
        XCTAssertEqual(HomeOfferRules.isSeller(sessionLoaded: true, shopper: Shopper(id: "u_1", name: "Ada Obi", email: "ada@example.com", brands: [member])), true)
        XCTAssertEqual(HomeOfferRules.isSeller(sessionLoaded: false, shopper: Shopper(id: "u_1", name: "Ada Obi", email: "ada@example.com", brands: [member])), true)
    }

    /// Same rule as the website's `sellsOnYard`: only an owner or admin membership (any status) counts.
    func testOnlyOwnersAndAdminsCountAsSellers() {
        func shopper(_ roles: [String]) -> Shopper {
            let brands: [ShopperBrand] = roles.enumerated().map { index, role in
                ShopperBrand(id: "brd_\(index)", handle: "acme\(index)", name: "Acme \(index)", role: role)
            }
            return Shopper(id: "u_1", name: "Ada Obi", email: "ada@example.com", brands: brands)
        }
        XCTAssertEqual(HomeOfferRules.isSeller(sessionLoaded: true, shopper: shopper(["admin"])), true)
        XCTAssertEqual(HomeOfferRules.isSeller(sessionLoaded: true, shopper: shopper(["viewer", "owner"])), true)
        XCTAssertEqual(HomeOfferRules.isSeller(sessionLoaded: true, shopper: shopper(["designer", "fulfilment", "finance", "viewer"])), false)
        XCTAssertEqual(HomeOfferRules.isSeller(sessionLoaded: true, shopper: shopper(["yard_setup"])), false)
        let pendingOwner: Shopper = Shopper(id: "u_1", name: "Ada Obi", email: "ada@example.com", brands: [
            ShopperBrand(id: "brd_1", handle: "acme", name: "Acme", role: "owner", status: "pending_review")
        ])
        XCTAssertEqual(HomeOfferRules.isSeller(sessionLoaded: true, shopper: pendingOwner), true)
        let designer: Bool? = HomeOfferRules.isSeller(sessionLoaded: true, shopper: shopper(["designer"]))
        XCTAssertNotNil(HomeOfferRules.visible(offer(audience: .nonSellers), dismissedId: "", isSeller: designer, now: now))
    }

    func testTheSellLinkOpensTheAppsOwnApplicationWhenSignedIn() {
        let base: URL = URL(string: "https://yardstore.space")!
        XCTAssertEqual(HomeOfferRules.action(for: "/sell", signedIn: true, base: base), .sellerApplication)
        XCTAssertEqual(HomeOfferRules.action(for: "/sell?ref=strip", signedIn: true, base: base), .sellerApplication)
        XCTAssertEqual(HomeOfferRules.action(for: "/sell/apply", signedIn: true, base: base), .sellerApplication)
        XCTAssertEqual(HomeOfferRules.action(for: "/sell", signedIn: false, base: base), .web(URL(string: "https://yardstore.space/sell")!))
        XCTAssertEqual(HomeOfferRules.action(for: "/sell?ref=strip", signedIn: false, base: base), .web(URL(string: "https://yardstore.space/sell?ref=strip")!))
    }

    func testOtherPathsArePagesOnTheSite() {
        let base: URL = URL(string: "https://yardstore.space")!
        XCTAssertEqual(HomeOfferRules.action(for: "/drops", signedIn: true, base: base), .page(URL(string: "https://yardstore.space/drops")!))
        XCTAssertEqual(HomeOfferRules.action(for: "/sellers", signedIn: true, base: base), .page(URL(string: "https://yardstore.space/sellers")!))
        XCTAssertEqual(HomeOfferRules.action(for: "/selling-guide", signedIn: false, base: base), .page(URL(string: "https://yardstore.space/selling-guide")!))
        XCTAssertNil(HomeOfferRules.action(for: "//evil.example", signedIn: true, base: base))
        XCTAssertNil(HomeOfferRules.action(for: "https://evil.example/sell", signedIn: true, base: base))
    }

    func testSitePaths() {
        XCTAssertTrue(HomeOfferRules.isSitePath("/sell"))
        XCTAssertTrue(HomeOfferRules.isSitePath("/brands/acme?tab=drops"))
        XCTAssertFalse(HomeOfferRules.isSitePath(""))
        XCTAssertFalse(HomeOfferRules.isSitePath("//cdn.example"))
        XCTAssertFalse(HomeOfferRules.isSitePath("https://yardstore.space/sell"))
        XCTAssertFalse(HomeOfferRules.isSitePath("/\\evil.example"))
        XCTAssertFalse(HomeOfferRules.isSitePath("/sell\nnow"))
    }
}

/// Answers every request with `answer` and counts them.
private final class OfferStubProtocol: URLProtocol {
    static var answer: (status: Int, body: String) = (status: 200, body: #"{"announcement":null}"#)
    static var requests: Int = 0

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        OfferStubProtocol.requests += 1
        let answer = OfferStubProtocol.answer
        let response = HTTPURLResponse(url: request.url!, statusCode: answer.status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(answer.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

@MainActor
final class HomeOfferStoreTests: XCTestCase {
    private let seed: String = #"{"announcement":{"id":"ann_1","message":"Your first 3 months on us.","linkLabel":"Start selling now","linkPath":"/sell","audience":"non_sellers","endsAt":null}}"#

    private func store(_ status: Int, _ body: String) -> HomeOfferStore {
        OfferStubProtocol.answer = (status: status, body: body)
        OfferStubProtocol.requests = 0
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [OfferStubProtocol.self]
        return HomeOfferStore(api: APIClient(session: URLSession(configuration: config)))
    }

    func testAGoodAnswerShowsTheOffer() async {
        let s = store(200, seed)
        await s.load()
        XCTAssertEqual(s.announcement?.id, "ann_1")
        XCTAssertEqual(s.announcement?.link?.path, "/sell")
    }

    func testAnyFailureDropsTheOffer() async {
        let s = store(200, seed)
        await s.load()
        XCTAssertNotNil(s.announcement)

        OfferStubProtocol.answer = (status: 500, body: #"{"error":{"code":"internal","message":"Something went wrong."}}"#)
        await s.load()
        XCTAssertNil(s.announcement, "a server error shows no strip")

        OfferStubProtocol.answer = (status: 200, body: seed)
        await s.load()
        XCTAssertNotNil(s.announcement)
        OfferStubProtocol.answer = (status: 200, body: "<html>Bad gateway</html>")
        await s.load()
        XCTAssertNil(s.announcement, "bad JSON shows no strip")

        OfferStubProtocol.answer = (status: 200, body: seed)
        await s.load()
        OfferStubProtocol.answer = (status: 200, body: #"{"announcement":null}"#)
        await s.load()
        XCTAssertNil(s.announcement, "the admin turned it off")
    }

    func testAnOfferAlreadyPastItsEndIsDropped() async {
        let ended: String = #"{"announcement":{"id":"ann_9","message":"Last week only.","linkLabel":null,"linkPath":null,"audience":"everyone","endsAt":"2020-01-01T00:00:00.000Z"}}"#
        let s = store(200, ended)
        await s.load()
        XCTAssertNil(s.announcement)
    }

    func testLoadIfStaleAsksAtMostOnceAMinute() async {
        let s = store(200, seed)
        let start: Date = Date()
        await s.loadIfStale(now: start)
        await s.loadIfStale(now: start.addingTimeInterval(30))
        XCTAssertEqual(OfferStubProtocol.requests, 1)
        await s.loadIfStale(now: Date().addingTimeInterval(HomeOfferRules.reloadAfter + 1))
        XCTAssertEqual(OfferStubProtocol.requests, 2)
        await s.load()
        XCTAssertEqual(OfferStubProtocol.requests, 3, "pull to refresh always asks")
    }

    func testAFailingRouteIsAlsoAskedAtMostOnceAMinute() async {
        let s = store(404, #"{"error":{"code":"not_found","message":"Not found."}}"#)
        let start: Date = Date()
        await s.loadIfStale(now: start)
        XCTAssertNil(s.announcement)
        await s.loadIfStale(now: start.addingTimeInterval(30))
        XCTAssertEqual(OfferStubProtocol.requests, 1, "a failure isn't asked again on every return to Home")
        OfferStubProtocol.answer = (status: 200, body: seed)
        await s.loadIfStale(now: Date().addingTimeInterval(HomeOfferRules.reloadAfter + 1))
        XCTAssertEqual(OfferStubProtocol.requests, 2)
        XCTAssertEqual(s.announcement?.id, "ann_1")
    }
}
