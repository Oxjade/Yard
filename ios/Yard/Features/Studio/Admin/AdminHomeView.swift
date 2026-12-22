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
/// endpoints return, never a made-up number:
/// - A. `salesDaily` present (with 7 days of `daily`): platform sales in the picked window, in the
///   largest currency, with what the latest days added.
/// - B. An older server (no `salesDaily`): the 30-day sales total, no picker, an orders chip.
/// - C. No sales: orders are the number, windowed by `daily`.
/// - D. No overview: no figure.
enum AdminHomeFigures {
    /// The hero's figure. `currency` nil means `value` is a count of orders.
    struct Hero: Equatable {
        let label: String
        let value: Int
        let currency: String?
        let delta: String?
        var also: [AdminOverview.Sales] = []
        /// What VoiceOver reads before the amount when it says more than `label` ("Platform sales today").
        var spokenLabel: String? = nil

        var spoken: String { spokenLabel ?? label }
    }

    /// The card under the hero: something real waiting, opened on its own screen (never approved from here).
    struct Card: Equatable {
        let id: String
        let lead: String
        let text: String
        let cta: String
        let page: AdminPage
    }

    /// The contrast tile: orders in the hero's window (mode A), else the past 30 days.
    struct OrdersTile: Equatable {
        let value: Int
        let caption: String
        /// Paid orders of the same window, when the overview has them (the 30 days only).
        let paid: Int?
    }

    /// The window the hero opens on (Studio's default).
    static let defaultRange: StudioSalesRange = .month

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

    /// The overview's 30 UTC days, oldest first (today last).
    static func days(_ overview: AdminOverview?) -> [String] {
        (overview?.daily ?? []).map(\.day)
    }

    /// Paid sales per day and currency; empty when the server didn't send them.
    static func salesDaily(_ overview: AdminOverview?) -> [AdminOverview.SalesDay] {
        overview?.salesDaily ?? []
    }

    /// Mode A: sales per day are there (and at least a week of days), so the money has windows.
    static func hasSalesWindows(_ overview: AdminOverview?) -> Bool {
        !sales(overview).isEmpty && !salesDaily(overview).isEmpty && days(overview).count >= 7
    }

    /// Paid sales in `currency` over `days` (a day with no entry counts as 0).
    static func sum(_ salesDaily: [AdminOverview.SalesDay], currency: String, days: Set<String>) -> Int {
        salesDaily.reduce(0) { total, d in d.currency == currency && days.contains(d.day) ? total + d.minor : total }
    }

    /// The other currencies with sales over `days`, largest first (ties by code).
    static func others(_ salesDaily: [AdminOverview.SalesDay], primary: String, days: Set<String>) -> [AdminOverview.Sales] {
        var totals: [String: Int] = [:]
        for d in salesDaily where d.currency != primary && days.contains(d.day) {
            totals[d.currency, default: 0] += d.minor
        }
        return totals
            .filter { $0.value > 0 }
            .map { AdminOverview.Sales(currency: $0.key, minor: $0.value) }
            .sorted { $0.minor != $1.minor ? $0.minor > $1.minor : $0.currency < $1.currency }
    }

    // MARK: Hero

    /// The windows the hero can switch between for this overview.
    static func ranges(_ overview: AdminOverview?) -> [StudioSalesRange] {
        hasSalesWindows(overview) ? StudioSalesRange.allCases : ranges(sales: sales(overview), week: week(overview))
    }

    /// Modes B and C: orders by day allow all three windows; the 30-day sales total only the month.
    static func ranges(sales: [AdminOverview.Sales], week: [Int]) -> [StudioSalesRange] {
        sales.isEmpty && !week.isEmpty ? StudioSalesRange.allCases : []
    }

    /// The hero's figure for this overview and window (nil: no figure).
    static func hero(_ overview: AdminOverview?, range: StudioSalesRange) -> Hero? {
        guard let o = overview else { return nil }
        let s = sales(o)
        if hasSalesWindows(o) { return salesHero(o, sales: s, range: range) }
        return hero(sales: s, week: week(o), ordersToday: o.today?.orders, orders30: o.orders.last30, range: range)
    }

    private static func orders(_ n: Int) -> String { "\(n) \(n == 1 ? "order" : "orders")" }

    /// "+12 orders past week", from the orders per day (nil without 7 days of them).
    static func weekDelta(_ week: [Int]) -> String? {
        guard week.count >= 7 else { return nil }
        let n = week.reduce(0, +)
        return n == 0 ? "No orders past week" : "+\(orders(n)) past week"
    }

    static func weekCaption(_ week: [Int]) -> String {
        let n = week.reduce(0, +)
        return n == 0 ? "No orders yet this week" : "\(orders(n)) this week"
    }

