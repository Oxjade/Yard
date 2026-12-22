import Foundation
import Observation
import SwiftUI
import UIKit

/// What `AdminStore` needs from outside: the private browser window and the session calls. The tests
/// pass their own, so no browser opens and nothing is sent.
struct AdminGateway {
    /// The https callback needs iOS 17.4.
    var isSupported: Bool
    var makeWebSession: @MainActor () -> any AdminWebSession
    /// (code, verifier) → the admin who signed in; nil when the answer carries no profile.
    var exchange: (String, String) async throws -> AdminProfile?
    /// The admin session on this device; nil when there is none.
    var currentAdmin: () async throws -> AdminProfile?
    var signOut: () async -> Void

    static var live: AdminGateway {
        AdminGateway(
            isSupported: AdminHandoff.isSupportedHere,
            makeWebSession: { AdminWebAuthSession() },
            exchange: { code, verifier in try await AdminAPI.exchange(code: code, verifier: verifier).profile },
            currentAdmin: { try await AdminAPI.currentAdmin() },
            signOut: { await AdminAPI.signOut() }
        )
    }
}

/// Admin mode state: whether this device holds an admin session, the admin's profile and the pages
/// it may open, and whether Admin is showing.
///
/// Yard admins are separate accounts (`users.kind = "admin"`) that sign in on the website with the
/// Control Center's own sign-in (password + authenticator code) and come back through the site's
/// https callback `/app/admin/complete` (AdminHandoff; iOS 17.4+); the app never asks for their
/// password. Nothing in the app shows Admin: it opens only from the `yard://admin` link (or "Sign in
/// to Yard Admin" after the shopper sign-in refused a team account). There is no sign-in screen:
/// without a session, Yard's sign-in page opens at once in a private browser window over whatever is
/// on screen (the owner's decision), and Admin shows only once the server confirms an admin account.
@Observable
@MainActor
final class AdminStore {
    static let shared = AdminStore()

    private(set) var profile: AdminProfile?
    /// Only ever true with a `profile`.
    var isPresented: Bool = false
    /// How the last open ended, when there is something to say (`AdminPresenter` shows it).
    private(set) var notice: AdminNotice?

    // Navigation: one stack per tab of the floating bar (Home, the role's queues, Me).
    private(set) var selectedTab: AdminTab = .home
    private(set) var paths: [AdminTab: [AdminRoute]] = [:]
    /// Home's queue counts (the card, the rows and the bar's badges). Memory only.
    private(set) var queues: AdminQueueSnapshot?
    /// Cards closed on Home (by id). Memory only.
    private(set) var dismissedCards: Set<String> = []
    /// Home's last figures, kept while Admin is closed. Memory only, forgotten with the session.
    private(set) var home: AdminHomeModel = AdminHomeModel()

    private let gateway: AdminGateway
    /// The sign-in under way: there is only ever one.
    @ObservationIgnored private var signIn: (id: UUID, session: any AdminWebSession)?
    /// Counts sessions, so an answer that belongs to an earlier one can't end this one.
    @ObservationIgnored private var sessionNumber: Int = 0
    /// The server has accepted the session since Admin last opened.
    @ObservationIgnored private var isConfirmed: Bool = false
    @ObservationIgnored private var signsInAfterClosing: Bool = false
    /// Bumped after a change so open lists reload.
    private(set) var dataVersion: Int = 0

    init(defaults: UserDefaults = .standard, gateway: AdminGateway = .live) {
        self.gateway = gateway
        // Nothing about Admin is kept on the phone: clear the email an earlier build saved, and the
        // admin cookie earlier builds kept in the shared (on-disk) cookie jar.
        defaults.removeObject(forKey: "yard.admin.email")
        YardCookies.delete(named: YardCookies.adminNames, from: HTTPCookieStorage.shared)
    }

    var isSignedIn: Bool { profile != nil }
    var pages: [AdminPage] { AdminPage.visible(for: profile) }
    /// The floating bar's tabs for this role (at most five).
    var tabs: [AdminTab] { AdminTab.tabs(for: pages) }
    /// The role reads the platform overview (Home's money figure and the Orders card).
    var readsOverview: Bool { profile?.permissions.contains("abuse.view") == true }

