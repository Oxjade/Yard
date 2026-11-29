import XCTest
@testable import Yard

/// Brand refs carry `logoSrc` (/api/media/<id>, or null/absent for the initials) across the API.
final class BrandLogoDecodingTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    func testInboxBrandWithLogo() throws {
        let c = try decode(InboxConversation.self, """
        {"id":"cv_1","status":"open","brand":{"id":"brd_1","handle":"ascension","name":"Ascension","mark":{"text":"AS","style":"condensed"},"logoSrc":"/api/media/med_42","verified":true}}
        """)
        XCTAssertEqual(c.brand.logoSrc, "/api/media/med_42")
        XCTAssertEqual(c.brand.logoURL?.path, "/api/media/med_42")
        XCTAssertEqual(c.brand.markText, "AS")
        XCTAssertTrue(c.brand.verified)
    }

    func testInboxBrandWithoutLogoFallsBackToInitials() throws {
        let absent = try decode(InboxConversation.self, """
        {"id":"cv_2","brand":{"id":"brd_2","handle":"acme","name":"Acme","mark":{"text":"AC","style":"grotesk"},"verified":false}}
        """)
        XCTAssertNil(absent.brand.logoSrc)
        XCTAssertNil(absent.brand.logoURL)

        let null = try decode(InboxConversation.self, """
        {"id":"cv_3","brand":{"id":"brd_3","handle":"acme","name":"Acme","logoSrc":null,"verified":false}}
        """)
        XCTAssertNil(null.brand.logoURL)

        // A wrong type never fails the conversation.
        let odd = try decode(InboxConversation.self, """
        {"id":"cv_4","brand":{"id":"brd_4","handle":"acme","name":"Acme","logoSrc":7,"verified":false}}
        """)
        XCTAssertNil(odd.brand.logoURL)
        XCTAssertEqual(odd.brand.name, "Acme")
    }

    func testOtherBrandRefsDecodeTheLogo() throws {
        let order = try decode(OrderBrandRef.self, #"{"id":"brd_1","name":"Ascension","handle":"ascension","logoSrc":"/api/media/med_1"}"#)
        XCTAssertEqual(order.logoURL?.path, "/api/media/med_1")
        XCTAssertNil(try decode(OrderBrandRef.self, #"{"id":"brd_1","name":"Ascension","handle":"ascension"}"#).logoURL)

        let hit = try decode(SearchBrandHit.self, #"{"brandId":"brd_1","handle":"ascension","name":"Ascension","city":"Lagos","country":"NG","logoSrc":"/api/media/med_2"}"#)
        XCTAssertEqual(hit.logoURL?.path, "/api/media/med_2")

        let summary = try decode(BrandSummary.self, #"{"id":"brd_1","handle":"ascension","name":"Ascension","logoSrc":null}"#)
        XCTAssertNil(summary.logoURL)

        let chart = try decode(ChartBrand.self, #"{"id":"brd_1","handle":"ascension","name":"Ascension","logoSrc":"/api/media/med_3"}"#)
        XCTAssertEqual(chart.logoURL?.path, "/api/media/med_3")

        let place = try decode(AroundBrand.self, #"{"id":"brd_1","handle":"ascension","name":"Ascension","verified":true,"logoSrc":"/api/media/med_4"}"#)
        XCTAssertEqual(place.logoURL?.path, "/api/media/med_4")

        let followed = try decode(FollowedBrand.self, #"{"brandId":"brd_1","handle":"ascension","name":"Ascension","verified":true,"followers":3,"logoSrc":"/api/media/med_5"}"#)
        XCTAssertEqual(followed.logoURL?.path, "/api/media/med_5")
    }
}
