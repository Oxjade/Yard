import Foundation
import Observation
import SwiftUI

/// Admin mode state: whether this device holds an admin session (or has had one), the admin's
/// profile and the pages it may open, and whether Admin is showing.
///
/// Yard admins are separate accounts (`users.kind = "admin"`) that sign in on the website with the
/// Control Center's own sign-in (password + authenticator code) and come back through the site's
/// https callback `/app/admin/complete` (AdminHandoff; iOS 17.4+); the app never asks for their
/// password. Nothing in the
/// app shows Admin: it opens only from the `yard://admin` link (or "Sign in to Yard Admin" after
/// the shopper sign-in refused a team account), and Admin Home appears once the server confirms
/// an admin account.
@Observable
@MainActor
final class AdminStore {
    static let shared = AdminStore()

    private(set) var profile: AdminProfile?
    var isPresented: Bool = false

    // Navigation: one stack per tab of the floating bar (Home, the role's queues, Me).
    private(set) var selectedTab: AdminTab = .home
    private(set) var paths: [AdminTab: [AdminRoute]] = [:]
    /// Home's queue counts (the card, the rows and the bar's badges). Memory only.
    private(set) var queues: AdminQueueSnapshot?
    /// Cards closed on Home (by id). Memory only.
    private(set) var dismissedCards: Set<String> = []
    /// Where the website sign-in stands (the sign-in screen shows it).
    enum WebSignIn: Equatable {
        case idle
        /// The Control Center sign-in is open; waiting for the https callback.
        case waiting
        /// Exchanging the code for the admin session.
        case exchanging
        /// The person closed the page before signing in: not an error.
        case closed
        /// iOS wouldn't open it: the phone hasn't linked this app to the site.
        case notLinked
        case failed(String)
    }

    private(set) var webSignIn: WebSignIn = .idle
    /// The sign-in screen should open the website right away: only after the shopper sign-in refused
    /// a team account and the person tapped "Sign in to Yard Admin" (`present(startSignIn: true)`).
    /// `yard://admin` never sets it.
    private(set) var startRequested: Bool = false
    /// The PKCE verifier of the sign-in in flight: in memory only, dropped after one use.
    @ObservationIgnored private var pendingVerifier: String?
    @ObservationIgnored private var webSession: AdminWebAuthSession?
    /// Bumped after a change so open lists reload.
    private(set) var dataVersion: Int = 0

    init(defaults: UserDefaults = .standard) {
        // Nothing about Admin is kept on the phone: clear the email an earlier build saved, and the
        // admin cookie earlier builds kept in the shared (on-disk) cookie jar.
        defaults.removeObject(forKey: "yard.admin.email")
        YardCookies.delete(named: YardCookies.adminNames, from: HTTPCookieStorage.shared)
    }

    var isSignedIn: Bool { profile != nil }
    var pages: [AdminPage] { AdminPage.visible(for: profile) }
    /// The floating bar's tabs for this role (at most five).
    var tabs: [AdminTab] { AdminTab.tabs(for: pages) }
    /// The role reads the platform overview (Home's money figure and the Orders tiles).
    var readsOverview: Bool { profile?.permissions.contains("abuse.view") == true }

    func can(_ page: AdminPage) -> Bool { pages.contains(page) }

    /// Re-reads GET /api/session › admin (cheap; called when Admin appears).
    func refresh() async {
        do {
            let admin = try await AdminAPI.currentAdmin()
            profile = admin
            keepSelectedTabValid()
        } catch {
            // Offline or the session endpoint failed: keep what we know.
        }
    }

    func didSignIn(_ admin: AdminProfile?) async {
        if let admin {
            profile = admin
            keepSelectedTabValid()
        } else {
            await refresh()
        }
    }

    /// The admin session ended (sign-out, or a 401 from an admin call): forget it locally, the
    /// admin cookie included.
    func sessionEnded() {
        profile = nil
        resetNavigation()
        AdminAPI.forgetSessionCookie()
    }

    /// Signs out of Admin on the server, and always locally (even when the server can't be reached).
    func signOut() async {
        await AdminAPI.signOut()
        sessionEnded()
    }

    /// The shopper signed out: Admin signs out too, and closes.
    func shopperSignedOut() async {
        cancelWebSignIn()
        await signOut()
        isPresented = false
    }

    /// Opens Admin. Without an admin session the sign-in screen shows; it opens the website sign-in
    /// only when the person taps its button, or with `startSignIn` (they already tapped "Sign in to
    /// Yard Admin"). `yard://admin` calls this with `startSignIn: false`.
    func present(startSignIn: Bool = false) {
        let wasPresented = isPresented
        resetNavigation()
        // Already open (a second yard://admin): Home reloads the counts it just forgot.
        if wasPresented { bumpData() }
        if profile == nil && webSignIn != .waiting && webSignIn != .exchanging {
            webSignIn = .idle
            startRequested = startSignIn
        }
        isPresented = true
    }

    func dismiss() {
        cancelWebSignIn()
        isPresented = false
    }

    // MARK: Website sign-in

