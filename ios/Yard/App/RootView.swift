import SwiftUI

/// The app shell: one NavigationStack per tab (paths live in `Router`), the floating tab pill,
/// the modal sheet and the toast host. Tabs are built lazily on first visit and kept alive.
@MainActor
struct RootView: View {
    @Environment(Router.self) private var router
    @Environment(SessionStore.self) private var session
    @Environment(CartStore.self) private var cart
    @Environment(FollowStore.self) private var follows
    @Environment(SavedStore.self) private var saved
    @Environment(ToastCenter.self) private var toast

    @Environment(StudioStore.self) private var studio

    @State private var visitedTabs: Set<AppTab> = [.home]

    var body: some View {
        @Bindable var router = router
        ZStack {
            if studio.isInStudio {
                StudioRootView()
                    .transition(.opacity)
            } else {
                shopperShell
                    .transition(.opacity)
            }
        }
        .animation(Motion.crossfade, value: studio.isInStudio)
        .background(Color.yard.bg.ignoresSafeArea())
        .sheet(item: $router.sheet) { route in
            NavigationStack {
                RouteView(route: route)
                    .yardRouteDestinations()
            }
            .environment(\.screenPlace, .sheet)
            // Sign in / create account holds typed input: it closes with its X only.
            .interactiveDismissDisabled(route == .signIn)
            .yardToastHost(toast)
        }
        // "What brings you to Yard?" for an account with no recorded choice (after sign-up).
        .fullScreenCover(isPresented: roleChoiceBinding) {
            RoleChoiceView()
                .yardToastHost(toast)
        }
        .yardToastHost(toast)
        // Yard Admin (yard://admin, past the admin sign-in) over whichever side is showing.
        .adminPresenter()
        // Who is signed in first; the shopper's data (bag, follows, saved) loads after it below.
        .task {
            await session.refresh()
        }
        // Studio mode follows the session (brands, remembered mode) on every refresh.
        .onChange(of: session.shopper, initial: true) { _, shopper in
            studio.sync(shopper: shopper)
        }
        .onChange(of: studio.needsSignIn) { _, needs in
            guard needs else { return }
            studio.needsSignIn = false
            studio.enterShopping()
            router.present(.signIn)
        }
        // Reload the shopper's data whenever who is signed in changes (launch, sign in, sign out),
        // only once the first session answer is in: a bag request started under "signed-out" was
        // cancelled when the shopper id arrived, and if it carried the server's cookie renewal the
        // new cookie was lost (signed out 15 s later). So at launch: the session, then the bag.
        .task(id: shopperDataKey) {
            guard session.hasLoaded else { return }
            await cart.load()
            if session.isSignedIn {
                await follows.load()
                await saved.load()
            } else {
                follows.reset()
                saved.reset()
            }
        }
    }

    /// Whose data the tabs show: "pending" until the first session answer (nothing loads then),
    /// then the shopper's id or "signed-out".
    private var shopperDataKey: String {
        session.hasLoaded ? (session.shopper?.id ?? "signed-out") : "pending"
    }

    private var roleChoiceBinding: Binding<Bool> {
        Binding<Bool>(
            get: { studio.showsRoleChoice(session) && router.sheet == nil },
            set: { _ in }
        )
    }

