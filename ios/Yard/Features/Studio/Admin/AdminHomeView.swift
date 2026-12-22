import SwiftUI
import Observation

/// One "needs attention" row on Admin Home.
struct AdminAttentionItem: Identifiable, Equatable, Sendable {
    enum Target: Equatable, Sendable {
        case page(AdminPage)
        case web(String)
    }
    let id: String
    let icon: YardIcon
    let title: String
    let detail: String
    let count: Int
    let target: Target
}

/// What Admin Home lists as needing attention, from the counts the role may see (unit-tested).
enum AdminAttention {
    static func items(payoutsWaiting: Int?, brandsWaiting: Int?, supportUnread: Int?, deliveryProblems: Int?, claimedNotLive: Int?) -> [AdminAttentionItem] {
        var out: [AdminAttentionItem] = []
        if let n = payoutsWaiting, n > 0 {
            out.append(AdminAttentionItem(id: "payouts", icon: .wallet, title: "Payouts waiting", detail: "Waiting for an approval", count: n, target: .page(.payouts)))
        }
        if let n = brandsWaiting, n > 0 {
            out.append(AdminAttentionItem(id: "review", icon: .sealCheck, title: "Brands waiting for review", detail: "Applications to approve or send back", count: n, target: .page(.review)))
        }
        if let n = supportUnread, n > 0 {
            out.append(AdminAttentionItem(id: "support", icon: .lifebuoy, title: "Unread support tickets", detail: "Shoppers and brands waiting on Yard", count: n, target: .page(.support)))
        }
        if let n = deliveryProblems, n > 0 {
            out.append(AdminAttentionItem(id: "delivery", icon: .package, title: "Problem deliveries", detail: "Opens on the Yard website", count: n, target: .web("/admin/delivery")))
        }
        if let n = claimedNotLive, n > 0 {
            out.append(AdminAttentionItem(id: "golive", icon: .storefront, title: "Claimed, not live yet", detail: "Brands that claimed but haven't published", count: n, target: .web("/admin/brands")))
        }
        return out
    }

    static func items(_ queues: AdminQueueSnapshot?) -> [AdminAttentionItem] {
        guard let q = queues else { return [] }
        return items(payoutsWaiting: q.payoutsWaiting, brandsWaiting: q.brandsWaiting, supportUnread: q.supportUnread,
                     deliveryProblems: q.deliveryProblems, claimedNotLive: q.claimedNotLive)
    }

    /// The rows under the tiles: the queue the card is showing stays off them while the card
    /// shows (closing the card brings its row back). With `pages`, a row whose page the role can't
    /// open is left out too (no dead end), as its tile is.
    static func rows(_ queues: AdminQueueSnapshot?, card: AdminHomeFigures.Card?, pages: [AdminPage]? = nil) -> [AdminAttentionItem] {
        items(queues).filter { item in
            guard item.id != card?.id else { return false }
            if let pages, case .page(let page) = item.target { return pages.contains(page) }
            return true
        }
    }

    /// "All caught up": the role reads at least one queue and none has anything waiting (never
    /// while the card shows the one queue that does).
    static func allCaughtUp(_ queues: AdminQueueSnapshot?) -> Bool {
        guard let q = queues, q.readsAnyQueue else { return false }
        return items(q).isEmpty
    }
}

/// How Admin Home lays its figures into Studio Home's look (pure, unit-tested). Only what the admin
/// endpoints return, never a made-up number.
enum AdminHomeFigures {
    /// The violet card's figure. `currency` nil means `value` is a count of orders.
    struct Hero: Equatable {
        let label: String
        let value: Int
        let currency: String?
        /// The other currencies that sold, largest first.
        var also: [AdminOverview.Sales] = []

        var amount: StudioHomeAmount {
            currency.map { StudioHomeAmount.money(minor: value, currency: $0) } ?? StudioHomeAmount.count(value)
        }

        /// "Also £1,250 · $300" under the amount, the two largest at most ("and 2 more": it is one small
        /// line); nil when no other currency sold.
        var note: String? {
            guard !also.isEmpty else { return nil }
            let amounts: [String] = also.prefix(2).map { Formatters.price(minor: $0.minor, currency: $0.currency) }
            let line = "Also " + amounts.joined(separator: " · ")
            return also.count > 2 ? "\(line) and \(also.count - 2) more" : line
        }
    }

    /// The prompt under the quick actions: something real waiting, opened on its own screen (never approved from here).
    struct Card: Equatable {
        let id: String
        let lead: String
        let text: String
        let cta: String
        let page: AdminPage
    }

