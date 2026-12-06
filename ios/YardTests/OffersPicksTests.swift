import XCTest
import UserNotifications
@testable import Yard

// Offers & picks (docs/APP.md › Offers & picks): the one-time opt-in prompt's rule
// (`YardPushCenter.shouldOfferOffers`), its copy, "Not now" being final, the "offers" notification
// kind, and the settings switch's request body. Mirrors the Android NotificationsTest › Offers &
// picks region and YouViewModelsTest's offers tests.

@MainActor
final class OffersPicksTests: XCTestCase {
    /// The push center and its answers live in UserDefaults.standard: start and end clean.
    private func resetPrompts() {
        let keys: [String] = [
            YardPushCenter.offersAskedDefaultsKey,
            YardPushCenter.offersDeclinedDefaultsKey,
            YardPushCenter.declinedAtDefaultsKey,
        ]
        for key in keys { UserDefaults.standard.removeObject(forKey: key) }
        YardPushCenter.shared.primingReason = nil
    }

    // MARK: When the prompt is offered

    func testOffersAfterTheSecondFollowWhenNotificationsAreAllowed() {
        XCTAssertTrue(YardPushCenter.shouldOfferOffers(status: .authorized, followedCount: 2, alreadyAsked: false, offersOn: false))
        XCTAssertTrue(YardPushCenter.shouldOfferOffers(status: .authorized, followedCount: 9, alreadyAsked: false, offersOn: false))
        XCTAssertTrue(YardPushCenter.shouldOfferOffers(status: .provisional, followedCount: 2, alreadyAsked: false, offersOn: false))
        XCTAssertTrue(YardPushCenter.shouldOfferOffers(status: .ephemeral, followedCount: 2, alreadyAsked: false, offersOn: false))
        XCTAssertEqual(YardPushCenter.offersMinimumFollows, 2)
    }

    func testNeverWithTheFirstFollow() {
        XCTAssertFalse(YardPushCenter.shouldOfferOffers(status: .authorized, followedCount: 1, alreadyAsked: false, offersOn: false))
        XCTAssertFalse(YardPushCenter.shouldOfferOffers(status: .authorized, followedCount: 0, alreadyAsked: false, offersOn: false))
    }

    func testOnlyWhenNotificationsAreAllowed() {
        // Never asked: the notifications soft prompt goes first. Denied: no nagging.
        XCTAssertFalse(YardPushCenter.shouldOfferOffers(status: .notDetermined, followedCount: 3, alreadyAsked: false, offersOn: false))
        XCTAssertFalse(YardPushCenter.shouldOfferOffers(status: .denied, followedCount: 3, alreadyAsked: false, offersOn: false))
    }

    func testOnceEverAndNeverWhileOffersAreOn() {
        XCTAssertFalse(YardPushCenter.shouldOfferOffers(status: .authorized, followedCount: 3, alreadyAsked: true, offersOn: false))
        XCTAssertFalse(YardPushCenter.shouldOfferOffers(status: .authorized, followedCount: 3, alreadyAsked: false, offersOn: true))
    }

    func testNotNowIsRecordedAndFinal() {
        resetPrompts()
        defer { resetPrompts() }
        let center = YardPushCenter.shared
        center.primingReason = .offers
        center.declinePriming()
        XCTAssertNil(center.primingReason)
        XCTAssertGreaterThan(UserDefaults.standard.double(forKey: YardPushCenter.offersDeclinedDefaultsKey), 0)
        // The notifications prompt's 7-day "Not now" is a different answer: untouched.
        XCTAssertEqual(UserDefaults.standard.double(forKey: YardPushCenter.declinedAtDefaultsKey), 0)
    }

    func testNotNowOnTheNotificationsPromptLeavesOffersAlone() {
        resetPrompts()
        defer { resetPrompts() }
        let center = YardPushCenter.shared
        center.primingReason = .follow
        center.declinePriming()
        XCTAssertGreaterThan(UserDefaults.standard.double(forKey: YardPushCenter.declinedAtDefaultsKey), 0)
        XCTAssertEqual(UserDefaults.standard.double(forKey: YardPushCenter.offersDeclinedDefaultsKey), 0)
    }

    // MARK: Copy

