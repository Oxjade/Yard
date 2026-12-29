import XCTest
import UserNotifications
@testable import Yard

// How Studio asks for notifications (Features/Studio/StudioNotifications.swift): who gets which push,
// when the system popup or "Notifications are off" comes up, which banner Home and Orders show, the
// words for each member, and the phone registering with `studio`. Mirrors the Android
// StudioNotificationsTest.

final class StudioNotificationsRuleTests: XCTestCase {
    private let now: TimeInterval = 1_800_000_000
    private let day: TimeInterval = 86_400

    private func step(
        _ status: UNAuthorizationStatus?, canOpenStudio: Bool = true, getsPushes: Bool = true, inStudio: Bool = true,
        askedAt: TimeInterval = 0, inTheWay: Bool = false
    ) -> StudioNotificationsRule.Step {
        StudioNotificationsRule.step(
            status: status, canOpenStudio: canOpenStudio, getsPushes: getsPushes, inStudio: inStudio,
            askedAt: askedAt, now: now, inTheWay: inTheWay
        )
    }

    private func banner(_ status: UNAuthorizationStatus?, getsPushes: Bool = true, isClosed: Bool = false, askedAt: TimeInterval = 0) -> StudioNotificationsRule.Banner {
        StudioNotificationsRule.banner(status: status, getsPushes: getsPushes, isClosed: isClosed, askedAt: askedAt, now: now)
    }

    // MARK: Asking

    func testNeverAskedGetsTheSystemPopupInStudioAndWhileShopping() {
        XCTAssertEqual(step(.notDetermined), .systemPopup)
        XCTAssertEqual(step(.notDetermined, inStudio: false), .systemPopup)
    }

    func testRefusedBeforeGetsTheAlertInStudioOnly() {
        XCTAssertEqual(step(.denied), .alert)
        XCTAssertEqual(step(.denied, inStudio: false), .nothing)
    }

    func testNothingOnceAllowedOrWhileTheAnswerIsBeingRead() {
        XCTAssertEqual(step(.authorized), .nothing)
        XCTAssertEqual(step(.provisional), .nothing)
        XCTAssertEqual(step(.ephemeral), .nothing)
        XCTAssertEqual(step(nil), .nothing)
    }

    func testShoppersAndMembersWithoutPushesAreNeverAsked() {
        for status in [UNAuthorizationStatus.notDetermined, .denied] {
            XCTAssertEqual(step(status, canOpenStudio: false), .nothing)
            XCTAssertEqual(step(status, getsPushes: false), .nothing)
        }
    }

    func testWaitsWhileSomethingIsInTheWay() {
        XCTAssertEqual(step(.notDetermined, inTheWay: true), .nothing)
        XCTAssertEqual(step(.denied, inTheWay: true), .nothing)
    }

    func testAsksAtMostOnceInSevenDays() {
        // "Don't Allow" just now: not the alert right after it either.
        XCTAssertEqual(step(.denied, askedAt: now), .nothing)
        XCTAssertEqual(step(.denied, askedAt: now - 7 * day + 1), .nothing)
        XCTAssertEqual(step(.denied, askedAt: now - 7 * day), .alert)
        XCTAssertEqual(step(.notDetermined, askedAt: now - day), .nothing)
        XCTAssertEqual(step(.notDetermined, askedAt: now - 8 * day), .systemPopup)
        // The clock was set back since.
        XCTAssertEqual(step(.denied, askedAt: now + day), .alert)
    }

    func testTheAlertStaysOnlyWhileItIsTrue() {
        XCTAssertTrue(StudioNotificationsRule.alertHolds(status: .denied, getsPushes: true, inStudio: true))
        // Turned on in Settings, then the session ended, with it on screen.
        XCTAssertFalse(StudioNotificationsRule.alertHolds(status: .authorized, getsPushes: true, inStudio: true))
        XCTAssertFalse(StudioNotificationsRule.alertHolds(status: .denied, getsPushes: true, inStudio: false))
        XCTAssertFalse(StudioNotificationsRule.alertHolds(status: .denied, getsPushes: false, inStudio: true))
    }

    // MARK: Banner

    func testBannerWhileNotificationsAreOff() {
        XCTAssertEqual(banner(.denied), .notifications)
        XCTAssertEqual(banner(.denied, askedAt: now - day), .notifications)
        XCTAssertEqual(banner(.notDetermined, askedAt: now - day), .notifications)
    }

    func testCourierBannerOnceItIsGoneOrClosed() {
        XCTAssertEqual(banner(.authorized), .courier)
        XCTAssertEqual(banner(.provisional), .courier)
        XCTAssertEqual(banner(.denied, isClosed: true), .courier)
        XCTAssertEqual(banner(.denied, getsPushes: false), .courier)
        XCTAssertEqual(banner(nil, getsPushes: false), .courier)
    }