    // MARK: Quick actions

    /// The quick actions, in order, for the pages the role has.
    static let tileOrder: [AdminPage] = [.onboard, .payouts, .review, .support, .users]

    /// At most four, pages that are not tabs first (the bar already holds the rest), each group in
    /// `tileOrder`.
    static func tiles(_ pages: [AdminPage], tabs: [AdminTab]) -> [AdminPage] {
        let allowed = tileOrder.filter { pages.contains($0) }
        let notTabs = allowed.filter { AdminTab.destination(for: $0, in: tabs) == nil }
        let inTabs = allowed.filter { AdminTab.destination(for: $0, in: tabs) != nil }
        return Array((notTabs + inTabs).prefix(4))
    }

    /// The quick actions show with two to four pages; a single one is hidden.
    static func tileRow(_ pages: [AdminPage], tabs: [AdminTab]) -> [AdminPage] {
        let t = tiles(pages, tabs: tabs)
        return t.count >= 2 ? t : []
    }

    static func tileTitle(_ page: AdminPage) -> String {
        page == .onboard ? "Onboard brand" : page.title
    }

    /// One line under each tool's name.
    static func detail(_ page: AdminPage) -> String {
        switch page {
        case .home: return ""
        case .onboard: return "From their website or by hand, and founding brands"
        case .payouts: return "Approve or reject brand payouts"
        case .review: return "Applications waiting for Yard"
        case .support: return "Read and answer Yard Support"
        case .users: return "Search, sign-in help, password reset"
        }
    }

    // MARK: Inputs

    /// Paid sales of the last 30 days per currency, largest first (zero totals left out).
    static func sales(_ overview: AdminOverview?) -> [AdminOverview.Sales] {
        (overview?.sales30 ?? []).filter { $0.minor > 0 }.sorted { $0.minor > $1.minor }
    }

    /// Orders per day (UTC) for the last 7 days, today last.
    static func week(_ overview: AdminOverview?) -> [Int] {
        (overview?.daily ?? []).suffix(7).map(\.orders)
    }

    // MARK: Hero

    static let salesLabel = "30-day platform sales"

    /// The past 30 days: platform sales in the largest currency, or orders when nothing sold. nil
    /// without an overview.
    static func hero(_ overview: AdminOverview?) -> Hero? {
        guard let o = overview else { return nil }
        let s = sales(o)
        guard let top = s.first else { return Hero(label: "30-day orders", value: o.orders.last30, currency: nil) }
        return Hero(label: salesLabel, value: top.minor, currency: top.currency, also: Array(s.dropFirst()))
    }

    // MARK: Queues

    /// Payouts waiting for a first or second approval: the finance overview's queue rows, all currencies.
    static func payoutsWaiting(_ finance: AdminFinanceOverview) -> Int {
        finance.payoutQueue
            .filter { AdminPayoutRules.waiting.contains($0.status) }
            .reduce(0) { $0 + $1.n }
    }

    /// Onboardings submitted and waiting for a decision.
    static func submittedBrands(_ onboardings: [AdminOnboarding]) -> Int {
        onboardings.filter { $0.status == "submitted" }.count
    }

    /// One source per count, nil where the role can't read it (or it didn't load). A queue whose page
    /// the role can't open has no count at all: no row, card or badge (a dead end otherwise), as it
    /// has no tile. Brands waiting come from the review list, else (it failed) from the overview.
    static func queues(counts: AdminQueueCounts?, overview: AdminOverview?, finance: AdminFinanceOverview?,
                       submittedBrands: Int?, canReview: Bool, canSupport: Bool) -> AdminQueueSnapshot {
        AdminQueueSnapshot(
            payoutsWaiting: finance.map { Self.payoutsWaiting($0) },
            brandsWaiting: canReview ? (submittedBrands ?? overview?.brands.pendingReview) : nil,
            supportUnread: canSupport ? counts?.support : nil,
            deliveryProblems: counts?.delivery,
            claimedNotLive: counts?.golive
        )
    }

    // MARK: Card

    /// The highest-priority queue with something waiting that the role can open (payouts, then
    /// brand review, then support). Once closed, no card until Admin opens again: the next queue
    /// doesn't take its place.
    static func card(queues: AdminQueueSnapshot?, pages: [AdminPage], dismissed: Set<String>) -> Card? {
        guard let q = queues else { return nil }
        let candidates: [(page: AdminPage, count: Int?)] = [(.payouts, q.payoutsWaiting), (.review, q.brandsWaiting), (.support, q.supportUnread)]
        guard let pick = candidates.first(where: { ($0.count ?? 0) > 0 && pages.contains($0.page) }),
              let n = pick.count
        else { return nil }
        let c = card(for: pick.page, count: n)
        return c.flatMap { dismissed.contains($0.id) ? nil : $0 }
    }