    func can(_ page: AdminPage) -> Bool { pages.contains(page) }

    // MARK: Opening

    /// Opens Admin (`yard://admin`, or "Sign in to Yard Admin").
    func present() {
        Task { await openAdmin() }
    }

    /// With a session: Admin Home. Without one: Yard's sign-in page, then Admin Home once it
    /// succeeds. While that page is open, opening again does nothing.
    func openAdmin() async {
        guard profile != nil else {
            if signIn == nil { await signInOnWebsite() }
            return
        }
        signsInAfterClosing = false
        // Already open (a second yard://admin): back to Home, which reloads.
        if isPresented { bumpData() } else { isConfirmed = false }
        resetNavigation()
        isPresented = true
    }

    /// Home's Close.
    func dismiss() {
        isPresented = false
    }

    /// The Admin cover has gone. It closed on a session that had ended before it opened: there is
    /// nothing to be told, sign in now.
    func didClose() {
        guard signsInAfterClosing else { return }
        signsInAfterClosing = false
        present()
    }

    // MARK: Website sign-in

    /// One sign-in: a fresh verifier, the private browser window, the code exchanged for a session.
    /// Whatever stops it, Admin doesn't open and a notice says why.
    private func signInOnWebsite() async {
        guard gateway.isSupported else {
            notice = AdminNotice(AdminHandoff.updateMessage, style: .error)
            return
        }
        let verifier = StudioPKCE.makeVerifier()
        guard let url = AdminHandoff.startURL(challenge: StudioPKCE.challenge(for: verifier)),
              let host = AdminHandoff.callbackHost()
        else {
            notice = AdminNotice(AdminHandoff.fallbackMessage, style: .error)
            return
        }
        let session = gateway.makeWebSession()
        let id = UUID()
        signIn = (id: id, session: session)
        var exchanging = false
        do {
            let callbackURL = try await session.run(url, callbackHost: host)
            guard signIn?.id == id else { return }
            exchanging = true
            let admin = try await exchange(callbackURL, verifier: verifier)
            guard signIn?.id == id else {
                // Called off while the code was being exchanged: the session it opened goes too.
                if profile == nil { await gateway.signOut() }
                return
            }
            signIn = nil
            notice = nil
            didSignIn(admin)
            isPresented = true
        } catch {
            guard signIn?.id == id else {
                // The exchange can have opened a session before it failed.
                if exchanging, profile == nil { await gateway.signOut() }
                return
            }
            signIn = nil
            notice = AdminHandoff.notice(for: error, host: host)
        }
    }

    /// The page ended on `url` (its completion handler only: the same https link arriving as a
    /// Universal Link never gets here, and the retired `yard://admin/complete` never parses).
    private func exchange(_ url: URL, verifier: String) async throws -> AdminProfile {
        guard let callback = AdminHandoffCallback.parse(url) else {
            throw AdminSignInRefusal(message: AdminHandoff.fallbackMessage)
        }
        guard callback.isSuccess, let code = callback.code else {
            throw AdminSignInRefusal(message: callback.failureMessage)
        }
        // Stays until the answer replaces or clears it.
        notice = AdminNotice(AdminHandoff.workingMessage, style: .info, duration: 15)
        do {
            if let admin = try await gateway.exchange(code, verifier) { return admin }
        } catch let error as APIError where error.status == 400 || error.code == "invalid_code" {
            throw AdminSignInRefusal(message: AdminHandoff.failureMessage(result: "expired"))
        }
        if let admin = try await gateway.currentAdmin() { return admin }
        throw AdminSignInRefusal(message: AdminHandoff.fallbackMessage)
    }

    /// Closes the sign-in page, if it is open, without a word.
    private func cancelSignIn() {
        guard let current = signIn else { return }
        signIn = nil
        notice = nil
        current.session.cancel()
    }

    // MARK: Session

