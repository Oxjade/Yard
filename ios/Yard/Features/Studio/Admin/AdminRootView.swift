import SwiftUI

/// The two sides of the switch at the top of Admin and in Studio › Me.
enum AdminSide: String, Hashable, Sendable {
    case studio
    case admin
}

/// Admin mode: the sign-in step when no admin session is open, else Admin Home with the pages the
/// admin's role allows. One NavigationStack; presented full screen over Studio or the shopper app.
@MainActor
struct AdminRootView: View {
    @Environment(AdminStore.self) private var admin
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var checked = false

    var body: some View {
        @Bindable var admin = admin
        ZStack {
            if admin.isSignedIn {
                NavigationStack(path: $admin.path) {
                    AdminHomeView()
                        .adminDestinations()
                }
                .transition(.opacity)
            } else if checked {
                NavigationStack {
                    AdminSignInView()
                }
                .transition(.opacity)
            } else {
                ProgressView()
                    .tint(Color.yard.ink)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .animation(Motion.resolved(Motion.crossfade, reduceMotion: reduceMotion), value: admin.isSignedIn)
        .background(Color.yard.bg.ignoresSafeArea())
        .task {
            await admin.refresh()
            checked = true
        }
    }
}

extension View {
    @MainActor
    func adminDestinations() -> some View {
        navigationDestination(for: AdminRoute.self) { route in
            switch route {
            case .page(let page): AdminPageView(page: page)
            case .onboardWebsite: AdminWebsiteOnboardView()
            case .onboardByHand: AdminManualOnboardView()
            case .claim(let brandId): AdminClaimLinkView(brandId: brandId)
            case .payout(let id): AdminPayoutDetailView(payoutId: id)
            case .supportCase(let id): AdminSupportThreadView(caseId: id)
            case .user(let id, let name): AdminUserDetailView(userId: id, name: name)
            }
        }
    }
}

/// A page from Admin Home's menu.
@MainActor
struct AdminPageView: View {
    let page: AdminPage

    var body: some View {
        switch page {
        case .home: AdminHomeView()
        case .onboard: AdminOnboardHubView()
        case .payouts: AdminPayoutsView()
        case .review: AdminReviewView()
        case .support: AdminSupportView()
        case .users: AdminUsersView()
        }
    }
}

/// "Studio | Admin": the switch. Picking Studio closes Admin (into Studio when this account has a
/// brand, else back to shopping).
@MainActor
struct AdminSideSwitch: View {
    @Environment(AdminStore.self) private var admin
    @Environment(StudioStore.self) private var studio
    @State private var side: AdminSide = .admin

    var body: some View {
        SegmentedPill(selection: $side, options: [.studio, .admin]) { value in
            switch value {
            case .studio: return studio.canOpenStudio ? "Studio" : "Shop"
            case .admin: return "Admin"
            }
        }
        .onChange(of: side) { _, value in
            guard value == .studio else { return }
            Haptics.impact(.medium)
            if studio.canOpenStudio && !studio.isInStudio {
                studio.enterStudio()
            }
            admin.dismiss()
        }
        .accessibilityLabel(Text("Switch between Studio and Admin"))
    }
}
