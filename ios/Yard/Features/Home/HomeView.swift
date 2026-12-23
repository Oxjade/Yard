import SwiftUI

/// Home: Pinterest-style discovery. Yard logo + notifications/inbox at the top, tabs
/// ("For you", "Following" when signed in, then every category with pieces), and an infinite
/// two-column masonry of products mixed with brand and drop tiles.
///
/// The visible tab comes back fresh (to the top, new For you order, seen pieces lower) when Home
/// is tapped again while its feed is showing, and when the app returns to the foreground with a
/// feed that loaded 15 minutes ago or more. For you also starts over (to the top, new seed) when
/// the device's picks change (Your interests saved, Welcome finished), when Personal picks is
/// switched or the activity cleared, and when someone signs in or out (the order is the person's).
///
/// Above the feed, on every tab: the offer strip Yard's admins set (`HomeOfferStrip`), when there
/// is one for this person.
///
/// Endpoints: GET /api/catalog/categories, /api/catalog/products (For you sort=fresh&seed= plus
/// the picks as interests=&looks=, else sort=new), /api/catalog/brands (sort=new; founding=1),
/// /api/drops?phase=live|upcoming, /api/follows (via FollowStore), /api/notifications?as=shopper
/// and /api/inbox/unread (badges, signed in only), /api/announcement (the offer strip).
@MainActor
struct HomeView: View {
    init() {}

    @Environment(SessionStore.self) private var session
    @Environment(Router.self) private var router
    @Environment(\.scenePhase) private var scenePhase

    @State private var selectedTabId: String = HomeTab.forYou.id
    @State private var categories: [HomeCategory] = []
    @State private var cache = HomeFeedCache()
    @State private var unreadNotifications: Int = 0
    @State private var unreadConversations: Int = 0
    /// Bumped to send the visible feed back to the top with a fresh load.
    @State private var freshRequest: Int = 0
    /// The offer strip above the feed (GET /api/announcement), and where its link opened.
    @State private var offer = HomeOfferStore()
    @State private var offerDestination: HomeOfferDestination?
    /// The last "start For you again" that was followed (Personal picks, Clear my activity, someone
    /// signed in or out).
    @State private var followedReset: Int = PersonalPicks.shared.feedResets
    /// The device's picks (Welcome, Your interests): For you is asked for with them.
    @AppStorage(AuthOnboarding.interestsKey) private var storedInterests: String = ""
    @AppStorage(AuthOnboarding.aestheticsKey) private var storedLooks: String = ""

    private var tabs: [HomeTab] {
        var list: [HomeTab] = [.forYou]
        if session.isSignedIn { list.append(.following) }
        list.append(contentsOf: categories.filter { $0.productCount > 0 }.map { HomeTab.category($0) })
        return list
    }

    private var selectedTab: HomeTab {
        tabs.first { $0.id == selectedTabId } ?? .forYou
    }