    private static func card(for page: AdminPage, count n: Int) -> Card? {
        switch page {
        case .payouts:
            return Card(id: "payouts", lead: "\(n) \(n == 1 ? "payout" : "payouts") waiting for approval",
                        text: "Check each one on Payouts before you approve it.", cta: "Open payouts", page: .payouts)
        case .review:
            return Card(id: "review", lead: "\(n) \(n == 1 ? "brand" : "brands") waiting for review",
                        text: "Read each application, then approve it or send it back.", cta: "Open brand review", page: .review)
        case .support:
            return Card(id: "support", lead: "\(n) unread support \(n == 1 ? "ticket" : "tickets")",
                        text: "Shoppers and brands are waiting on Yard.", cta: "Open support", page: .support)
        case .home, .onboard, .users:
            return nil
        }
    }

    /// "Ada Obi" → "AO".
    static func initials(_ name: String) -> String {
        let letters = name.split(whereSeparator: \.isWhitespace).prefix(2).compactMap { $0.first.map { String($0).uppercased() } }
        return letters.isEmpty ? "A" : letters.joined()
    }
}

/// Home's data: the queue counts and the platform overview, loaded side by side. The queue counts
/// go to the store (the card, the rows and the bar's badges read them there). The store keeps the
/// model too, so coming back to Home or reopening Admin shows the last figure while it refreshes.
@Observable
@MainActor
final class AdminHomeModel {
    private(set) var overview: AdminOverview?
    private(set) var loaded = false
    /// The page-level error: only when the counts failed and nothing else loaded.
    private(set) var error: String?

    func load(admin: AdminStore) async {
        let adminId = admin.profile?.id
        let readsOverview = admin.readsOverview
        let canPayouts = admin.can(.payouts)
        let canReview = admin.can(.review)
        let canSupport = admin.can(.support)
        // Each source only when the role may read it, all at once; one failing hides only its own part.
        async let countsResult = Self.attempt(admin, true) { try await AdminAPI.queueCounts() }
        async let overviewResult = Self.attempt(admin, readsOverview) { try await AdminAPI.overview() }
        async let financeResult = Self.attempt(admin, canPayouts) { try await AdminAPI.financeOverview() }
        async let reviewResult = Self.attempt(admin, canReview) { try await AdminAPI.onboardings() }
        let (c, o, f, r) = await (countsResult, overviewResult, financeResult, reviewResult)
        // Cancelled (a newer load, Admin closed) or another admin by now: drop these results.
        guard !Task.isCancelled, admin.profile?.id == adminId, adminId != nil else { return }

        let nextCounts = try? c?.get()
        let nextOverview = try? o?.get()
        let nextFinance = try? f?.get()
        let nextReview = try? r?.get()
        let nothingLoaded = nextCounts == nil && nextOverview == nil && nextFinance == nil && nextReview == nil
        // A refresh that got nothing keeps what Home already shows.
        if nothingLoaded, overview != nil || admin.queues?.readsAnyQueue == true { return }
        overview = readsOverview ? (nextOverview ?? overview) : nil
        if nothingLoaded, case .failure(let failure)? = c, (failure as? APIError)?.isCancelled != true {
            error = APIError.message(for: failure)
        } else {
            error = nil
        }
        admin.setQueues(AdminHomeFigures.queues(
            counts: nextCounts, overview: nextOverview, finance: nextFinance,
            submittedBrands: nextReview.map { AdminHomeFigures.submittedBrands($0) },
            canReview: canReview, canSupport: canSupport
        ))
        loaded = true
    }

    /// Runs one admin call when `enabled` (nil when the role can't read it). A 401 ends the admin
    /// session through `admin.call`.
    private static func attempt<T>(_ admin: AdminStore, _ enabled: Bool, _ operation: @escaping () async throws -> T) async -> Result<T, Error>? {
        guard enabled else { return nil }
        do {
            return .success(try await admin.call(operation))
        } catch {
            return .failure(error)
        }
    }
}

/// What Admin Home asks its store to do. Opening a page selects its tab when it has one in the
/// bar, else pushes it on Home's stack; nothing here moves money.
enum AdminHomeAction: Hashable {
    case close
    case me
    case page(AdminPage)
    case web(String)
    case dismissCard(String)
}