    /// The shopper app: one stack per tab and the floating tab pill.
    private var shopperShell: some View {
        ZStack(alignment: .bottom) {
            ForEach(AppTab.allCases) { tab in
                if visitedTabs.contains(tab) {
                    tabStack(tab)
                        .environment(\.isFrontTab, router.selectedTab == tab)
                        .environment(\.screenPlace, .shop(tab))
                        .opacity(router.selectedTab == tab ? 1 : 0)
                        .allowsHitTesting(router.selectedTab == tab)
                        .accessibilityHidden(router.selectedTab != tab)
                }
            }

            if router.isTabPillVisible {
                TabPill()
                    .padding(.bottom, Spacing.s)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(Motion.spring, value: router.isTabPillVisible)
        .background(Color.yard.bg.ignoresSafeArea())
        .onChange(of: router.selectedTab) { _, tab in
            visitedTabs.insert(tab)
        }
    }

    @ViewBuilder
    private func tabStack(_ tab: AppTab) -> some View {
        @Bindable var router = router
        switch tab {
        case .home:
            NavigationStack(path: $router.homePath) {
                HomeView()
                    .watchedScreen(tab.sitePath, isRoot: true)
                    .yardRouteDestinations()
                    .safeAreaPadding(.bottom, Spacing.tabPillClearance)
            }
        case .search:
            NavigationStack(path: $router.searchPath) {
                SearchView(query: "")
                    .watchedScreen(tab.sitePath, isRoot: true)
                    .yardRouteDestinations()
                    .safeAreaPadding(.bottom, Spacing.tabPillClearance)
            }
        case .bag:
            NavigationStack(path: $router.bagPath) {
                BagView()
                    .watchedScreen(tab.sitePath, isRoot: true)
                    .yardRouteDestinations()
                    .safeAreaPadding(.bottom, Spacing.tabPillClearance)
            }
        case .you:
            NavigationStack(path: $router.youPath) {
                YouView()
                    .watchedScreen(tab.sitePath, isRoot: true)
                    .yardRouteDestinations()
                    .safeAreaPadding(.bottom, Spacing.tabPillClearance)
            }
        }
    }
}

// MARK: - Floating tab pill

/// Home · Search · Bag (count badge) · You, in an `.ultraThinMaterial` capsule hovering over
/// content. Collapses to a smaller pill while the user scrolls down (`TabPillScrollSensor`).
@MainActor
struct TabPill: View {
    @Environment(Router.self) private var router
    @Environment(CartStore.self) private var cart
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var namespace
    @State private var bagBounce = false

    var body: some View {
        let collapsed = router.isTabPillCollapsed
        HStack(spacing: collapsed ? 2 : 6) {
            ForEach(AppTab.allCases) { tab in
                tabButton(tab, collapsed: collapsed)
            }
        }
        .padding(5)
        .yardGlass(Capsule(), elevation: .floating)
        .scaleEffect(collapsed ? 0.86 : 1, anchor: .bottom)
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: collapsed)
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: router.selectedTab)
        .sensoryFeedback(.selection, trigger: router.selectedTab)
        // Adding to the bag lands visibly: the bag icon dips and the count rolls.
        .onChange(of: cart.count) { old, new in
            if new > old { bagBounce.toggle() }
        }
        .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: cart.count)
    }

    private func tabButton(_ tab: AppTab, collapsed: Bool) -> some View {
        let isSelected = router.selectedTab == tab
        return Button {
            router.select(tab)
        } label: {
            ZStack(alignment: .topTrailing) {
                Image(systemName: isSelected ? tab.selectedSystemImage : tab.systemImage)
                    .font(.system(size: 19, weight: isSelected ? .semibold : .regular))
                    .symbolEffect(.bounce.down, value: reduceMotion ? false : (tab == .bag ? bagBounce : false))
                    .foregroundStyle(isSelected ? Color.yard.onAcid : Color.yard.ink)
                    .frame(width: collapsed ? 48 : 58, height: 48)
                    .background {
                        if isSelected {
                            Capsule()
                                .fill(Color.yard.acid)
                                .matchedGeometryEffect(id: "tab-selection", in: namespace)
                        }
                    }
                if tab == .bag && cart.count > 0 {
                    Text(cart.count > 99 ? "99+" : "\(cart.count)")
                        .font(.yardMicro)
                        .monospacedDigit()
                        .foregroundStyle(Color.yard.bg)
                        .padding(.horizontal, 5)
                        .frame(minWidth: 18, minHeight: 18)
                        .background(Color.yard.ink, in: Capsule())
                        .offset(x: -6, y: 4)
                        .contentTransition(.numericText())
                        .transition(.scale.combined(with: .opacity))
                }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(accessibilityLabel(for: tab)))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func accessibilityLabel(for tab: AppTab) -> String {
        if tab == .bag && cart.count > 0 {
            return "Bag, \(cart.count) item\(cart.count == 1 ? "" : "s")"
        }
        return tab.title
    }
}

// MARK: - Scroll sensor

/// Collapses the tab pill while scrolling down and restores it when scrolling up. Put it as the
/// FIRST child inside a tab-root ScrollView's content:
///
///   ScrollView {
///       TabPillScrollSensor()
///       LazyVStack { … }
///   }
@MainActor
struct TabPillScrollSensor: View {
    @Environment(Router.self) private var router
    @State private var lastOffset: CGFloat = 0

    var body: some View {
        // `.onChange` (main actor) rather than `.onPreferenceChange`, whose action is `@Sendable`
        // in newer SDKs and can't touch the main-actor Router.
        GeometryReader { geo in
            let offset = geo.frame(in: .global).minY
            Color.clear
                .onChange(of: offset) { _, newOffset in
                    update(newOffset)
                }
        }
        .frame(height: 0)
    }

    private func update(_ offset: CGFloat) {
        let delta = offset - lastOffset
        if offset > -40 {
            if router.isTabPillCollapsed { router.isTabPillCollapsed = false }
        } else if delta < -14 {
            if !router.isTabPillCollapsed { router.isTabPillCollapsed = true }
        } else if delta > 14 {
            if router.isTabPillCollapsed { router.isTabPillCollapsed = false }
        }
        if abs(delta) > 14 || offset > -40 { lastOffset = offset }
    }
}

#Preview("Root — dark") {
    RootView()
        .yardPreviewEnvironment()
        .preferredColorScheme(.dark)
}

#Preview("Root — light") {
    RootView()
        .yardPreviewEnvironment(signedIn: false)
        .preferredColorScheme(.light)
}