    func testPromptCopyStatesTheRules() {
        let offers: YardPushCenter.PrimingReason = .offers
        XCTAssertEqual(offers.title, "Want offers & picks?")
        XCTAssertEqual(offers.message, "New from brands you follow, drops, price and stock alerts, weekly picks. At most 1 a day and 3 a week, never 10pm–8am Lagos time. Off unless you say yes; switch off any time in Settings.")
        XCTAssertEqual(offers.acceptTitle, "Yes, send them")
        XCTAssertEqual(offers.systemImage, "sparkles")
        XCTAssertNotEqual(offers, .follow)
        XCTAssertNotEqual(offers, .order)
    }

    func testNotificationsMomentsKeepTheirButton() {
        let moments: [YardPushCenter.PrimingReason] = [.follow, .dropReminder("Night Shift"), .order]
        for reason in moments {
            XCTAssertEqual(reason.acceptTitle, "Turn on notifications")
            XCTAssertEqual(reason.acceptSystemImage, "bell")
            XCTAssertEqual(reason.systemImage, "bell.badge")
        }
    }

    func testSettingsCopyStatesTheRules() {
        XCTAssertEqual(YouOffersCopy.title, "Offers & picks")
        XCTAssertEqual(YouOffersCopy.detail, "New from brands you follow, drops, price and stock alerts, weekly picks. Max 1 a day.")
        let footer = YouOffersCopy.footer
        XCTAssertTrue(footer.contains("Off unless you switch it on"))
        XCTAssertTrue(footer.contains("At most 1 a day and 3 a week"))
        XCTAssertTrue(footer.contains("nothing between 10pm and 8am"))
        XCTAssertTrue(footer.contains("Switch it off here any time"))
    }

    // MARK: The "offers" notification kind

    func testOffersKindHasItsOwnFamily() {
        let kind = ShopperNotificationKind(category: "offers")
        XCTAssertEqual(kind, .offers)
        XCTAssertEqual(kind.label, "Offers & picks")
        XCTAssertEqual(kind.systemImage, "sparkles")
        // Neighbours unchanged.
        XCTAssertEqual(ShopperNotificationKind(category: "price_drops"), .wishlist)
        XCTAssertEqual(ShopperNotificationKind(category: "brand_announcement"), .follow)
        XCTAssertEqual(ShopperNotificationKind(category: "something_new"), .other)
    }

    // MARK: Preferences

    func testOffersPatchSendsOnlyOffersAndTheSource() throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let fromSettings = try encoder.encode(YouOffersPatch(on: false, source: .settings))
        XCTAssertEqual(String(decoding: fromSettings, as: UTF8.self), #"{"inApp":{"offers":false},"offersSource":"settings"}"#)
        let fromPrompt = try encoder.encode(YouOffersPatch(on: true, source: .prompt))
        XCTAssertEqual(String(decoding: fromPrompt, as: UTF8.self), #"{"inApp":{"offers":true},"offersSource":"prompt"}"#)
    }

    func testTopicFlagsNeverSendOffers() throws {
        // A topic or email save must not carry `offers` (the server has no `email.offers`).
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let data = try encoder.encode(YouPrefFlags(drops: true))
        XCTAssertEqual(String(decoding: data, as: UTF8.self), #"{"drops":true}"#)
    }

    func testPreferencesDecodeOffers() throws {
        let json = #"""
        {"email":{"drops":true,"price_drops":true,"back_in_stock":true,"brand_news":true,"marketing":false},
         "inApp":{"drops":true,"price_drops":true,"back_in_stock":true,"brand_news":true,"offers":true}}
        """#
        let prefs = try JSONDecoder().decode(YouPreferences.self, from: Data(json.utf8))
        XCTAssertEqual(prefs.inApp.offers, true)
        XCTAssertNil(prefs.email.offers)
        XCTAssertTrue(prefs.email.anyOn)

        // An older server without the key: offers read off.
        let old = #"{"email":{"drops":false},"inApp":{"drops":true}}"#
        let oldPrefs = try JSONDecoder().decode(YouPreferences.self, from: Data(old.utf8))
        XCTAssertNil(oldPrefs.inApp.offers)
        XCTAssertFalse(oldPrefs.inApp.offers ?? false)
    }

    func testOffersDoNotCountAsAnEmailTopic() {
        XCTAssertFalse(YouPrefFlags(offers: true).anyOn)
    }
}
