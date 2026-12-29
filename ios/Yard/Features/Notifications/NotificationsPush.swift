import SwiftUI
import UIKit
import UserNotifications
import Observation

// Push notifications: permission, APNs registration, device-token storage, tap routing.
//
// Wiring (foundation adds TWO lines to App/YardApp.swift):
//
//   @UIApplicationDelegateAdaptor(YardPushAppDelegate.self) private var pushDelegate   // in YardApp
//   .yardPushNotifications()      // on RootView(), after the .environment(...) calls
//
// The modifier needs Router, FollowStore and SessionStore from the environment, so it must sit
// below the `.environment(...)` calls (anywhere after them in the modifier chain is fine).
//
// Device registration (docs/APP.md › Push notifications): `POST /api/devices { platform: "ios",
// token, appVersion, studio }` once signed in, `DELETE /api/devices { token }` before sign-out.
// `studio: true` when the account can open Studio, so the device also gets Studio pushes.
// The token sent is the APNs device token (hex); the server sends iOS notifications straight to
// APNs (alert pushes, topic = the bundle id) with `url`, `kind`, `id` and, for Studio, `scope`,
// `brandId`, `link` at the top level of the payload (docs/APP.md › Push notifications).

// MARK: - Permission

/// Asks shoppers for notification permission at good moments (never on launch):
/// after the first follow (automatic, via `.yardPushNotifications()`), after they
/// set a drop reminder (`NotificationsPermission.didSetDropReminder()`, for the Drops screen), and
/// after a successful order (`OrderConfirmationView`, `YardPushCenter.PrimingReason.order`).
/// Once notifications are allowed, the same sheet asks once ever about Offers & picks
/// (`YardPushCenter.PrimingReason.offers`, after a follow that makes two or more).
///
/// Sellers get the system popup by itself instead, soon after the app opens, and hear in Studio when
/// notifications are off (`StudioNotificationsHost`, Features/Studio/StudioNotifications.swift).
@MainActor
enum NotificationsPermission {
    /// The current system authorization status.
    static func status() async -> UNAuthorizationStatus {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        return settings.authorizationStatus
    }

    /// True while the system prompt has never been shown.
    static func canAsk() async -> Bool {
        await status() == .notDetermined
    }

    /// Shows the system prompt (only does anything while `.notDetermined`) and registers for
    /// remote notifications when allowed. Returns whether notifications are allowed.
    @discardableResult
    static func request() async -> Bool {
        let push = YardPushCenter.shared
        let current = await push.refreshStatus()
        switch current {
        case .authorized, .provisional, .ephemeral:
            UIApplication.shared.registerForRemoteNotifications()
            return true
        case .denied:
            return false
        case .notDetermined:
            break
        @unknown default:
            break
        }
        push.isAsking = true
        defer { push.isAsking = false }
        let answer: Bool? = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound])
        let granted: Bool = answer ?? false
        if granted {
            UIApplication.shared.registerForRemoteNotifications()
        } else {
            push.noteStudioAsk()
        }
        await push.refreshStatus()
        return granted
    }

    /// Call after the shopper turns on a drop reminder: offers notifications if never asked.
    static func didSetDropReminder() {
        YardPushCenter.shared.offerPermission(reason: .dropReminder(nil))
    }

    /// Call after a drop reminder with the drop name for nicer wording.
    static func didSetDropReminder(dropName: String) {
        YardPushCenter.shared.offerPermission(reason: .dropReminder(dropName))
    }

    /// Opens Yard's notifications page in the Settings app: once refused, only that switch turns
    /// them on.
    static func openNotificationSettings() {
        if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
            UIApplication.shared.open(url)
        }
    }
}

// MARK: - Push center (shared state between the app delegate and SwiftUI)

@Observable
@MainActor
final class YardPushCenter {
    static let shared = YardPushCenter()