/// Admin Home in Studio Home's look: the same violet card, in the same scroll view. Data and
/// navigation live here; the look is `AdminHomeContent`.
///
/// The status-bar glyphs follow the system, as on Studio Home (light in dark mode, dark in light
/// mode): with the navigation bar hidden, SwiftUI offers no per-screen status-bar style (a
/// `toolbarColorScheme` for the navigation bar has no effect), so white glyphs over the violet in
/// light mode would need a UIKit hosting controller for Studio and Admin alike.
@MainActor
struct AdminHomeView: View {
    @Environment(AdminStore.self) private var admin

    @State private var webPage: YouWebPage?
    @AppStorage(HiddenAmounts.storageKey) private var amountsHidden: Bool = false

    var body: some View {
        let model = admin.home
        StudioHomeScroll {
            AdminHomeContent(
                name: admin.profile?.name ?? "Yard admin",
                pages: admin.pages,
                tabs: admin.tabs,
                readsOverview: admin.readsOverview,
                loaded: model.loaded,
                error: model.error,
                overview: model.overview,
                queues: admin.queues,
                dismissedCards: admin.dismissedCards,
                amountsHidden: $amountsHidden,
                onAction: perform,
                onRetry: { await admin.home.load(admin: admin) }
            )
        }
        .refreshable {
            await admin.home.load(admin: admin)
            Haptics.success()
        }
        // Also runs when a screen pushed on Home closes.
        .task(id: admin.dataVersion) { await admin.home.load(admin: admin) }
        // The tab stays alive behind the others: coming back refreshes it quietly.
        .onChange(of: admin.selectedTab) { _, tab in
            guard tab == .home else { return }
            Task { await admin.home.load(admin: admin) }
        }
        .youWebPage($webPage)
    }

    private func perform(_ action: AdminHomeAction) {
        switch action {
        case .close: admin.dismiss()
        case .me: admin.select(.me)
        case .page(let page): admin.open(page)
        case .web(let path): webPage = YouWebPage(url: Config.webURL(path))
        case .dismissCard(let id): admin.dismissCard(id)
        }
    }
}

/// Admin Home's look, with no store (the snapshot tests render it from fixtures): Studio Home's
/// violet card (the person's avatar, close, the platform figure), the quick actions, one prompt, the
/// Orders and This week cards, then the rows that need attention. Tools and Sign out are on Me.
struct AdminHomeContent: View {
    let name: String
    let pages: [AdminPage]
    let tabs: [AdminTab]
    let readsOverview: Bool
    let loaded: Bool
    let error: String?
    let overview: AdminOverview?
    let queues: AdminQueueSnapshot?
    let dismissedCards: Set<String>
    /// "Hide amounts" (the device preference): sums of money blur, counts stay.
    @Binding var amountsHidden: Bool
    var onAction: (AdminHomeAction) -> Void
    var onRetry: () async -> Void
    /// Snapshot tests pass false: no light sweep, bars at full height.
    var animated: Bool = true

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// The readable column on wide screens (the violet card itself takes the width).
    static let maxContentWidth: CGFloat = 640

    init(
        name: String, pages: [AdminPage], tabs: [AdminTab], readsOverview: Bool,
        loaded: Bool, error: String?, overview: AdminOverview?, queues: AdminQueueSnapshot?, dismissedCards: Set<String>,
        amountsHidden: Binding<Bool> = .constant(false),
        onAction: @escaping (AdminHomeAction) -> Void, onRetry: @escaping () async -> Void, animated: Bool = true
    ) {
        self.name = name
        self.pages = pages
        self.tabs = tabs
        self.readsOverview = readsOverview
        self.loaded = loaded
        self.error = error
        self.overview = overview
        self.queues = queues
        self.dismissedCards = dismissedCards
        self._amountsHidden = amountsHidden
        self.onAction = onAction
        self.onRetry = onRetry
        self.animated = animated
    }

    private var card: AdminHomeFigures.Card? {
        AdminHomeFigures.card(queues: queues, pages: pages, dismissed: dismissedCards)
    }