    /// Modes B and C: platform sales of the last 30 days; with none, orders (in `range`) are the number.
    static func hero(sales: [AdminOverview.Sales], week: [Int], ordersToday: Int?, orders30: Int?, range: StudioSalesRange) -> Hero? {
        if let top = sales.first {
            return Hero(label: "Platform sales, past 30 days", value: top.minor, currency: top.currency, delta: weekDelta(week), also: Array(sales.dropFirst()))
        }
        guard let today = ordersToday else { return nil }
        if week.isEmpty { return Hero(label: "Orders today", value: today, currency: nil, delta: nil) }
        switch range {
        case .today:
            return Hero(label: "Orders", value: today, currency: nil, delta: nil)
        case .week:
            return Hero(label: "Orders", value: week.reduce(0, +), currency: nil, delta: today == 0 ? "No orders today" : "+\(orders(today)) today")
        case .month:
            return Hero(label: "Orders", value: orders30 ?? week.reduce(0, +), currency: nil, delta: weekDelta(week))
        }
    }

    /// Mode A: platform sales in the largest 30-day currency (the same in every window), the chip
    /// saying what the latest days added, and the other currencies of the window under it.
    private static func salesHero(_ o: AdminOverview, sales: [AdminOverview.Sales], range: StudioSalesRange) -> Hero? {
        guard let top = sales.first, let today = o.daily.last else { return nil }
        let primary = top.currency
        let perDay = salesDaily(o)
        let todaySet: Set<String> = [today.day]
        let weekSet = Set(o.daily.suffix(7).map(\.day))
        func plus(_ minor: Int) -> String { "+" + Formatters.price(minor: minor, currency: primary) }
        switch range {
        case .today:
            let n = today.orders
            return Hero(label: "Platform sales", value: sum(perDay, currency: primary, days: todaySet), currency: primary,
                        delta: n == 0 ? "No orders yet" : orders(n),
                        also: others(perDay, primary: primary, days: todaySet),
                        spokenLabel: "Platform sales today")
        case .week:
            let t = sum(perDay, currency: primary, days: todaySet)
            return Hero(label: "Platform sales", value: sum(perDay, currency: primary, days: weekSet), currency: primary,
                        delta: t > 0 ? "\(plus(t)) today" : "No sales today",
                        also: others(perDay, primary: primary, days: weekSet),
                        spokenLabel: "Platform sales, past 7 days")
        case .month:
            let w = sum(perDay, currency: primary, days: weekSet)
            return Hero(label: "Platform sales", value: top.minor, currency: primary,
                        delta: w > 0 ? "\(plus(w)) past week" : "No sales past week",
                        also: Array(sales.dropFirst()),
                        spokenLabel: "Platform sales, past 30 days")
        }
    }

    /// The big number: money in its currency, else a count of orders.
    static func amount(_ hero: Hero) -> String {
        hero.currency.map { Formatters.price(minor: hero.value, currency: $0) } ?? Formatters.count(hero.value)
    }

    /// "Also £1,250 · $300" under the amount; nil when no other currency sold in the window.
    static func note(_ hero: Hero) -> String? {
        guard !hero.also.isEmpty else { return nil }
        return "Also " + hero.also.map { Formatters.price(minor: $0.minor, currency: $0.currency) }.joined(separator: " · ")
    }

    // MARK: Bento

