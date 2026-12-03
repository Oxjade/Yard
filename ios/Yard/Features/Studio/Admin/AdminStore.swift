import Foundation
import Observation
import SwiftUI

/// Admin mode state: whether this device holds an admin session (or has had one), the admin's
/// profile and the pages it may open, and whether Admin is showing.
///
/// Yard admins are separate accounts (`users.kind = "admin"`) that sign in on the website with the
/// Control Center's own sign-in (password + authenticator code) and come back through
/// `yard://admin/complete` (AdminHandoff); the app never asks for their password. Nothing in the
/// app shows Admin: it opens only from the `yard://admin` link (or "Sign in to Yard Admin" after
/// the shopper sign-in refused a team account), and Admin Home appears once the server confirms
/// an admin account.
@Observable
@MainActor
final class AdminStore {
    static let shared = AdminStore()

    private(set) var profile: AdminProfile?
    var isPresented: Bool = false
    var path: [AdminRoute] = []
    /// Where the website sign-in stands (the sign-in screen shows it).
    enum WebSignIn: Equatable {
        case idle
        /// The Control Center sign-in is open; waiting for `yard://admin/complete`.
        case waiting
        /// Exchanging the code for the admin session.
        case exchanging
        case failed(String)
    }

    private(set) var webSignIn: WebSignIn = .idle
    /// The sign-in screen should open the website right away (set by `present`, taken by the screen).
    private(set) var startRequested: Bool = false
    /// The PKCE verifier of the sign-in in flight: in memory only, dropped after one use.
    @ObservationIgnored private var pendingVerifier: String?
    @ObservationIgnored private var webSession: AdminWebAuthSession?
    /// Bumped after a change so open lists reload.
    private(set) var dataVersion: Int = 0

    init(defaults: UserDefaults = .standard) {
        // Nothing about Admin is kept on the phone: clear the email an earlier build saved.
        defaults.removeObject(forKey: "yard.admin.email")
    }

    var isSignedIn: Bool { profile != nil }
    var pages: [AdminPage] { AdminPage.visible(for: profile) }

    func can(_ page: AdminPage) -> Bool { pages.contains(page) }

    /// Re-reads GET /api/session › admin (cheap; called when the switch's screens appear).
    func refresh() async {
        do {
            let admin = try await AdminAPI.currentAdmin()
            profile = admin
        } catch {
            // Offline or the session endpoint failed: keep what we know.
        }
    }

    func didSignIn(_ admin: AdminProfile?) async {
        if let admin {
            profile = admin
        } else {
            await refresh()
        }
    }

    /// The admin session ended (sign-out, or a 401 from an admin call).
    func sessionEnded() {
        profile = nil
        path = []
    }

    func signOut() async {
        await AdminAPI.signOut()
        sessionEnded()
    }

    /// Opens Admin. Without an admin session the sign-in screen shows and opens the Control Center
    /// sign-in on the website right away.
    func present() {
        path = []
        if profile == nil && webSignIn != .waiting && webSignIn != .exchanging {
            webSignIn = .idle
            startRequested = true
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
    func startWebSignIn() async {
        startRequested = false
        let verifier = StudioPKCE.makeVerifier()
        guard let url = AdminHandoff.startURL(challenge: StudioPKCE.challenge(for: verifier)) else {
            webSignIn = .failed(AdminHandoff.fallbackMessage)
            return
        }
        webSession?.cancel()
        pendingVerifier = verifier
        webSignIn = .waiting
        let session = AdminWebAuthSession()
        webSession = session
        do {
            let callback = try await session.run(url)
            await completeWebSignIn(callback)
        } catch {
            // A newer sign-in replaced this one: leave its state alone.
            guard webSession === session else { return }
            pendingVerifier = nil
            let failure = error as? AdminWebAuthSession.Failure
            if failure == .cancelled {
                webSignIn = .failed("Sign-in was cancelled.")
            } else if failure == .couldNotStart {
                webSignIn = .failed("Couldn't open the sign-in page. Try again.")
            } else {
                webSignIn = .failed(AdminHandoff.fallbackMessage)
            }
        }
        if webSession === session { webSession = nil }
    }

    /// `yard://admin/complete…` came back (from the web session, or opened as a link). Ignored when
    /// no sign-in is waiting (the verifier is used once). On success exchanges the code and opens
    /// Admin Home; otherwise the sign-in screen shows why.
    func completeWebSignIn(_ url: URL) async {
        guard let callback = AdminHandoffCallback.parse(url), let verifier = pendingVerifier else { return }
        pendingVerifier = nil
        guard callback.isSuccess, let code = callback.code else {
            webSignIn = .failed(callback.failureMessage)
            return
        }
        webSignIn = .exchanging
        do {
            let result = try await AdminAPI.exchange(code: code, verifier: verifier)
            await didSignIn(result.profile)
            if profile == nil {
                webSignIn = .failed(AdminHandoff.fallbackMessage)
            } else {
                webSignIn = .idle
                path = []
                isPresented = true
            }
        } catch let error as APIError where error.status == 400 || error.code == "invalid_code" {
            webSignIn = .failed(AdminHandoff.failureMessage(result: "expired", serverMessage: nil))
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

    func push(_ route: AdminRoute) {
        path.append(route)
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
/// `yard://admin`, and only past the admin sign-in (password + authenticator code).
enum AdminEligibility {
    /// `yard://admin` (and `yard://studio/admin`) opens the Admin sign-in. Never the sign-in
    /// hand-off `yard://admin/complete` (`isAdminHandoff`).
    static func isAdminLink(_ url: URL) -> Bool {
        guard url.scheme == "yard", !isAdminHandoff(url) else { return false }
        var parts = url.pathComponents.filter { $0 != "/" }
        if let host = url.host, !host.isEmpty { parts.insert(host, at: 0) }
        return parts.first == "admin" || (parts.first == "studio" && parts.dropFirst().first == "admin")
    }

    /// `yard://admin/complete…`: the website admin sign-in coming back (`AdminStore.completeWebSignIn`).
    static func isAdminHandoff(_ url: URL) -> Bool {
        AdminHandoffCallback.matches(url)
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
            }
    }
}
