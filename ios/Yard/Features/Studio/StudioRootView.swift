import SwiftUI

/// Studio mode: Home · Orders · Products · Me, one NavigationStack per tab, under a floating bar.
/// Quick add opens full screen from Home's "Add product" button and the Products header.
@MainActor
struct StudioRootView: View {
    @Environment(StudioStore.self) private var studio
    @Environment(ToastCenter.self) private var toast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var visited: Set<StudioTab> = [.home]

    var body: some View {
        @Bindable var studio = studio
        ZStack(alignment: .bottom) {
            ForEach([StudioTab.home, .orders, .products, .me]) { tab in
                if visited.contains(tab) {
                    stack(tab)
                        .environment(\.screenPlace, .studio(tab))
                        .opacity(studio.selectedTab == tab ? 1 : 0)
                        .allowsHitTesting(studio.selectedTab == tab)
                        .accessibilityHidden(studio.selectedTab != tab)
                }
            }
            if studio.depth == 0 {
                YardTabBarFade()
                    .transition(.opacity)
                StudioTabPill()
                    .padding(.bottom, Spacing.s)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: studio.depth == 0)
        .background(Color.yard.bg.ignoresSafeArea())
        .onChange(of: studio.selectedTab, initial: true) { _, tab in
            visited.insert(tab)
        }
        .fullScreenCover(isPresented: $studio.isQuickAddPresented) {
            StudioQuickAddView()
                .watchedScreen(QualityPath.quickAdd, in: .cover)
                // The root's toasts sit behind this cover.
                .yardToastHost(toast)
        }
        // Studio's icon set inside the shared components too (error states, sheets).
        .environment(\.yardIconSet, .yard)
        .task(id: studio.activeBrandId) {
            await studio.warmUp()
        }
    }

    @ViewBuilder
    private func stack(_ tab: StudioTab) -> some View {
        @Bindable var studio = studio
        switch tab {
        case .home:
            NavigationStack(path: $studio.homePath) {
                StudioHomeView()
                    .watchedScreen(tab.sitePath, isRoot: true)
                    .studioDestinations()
                    .safeAreaPadding(.bottom, Spacing.tabPillClearance)
            }
        case .orders:
            NavigationStack(path: $studio.ordersPath) {
                StudioOrdersView()
                    .watchedScreen(tab.sitePath, isRoot: true)
                    .studioDestinations()
                    .safeAreaPadding(.bottom, Spacing.tabPillClearance)
            }
        case .products:
            NavigationStack(path: $studio.productsPath) {
                StudioProductsView()
                    .watchedScreen(tab.sitePath, isRoot: true)
                    .studioDestinations()
                    .safeAreaPadding(.bottom, Spacing.tabPillClearance)
            }
        case .me:
            NavigationStack(path: $studio.mePath) {
                StudioMeView()
                    .watchedScreen(tab.sitePath, isRoot: true)
                    .studioDestinations()
                    .safeAreaPadding(.bottom, Spacing.tabPillClearance)
            }
        case .add:
            EmptyView()
        }
    }
}

extension View {
    /// Registers Studio routes on a Studio tab's root.
    @MainActor
    func studioDestinations() -> some View {
        navigationDestination(for: StudioRoute.self) { route in
            Group {
                switch route {
                case .order(let id): StudioOrderDetailView(orderId: id)
                case .product(let id): StudioProductDetailView(productId: id)
                case .payouts: StudioPayoutsView()
                case .inbox: StudioInboxView()
                case .thread(let source): StudioThreadView(source: source)
                case .websitePieces: StudioWebsitePiecesView()
                case .suggestions(let focus): StudioSuggestionsView(focusAcceptAll: focus)
                case .notificationSettings: StudioNotificationSettingsView()
                case .shipping: StudioShippingView()
                case .courierPickup: StudioCourierPickupView()
                case .shopColours: StudioShopColoursView()
                case .promoCodes: StudioPromoCodesView()
                }
            }
            .watchedScreen(route.sitePath)
        }
    }
}

/// The Studio tab bar: the shopper app's own floating pill (`TabPill` in App/RootView.swift) — the
/// same glass capsule, 5pt inset, 58×48 buttons with 6pt gaps, 22pt icons, no labels, the acid
/// selection that slides between tabs and the same count badge. Only the tabs differ: Home,
/// Orders, Products, Me. Add is not in the bar: Home's "Add product" button and the Products header
/// open Quick add, as before.
@MainActor
struct StudioTabPill: View {
    @Environment(StudioStore.self) private var studio

    var body: some View {
        StudioTabBar(
            selected: studio.selectedTab,
            badge: { tab in tab == .orders ? studio.toShipCount : (tab == .me ? studio.unreadCount : 0) },
            onSelect: { studio.select($0) }
        )
    }
}

/// The bar itself, without the store (the Home snapshot draws it too): the shared floating bar with
/// Studio's four tabs.
struct StudioTabBar: View {
    let selected: StudioTab
    var badge: (StudioTab) -> Int = { _ in 0 }
    var onSelect: (StudioTab) -> Void = { _ in }

    static let tabs: [StudioTab] = [.home, .orders, .products, .me]

    init(selected: StudioTab, badge: @escaping (StudioTab) -> Int = { _ in 0 }, onSelect: @escaping (StudioTab) -> Void = { _ in }) {
        self.selected = selected
        self.badge = badge
        self.onSelect = onSelect
    }

    var body: some View {
        YardFloatingTabBar(
            tabs: Self.tabs,
            selected: selected,
            title: { $0.title },
            icon: { $0.icon },
            selectedIcon: { $0.selectedIcon },
            badge: badge,
            onSelect: onSelect
        )
    }
}