    /// UserDefaults key holding the APNs device token as lowercase hex.
    nonisolated static let tokenDefaultsKey = "yard.push.apnsToken"
    /// UserDefaults key: when the soft prompt was last dismissed with "Not now".
    nonisolated static let declinedAtDefaultsKey = "yard.push.softPromptDeclinedAt"
    /// How long "Not now" keeps the soft prompt away (7 days).
    nonisolated static let notNowCooldown: TimeInterval = 7 * 86_400
    /// UserDefaults key: when the one-time Offers & picks prompt was shown. It is never shown again.
    nonisolated static let offersAskedDefaultsKey = "yard.push.offersPromptAskedAt"
    /// UserDefaults key: when the Offers & picks prompt was answered "Not now" (offers stay off,
    /// and it is never asked again).
    nonisolated static let offersDeclinedDefaultsKey = "yard.push.offersPromptDeclinedAt"
    /// The Offers & picks prompt waits for a follow that leaves the shopper following this many
    /// brands (their second follow), so it never comes with the first session's first tap.
    nonisolated static let offersMinimumFollows: Int = 2
    /// UserDefaults key: when a seller was last asked on this phone (Studio's "Notifications are off"),
    /// or last said no (the system popup refused, or switched off in the phone's settings).
    nonisolated static let studioAskedAtDefaultsKey = "yard.push.studioAskedAt"

    enum PrimingReason: Equatable {
        case follow
        case dropReminder(String?)
        /// After a successful order (the order confirmation screen).
        case order
        /// The one-time Offers & picks opt-in. Notifications are already allowed: "Yes" switches
        /// `inApp.offers` on (`offersSource: "prompt"`), it never shows the system prompt.
        case offers
    }

    /// The APNs device token (hex) once registered.
    private(set) var deviceToken: String?
    /// The last registration error, if any (simulator without push entitlement, etc.).
    private(set) var registrationError: String?
    /// A notification href the user tapped, waiting for the UI to route it.
    var pendingHref: String?
    /// A tapped Studio push (`data.scope == "studio"`): its link and brand, waiting for the UI.
    var pendingStudio: StudioPushTap?
    /// Whether this account can open Studio (sent as `studio` when registering the device).
    private(set) var studioCapable: Bool = false
    /// Studio asks this account by itself (`StudioNotificationsHost`), so the soft prompt doesn't.
    @ObservationIgnored private(set) var studioAsks: Bool = false
    /// What was last registered, so it isn't re-sent on every foreground.
    @ObservationIgnored private var registration = PushRegistration()
    /// The registration on its way; the next one waits for it.
    @ObservationIgnored private var upload: Task<Void, Never>?
    /// What the system allows, nil until it is read: on launch, on every return to the app and after
    /// the system popup. What Studio shows about it changes by itself.
    private(set) var systemStatus: UNAuthorizationStatus?
    /// The system popup is up.
    fileprivate(set) var isAsking: Bool = false
    /// Seconds since 1970 (`studioAskedAtDefaultsKey`), 0 when never.
    private(set) var studioAskedAt: TimeInterval = 0
    /// The soft prompt ("Get drop alerts?") shown before the system prompt, or the Offers & picks ask.
    var primingReason: PrimingReason?
    /// The last reason shown: the sheet keeps its copy and height while it slides away.
    private(set) var presentedReason: PrimingReason = .follow

    private let defaults: UserDefaults
    /// `POST /api/devices`.
    private let send: (YardDeviceBody) async throws -> Void
    /// `DELETE /api/devices`.
    private let remove: (YardDeviceTokenBody) async throws -> Void

    /// `shared` is the app's; the tests make their own.
    init(
        defaults: UserDefaults = .standard,
        send: @escaping (YardDeviceBody) async throws -> Void = { body in try await APIClient.shared.send(.post, "/api/devices", body: body) },
        remove: @escaping (YardDeviceTokenBody) async throws -> Void = { body in try await APIClient.shared.send(.delete, "/api/devices", body: body) }
    ) {
        self.defaults = defaults
        self.send = send
        self.remove = remove
        deviceToken = defaults.string(forKey: Self.tokenDefaultsKey)
        studioAskedAt = defaults.double(forKey: Self.studioAskedAtDefaultsKey)
    }

    // What the system allows

    @discardableResult
    func refreshStatus() async -> UNAuthorizationStatus {
        let status: UNAuthorizationStatus = await NotificationsPermission.status()
        noteStatus(status)
        return status
    }

    func noteStatus(_ status: UNAuthorizationStatus, now: TimeInterval = Date().timeIntervalSince1970) {
        // They said no just now: "Don't Allow", whoever showed the popup (a drop reminder does too), or
        // switched off in the phone's settings. A first read that says no is an old answer.
        if let before = systemStatus, before != .denied, status == .denied { noteStudioAsk(now: now) }
        if status != systemStatus { systemStatus = status }
    }