    var body: some View {
        let tab = selectedTab
        HomeFeedView(
            model: cache.model(for: tab),
            freshRequest: freshRequest,
            offer: offer,
            onOfferLink: { link in openOfferLink(link) }
        )
            .id(tab.id)
            .safeAreaInset(edge: .top, spacing: 0) { header }
            .background(Color.yard.bg.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
            .task { await loadCategories() }
            .task { await offer.loadIfStale() }
            .task(id: session.shopper?.id ?? "signed-out") { await loadBadges() }
            .onChange(of: session.isSignedIn) { _, signedIn in
                if !signedIn, selectedTabId == HomeTab.following.id {
                    selectedTabId = HomeTab.forYou.id
                }
                cache.drop(HomeTab.following.id)
            }
            .onChange(of: router.reselectCount) { _, _ in
                // Home tapped again while its feed was showing (not when it only popped back).
                if router.selectedTab == .home && router.reselectedAtRoot {
                    freshRequest += 1
                }
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active {
                    // Back after 15 minutes or more: the visible tab starts over, fresh.
                    if cache.model(for: selectedTab).isStale(now: Date()) {
                        freshRequest += 1
                    }
                    Task { @MainActor in await offer.loadIfStale() }
                } else {
                    HomeSeenStore.shared.flush()
                }
            }
            .onChange(of: storedInterests + "|" + storedLooks) { _, _ in
                refreshForYouIfPicksChanged()
            }
            .onChange(of: PersonalPicks.shared.feedResets) { _, _ in
                refreshForYouIfReset()
            }
            .onAppear {
                refreshForYouIfPicksChanged()
                refreshForYouIfReset()
            }
            .fullScreenCover(item: $offerDestination) { destination in
                offerCover(destination)
            }
    }

    // MARK: - Offer strip link

    /// The strip's link. "/sell" opens the app's own seller application ("Slide to apply") when
    /// signed in, and the website's page when signed out (as You's "Sell on Yard"). Any other path
    /// opens the app's own screen when it has one (`Router.open`), else the website in the in-app
    /// browser.
    private func openOfferLink(_ link: HomeAnnouncement.Link) {
        guard let action = HomeOfferRules.action(for: link.path, signedIn: session.isSignedIn, base: Config.baseURL) else { return }
        Haptics.impact(.light)
        switch action {
        case .sellerApplication:
            offerDestination = .sellerApplication
        case .web(let url):
            offerDestination = .web(url)
        case .page(let url):
            if !router.open(url) {
                offerDestination = .web(url)
            }
        }
    }

    @ViewBuilder
    private func offerCover(_ destination: HomeOfferDestination) -> some View {
        switch destination {
        case .sellerApplication:
            NavigationStack {
                SellerApplicationView(onClose: { offerDestination = nil })
            }
            .environment(\.yardIconSet, .yard)
        case .web(let url):
            YouSafariView(url: url)
                .ignoresSafeArea()
        }
    }

    /// The picks changed since For you was asked for (Your interests saved, Welcome finished): For
    /// you starts over with them, new seed. Showing: back to the top first (`freshRequest`); on
    /// another Home tab it reloads quietly and is at the top when picked (each tab's feed view
    /// starts at the top).
    private func refreshForYouIfPicksChanged() {
        let picks: HomePicks = HomePicks(storedInterests: storedInterests, storedLooks: storedLooks)
        let forYou: HomeFeedModel = cache.model(for: .forYou)
        guard forYou.picksChanged(now: picks) else { return }
        startForYouOver()
    }

    /// Personal picks was switched, the activity cleared, or someone else is signed in: another order.
    private func refreshForYouIfReset() {
        let reset: Int = PersonalPicks.shared.feedResets
        guard reset != followedReset else { return }
        followedReset = reset
        startForYouOver()
    }

    private func startForYouOver() {
        if selectedTab.id == HomeTab.forYou.id {
            freshRequest += 1
        } else {
            let forYou: HomeFeedModel = cache.model(for: .forYou)
            Task { @MainActor in await forYou.refresh(followIds: []) }
        }
    }

    // MARK: - Header

    private var header: some View {
        VStack(spacing: 0) {
            HStack(spacing: Spacing.m) {
                YardLogo(color: Color.yard.ink)
                    .frame(height: 26)
                Spacer(minLength: 0)
                headerButton(systemImage: "bell", label: "Notifications", badge: unreadNotifications) {
                    router.push(.notifications)
                }
                headerButton(systemImage: "bubble.left.and.bubble.right", label: "Inbox", badge: unreadConversations) {
                    router.push(.inbox)
                }
            }
            .padding(.horizontal, Spacing.gutter)
            .padding(.top, Spacing.xs)
            .padding(.bottom, Spacing.s)

            HomeTabStrip(tabs: tabs, selectedId: $selectedTabId)
        }
        .background(Color.yard.bg)
    }

    private func headerButton(systemImage: String, label: String, badge: Int, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 20, weight: .medium))
                .foregroundStyle(Color.yard.ink)
                .frame(width: 40, height: 40)
                .overlay(alignment: .topTrailing) {
                    if badge > 0 {
                        Circle()
                            .fill(Color.yard.danger)
                            .frame(width: 9, height: 9)
                            .overlay(Circle().strokeBorder(Color.yard.bg, lineWidth: 1.5))
                            .offset(x: -7, y: 7)
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(PressableButtonStyle())
        .accessibilityLabel(Text(badge > 0 ? "\(label), \(badge) unread" : label))
    }

    // MARK: - Loading

    private func loadCategories() async {
        guard categories.isEmpty else { return }
        do {
            let response = try await APIClient.shared.get("/api/catalog/categories", as: HomeCategoriesResponse.self)
            categories = response.categories
        } catch {
            // The category tabs are optional; For you still works without them.
        }
    }

    private func loadBadges() async {
        guard session.isSignedIn else {
            unreadNotifications = 0
            unreadConversations = 0
            return
        }
        async let notes: HomeNotificationsResponse? = try? await APIClient.shared.get(
            "/api/notifications",
            query: [URLQueryItem(name: "as", value: "shopper")],
            as: HomeNotificationsResponse.self
        )
        async let inbox: HomeInboxUnread? = try? await APIClient.shared.get("/api/inbox/unread", as: HomeInboxUnread.self)
        let n = await notes
        let i = await inbox
        unreadNotifications = n?.items.filter { $0.read == false }.count ?? 0
        unreadConversations = i?.conversations ?? 0
    }
}

/// Keeps one feed model per visited tab, so switching tabs doesn't refetch. Not observed:
/// creating a model while `body` runs triggers no update.
@MainActor
final class HomeFeedCache {
    private var models: [String: HomeFeedModel] = [:]