    /// Starts a new website sign-in (a fresh verifier, replacing any earlier one) and finishes it
    /// when the browser comes back.
    /// Below iOS 17.4 nothing starts: the screen says to update (no custom-scheme fallback).
    func startWebSignIn() async {
        startRequested = false
        guard AdminHandoff.isSupportedHere else {
            webSignIn = .failed(AdminHandoff.updateMessage)
            return
        }
        let verifier = StudioPKCE.makeVerifier()
        guard let url = AdminHandoff.startURL(challenge: StudioPKCE.challenge(for: verifier)),
              let host = AdminHandoff.callbackHost()
        else {
            webSignIn = .failed(AdminHandoff.unfinishedMessage)
            return
        }
        webSession?.cancel()
        pendingVerifier = verifier
        webSignIn = .waiting
        let session = AdminWebAuthSession()
        webSession = session
        do {
            let callbackURL = try await session.run(url, callbackHost: host)
            // A newer sign-in replaced this one: leave its state alone.
            guard webSession === session else { return }
            // The browser session is over: its verifier goes with it, whatever it ended on.
            let spent = pendingVerifier
            pendingVerifier = nil
            webSession = nil
            await finishWebSignIn(callbackURL, verifier: spent)
            return
        } catch {
            // A newer sign-in replaced this one: leave its state alone.
            guard webSession === session else { return }
            pendingVerifier = nil
            let failure = error as? AdminWebAuthSession.Failure
            if failure == .cancelled {
                webSignIn = .closed
            } else if failure == .notLinked {
                webSignIn = .notLinked
            } else if failure == .unsupported {
                webSignIn = .failed(AdminHandoff.updateMessage)
            } else if failure == .couldNotStart {
                webSignIn = .failed("Couldn't open the sign-in page. Try again.")
            } else {
                webSignIn = .failed(AdminHandoff.unfinishedMessage)
            }
        }
        if webSession === session { webSession = nil }
    }

    /// The web session ended on `url` (its completion handler only: the same https link arriving as
    /// a Universal Link never gets here, and the retired `yard://admin/complete` never parses).
    /// `verifier` is the sign-in's, already dropped from the store. On success exchanges the code and
    /// shows Admin Home; otherwise the sign-in screen shows the app's own words for why.
    func finishWebSignIn(_ url: URL, verifier: String?) async {
        guard let verifier, let callback = AdminHandoffCallback.parse(url) else {
            webSignIn = .failed(AdminHandoff.unfinishedMessage)
            return
        }
        guard callback.isSuccess, let code = callback.code else {
            webSignIn = .failed(callback.failureMessage)
            return
        }
        webSignIn = .exchanging
        do {
            let result = try await AdminAPI.exchange(code: code, verifier: verifier)
            await didSignIn(result.profile)
            if profile == nil {
                webSignIn = .failed(AdminHandoff.unfinishedMessage)
            } else {
                webSignIn = .idle
                resetNavigation()
                // Never presents: closed while the code was being exchanged, it stays closed.
            }
        } catch let error as APIError where error.status == 400 || error.code == "invalid_code" {
            webSignIn = .failed(AdminHandoff.failureMessage(result: "expired"))
        } catch {
            webSignIn = .failed(APIError.message(for: error))
        }
    }

    /// The sign-in screen closed: forget the sign-in in flight.
    func cancelWebSignIn() {
        pendingVerifier = nil
        startRequested = false
        webSession?.cancel()
        webSession = nil
        if webSignIn != .exchanging { webSignIn = .idle }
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

    /// Back to Home with every stack empty, and Home's counts and closed cards forgotten: on open,
    /// sign-in, sign-out and session end.
    private func resetNavigation() {
        selectedTab = .home
        paths = [:]
        queues = nil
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

    /// Runs an admin call; a 401 means the admin session is gone (12 h idle): back to sign-in.
    func call<T>(_ operation: () async throws -> T) async throws -> T {
        do {
            return try await operation()
        } catch let error as APIError where error.status == 401 {
            sessionEnded()
            throw APIError(status: 401, code: "signed_out", message: "Your admin session ended. Sign in again.")
        }
    }
}

/// How Admin is reached (unit-tested). No switch shows anywhere: Admin opens only from
/// `yard://admin` (a neutral sign-in screen; nothing opens until its button is tapped), and only
/// past the admin sign-in (password + authenticator code).
enum AdminEligibility {
    /// `yard://admin` (and `yard://studio/admin`) opens the Admin sign-in. Never the retired
    /// hand-off `yard://admin/complete` (ignored).
    static func isAdminLink(_ url: URL) -> Bool {
        guard url.scheme == "yard", !AdminHandoffCallback.isRetired(url) else { return false }
        var parts = url.pathComponents.filter { $0 != "/" }
        if let host = url.host, !host.isEmpty { parts.insert(host, at: 0) }
        return parts.first == "admin" || (parts.first == "studio" && parts.dropFirst().first == "admin")
    }

    /// `https://<site>/app/admin/complete…` (the website admin sign-in coming back) or the retired
    /// `yard://admin/complete…`. The https one is accepted only from the web session
    /// (`AdminStore.finishWebSignIn`); arriving as a link (Universal Link or URL), either is ignored.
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
    /// Presents Admin full screen whenever `AdminStore.shared.isPresented` (attached once at the root).
    @MainActor
    func adminPresenter() -> some View {
        modifier(AdminPresenter())
    }
}

@MainActor
private struct AdminPresenter: ViewModifier {
    @State private var admin = AdminStore.shared
    @Environment(ToastCenter.self) private var toast

    func body(content: Content) -> some View {
        @Bindable var admin = admin
        content
            .fullScreenCover(isPresented: $admin.isPresented) {
                AdminRootView()
                    .environment(admin)
                    .yardToastHost(toast)
                    .environment(\.yardIconSet, .yard)
                    .adminPrivacyCover()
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