    /// Asked, or told no, now: Studio doesn't bring it up again for 7 days.
    func noteStudioAsk(now: TimeInterval = Date().timeIntervalSince1970) {
        studioAskedAt = now
        defaults.set(now, forKey: Self.studioAskedAtDefaultsKey)
    }

    /// "Turn on" in Studio (the banner, the alert, Me): the system popup while it can still come up,
    /// else Yard's notifications page in the Settings app.
    func turnOn() async {
        if await refreshStatus() == .denied {
            NotificationsPermission.openNotificationSettings()
        } else {
            await NotificationsPermission.request()
        }
    }

    // Tokens

    func didRegister(deviceToken data: Data) {
        let hex = data.map { String(format: "%02x", $0) }.joined()
        registrationError = nil
        if hex != deviceToken {
            deviceToken = hex
            defaults.set(hex, forKey: Self.tokenDefaultsKey)
        }
        Task { @MainActor in await self.uploadTokenIfPossible() }
    }

    func didFailToRegister(_ error: Error) {
        registrationError = error.localizedDescription
    }

    /// Sends the device token to Yard (`POST /api/devices`, needs the shopper session: nothing is
    /// sent while signed out). Called on sign-in, on a new token and when Studio access changes. One
    /// at a time, so one sent before Studio access was known never lands after the one with it.
    func uploadTokenIfPossible() async {
        while let running = upload { await running.value }
        guard let token = deviceToken, !token.isEmpty else { return }
        guard let entry = registration.next(token: token, studio: studioCapable) else { return }
        let task: Task<Void, Never> = Task { @MainActor in
            await self.register(entry)
            self.upload = nil
        }
        upload = task
        await task.value
    }

    private func register(_ entry: PushRegistration.Entry) async {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        do {
            try await send(YardDeviceBody(platform: "ios", token: entry.token, appVersion: version, studio: entry.studio))
            registration.sent(entry)
        } catch {
            // Offline, or the session has ended: tried again on the next foreground or sign-in.
        }
    }

    /// Someone signed in (or nobody is any more): the phone is registered for them, also when an
    /// earlier session ended without a sign-out and the token is the same.
    func accountChanged(to accountId: String?) async {
        registration.account(accountId)
        guard accountId != nil else { return }
        await uploadTokenIfPossible()
    }

    /// Studio access changed for the signed-in account: re-register with `studio`. `asks`: Studio
    /// sends this account pushes, so it is asked for notifications there and not by the soft prompt.
    func setStudioCapable(_ capable: Bool, asks: Bool = false) {
        studioAsks = capable && asks
        guard capable != studioCapable else { return }
        studioCapable = capable
        if capable {
            Task { @MainActor in await self.uploadTokenIfPossible() }
        }
    }

    /// `DELETE /api/devices { token }`: call before signing out (it needs the session). It is the last
    /// thing sent: nothing registers from here until `accountChanged` names someone, and a registration
    /// on its way lands first, or is cut off after `limit` so a dead network doesn't hold up signing out.
    func unregisterDevice(waitingUpTo limit: Duration = .seconds(3)) async {
        registration.account(nil)
        if let running = upload {
            let cutOff: Task<Void, Never> = Task { @MainActor in
                try? await Task.sleep(for: limit)
                running.cancel()
            }
            await running.value
            cutOff.cancel()
        }
        guard let token = deviceToken, !token.isEmpty else { return }
        try? await remove(YardDeviceTokenBody(token: token))
    }

    // Soft prompt

    /// Offers notifications (soft prompt, then the system one) if the system has never asked and
    /// the shopper didn't say "Not now" in the last 7 days. Never to a seller: they get the system
    /// popup by itself (`studioAsks`).
    func offerPermission(reason: PrimingReason) {
        Task { @MainActor in
            let status: UNAuthorizationStatus = await NotificationsPermission.status()
            let declinedAt: TimeInterval = self.defaults.double(forKey: Self.declinedAtDefaultsKey)
            let now: TimeInterval = Date().timeIntervalSince1970
            guard Self.shouldOffer(status: status, declinedAt: declinedAt, now: now, studioAsks: self.studioAsks) else { return }
            self.present(reason)
        }
    }