    func testNoBannerWhileTheAnswerIsBeingReadOrThePopupIsOnItsWay() {
        XCTAssertEqual(banner(nil), .nothing)
        XCTAssertEqual(banner(.notDetermined), .nothing)
    }

    func testOffIsRefusedOrNeverAsked() {
        XCTAssertTrue(StudioNotificationsRule.isOff(.denied))
        XCTAssertTrue(StudioNotificationsRule.isOff(.notDetermined))
        XCTAssertFalse(StudioNotificationsRule.isOff(.authorized))
        XCTAssertFalse(StudioNotificationsRule.isOff(nil))
    }

    // MARK: A settled screen

    func testAsksOnceTheScreenHasBeenLeftAlone() {
        var screen = StudioQuietScreen()
        XCTAssertFalse(screen.look(at: "home", inTheWay: false))
        XCTAssertFalse(screen.look(at: "home", inTheWay: false))
        XCTAssertTrue(screen.look(at: "home", inTheWay: false))
    }

    func testMovingOnOrASheetStartsTheWaitAgain() {
        var screen = StudioQuietScreen()
        _ = screen.look(at: "home", inTheWay: false)
        _ = screen.look(at: "home", inTheWay: false)
        XCTAssertFalse(screen.look(at: "orders", inTheWay: false))
        XCTAssertFalse(screen.look(at: "orders", inTheWay: false))
        XCTAssertFalse(screen.look(at: "orders", inTheWay: true))
        XCTAssertFalse(screen.look(at: "orders", inTheWay: false))
        XCTAssertFalse(screen.look(at: "orders", inTheWay: false))
        XCTAssertTrue(screen.look(at: "orders", inTheWay: false))
    }

    // MARK: Who gets what

    func testPushesByRole() {
        XCTAssertEqual(StudioPushTopic.of(role: "owner"), [.orders, .messages, .lowStock, .payouts])
        XCTAssertEqual(StudioPushTopic.of(role: "admin"), [.orders, .messages, .lowStock, .payouts])
        XCTAssertEqual(StudioPushTopic.of(role: "fulfilment"), [.orders, .messages, .lowStock])
        XCTAssertEqual(StudioPushTopic.of(role: "designer"), [.messages, .lowStock])
        XCTAssertEqual(StudioPushTopic.of(role: "finance"), [.messages, .payouts])
        // Looks only, Yard's own setup access, and a role this app doesn't know.
        XCTAssertEqual(StudioPushTopic.of(role: "viewer"), [])
        XCTAssertEqual(StudioPushTopic.of(role: "yard_setup"), [])
        XCTAssertEqual(StudioPushTopic.of(role: "somebody"), [])
    }

    func testTheOpenBrandSaysWhatAMemberMayDo() {
        XCTAssertEqual(StudioPushTopic.of(role: "designer", permissions: ["inbox.read"]), [.messages])
        XCTAssertEqual(StudioPushTopic.of(role: "finance", permissions: ["finance.read"]), [.payouts])
        XCTAssertEqual(StudioPushTopic.of(role: "viewer", permissions: ["inbox.read"]), [])
        XCTAssertEqual(StudioPushTopic.of(role: "owner", permissions: []), StudioPushTopic.of(role: "owner"), "not said yet")
    }

    // MARK: Words

    func testWordsForSomeoneWhoGetsOrders() {
        XCTAssertEqual(StudioNotificationsCopy.alertTitle, "Notifications are off")
        XCTAssertEqual(StudioNotificationsCopy.banner([.orders, .messages, .payouts]), "Turn on notifications so you never miss an order.")
        XCTAssertEqual(StudioNotificationsCopy.alert([.orders, .messages, .payouts]), "You won't hear about new orders until they're on. It's one switch.")
    }

    func testWordsStayTrueForEveryoneElse() {
        XCTAssertEqual(StudioNotificationsCopy.banner([.messages, .payouts]), "Turn on notifications so you never miss a message or payout.")
        XCTAssertEqual(StudioNotificationsCopy.banner([.messages, .lowStock]), "Turn on notifications so you never miss a message.")
        XCTAssertEqual(StudioNotificationsCopy.banner([.payouts]), "Turn on notifications so you never miss a payout.")
        XCTAssertEqual(StudioNotificationsCopy.banner([.lowStock]), "Turn on notifications so you never miss a low stock alert.")
        XCTAssertEqual(StudioNotificationsCopy.alert([.messages, .payouts]), "You won't hear about new messages or payouts until they're on. It's one switch.")
        XCTAssertEqual(StudioNotificationsCopy.alert([.messages, .lowStock]), "You won't hear about new messages until they're on. It's one switch.")
        XCTAssertEqual(StudioNotificationsCopy.alert([.payouts]), "You won't hear about payouts until they're on. It's one switch.")
        XCTAssertEqual(StudioNotificationsCopy.alert([.lowStock]), "You won't hear about low stock until they're on. It's one switch.")
    }
}

