import SwiftUI

/// Admin mode: the sign-in step when no admin session is open, else the tabs the admin's role
/// allows (Home, up to three queues, Me) under the floating bar. Presented full screen over Studio
/// or the shopper app; the only way out is Home's Close Admin.
@MainActor
struct AdminRootView: View {
    @Environment(AdminStore.self) private var admin
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var checked = false

    var body: some View {
        ZStack {
            if admin.isSignedIn {
                AdminTabsShell()
                    .transition(.opacity)
            } else if checked {
                AdminSignInView()
                    .transition(.opacity)
            } else {
                ProgressView()
                    .tint(Color.yard.ink)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .animation(Motion.resolved(Motion.crossfade, reduceMotion: reduceMotion), value: admin.isSignedIn)
        .background(Color.yard.bg.ignoresSafeArea())
        // Studio's icon set inside the shared components too (error states, sheets).
        .environment(\.yardIconSet, .yard)
        .task {
            await admin.refresh()
            checked = true
        }
    }
}

/// Studio's shell for Admin: one NavigationStack per tab, each built on its first visit and kept
/// (hidden) after, under the shared floating bar, which shows only at a tab's root. No Studio or
/// Shop item: Admin has no switch.
@MainActor
struct AdminTabsShell: View {
    @Environment(AdminStore.self) private var admin
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var visited: Set<AdminTab> = [.home]

    var body: some View {
        ZStack(alignment: .bottom) {
            ForEach(admin.tabs) { tab in
                if visited.contains(tab) {
                    stack(tab)
                        .opacity(admin.selectedTab == tab ? 1 : 0)
                        .allowsHitTesting(admin.selectedTab == tab)
                        .accessibilityHidden(admin.selectedTab != tab)
                }
            }
            if admin.depth == 0 {
                YardFloatingTabBar(
                    tabs: admin.tabs,
                    selected: admin.selectedTab,
                    title: { $0.title },
                    icon: { $0.icon },
                    selectedIcon: { $0.selectedIcon },
                    badge: { admin.badge(for: $0) },
                    onSelect: { admin.select($0) }
                )
                .padding(.bottom, Spacing.s)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: admin.depth == 0)
        .onChange(of: admin.selectedTab, initial: true) { _, tab in
            visited.insert(tab)
        }
    }

    private func stack(_ tab: AdminTab) -> some View {
        NavigationStack(path: Binding(
            get: { admin.paths[tab] ?? [] },
            set: { admin.setPath($0, for: tab) }
        )) {
            root(tab)
                .adminDestinations()
                .safeAreaPadding(.bottom, Spacing.tabPillClearance)
        }
    }

    @ViewBuilder
    private func root(_ tab: AdminTab) -> some View {
        switch tab {
        case .home: AdminHomeView()
        case .payouts: AdminPayoutsView(asTabRoot: true)
        case .review: AdminReviewView(asTabRoot: true)
        case .support: AdminSupportView(asTabRoot: true)
        case .users: AdminUsersView(asTabRoot: true)
        case .me: AdminMeView()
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

/// A page pushed from a Home action or row, or from Me's Tools (its usual frame: title and back).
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