    private func present(_ reason: PrimingReason) {
        presentedReason = reason
        primingReason = reason
    }

    /// The soft prompt's rule, for every reason: only while the system prompt has never been shown
    /// (allowed, denied or provisional → never), not within 7 days of "Not now", and never when
    /// Studio asks (`studioAsks`).
    /// `declinedAt` and `now` are seconds since 1970; `declinedAt` is 0 when never declined.
    nonisolated static func shouldOffer(status: UNAuthorizationStatus, declinedAt: TimeInterval, now: TimeInterval, studioAsks: Bool = false) -> Bool {
        guard status == .notDetermined, !studioAsks else { return false }
        if declinedAt > 0 && now - declinedAt < Self.notNowCooldown { return false }
        return true
    }

    /// "Turn on notifications" (the system prompt), or "Yes" on Offers & picks (switches offers on;
    /// `toast` says how that went).
    func acceptPriming(toast: ToastCenter? = nil) {
        let reason = primingReason
        primingReason = nil
        if reason == .offers {
            Task { @MainActor in await self.switchOffersOn(toast: toast) }
            return
        }
        Task { @MainActor in
            _ = await NotificationsPermission.request()
        }
    }

    /// "Not now" (or the sheet swiped away). Notifications: asked again after 7 days at the next
    /// moment. Offers & picks: the decline is recorded and it is never asked again.
    func declinePriming() {
        let reason = primingReason
        primingReason = nil
        let now: TimeInterval = Date().timeIntervalSince1970
        if reason == .offers {
            defaults.set(now, forKey: Self.offersDeclinedDefaultsKey)
            return
        }
        defaults.set(now, forKey: Self.declinedAtDefaultsKey)
    }

    // Offers & picks prompt

    /// After a follow tap: asks once ever whether to switch on Offers & picks, when notifications
    /// are already allowed (the system prompt was answered yes, by the first follow's soft prompt or
    /// any other moment), the shopper now follows at least two brands, and offers are still off on
    /// the server (on from this app's Settings, the website or another phone → nothing to ask, and
    /// it is never asked). Offline or signed out: nothing happens and a later follow tries again.
    func offerOffers(followedCount: Int, isSignedIn: Bool) {
        guard isSignedIn else { return }
        Task { @MainActor in
            let status: UNAuthorizationStatus = await NotificationsPermission.status()
            guard Self.shouldOfferOffers(status: status, followedCount: followedCount, alreadyAsked: self.offersAsked, offersOn: false) else { return }
            let prefs: YouPreferences
            do {
                prefs = try await YouOffersAPI.preferences()
            } catch {
                return
            }
            let offersOn: Bool = prefs.inApp.offers ?? false
            if offersOn {
                self.defaults.set(Date().timeIntervalSince1970, forKey: Self.offersAskedDefaultsKey)
                return
            }
            // Re-checked after the request: another follow may have asked in the meantime.
            guard self.primingReason == nil,
                  Self.shouldOfferOffers(status: status, followedCount: followedCount, alreadyAsked: self.offersAsked, offersOn: offersOn)
            else { return }
            self.defaults.set(Date().timeIntervalSince1970, forKey: Self.offersAskedDefaultsKey)
            self.present(.offers)
        }
    }

    /// The Offers & picks prompt's rule (pure): once ever, never while offers are already on, only
    /// after a follow that leaves two or more followed brands, and only when notifications are
    /// allowed (authorized, provisional or ephemeral). Never asked, or denied → nothing: that's the
    /// notifications prompt's job (`shouldOffer`), and a "no" there is final.
    nonisolated static func shouldOfferOffers(status: UNAuthorizationStatus, followedCount: Int, alreadyAsked: Bool, offersOn: Bool) -> Bool {
        if alreadyAsked || offersOn { return false }
        if followedCount < Self.offersMinimumFollows { return false }
        switch status {
        case .authorized, .provisional, .ephemeral:
            return true
        case .notDetermined, .denied:
            return false
        @unknown default:
            return false
        }
    }

    /// True once this phone has shown the Offers & picks prompt (or recorded a "Not now").
    private var offersAsked: Bool {
        defaults.double(forKey: Self.offersAskedDefaultsKey) > 0 || defaults.double(forKey: Self.offersDeclinedDefaultsKey) > 0
    }