/// What `YardPushCenter` keeps about the system's answer, and the phone registering for Studio.
@MainActor
final class StudioPushCenterTests: XCTestCase {
    private let now: TimeInterval = 1_800_000_000

    /// Stands in for `/api/devices`: `hold` keeps the next POST on its way until `release`.
    @MainActor
    private final class Server {
        /// The `studio` of each POST.
        private(set) var studio: [Bool] = []
        /// POST and DELETE, in the order they landed.
        private(set) var landed: [String] = []
        var hold = false
        private var waiting: CheckedContinuation<Void, Never>?

        func take(_ body: YardDeviceBody) async {
            if hold {
                hold = false
                await withCheckedContinuation { waiting = $0 }
            }
            studio.append(body.studio)
            landed.append(body.studio ? "POST studio" : "POST")
        }

        func remove(_ body: YardDeviceTokenBody) async {
            landed.append("DELETE \(body.token)")
        }

        func release() {
            waiting?.resume()
            waiting = nil
        }
    }

    private func freshDefaults() throws -> UserDefaults {
        let name = "studio.notifications.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    private func makeCenter(_ server: Server) throws -> YardPushCenter {
        YardPushCenter(defaults: try freshDefaults(), send: { body in await server.take(body) }, remove: { body in await server.remove(body) })
    }

    /// Lets the uploads the center started by itself run.
    private func settle() async {
        for _ in 0..<50 { await Task.yield() }
    }

    func testDontAllowStartsTheSevenDays() throws {
        let defaults = try freshDefaults()
        let center = YardPushCenter(defaults: defaults, send: { _ in })
        XCTAssertNil(center.systemStatus)
        center.noteStatus(.notDetermined, now: now)
        XCTAssertEqual(center.studioAskedAt, 0)
        center.noteStatus(.denied, now: now)
        XCTAssertEqual(center.studioAskedAt, now)
        // Kept for the next launch.
        XCTAssertEqual(YardPushCenter(defaults: defaults, send: { _ in }).studioAskedAt, now)
    }

    func testRefusedLongAgoDoesNotStartThem() throws {
        let center = try makeCenter(Server())
        center.noteStatus(.denied, now: now)
        XCTAssertEqual(center.studioAskedAt, 0)
        center.noteStatus(.authorized, now: now)
        XCTAssertEqual(center.systemStatus, .authorized)
        XCTAssertEqual(center.studioAskedAt, 0)
    }

    func testSwitchedOffInSettingsStartsTheSevenDays() throws {
        let center = try makeCenter(Server())
        center.noteStatus(.authorized, now: now)
        XCTAssertEqual(center.studioAskedAt, 0)
        center.noteStatus(.denied, now: now)
        XCTAssertEqual(center.studioAskedAt, now)
        // Read again on the next return: still the same no.
        center.noteStatus(.denied, now: now + 60)
        XCTAssertEqual(center.studioAskedAt, now)
    }

    func testSellersAreAskedByStudioOnly() throws {
        let center = try makeCenter(Server())
        center.setStudioCapable(true, asks: true)
        XCTAssertTrue(center.studioAsks)
        // A read-only member keeps the shopper's sheet.
        center.setStudioCapable(true, asks: false)
        XCTAssertFalse(center.studioAsks)
        center.setStudioCapable(false)
        XCTAssertFalse(center.studioAsks)
    }

    func testRegistersForStudioWhenTheTokenComesLast() async throws {
        let server = Server()
        let center = try makeCenter(server)
        center.setStudioCapable(true, asks: true)
        await center.accountChanged(to: "shp_1")
        XCTAssertEqual(server.studio, [])
        center.didRegister(deviceToken: Data([0xAB]))
        await settle()
        await center.uploadTokenIfPossible()
        XCTAssertEqual(server.studio, [true])
    }

    func testRegistersAgainWhenStudioComesLast() async throws {
        let server = Server()
        let center = try makeCenter(server)
        await center.accountChanged(to: "shp_1")
        center.didRegister(deviceToken: Data([0xAB]))
        await settle()
        await center.uploadTokenIfPossible()
        center.setStudioCapable(true, asks: true)
        await settle()
        await center.uploadTokenIfPossible()
        XCTAssertEqual(server.studio, [false, true])
    }