    func model(for tab: HomeTab) -> HomeFeedModel {
        if let existing = models[tab.id] { return existing }
        let created = HomeFeedModel(tab: tab)
        models[tab.id] = created
        return created
    }

    func drop(_ id: String) {
        models[id] = nil
    }
}

// MARK: - Tab strip

/// "For you · Following · Tops · …": text tabs with a sliding underline.
struct HomeTabStrip: View {
    let tabs: [HomeTab]
    @Binding var selectedId: String
    @Namespace private var underline

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: Spacing.xl) {
                    ForEach(tabs) { tab in
                        let isSelected = tab.id == selectedId
                        Button {
                            withAnimation(Motion.spring) { selectedId = tab.id }
                        } label: {
                            Text(tab.title)
                                .font(.yardHeadline)
                                .foregroundStyle(isSelected ? Color.yard.ink : Color.yard.ink2)
                                .lineLimit(1)
                                .padding(.bottom, 9)
                                .overlay(alignment: .bottom) {
                                    if isSelected {
                                        Capsule()
                                            .fill(Color.yard.ink)
                                            .frame(height: 3)
                                            .matchedGeometryEffect(id: "home-tab-underline", in: underline)
                                    }
                                }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .id(tab.id)
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                    }
                }
                .padding(.horizontal, Spacing.gutter)
            }
            .sensoryFeedback(.selection, trigger: selectedId)
            .onChange(of: selectedId) { _, id in
                withAnimation(Motion.spring) { proxy.scrollTo(id, anchor: .center) }
            }
        }
        .padding(.bottom, Spacing.s)
    }
}

// MARK: - Feed

/// One tab's feed: skeleton, error, empty, or the masonry with infinite scroll. A change of
/// `freshRequest` scrolls to the top and reloads; the feed on screen stays until the new one
/// cross-fades in.
@MainActor
struct HomeFeedView: View {
    let model: HomeFeedModel
    let freshRequest: Int
    /// Home's offer strip, shown above the feed, and what its link does (`HomeView`).
    let offer: HomeOfferStore?
    let onOfferLink: (HomeAnnouncement.Link) -> Void