    /// "Yes" on Offers & picks: `PATCH { inApp: { offers: true }, offersSource: "prompt" }`.
    private func switchOffersOn(toast: ToastCenter?) async {
        do {
            _ = try await YouOffersAPI.set(true, source: .prompt)
            toast?.show("Offers & picks on. Switch them off any time in Settings.", style: .success)
        } catch {
            if let api = error as? APIError, api.isCancelled { return }
            toast?.show("Offers & picks weren't switched on. Try again in Settings › Notifications.", style: .error)
        }
    }

    // Taps

    /// Records a tapped push's destination. Payload contract (for the server, once it sends pushes):
    /// `{ "aps": { "alert": { "title", "body" } }, "href": "/you/orders/ord_1", "key": "<event key>" }`.
    func handleTap(userInfo: [AnyHashable: Any]) {
        // Studio push (docs/APP.md › Push for brands): `scope: "studio"`, `brandId`, `link`, `url`.
        if (userInfo["scope"] as? String) == "studio" {
            let raw = (userInfo["link"] as? String) ?? (userInfo["url"] as? String) ?? "yard://studio"
            let link = URL(string: raw).flatMap { StudioLink(url: $0) } ?? StudioLink(path: raw) ?? .home
            pendingStudio = StudioPushTap(link: link, brandId: userInfo["brandId"] as? String)
            return
        }
        if let url = userInfo["url"] as? String, !url.isEmpty, (userInfo["href"] as? String)?.isEmpty ?? true {
            pendingHref = url
            return
        }
        if let href = userInfo["href"] as? String, !href.isEmpty {
            pendingHref = href
        } else {
            pendingHref = "/notifications"
        }
    }
}

/// What the server has for this phone, so it is told once, and again when something changed: a new
/// token, Studio access, or who is signed in.
struct PushRegistration: Equatable, Sendable {
    struct Entry: Equatable, Sendable {
        let token: String
        let studio: Bool
        let accountId: String
    }

    private var accountId: String?
    private var last: Entry?

    init() {}

    /// Who is signed in now (nil: nobody). A change forgets what was sent.
    mutating func account(_ id: String?) {
        guard id != accountId else { return }
        accountId = id
        last = nil
    }

    /// What to send now; nil when the server already has it, or nobody is signed in to send it for.
    func next(token: String, studio: Bool) -> Entry? {
        guard let accountId else { return nil }
        let entry = Entry(token: token, studio: studio, accountId: accountId)
        return entry == last ? nil : entry
    }

    /// The server took it. An answer for someone who has left since doesn't count.
    mutating func sent(_ entry: Entry) {
        guard entry.accountId == accountId else { return }
        last = entry
    }
}

/// A tapped Studio push waiting to be opened.
struct StudioPushTap: Equatable, Sendable {
    let link: StudioLink
    let brandId: String?
}

/// POST /api/devices body.
struct YardDeviceBody: Encodable, Sendable {
    let platform: String
    let token: String
    let appVersion: String?
    let studio: Bool
}

/// DELETE /api/devices body.
struct YardDeviceTokenBody: Encodable, Sendable {
    let token: String
}

// MARK: - App delegate

/// Registers the notification-center delegate and receives the APNs token.
/// Attach with `@UIApplicationDelegateAdaptor(YardPushAppDelegate.self)` in `YardApp`.
@MainActor
final class YardPushAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        // Live Activities: the server may wake the app for an activity it started (push-to-start)
        // so the app can upload that activity's push token (Features/LiveActivity).
        Task { @MainActor in LiveActivityManager.shared.startObserving() }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        YardPushCenter.shared.didRegister(deviceToken: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        YardPushCenter.shared.didFailToRegister(error)
    }

    // Show banners while the app is open (the in-app list refreshes on its own).
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        let userInfo = response.notification.request.content.userInfo
        // Copy the string fields the router needs (the dictionary itself isn't Sendable).
        var fields: [String: String] = [:]
        for key in ["href", "url", "scope", "brandId", "link", "kind", "id"] {
            if let value = userInfo[key] as? String, !value.isEmpty { fields[key] = value }
        }
        Task { @MainActor in
            YardPushCenter.shared.handleTap(userInfo: fields)
        }
        completionHandler()
    }
}

// MARK: - SwiftUI hook