    var body: some View {
        VStack(spacing: StudioHomeSpacing.section) {
            hero
            VStack(spacing: StudioHomeSpacing.section) {
                quickActions
                websiteLine
                if let card {
                    promptCard(card)
                        .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.opacity.combined(with: .move(edge: .top)))
                }
                if !loaded {
                    StudioHomeSkeleton(animated: animated)
                } else if let error {
                    EmptyState.error(message: error) { await onRetry() }
                } else {
                    if let overview {
                        tiles(overview)
                    }
                    attentionRows
                }
            }
            .padding(.horizontal, Spacing.gutter)
            .padding(.bottom, Spacing.l)
            // Wide screens: a readable column, centred.
            .frame(maxWidth: Self.maxContentWidth)
            .frame(maxWidth: .infinity)
            // "Scrolled" once this reaches the status bar: the whole card has gone by.
            .yardScrollEdgeProbe()
        }
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: dismissedCards)
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: loaded)
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: queues)
    }

    // MARK: Card

    /// The platform figure, for roles that read the overview: soft bars while loading. Without one the
    /// card is only as tall as its top row.
    private var hero: some View {
        let figure = readsOverview && loaded ? AdminHomeFigures.hero(overview) : nil
        let isLoading = readsOverview && !loaded && error == nil
        // A count of orders isn't money: nothing to hide, no eye.
        let isCount = figure.map { $0.currency == nil } ?? false
        return StudioHomeHero(showsFigure: figure != nil || isLoading) {
            StudioHomeTopRow(
                initials: AdminHomeFigures.initials(name),
                avatarLabel: "\(name), open Me",
                onAvatar: { onAction(.me) }
            ) {
                StudioHomeHeroButton(icon: .x, label: "Close Admin") { onAction(.close) }
            }
        } figure: {
            StudioHomeFigure(
                label: figure?.label ?? AdminHomeFigures.salesLabel,
                amount: figure?.amount,
                note: figure?.note,
                loadingLabel: "Loading figures",
                amountsHidden: isCount ? nil : $amountsHidden,
                animated: animated
            )
        }
    }

    private func promptCard(_ c: AdminHomeFigures.Card) -> some View {
        StudioHomePromptCard(icon: c.page.icon, lead: c.lead, text: c.text, onClose: { onAction(.dismissCard(c.id)) }) {
            // Only opens the queue: approving happens on its own screen, never here.
            Button {
                Haptics.impact(.light)
                onAction(.page(c.page))
            } label: { StudioHomeCTALabel(title: c.cta) }
            .buttonStyle(PressableButtonStyle(scale: Motion.cardPressScale))
        }
    }

    /// Hidden for a role with fewer than two pages.
    @ViewBuilder
    private var quickActions: some View {
        let tiles = AdminHomeFigures.tileRow(pages, tabs: tabs)
        if !tiles.isEmpty {
            StudioHomeQuickActions(count: tiles.count) {
                ForEach(Array(tiles.enumerated()), id: \.element) { i, page in
                    Button { Haptics.impact(.light); onAction(.page(page)) } label: {
                        StudioHomeQuickAction(title: AdminHomeFigures.tileTitle(page), icon: page.icon, primary: i == 0)
                    }
                    .buttonStyle(PressableButtonStyle(scale: 0.95))
                }
            }
        }
    }

    // MARK: Tiles and rows

    /// For a role with no pages in the app: where its work is (as on Android).
    @ViewBuilder
    private var websiteLine: some View {
        if !pages.contains(where: { $0 != .home }) {
            Text("Your role has no admin pages in the app yet. Use the Yard website.")
                .font(.callout)
                .foregroundStyle(Color.yard.ink3)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, Spacing.s)
        }
    }

    /// Orders of the past 30 days, and the last 7 days of them.
    private func tiles(_ overview: AdminOverview) -> some View {
        let week = AdminHomeFigures.week(overview)
        return HStack(alignment: .top, spacing: Spacing.s) {
            StudioHomeOrdersTile(count: overview.orders.last30, spokenDetail: "\(Formatters.count(overview.orders.paid30)) paid")
            StudioHomeWeekTile(
                values: week,
                orders: week.reduce(0, +),
                spokenBars: "Orders each day of the last 7 days, today last",
                animated: animated && !reduceMotion
            )
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder
    private var attentionRows: some View {
        let items = AdminAttention.rows(queues, card: card, pages: pages)
        if !items.isEmpty {
            StudioHomeSection(title: "To do") {
                ForEach(items) { item in
                    Button {
                        Haptics.selection()
                        switch item.target {
                        case .page(let page): onAction(.page(page))
                        case .web(let path): onAction(.web(path))
                        }
                    } label: {
                        StudioHomeRow(title: item.title, detail: item.detail, leading: .icon(item.icon), value: Formatters.count(item.count))
                    }
                    .buttonStyle(PressableButtonStyle())
                    .transition(.opacity)
                }
            }
        } else if AdminAttention.allCaughtUp(queues) {
            StudioHomeSection(title: "To do") {
                StudioHomeRow(title: "All caught up", detail: "Nothing is waiting on you right now", leading: .icon(.checkCircle))
            }
        }
    }
}