    /// The server confirmed `admin`: a new session, with nothing kept from an earlier one.
    func didSignIn(_ admin: AdminProfile) {
        forgetSession()
        profile = admin
        isConfirmed = true
    }

    /// Re-reads GET /api/session › admin (cheap; called when Admin appears).
    func refresh() async {
        let number = sessionNumber
        do {
            let admin = try await gateway.currentAdmin()
            guard number == sessionNumber else { return }
            if let admin {
                profile = admin
                isConfirmed = true
                keepSelectedTabValid()
            } else {
                sessionEnded()
            }
        } catch {
            // Offline or the session endpoint failed: keep what we know.
        }
    }

    /// The admin session is gone on the server (a 401 from an admin call): Admin closes and says so.
    func sessionEnded() {
        let wasPresented = isPresented
        forgetSession()
        AdminAPI.forgetSessionCookie()
        guard wasPresented else { return }
        isPresented = false
        if isConfirmed {
            notice = AdminNotice(AdminHandoff.signedOutMessage, style: .info)
        } else {
            // It had ended before Admin opened: the same as opening without one.
            signsInAfterClosing = true
        }
    }

    /// The person's own sign-out: on the server, and always locally (even when the server can't be
    /// reached). Admin closes without a word.
    func signOut() async {
        // From here on a 401 is this sign-out, not a session that ended by itself.
        sessionNumber += 1
        await gateway.signOut()
        forgetSession()
        isPresented = false
    }

    /// The shopper signed out: Admin signs out too, and closes.
    func shopperSignedOut() async {
        cancelSignIn()
        await signOut()
    }

    private func forgetSession() {
        sessionNumber += 1
        profile = nil
        queues = nil
        home = AdminHomeModel()
        resetNavigation()
    }

    // MARK: Navigation

    /// The open tab's stack depth (the bar shows only at a tab's root).
    var depth: Int { paths[selectedTab]?.count ?? 0 }

    /// Picks a tab; picking the open tab again goes back to its root.
    func select(_ tab: AdminTab) {
        if tab == selectedTab {
            paths[tab] = []
        } else {
            selectedTab = tab
        }
    }

    /// Pushes onto the open tab's stack.
    func push(_ route: AdminRoute) {
        paths[selectedTab, default: []].append(route)
    }

    /// Goes back one screen on the open tab.
    func pop() {
        guard var path = paths[selectedTab], !path.isEmpty else { return }
        path.removeLast()
        paths[selectedTab] = path
    }

    /// Switches to `tab` and shows `route` there.
    func show(_ route: AdminRoute, in tab: AdminTab) {
        selectedTab = tab
        paths[tab] = [route]
    }

    /// A tab's stack (the NavigationStack's binding writes it back).
    func setPath(_ path: [AdminRoute], for tab: AdminTab) {
        paths[tab] = path
    }

    /// Opens an admin page: its tab when it has one in the bar, else pushed on the open tab.
    func open(_ page: AdminPage) {
        if let tab = AdminTab.destination(for: page, in: tabs) {
            selectedTab = tab
        } else {
            push(.page(page))
        }
    }

    /// The count on a tab's badge (0 hides it).
    func badge(for tab: AdminTab) -> Int {
        queues?.badge(for: tab) ?? 0
    }

    func setQueues(_ snapshot: AdminQueueSnapshot) {
        if queues != snapshot { queues = snapshot }
    }

    /// Closes Home's card until Admin opens again.
    func dismissCard(_ id: String) {
        dismissedCards.insert(id)
    }

    /// Back to Home with every stack empty and its closed cards forgotten: on open, sign-in, sign-out
    /// and session end. Home's figures and counts stay until the session goes.
    private func resetNavigation() {
        selectedTab = .home
        paths = [:]
        dismissedCards = []
    }

    /// A role change (session refresh) can take the open tab away: back to Home then.
    private func keepSelectedTabValid() {
        if !tabs.contains(selectedTab) {
            selectedTab = .home
            paths = [:]
        }
    }

    func bumpData() {
        dataVersion &+= 1
    }

