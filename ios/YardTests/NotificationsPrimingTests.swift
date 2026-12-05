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

final class ShopperNotificationKindTests: XCTestCase {
    func testOrderUpdateIsAnOrder() {
        XCTAssertEqual(ShopperNotificationKind(category: "order_update"), ShopperNotificationKind.order)
        XCTAssertEqual(ShopperNotificationKind(category: "refund"), ShopperNotificationKind.order)
    }
}