extension View {
    /// Push wiring for the root: re-registers when already allowed, offers notifications after
    /// the first follow, routes tapped pushes, and hosts the soft prompt and what sellers are asked
    /// (`StudioNotificationsHost`). Attach once, in YardApp.
    @MainActor
    func yardPushNotifications() -> some View {
        modifier(YardPushNotificationsModifier())
    }
}

@MainActor
private struct YardPushNotificationsModifier: ViewModifier {
    @Environment(Router.self) private var router
    @Environment(FollowStore.self) private var follows
    @Environment(SessionStore.self) private var session
    @Environment(StudioStore.self) private var studio
    @Environment(ToastCenter.self) private var toast
    @Environment(\.scenePhase) private var scenePhase

    private let center = YardPushCenter.shared

    func body(content: Content) -> some View {
        content
            .onChange(of: scenePhase, initial: true) { _, phase in
                // Apple recommends registering on every launch once allowed (tokens can change). On
                // every return too: notifications may have been allowed in Settings meanwhile, or the
                // last try didn't reach Yard. The answer uploads the token only when it has to.
                guard phase == .active else { return }
                Task { @MainActor in
                    let status = await center.refreshStatus()
                    if status == .authorized || status == .provisional || status == .ephemeral {
                        UIApplication.shared.registerForRemoteNotifications()
                    }
                }
            }
            .task(id: session.shopper?.id ?? "signed-out") {
                await center.accountChanged(to: session.shopper?.id)
            }
            .onChange(of: follows.followedIds) { oldValue, newValue in
                // A tap on Follow inserts exactly one id after the list has loaded; a load
                // happens while `isLoading` is true, so it never counts as a follow.
                guard follows.hasLoaded, !follows.isLoading else { return }
                guard newValue.count == oldValue.count + 1, oldValue.isSubset(of: newValue) else { return }
                center.offerPermission(reason: .follow)
                // Notifications already allowed: the one-time Offers & picks ask (two or more
                // follows). The two never both show: one needs "never asked", the other "allowed".
                center.offerOffers(followedCount: newValue.count, isSignedIn: session.isSignedIn)
            }
            .onChange(of: center.pendingStudio) { _, tap in
                guard let tap else { return }
                center.pendingStudio = nil
                if !studio.open(tap.link, brandId: tap.brandId) {
                    // E.g. "Your shop is ready": the brand isn't in this session yet. Re-read it.
                    Task { @MainActor in
                        await session.refresh()
                        studio.sync(shopper: session.shopper)
                        if !studio.open(tap.link, brandId: tap.brandId) {
                            router.show(.notifications, in: .you)
                        }
                    }
                }
            }
            .onChange(of: center.pendingHref) { _, href in
                guard let href else { return }
                center.pendingHref = nil
                route(href)
            }
            .sheet(isPresented: primingBinding) {
                let reason: YardPushCenter.PrimingReason = center.primingReason ?? center.presentedReason
                NotificationsPrimingSheet(
                    reason: reason,
                    onAccept: { center.acceptPriming(toast: toast) },
                    onDecline: { center.declinePriming() }
                )
                .yardSheet(detents: reason.sheetDetents, showsGrabber: true)
            }
            .modifier(StudioNotificationsHost())
    }

    private var primingBinding: Binding<Bool> {
        Binding<Bool>(
            get: { center.primingReason != nil && router.sheet == nil },
            set: { presented in
                if !presented && center.primingReason != nil {
                    center.declinePriming()
                }
            }
        )
    }

    private func route(_ href: String) {
        if href == "/notifications" {
            router.show(.notifications, in: .you)
            return
        }
        guard let route = NotificationsRouting.route(for: href) else {
            router.show(.notifications, in: .you)
            return
        }
        switch route {
        case .order, .orders, .conversation, .inbox, .support, .myDrops, .notifications:
            router.show(route, in: .you)
        default:
            router.show(route, in: .home)
        }
    }
}

// MARK: - Soft prompt

extension YardPushCenter.PrimingReason {
    /// The soft prompt's headline for this moment.
    var title: String {
        switch self {
        case .follow: return "Never miss a drop"
        case .dropReminder: return "Get your reminder"
        case .order: return "Get delivery updates?"
        case .offers: return "Want offers & picks?"
        }
    }