    init(
        model: HomeFeedModel,
        freshRequest: Int = 0,
        offer: HomeOfferStore? = nil,
        onOfferLink: @escaping (HomeAnnouncement.Link) -> Void = { _ in }
    ) {
        self.model = model
        self.freshRequest = freshRequest
        self.offer = offer
        self.onOfferLink = onOfferLink
    }

    @Environment(FollowStore.self) private var follows
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// For you's "Make For You yours" card: the device's picks and when it was put off.
    @AppStorage(AuthOnboarding.interestsKey) private var storedInterests: String = ""
    @AppStorage(AuthOnboarding.aestheticsKey) private var storedLooks: String = ""
    @AppStorage(HomeInterestsPrompt.dismissedAtKey) private var interestsCardDismissedAt: Double = 0
    /// Set by a fresh request: the feed that replaces this one goes to the top when it arrives
    /// (the request may have come while Home was covered, e.g. by Your interests).
    @State private var topOnNextFeed: Bool = false

    private static let topAnchor: String = "home-feed-top"

    private var followIds: [String] { follows.items.map(\.brandId) }
    private var isFollowing: Bool {
        if case .following = model.tab { return true }
        return false
    }

    var body: some View {
        ScrollViewReader { proxy in
            feedScroll
                .onChange(of: freshRequest) { _, _ in
                    withAnimation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion)) {
                        proxy.scrollTo(HomeFeedView.topAnchor, anchor: .top)
                    }
                    topOnNextFeed = true
                    Task { @MainActor in await refreshFresh() }
                }
                .onChange(of: model.feedVersion) { _, _ in
                    guard topOnNextFeed else { return }
                    topOnNextFeed = false
                    proxy.scrollTo(HomeFeedView.topAnchor, anchor: .top)
                }
        }
        .activityScreen(model.tab.activitySource)
    }

    /// For you only, signed in or out: no picks on this device and no "Not now" in 14 days.
    private var showsInterestsCard: Bool {
        guard case .forYou = model.tab else { return false }
        return HomeInterestsPrompt.shouldShow(
            picks: HomePicks(storedInterests: storedInterests, storedLooks: storedLooks),
            dismissedAt: interestsCardDismissedAt,
            now: Date().timeIntervalSince1970
        )
    }

    private var feedScroll: some View {
        ScrollView {
            TabPillScrollSensor()
                .id(HomeFeedView.topAnchor)
            // The offer strip scrolls with the feed, under the fixed header.
            if let offer {
                HomeOfferStrip(store: offer, onOpen: onOfferLink)
            }
            VStack(spacing: Spacing.l) {
                content
                    .yardCrossfade(model.phase)
            }
            .padding(.top, Spacing.xs)
        }
        .scrollIndicators(.hidden)
        .refreshable {
            if let offer {
                Task { @MainActor in await offer.load() }
            }
            await model.refresh(followIds: followIds)
        }
        .task(id: followKey) {
            if isFollowing {
                guard follows.hasLoaded else { return }
                if model.phase == .idle || model.builtForFollowIds != Set(followIds) {
                    await model.refresh(followIds: followIds)
                }
            } else {
                await model.loadIfNeeded(followIds: followIds)
            }
        }
    }

    /// Re-tap Home / back after 15 minutes. Following waits for the follows to load, as its
    /// first load does.
    private func refreshFresh() async {
        if isFollowing && !follows.hasLoaded { return }
        await model.refresh(followIds: followIds)
    }

    /// Only the Following tab reloads when follows change.
    private var followKey: String {
        guard isFollowing else { return "static" }
        return (follows.hasLoaded ? "loaded:" : "loading:") + followIds.sorted().joined(separator: ",")
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .idle, .loading:
            MasonrySkeleton(count: 10)
                .padding(.horizontal, Spacing.gridGap)
        case .failed(let message):
            EmptyState.error(message: message) {
                await model.refresh(followIds: followIds)
            }
            .padding(.top, Spacing.xxl)
        case .loaded:
            if model.items.isEmpty && model.founding.isEmpty {
                emptyState.padding(.top, Spacing.xxl)
            } else {
                if showsInterestsCard {
                    HomeInterestsCard(
                        onPick: { router.push(.interests) },
                        onNotNow: {
                            withAnimation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion)) {
                                interestsCardDismissedAt = Date().timeIntervalSince1970
                            }
                        }
                    )
                    .padding(.horizontal, Spacing.gutter)
                    .transition(.opacity)
                }
                if case .forYou = model.tab, !model.founding.isEmpty {
                    HomeFoundingRow(brands: model.founding)
                        .padding(.bottom, Spacing.s)
                }
                if !model.items.isEmpty {
                    // A refresh's new feed cross-fades over the old one (new identity per load).
                    ZStack(alignment: .top) {
                        grid
                            .id(model.feedVersion)
                            .transition(.opacity)
                    }
                    .yardCrossfade(model.feedVersion)
                }
                footer
            }
        }
    }

    private var grid: some View {
        let items = model.visibleItems
        let lastId = items.last?.id
        return MasonryGrid(items, spacing: Spacing.gridGap, extraHeight: 0, heightRatio: { $0.heightRatio }) { item in
            tile(item)
                .onAppear {
                    model.markSeen(item)
                    if item.id == lastId {
                        Task { @MainActor in await model.loadMore() }
                    }
                }
        }
        .padding(.horizontal, Spacing.gridGap)
    }

    @ViewBuilder
    private func tile(_ item: HomeFeedItem) -> some View {
        switch item {
        case .product(let product):
            HomeProductTile(product: product, source: model.tab.activitySource)
        case .brand(let brand):
            HomeBrandTile(brand: brand)
        case .drop(let drop):
            HomeDropTile(drop: drop)
        }
    }

    @ViewBuilder
    private var footer: some View {
        if model.isLoadingMore {
            ProgressView()
                .tint(Color.yard.ink2)
                .padding(.vertical, Spacing.l)
        } else if model.loadMoreFailed {
            YardButton("Couldn't load more. Try again", systemImage: "arrow.clockwise", style: .secondary, size: .small, fullWidth: false) {
                Task { @MainActor in await model.loadMore() }
            }
            .padding(.vertical, Spacing.l)
        } else if !model.hasMore && !model.items.isEmpty {
            Text("You're all caught up")
                .font(.yardCaption)
                .foregroundStyle(Color.yard.ink3)
                .padding(.vertical, Spacing.l)
        }
    }

    @ViewBuilder
    private var emptyState: some View {
        switch model.tab {
        case .following:
            if followIds.isEmpty {
                EmptyState(
                    title: "Follow brands you like",
                    message: "New pieces from the brands you follow arrive here, newest first.",
                    systemImage: "heart.text.square",
                    actionTitle: "Browse brands"
                ) {
                    router.push(.brandsDirectory)
                }
            } else {
                EmptyState(
                    title: "Nothing new yet",
                    message: "The brands you follow haven't published pieces yet. They'll show up here as soon as they do.",
                    systemImage: "clock",
                    actionTitle: "Find more brands"
                ) {
                    router.push(.brandsDirectory)
                }
            }
        case .forYou:
            EmptyState(
                title: "Nothing here yet",
                message: "Pieces from independent brands show up here as soon as they're published.",
                systemImage: "square.grid.2x2"
            )
        case .category(let category):
            EmptyState(
                title: "No \(category.name.lowercased()) yet",
                message: "Nothing has been published in this category yet.",
                systemImage: "square.grid.2x2",
                actionTitle: "Shop everything"
            ) {
                router.push(.shop)
            }
        }
    }
}

#Preview("HomeView — dark") {
    NavigationStack { HomeView() }
        .yardPreviewEnvironment()
        .preferredColorScheme(.dark)
}

#Preview("HomeView — light") {
    NavigationStack { HomeView() }
        .yardPreviewEnvironment(signedIn: false)
        .preferredColorScheme(.light)
}