    static func ordersTile(_ overview: AdminOverview, range: StudioSalesRange) -> OrdersTile {
        let month = OrdersTile(value: overview.orders.last30, caption: StudioSalesRange.month.caption, paid: overview.orders.paid30)
        guard hasSalesWindows(overview) else { return month }
        switch range {
        case .today:
            return OrdersTile(value: overview.daily.last?.orders ?? 0, caption: StudioSalesRange.today.caption, paid: nil)
        case .week:
            return OrdersTile(value: overview.daily.suffix(7).reduce(0) { $0 + $1.orders }, caption: StudioSalesRange.week.caption, paid: nil)
        case .month:
            return month
        }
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
/// go to the store (the card, the rows and the bar's badges read them there).
@Observable
@MainActor
final class AdminHomeModel {
    private(set) var counts: AdminQueueCounts?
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
        counts = nextCounts
        overview = nextOverview
        if case .failure(let failure)? = c, (failure as? APIError)?.isCancelled != true,
           nextOverview == nil, nextFinance == nil, nextReview == nil {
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

/// Admin Home in Studio Home's look: the violet runs from the top edge of the screen, under the
/// status bar (the scroll view's backdrop), and the status bar turns to the canvas only once the
/// tiles have scrolled under it. Data and navigation live here; the look is `AdminHomeContent`.
///
/// The status-bar glyphs follow the system, as on Studio Home (light in dark mode, dark in light
/// mode): with the navigation bar hidden, SwiftUI offers no per-screen status-bar style (a
/// `toolbarColorScheme` for the navigation bar has no effect), so white glyphs over the violet in
/// light mode would need a UIKit hosting controller for Studio and Admin alike.
@MainActor
struct AdminHomeView: View {
    @Environment(AdminStore.self) private var admin

    @State private var model = AdminHomeModel()
    @State private var webPage: YouWebPage?
    @State private var range: StudioSalesRange = AdminHomeFigures.defaultRange
    @AppStorage(HiddenAmounts.storageKey) private var amountsHidden: Bool = false

    var body: some View {
        GeometryReader { geo in
            ScrollView {
                AdminHomeContent(
                    name: admin.profile?.name ?? "Yard admin",
                    role: admin.profile.map { AdminRoleLabel.label($0.role) },
                    pages: admin.pages,
                    tabs: admin.tabs,
                    readsOverview: admin.readsOverview,
                    loaded: model.loaded,
                    error: model.error,
                    overview: model.overview,
                    queues: admin.queues,
                    dismissedCards: admin.dismissedCards,
                    range: $range,
                    amountsHidden: $amountsHidden,
                    hour: studioHomeCurrentHour(),
                    onAction: perform,
                    onRetry: { await model.load(admin: admin) }
                )
                // At least a screen tall, on the canvas: the backdrop's violet shows only above the hero.
                .frame(minHeight: geo.size.height, alignment: .top)
                .background { Color.yard.studioCanvas }
            }
            .scrollIndicators(.hidden)
            .studioHomeScrollBackdrop()
            .yardTopChrome(surface: .whenScrolled)
            .toolbar(.hidden, for: .navigationBar)
            .refreshable {
                await model.load(admin: admin)
                Haptics.success()
            }
            .task(id: admin.dataVersion) { await model.load(admin: admin) }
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
/// violet hero (greeting with the role, the platform figure, the quick actions), one card, the
/// Orders and Weekly activity tiles, then the rows that need attention. Tools and Sign out are on Me.
struct AdminHomeContent: View {
    let name: String
    let role: String?
    let pages: [AdminPage]
    let tabs: [AdminTab]
    let readsOverview: Bool
    let loaded: Bool
    let error: String?
    let overview: AdminOverview?
    let queues: AdminQueueSnapshot?
    let dismissedCards: Set<String>
    @Binding var range: StudioSalesRange
    /// "Hide amounts" (the device preference): sums of money blur, counts stay.
    @Binding var amountsHidden: Bool
    /// The hour of the day (0 to 23), for the greeting.
    let hour: Int
    var onAction: (AdminHomeAction) -> Void
    var onRetry: () async -> Void
    /// Snapshot tests pass false: no entrance animation, bars at full height.
    var animated: Bool = true

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// The readable column on wide screens (the violet itself runs edge to edge).
    static let maxContentWidth: CGFloat = 640

    init(
        name: String, role: String?, pages: [AdminPage], tabs: [AdminTab], readsOverview: Bool,
        loaded: Bool, error: String?, overview: AdminOverview?, queues: AdminQueueSnapshot?, dismissedCards: Set<String>,
        range: Binding<StudioSalesRange>, amountsHidden: Binding<Bool> = .constant(false), hour: Int = 9,
        onAction: @escaping (AdminHomeAction) -> Void, onRetry: @escaping () async -> Void, animated: Bool = true
    ) {
        self.name = name
        self.role = role
        self.pages = pages
        self.tabs = tabs
        self.readsOverview = readsOverview
        self.loaded = loaded
        self.error = error
        self.overview = overview
        self.queues = queues
        self.dismissedCards = dismissedCards
        self._range = range
        self._amountsHidden = amountsHidden
        self.hour = hour
        self.onAction = onAction
        self.onRetry = onRetry
        self.animated = animated
    }

    private var card: AdminHomeFigures.Card? {
        AdminHomeFigures.card(queues: queues, pages: pages, dismissed: dismissedCards)
    }

    var body: some View {
        VStack(spacing: 0) {
            hero
            VStack(spacing: Spacing.s) {
                websiteLine
                if let card {
                    promptCard(card)
                        .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.opacity.combined(with: .move(edge: .top)))
                }
                if !loaded {
                    StudioHomeSkeleton(animated: animated)
                } else if let error {
                    EmptyState.error(message: error) { await onRetry() }
                        .padding(.top, Spacing.xl)
                } else {
                    if let overview {
                        bento(overview)
                    }
                    attentionRows
                }
            }
            .padding(.horizontal, Spacing.gutter)
            .padding(.top, Spacing.l)
            .padding(.bottom, Spacing.xl)
            // Wide screens: a readable column, centred.
            .frame(maxWidth: Self.maxContentWidth)
            .frame(maxWidth: .infinity)
            // "Scrolled" once the tiles reach the status bar: the whole hero has gone by.
            .yardScrollEdgeProbe()
        }
        .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: range)
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: dismissedCards)
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: loaded)
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: queues)
    }

    // MARK: Hero

    private var hero: some View {
        StudioHomeHero(contentMaxWidth: Self.maxContentWidth) {
            StudioHomeGreeting(
                initials: AdminHomeFigures.initials(name),
                line: [studioHomeGreeting(hour: hour), role ?? ""].filter { !$0.isEmpty }.joined(separator: " · "),
                name: name,
                avatarLabel: "\(name), open Me",
                onAvatar: { onAction(.me) }
            ) {
                StudioHomeHeroButton(icon: .xBold, label: "Close Admin", iconSize: 18) { onAction(.close) }
            }
            figure
            quickActions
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

    /// The platform figure, for roles that read the overview: soft blocks while loading, nothing
    /// when the overview didn't come.
    @ViewBuilder
    private var figure: some View {
        if readsOverview {
            let hero = loaded ? AdminHomeFigures.hero(overview, range: range) : nil
            if hero != nil || (!loaded && error == nil) {
                let ranges = loaded ? AdminHomeFigures.ranges(overview) : []
                let amount = hero.map { AdminHomeFigures.amount($0) }
                StudioHomeHeroFigure(
                    label: hero?.label ?? "Platform sales",
                    amount: amount,
                    spokenLabel: hero?.spoken ?? "Platform sales",
                    delta: hero?.delta,
                    note: hero.flatMap { AdminHomeFigures.note($0) },
                    loadingLabel: "Loading figures",
                    // A count of orders isn't money: nothing to hide, no eye.
                    amountsHidden: hero?.currency == nil ? nil : $amountsHidden
                ) {
                    if ranges.count > 1 {
                        StudioHomeRangePicker(selection: $range, options: ranges) { $0.title }
                    }
                }
                .padding(.top, 28)
            }
        }
    }

    /// Round buttons in equal columns, inside the violet; the hero simply ends sooner for a role
    /// with fewer than two.
    @ViewBuilder
    private var quickActions: some View {
        let tiles = AdminHomeFigures.tileRow(pages, tabs: tabs)
        if !tiles.isEmpty {
            HStack(alignment: .top, spacing: 0) {
                ForEach(Array(tiles.enumerated()), id: \.element) { i, page in
                    Button { Haptics.impact(.light); onAction(.page(page)) } label: {
                        StudioHomeQuickAction(title: AdminHomeFigures.tileTitle(page), icon: page.icon, primary: i == 0)
                    }
                    .buttonStyle(PressableButtonStyle(scale: 0.95))
                }
            }
            .padding(.top, Spacing.xl)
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

    /// Orders (in the hero's window when sales have windows) and the last 7 days of orders.
    private func bento(_ overview: AdminOverview) -> some View {
        let tile = AdminHomeFigures.ordersTile(overview, range: range)
        let week = AdminHomeFigures.week(overview)
        return HStack(alignment: .top, spacing: Spacing.s) {
            StudioHomeContrastTile(
                title: "Orders",
                icon: .packageFill,
                value: Formatters.count(tile.value),
                caption: tile.caption,
                extra: tile.paid.map { "\(Formatters.count($0)) paid" }
            )
            .accessibilityElement(children: .combine)
            StudioHomeActivityTile(
                title: "Weekly activity",
                caption: AdminHomeFigures.weekCaption(week),
                values: week,
                accessibilityText: "Orders each day of the last 7 days, today last",
                animated: animated && !reduceMotion
            )
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder
    private var attentionRows: some View {
        let items = AdminAttention.rows(queues, card: card, pages: pages)
        if items.isEmpty {
            if AdminAttention.allCaughtUp(queues) {
                StudioHomeRow(title: "All caught up", detail: "Nothing is waiting on you right now", leading: .icon(.checkCircle))
            }
        } else {
            ForEach(items) { item in
                Button {
                    Haptics.selection()
                    switch item.target {
                    case .page(let page): onAction(.page(page))
                    case .web(let path): onAction(.web(path))
                    }
                } label: {
                    StudioHomeRow(title: item.title, detail: item.detail, leading: .icon(item.icon), value: Formatters.count(item.count), chevron: true)
                }
                .buttonStyle(PressableButtonStyle())
                .transition(.opacity)
            }
        }
    }
}