    /// The soft prompt's message for this moment.
    var message: String {
        switch self {
        case .follow:
            return "Turn on notifications for drops from the brands you follow, order updates and replies from brands."
        case .dropReminder(let name):
            if let name, !name.isEmpty {
                return "Turn on notifications so we can tell you the moment \(name) drops, plus order updates and replies from brands."
            }
            return "Turn on notifications so we can tell you the moment it drops, plus order updates and replies from brands."
        case .order:
            return "We'll tell you when your order ships, when it's close, and when it arrives."
        case .offers:
            // The server's rules (src/server/promos/rules.ts), stated plainly: opt-in, 1 a day and
            // 3 a week at most, quiet 22:00–08:00 Africa/Lagos, off again any time.
            return "New from brands you follow, drops, price and stock alerts, weekly picks. At most 1 a day and 3 a week, never 10pm–8am Lagos time. Off unless you say yes; switch off any time in Settings."
        }
    }

    /// The icon in the acid circle.
    var systemImage: String {
        switch self {
        case .follow, .dropReminder, .order: return "bell.badge"
        case .offers: return "sparkles"
        }
    }

    /// The primary button.
    var acceptTitle: String {
        switch self {
        case .follow, .dropReminder, .order: return "Turn on notifications"
        case .offers: return "Yes, send them"
        }
    }

    /// The primary button's icon.
    var acceptSystemImage: String {
        switch self {
        case .follow, .dropReminder, .order: return "bell"
        case .offers: return "checkmark"
        }
    }

    /// The sheet's height: half the screen for the notifications moments; Offers & picks states
    /// its rules, so it is taller.
    var sheetDetents: Set<PresentationDetent> {
        switch self {
        case .follow, .dropReminder, .order: return [.medium]
        case .offers: return [.fraction(0.75)]
        }
    }
}

/// "Never miss a drop" / "Get delivery updates?" — shown to shoppers right after the first follow, a
/// drop reminder or a successful order, before the system prompt, so the one-time system dialog
/// appears when it makes sense (sellers get that dialog by itself). Also the one-time "Want offers &
/// picks?" ask (`.offers`).
private struct NotificationsPrimingSheet: View {
    let reason: YardPushCenter.PrimingReason
    let onAccept: () -> Void
    let onDecline: () -> Void

    var body: some View {
        VStack(spacing: Spacing.l) {
            Image(systemName: reason.systemImage)
                .font(.system(size: 30, weight: .semibold))
                .foregroundStyle(Color.yard.onAcid)
                .frame(width: 72, height: 72)
                .background(Color.yard.acid, in: Circle())
                .accessibilityHidden(true)
                .padding(.top, Spacing.xl)

            VStack(spacing: Spacing.s) {
                Text(reason.title).yardDisplay(34)
                    .foregroundStyle(Color.yard.ink)
                    .multilineTextAlignment(.center)
                Text(reason.message)
                    .font(.yardBody)
                    .foregroundStyle(Color.yard.ink2)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Spacer(minLength: 0)

            VStack(spacing: Spacing.s) {
                YardButton(reason.acceptTitle, systemImage: reason.acceptSystemImage, style: .primary, action: onAccept)
                YardButton("Not now", style: .ghost, action: onDecline)
            }
        }
        .padding(.horizontal, Spacing.gutter)
        .padding(.bottom, Spacing.l)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.yard.bg.ignoresSafeArea())
    }
}

#Preview("Push soft prompt — dark") {
    NotificationsPrimingSheet(reason: .follow, onAccept: {}, onDecline: {})
        .preferredColorScheme(.dark)
}

#Preview("Push soft prompt — light") {
    NotificationsPrimingSheet(reason: .dropReminder("Night Shift"), onAccept: {}, onDecline: {})
        .preferredColorScheme(.light)
}

#Preview("Push soft prompt, order — dark") {
    NotificationsPrimingSheet(reason: .order, onAccept: {}, onDecline: {})
        .preferredColorScheme(.dark)
}

#Preview("Offers & picks prompt — dark") {
    NotificationsPrimingSheet(reason: .offers, onAccept: {}, onDecline: {})
        .preferredColorScheme(.dark)
}

#Preview("Offers & picks prompt — light") {
    NotificationsPrimingSheet(reason: .offers, onAccept: {}, onDecline: {})
        .preferredColorScheme(.light)
}