    func testAnOlderRegistrationNeverLandsAfterTheStudioOne() async throws {
        let server = Server()
        let center = try makeCenter(server)
        await center.accountChanged(to: "shp_1")
        server.hold = true
        center.didRegister(deviceToken: Data([0xAB]))
        await settle()
        center.setStudioCapable(true, asks: true)
        await settle()
        XCTAssertEqual(server.studio, [], "the first is still on its way, the second waits")
        server.release()
        await settle()
        await center.uploadTokenIfPossible()
        XCTAssertEqual(server.studio, [false, true])
    }

    func testNothingLandsAfterSigningOut() async throws {
        let server = Server()
        let center = try makeCenter(server)
        await center.accountChanged(to: "shp_1")
        server.hold = true
        center.didRegister(deviceToken: Data([0xAB]))
        await settle()
        center.setStudioCapable(true, asks: true)
        await settle()
        // One on its way, the Studio one behind it.
        let signOut: Task<Void, Never> = Task { @MainActor in await center.unregisterDevice() }
        await settle()
        XCTAssertEqual(server.landed, [], "the one on its way lands first")
        server.release()
        await signOut.value
        await settle()
        // Back to the app while the rest of the sign-out runs.
        center.didRegister(deviceToken: Data([0xAB]))
        await settle()
        XCTAssertEqual(server.landed, ["POST", "DELETE ab"])
        // The sign-out didn't reach Yard, or the same person signs in again.
        await center.accountChanged(to: nil)
        await center.accountChanged(to: "shp_1")
        XCTAssertEqual(server.landed, ["POST", "DELETE ab", "POST studio"])
    }

    func testSigningOutDoesNotWaitForADeadNetwork() async throws {
        let server = Server()
        let center = YardPushCenter(
            defaults: try freshDefaults(),
            send: { _ in try await Task.sleep(for: .seconds(60)) },
            remove: { body in await server.remove(body) }
        )
        await center.accountChanged(to: "shp_1")
        center.didRegister(deviceToken: Data([0xAB]))
        await settle()
        let started = Date()
        await center.unregisterDevice(waitingUpTo: .milliseconds(50))
        XCTAssertLessThan(Date().timeIntervalSince(started), 30)
        XCTAssertEqual(server.landed, ["DELETE ab"])
    }
}

/// Who the store says gets pushes: the open brand in Studio, any brand while shopping.
@MainActor
final class StudioStorePushTopicsTests: XCTestCase {
    private func makeStore(_ brands: [ShopperBrand]) throws -> StudioStore {
        let name = "studio.notifications.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defaults.removePersistentDomain(forName: name)
        let gate = StudioSessionGate(switcher: { _ in StudioSwitchResult(profile: nil) })
        let store = StudioStore(gate: gate, preferences: StudioPreferences(defaults: defaults))
        store.sync(shopper: Shopper(id: "u_1", name: "Ada", email: "a@b.c", brands: brands))
        return store
    }

    override func tearDown() async throws {
        // `sync` tells the app's own center.
        YardPushCenter.shared.setStudioCapable(false)
    }

    func testTheRoleDecidesUntilTheBrandSessionIsOpen() throws {
        let store = try makeStore([ShopperBrand(id: "b_1", handle: "a", name: "A", role: "finance")])
        XCTAssertEqual(store.pushTopics, [.messages, .payouts])
        XCTAssertEqual(store.anyPushTopics, [.messages, .payouts])
        XCTAssertTrue(YardPushCenter.shared.studioAsks)
    }

    func testAnyBrandCountsWhileShopping() throws {
        let store = try makeStore([
            ShopperBrand(id: "b_1", handle: "a", name: "A", role: "viewer"),
            ShopperBrand(id: "b_2", handle: "b", name: "B", role: "fulfilment"),
        ])
        XCTAssertEqual(store.anyPushTopics, [.orders, .messages, .lowStock])
        store.selectBrand("b_1")
        XCTAssertEqual(store.pushTopics, [])
    }

    func testReadOnlyMembersKeepTheShopperSheet() throws {
        let store = try makeStore([ShopperBrand(id: "b_1", handle: "a", name: "A", role: "viewer")])
        XCTAssertTrue(store.canOpenStudio)
        XCTAssertEqual(store.anyPushTopics, [])
        XCTAssertFalse(YardPushCenter.shared.studioAsks)
    }

    func testShoppersGetNone() throws {
        let store = try makeStore([])
        XCTAssertEqual(store.pushTopics, [])
        XCTAssertEqual(store.anyPushTopics, [])
        XCTAssertFalse(YardPushCenter.shared.studioAsks)
    }
}
