import SwiftUI
import UIKit
import Combine
import UserNotifications

// Sellers are asked for notifications where they are, never sent looking for a setting: the system
// popup by itself soon after the app opens (in Studio and while shopping), "Notifications are off" in
// Studio for someone who refused it before, and a banner on Home and Orders while they stay off.
// `StudioNotificationsHost` sits once at the root, in `.yardPushNotifications()`; what the system
// allows is `YardPushCenter.systemStatus`. Docs/studio.md › Asking for notifications.

// MARK: - Who gets what

/// The Studio pushes there are (the server's TOPIC_ROLES, src/server/push/studio.ts).
enum StudioPushTopic: Sendable {
    case orders, messages, lowStock, payouts

    /// What each role may do, as far as pushes go (src/lib/permissions.ts), until the brand session
    /// says it itself.
    private static let rolePermissions: [String: [String]] = [
        "owner": [StudioPermission.ordersFulfil, StudioPermission.inboxRead, StudioPermission.contentPublish],
        "admin": [StudioPermission.ordersFulfil, StudioPermission.inboxRead, StudioPermission.contentPublish],
        "designer": [StudioPermission.inboxRead, StudioPermission.contentPublish],
        "fulfilment": [StudioPermission.ordersFulfil, StudioPermission.inboxRead],
        "finance": [StudioPermission.inboxRead],
    ]

    /// The pushes a member gets. None for a viewer, who only looks and isn't asked (their message
    /// pushes go by the switch in Me), and none for Yard setup, which the server leaves out.
    static func of(role: String, permissions: [String]? = nil) -> Set<StudioPushTopic> {
        guard let byRole = rolePermissions[role] else { return [] }
        var may: Set<String> = Set(byRole)
        if let permissions, !permissions.isEmpty { may = Set(permissions) }
        var topics: Set<StudioPushTopic> = []
        if may.contains(StudioPermission.ordersFulfil) { topics.insert(.orders) }
        if may.contains(StudioPermission.inboxRead) { topics.insert(.messages) }
        if may.contains(StudioPermission.contentPublish) || may.contains(StudioPermission.ordersFulfil) { topics.insert(.lowStock) }
        if ["owner", "admin", "finance"].contains(role) { topics.insert(.payouts) }
        return topics
    }
}

// MARK: - The rule

/// When Studio asks for notifications, and how (pure, unit-tested). Times are seconds since 1970.
enum StudioNotificationsRule {
    enum Step: Equatable, Sendable {
        /// The system's own popup, with no sheet of ours before it.
        case systemPopup
        /// "Notifications are off": the system won't show its popup again.
        case alert
        case nothing
    }

    /// What the top of Home and Orders has room for: one banner at a time.
    enum Banner: Equatable, Sendable {
        case notifications, courier, nothing
    }

    /// Asked in the last 7 days. A time ahead of now (the clock was set back) doesn't count.
    static func askedLately(askedAt: TimeInterval, now: TimeInterval) -> Bool {
        askedAt > 0 && now >= askedAt && now - askedAt < YardPushCenter.notNowCooldown
    }

    /// `status`: nil until it is read. `getsPushes`: the server sends them at least one kind.
    /// `askedAt`: the last "Notifications are off", or the last time they said no; 0 when never.
    static func step(
        status: UNAuthorizationStatus?, canOpenStudio: Bool, getsPushes: Bool, inStudio: Bool,
        askedAt: TimeInterval, now: TimeInterval, inTheWay: Bool
    ) -> Step {
        guard canOpenStudio, getsPushes, !inTheWay, !askedLately(askedAt: askedAt, now: now) else { return .nothing }
        if status == .notDetermined { return .systemPopup }
        return alertHolds(status: status, getsPushes: getsPushes, inStudio: inStudio) ? .alert : .nothing
    }

    /// What "Notifications are off" says is true. It closes by itself when it stops being: turned on in
    /// the Settings app, or the session ended, with it on screen.
    static func alertHolds(status: UNAuthorizationStatus?, getsPushes: Bool, inStudio: Bool) -> Bool {
        status == .denied && getsPushes && inStudio
    }

    /// The system says no, or was never asked. Not while its answer is still being read.
    static func isOff(_ status: UNAuthorizationStatus?) -> Bool {
        status == .notDetermined || status == .denied
    }

