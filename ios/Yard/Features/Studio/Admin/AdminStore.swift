import Foundation
import Observation
import SwiftUI

/// Admin mode state: whether this device holds an admin session (or has had one), the admin's
/// profile and the pages it may open, and whether Admin is showing.
///
/// Yard admins are separate accounts (`users.kind = "admin"`) that sign in with password and an
/// authenticator code; the server never tells a shopper session whether its person is an admin.
/// Nothing in the app shows Admin: it opens only from the `yard://admin` link, into the admin
/// sign-in, and Admin Home appears once the server confirms an admin account.
@Observable
@MainActor
final class AdminStore {
    static let shared = AdminStore()

    private(set) var profile: AdminProfile?
    var isPresented: Bool = false
    var path: [AdminRoute] = []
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

    func didSignIn(_ admin: AdminProfile?, email: String) async {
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

    func present() {
        path = []
        isPresented = true
    }

    func dismiss() {
        isPresented = false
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
    /// `yard://admin` (and `yard://studio/admin`) opens the Admin sign-in.
    static func isAdminLink(_ url: URL) -> Bool {
        guard url.scheme == "yard" else { return false }
        var parts = url.pathComponents.filter { $0 != "/" }
        if let host = url.host, !host.isEmpty { parts.insert(host, at: 0) }
        return parts.first == "admin" || (parts.first == "studio" && parts.dropFirst().first == "admin")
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
