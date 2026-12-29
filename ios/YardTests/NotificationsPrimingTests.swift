import XCTest
import UserNotifications
@testable import Yard

// The notifications soft prompt (Features/Notifications/NotificationsPush.swift): when Yard offers
// it (only while the system has never asked, and not within 7 days of "Not now"), and its copy
// for each moment, including the order confirmation's "Get delivery updates?". Mirrors the
// Android NotificationsTest › Soft prompt region.

@MainActor
final class NotificationsPrimingTests: XCTestCase {
    private let now: TimeInterval = 1_800_000_000
    private let day: TimeInterval = 86_400

    // MARK: Should we offer

    func testOffersWhileTheSystemHasNeverAsked() {
        XCTAssertTrue(YardPushCenter.shouldOffer(status: .notDetermined, declinedAt: 0, now: now))
    }

    func testNeverOffersOnceTheSystemHasAnswered() {
        // Already allowed: nothing to ask. Denied: no nagging.
        XCTAssertFalse(YardPushCenter.shouldOffer(status: .authorized, declinedAt: 0, now: now))
        XCTAssertFalse(YardPushCenter.shouldOffer(status: .denied, declinedAt: 0, now: now))
        XCTAssertFalse(YardPushCenter.shouldOffer(status: .provisional, declinedAt: 0, now: now))
        XCTAssertFalse(YardPushCenter.shouldOffer(status: .ephemeral, declinedAt: 0, now: now))
        // An old "Not now" changes nothing once the system has answered.
        XCTAssertFalse(YardPushCenter.shouldOffer(status: .denied, declinedAt: now - 30 * day, now: now))
    }

    func testNotNowWaitsSevenDays() {
        XCTAssertFalse(YardPushCenter.shouldOffer(status: .notDetermined, declinedAt: now - 60, now: now))
        XCTAssertFalse(YardPushCenter.shouldOffer(status: .notDetermined, declinedAt: now - 6 * day, now: now))
        XCTAssertFalse(YardPushCenter.shouldOffer(status: .notDetermined, declinedAt: now - 7 * day + 1, now: now))
        XCTAssertTrue(YardPushCenter.shouldOffer(status: .notDetermined, declinedAt: now - 7 * day, now: now))
        XCTAssertTrue(YardPushCenter.shouldOffer(status: .notDetermined, declinedAt: now - 30 * day, now: now))
        XCTAssertEqual(YardPushCenter.notNowCooldown, 7 * day)
    }

    /// A seller gets the system popup by itself (StudioNotificationsTests), never this sheet.
    func testSellersAreNotOfferedTheSheet() {
        XCTAssertFalse(YardPushCenter.shouldOffer(status: .notDetermined, declinedAt: 0, now: now, studioAsks: true))
    }

    // MARK: Copy

    func testOrderCopy() {
        let reason: YardPushCenter.PrimingReason = .order
        XCTAssertEqual(reason.title, "Get delivery updates?")
        XCTAssertEqual(reason.message, "We'll tell you when your order ships, when it's close, and when it arrives.")
    }

    func testExistingMomentsKeepTheirCopy() {
        let follow: YardPushCenter.PrimingReason = .follow
        XCTAssertEqual(follow.title, "Never miss a drop")
        XCTAssertEqual(follow.message, "Turn on notifications for drops from the brands you follow, order updates and replies from brands.")

        let named: YardPushCenter.PrimingReason = .dropReminder("Night Shift")
        XCTAssertEqual(named.title, "Get your reminder")
        XCTAssertEqual(named.message, "Turn on notifications so we can tell you the moment Night Shift drops, plus order updates and replies from brands.")

        let unnamed: YardPushCenter.PrimingReason = .dropReminder(nil)
        XCTAssertEqual(unnamed.message, "Turn on notifications so we can tell you the moment it drops, plus order updates and replies from brands.")
        let empty: YardPushCenter.PrimingReason = .dropReminder("")
        XCTAssertEqual(empty.message, unnamed.message)
    }

    func testOrderIsItsOwnReason() {
        let order: YardPushCenter.PrimingReason = .order
        XCTAssertNotEqual(order, .follow)
        XCTAssertNotEqual(order, .dropReminder(nil))
    }
}

// Which phone the server knows for whom (`PushRegistration`): told once, and again after a change.
final class PushRegistrationTests: XCTestCase {
    func testNothingIsSentWhileSignedOut() {
        var registration = PushRegistration()
        XCTAssertNil(registration.next(token: "aa", studio: false))
        registration.account("shp_1")
        XCTAssertEqual(registration.next(token: "aa", studio: false), PushRegistration.Entry(token: "aa", studio: false, accountId: "shp_1"))
        registration.account(nil)
        XCTAssertNil(registration.next(token: "aa", studio: false))
    }

    func testSentOncePerTokenAndStudioAccess() throws {
        var registration = PushRegistration()
        registration.account("shp_1")
        let first = try XCTUnwrap(registration.next(token: "aa", studio: false))
        XCTAssertNotNil(registration.next(token: "aa", studio: false), "not taken yet: tried again")
        registration.sent(first)
        XCTAssertNil(registration.next(token: "aa", studio: false), "a foreground sends nothing")
        registration.account("shp_1")
        XCTAssertNil(registration.next(token: "aa", studio: false), "the same person")
        XCTAssertNotNil(registration.next(token: "bb", studio: false), "a new token")
        XCTAssertNotNil(registration.next(token: "aa", studio: true), "Studio opened")
        registration.account(nil)
        registration.account("shp_1")
        XCTAssertNotNil(registration.next(token: "aa", studio: false), "taken off the server at sign-out, then back in")
    }

    func testAnotherAccountOnTheSamePhone() throws {
        var registration = PushRegistration()
        registration.account("shp_1")
        let first = try XCTUnwrap(registration.next(token: "aa", studio: false))
        registration.sent(first)
        // The session ran out (no sign-out), then someone else signs in.
        registration.account(nil)
        registration.account("shp_2")
        XCTAssertEqual(registration.next(token: "aa", studio: false)?.accountId, "shp_2")
        // An answer for the first person that comes late doesn't count for the second.
        registration.sent(first)
        XCTAssertNotNil(registration.next(token: "aa", studio: false))
    }
}

final class ShopperNotificationKindTests: XCTestCase {
    func testOrderUpdateIsAnOrder() {
        XCTAssertEqual(ShopperNotificationKind(category: "order_update"), ShopperNotificationKind.order)
        XCTAssertEqual(ShopperNotificationKind(category: "refund"), ShopperNotificationKind.order)
    }
}