    /// Notifications first, courier pickup once that one is gone or closed. Neither while the answer is
    /// being read, or while the system popup is about to come up by itself.
    static func banner(status: UNAuthorizationStatus?, getsPushes: Bool, isClosed: Bool, askedAt: TimeInterval, now: TimeInterval) -> Banner {
        guard getsPushes, !isClosed else { return .courier }
        guard let status else { return .nothing }
        guard isOff(status) else { return .courier }
        if status == .notDetermined && !askedLately(askedAt: askedAt, now: now) { return .nothing }
        return .notifications
    }
}

/// Whether the screen in front has been left alone long enough to ask: nothing over it and no move to
/// another screen for one and a half seconds.
struct StudioQuietScreen: Sendable {
    /// How often it is looked at.
    static let interval: Duration = .milliseconds(500)
    static let looks: Int = 3

    private var place: String?
    private var quiet: Int = 0

    init() {}

    mutating func look(at now: String, inTheWay: Bool) -> Bool {
        if inTheWay {
            place = nil
            quiet = 0
            return false
        }
        quiet = now == place ? quiet + 1 : 1
        place = now
        return quiet >= Self.looks
    }
}

/// The words, by what the person really gets.
enum StudioNotificationsCopy {
    static let alertTitle = "Notifications are off"
    static let turnOn = "Turn on"

    static func banner(_ topics: Set<StudioPushTopic>) -> String {
        let missed: String
        if topics.contains(.orders) {
            missed = "an order"
        } else if topics.contains(.messages) {
            missed = topics.contains(.payouts) ? "a message or payout" : "a message"
        } else {
            missed = topics.contains(.payouts) ? "a payout" : "a low stock alert"
        }
        return "Turn on notifications so you never miss \(missed)."
    }

    static func alert(_ topics: Set<StudioPushTopic>) -> String {
        let missed: String
        if topics.contains(.orders) {
            missed = "new orders"
        } else if topics.contains(.messages) {
            missed = topics.contains(.payouts) ? "new messages or payouts" : "new messages"
        } else {
            missed = topics.contains(.payouts) ? "payouts" : "low stock"
        }
        return "You won't hear about \(missed) until they're on. It's one switch."
    }
}

// MARK: - The ask

/// Asks a seller for notifications by itself (`StudioNotificationsRule`): the system popup when it was
/// never answered, in Studio and while shopping; "Notifications are off" in Studio when it was refused.
/// While something is in the way it keeps looking, so it comes once that has closed.
@MainActor
struct StudioNotificationsHost: ViewModifier {
    @Environment(Router.self) private var router
    @Environment(SessionStore.self) private var session
    @Environment(StudioStore.self) private var studio
    @Environment(\.scenePhase) private var scenePhase

    @State private var showsAlert = false
    @State private var isTyping = false

    private let push = YardPushCenter.shared

    init() {}