    /// Runs an admin call; a 401 means the admin session is gone (12 h idle): Admin closes.
    func call<T>(_ operation: () async throws -> T) async throws -> T {
        let number = sessionNumber
        do {
            let value = try await operation()
            if number == sessionNumber { isConfirmed = true }
            return value
        } catch let error as APIError where error.status == 401 {
            if number == sessionNumber { sessionEnded() }
            throw APIError(status: 401, code: "signed_out", message: AdminHandoff.signedOutMessage)
        }
    }
}

/// How Admin is reached (unit-tested). No switch shows anywhere: Admin opens only from
/// `yard://admin`, and only past the admin sign-in on the website (password + authenticator code).
enum AdminEligibility {
    /// `yard://admin` (and `yard://studio/admin`) opens Admin. Never the retired
    /// hand-off `yard://admin/complete` (ignored).
    static func isAdminLink(_ url: URL) -> Bool {
        guard url.scheme == "yard", !AdminHandoffCallback.isRetired(url) else { return false }
        var parts = url.pathComponents.filter { $0 != "/" }
        if let host = url.host, !host.isEmpty { parts.insert(host, at: 0) }
        return parts.first == "admin" || (parts.first == "studio" && parts.dropFirst().first == "admin")
    }

    /// `https://<site>/app/admin/complete…` (the website admin sign-in coming back) or the retired
    /// `yard://admin/complete…`. The https one is accepted only from the web session
    /// (`AdminStore.openAdmin`); arriving as a link (Universal Link or URL), either is ignored.
    static func isAdminHandoff(_ url: URL, base: URL = Config.baseURL) -> Bool {
        AdminHandoffCallback.matches(url, base: base) || AdminHandoffCallback.isRetired(url)
    }
}

/// Screens pushed inside Admin.
enum AdminRoute: Hashable, Sendable {
    case page(AdminPage)
    case onboardWebsite
    case onboardByHand
    case claim(brandId: String)
    case payout(id: String)
    case supportCase(id: String)
    case user(id: String, name: String)
}

extension View {
    /// Presents Admin full screen whenever `AdminStore.shared.isPresented`, and shows its notices as
    /// toasts (attached once at the root).
    @MainActor
    func adminPresenter() -> some View {
        modifier(AdminPresenter())
    }
}

@MainActor
private struct AdminPresenter: ViewModifier {
    @State private var admin = AdminStore.shared
    @Environment(ToastCenter.self) private var toast
    @Environment(Router.self) private var router

    func body(content: Content) -> some View {
        @Bindable var admin = admin
        content
            .fullScreenCover(isPresented: $admin.isPresented, onDismiss: { admin.didClose() }) {
                AdminRootView()
                    .environment(admin)
                    .yardToastHost(toast)
                    .environment(\.yardIconSet, .yard)
                    .adminPrivacyCover()
            }
            // The root shows one sheet or cover at a time: Admin takes the place of its sheet (shopper
            // sign-in) instead of waiting behind it.
            .onChange(of: admin.isPresented) { _, isPresented in
                if isPresented, router.sheet != nil { router.dismissSheet() }
            }
            .onChange(of: admin.notice) { old, new in
                if let new {
                    toast.show(new.message, style: new.style, duration: new.duration)
                    UIAccessibility.post(notification: .announcement, argument: new.message)
                    if new.style == .error { Haptics.error() }
                } else if let old, toast.current?.message == old.message {
                    toast.dismiss()
                }
            }
    }
}

extension View {
    /// Hides Admin behind a plain cover whenever the scene isn't active (the app switcher's
    /// snapshot, Control Centre pulled down), so payouts, users and claim links don't show there.
    @MainActor
    func adminPrivacyCover() -> some View {
        modifier(AdminPrivacyCover())
    }
}

@MainActor
private struct AdminPrivacyCover: ViewModifier {
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content.overlay {
            if scenePhase != .active {
                ZStack {
                    Color.yard.bg
                    YardIconView(.lockSimple, size: 32)
                        .foregroundStyle(Color.yard.ink2)
                }
                .ignoresSafeArea()
                .accessibilityHidden(true)
            }
        }
    }
}