    func body(content: Content) -> some View {
        content
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in isTyping = true }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in isTyping = false }
            .task(id: due) {
                if due != .nothing { await askOnceQuiet() }
            }
            .onChange(of: alertHolds) { _, holds in
                if !holds { showsAlert = false }
            }
            .alert(StudioNotificationsCopy.alertTitle, isPresented: $showsAlert) {
                Button(StudioNotificationsCopy.turnOn) {
                    Task { @MainActor in await push.turnOn() }
                }
                .keyboardShortcut(.defaultAction)
                Button("Not now", role: .cancel) {}
            } message: {
                Text(StudioNotificationsCopy.alert(studio.pushTopics))
            }
    }

    /// What is waiting to be asked. Nothing while the app isn't in front: coming back starts over.
    private var due: StudioNotificationsRule.Step {
        guard scenePhase == .active, !push.isAsking, !showsAlert else { return .nothing }
        return step(inTheWay: false)
    }

    private var alertHolds: Bool {
        StudioNotificationsRule.alertHolds(status: push.systemStatus, getsPushes: !studio.pushTopics.isEmpty, inStudio: studio.isInStudio)
    }

    private func step(inTheWay: Bool) -> StudioNotificationsRule.Step {
        let topics: Set<StudioPushTopic> = studio.isInStudio ? studio.pushTopics : studio.anyPushTopics
        return StudioNotificationsRule.step(
            status: push.systemStatus, canOpenStudio: studio.canOpenStudio, getsPushes: !topics.isEmpty, inStudio: studio.isInStudio,
            askedAt: push.studioAskedAt, now: Date().timeIntervalSince1970, inTheWay: inTheWay
        )
    }

    private func askOnceQuiet() async {
        var screen = StudioQuietScreen()
        while !Task.isCancelled {
            try? await Task.sleep(for: StudioQuietScreen.interval)
            guard !Task.isCancelled, screen.look(at: place, inTheWay: inTheWay) else { continue }
            switch step(inTheWay: false) {
            case .systemPopup:
                // Its own task: this one ends as soon as the popup is up (the app is no longer active).
                Task { @MainActor in await NotificationsPermission.request() }
            case .alert:
                push.noteStudioAsk()
                showsAlert = true
            case .nothing:
                break
            }
            return
        }
    }

    /// The screen in front; moving on starts the wait again.
    private var place: String {
        studio.isInStudio
            ? "studio/\(studio.selectedTab.rawValue)/\(studio.depth)"
            : "shop/\(router.selectedTab.rawValue)/\(router.depth)"
    }

    /// Typing, a system prompt, what the root puts over the app (sign-in, "What brings you to Yard?",
    /// the soft prompt, Yard Admin), any sheet, cover, alert or web page a screen opened, checkout and
    /// Welcome.
    private var inTheWay: Bool {
        if isTyping || UIApplication.shared.applicationState != .active { return true }
        if RootCover.isUp(router: router, session: session, studio: studio) { return true }
        if let path = ScreenWatch.shared.frontPath, path.hasPrefix("/checkout") || path == QualityPath.welcome { return true }
        let windows: [UIWindow] = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap { $0.windows }
        return windows.contains { $0.rootViewController?.presentedViewController != nil }
    }
}

// MARK: - Banner

/// The top of Studio Home and Orders: "Turn on notifications…" while they're off, else courier pickup
/// (`StudioCourierReadyBanner`).
@MainActor
struct StudioTopBanner: View {
    @Environment(StudioStore.self) private var studio

    private let push = YardPushCenter.shared

    var body: some View {
        switch banner {
        case .notifications:
            StudioNotificationsBannerCard(
                topics: studio.pushTopics,
                onOpen: {
                    Haptics.selection()
                    Task { @MainActor in await push.turnOn() }
                },
                onDismiss: {
                    Haptics.selection()
                    studio.notificationsBannerClosed = true
                }
            )
            .transition(.opacity.combined(with: .move(edge: .top)))
        case .courier:
            StudioCourierReadyBanner()
        case .nothing:
            EmptyView()
        }
    }

    private var banner: StudioNotificationsRule.Banner {
        StudioNotificationsRule.banner(
            status: push.systemStatus, getsPushes: !studio.pushTopics.isEmpty, isClosed: studio.notificationsBannerClosed,
            askedAt: push.studioAskedAt, now: Date().timeIntervalSince1970
        )
    }
}

/// The banner's look, without the store (previews, snapshots).
struct StudioNotificationsBannerCard: View {
    let topics: Set<StudioPushTopic>
    var onOpen: () -> Void
    var onDismiss: () -> Void

    var body: some View {
        StudioBannerCard(icon: .bell, title: StudioNotificationsCopy.banner(topics), cta: StudioNotificationsCopy.turnOn, onOpen: onOpen, onDismiss: onDismiss)
    }
}

#Preview("Notifications banner — dark") {
    VStack(spacing: Spacing.m) {
        StudioNotificationsBannerCard(topics: StudioPushTopic.of(role: "owner"), onOpen: {}, onDismiss: {})
        StudioNotificationsBannerCard(topics: StudioPushTopic.of(role: "finance"), onOpen: {}, onDismiss: {})
    }
    .padding()
    .yardScreenBackground()
    .preferredColorScheme(.dark)
}

#Preview("Notifications banner — light") {
    StudioNotificationsBannerCard(topics: StudioPushTopic.of(role: "owner"), onOpen: {}, onDismiss: {})
        .padding()
        .yardScreenBackground()
        .preferredColorScheme(.light)
}
