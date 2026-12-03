import SwiftUI
import Observation

/// One "needs attention" row on Admin Home.
struct AdminAttentionItem: Identifiable, Equatable, Sendable {
    enum Target: Equatable, Sendable {
        case page(AdminPage)
        case web(String)
    }
    let id: String
    let icon: String
    let title: String
    let detail: String
    let count: Int
    let target: Target
}

/// What Admin Home lists as needing attention today, from the counts the role may see (unit-tested).
enum AdminAttention {
    static func items(payoutsWaiting: Int?, brandsWaiting: Int?, supportOpen: Int?, deliveryProblems: Int?, claimedNotLive: Int?) -> [AdminAttentionItem] {
        var out: [AdminAttentionItem] = []
        if let n = payoutsWaiting, n > 0 {
            out.append(AdminAttentionItem(id: "payouts", icon: "banknote", title: "Payouts waiting", detail: "Waiting for an approval", count: n, target: .page(.payouts)))
        }
        if let n = brandsWaiting, n > 0 {
            out.append(AdminAttentionItem(id: "review", icon: "checkmark.seal", title: "Brands waiting for review", detail: "Applications to approve or send back", count: n, target: .page(.review)))
        }
        if let n = supportOpen, n > 0 {
            out.append(AdminAttentionItem(id: "support", icon: "lifepreserver", title: "Open support tickets", detail: "Shoppers and brands waiting on Yard", count: n, target: .page(.support)))
        }
        if let n = deliveryProblems, n > 0 {
            out.append(AdminAttentionItem(id: "delivery", icon: "shippingbox", title: "Problem deliveries", detail: "Opens on the Yard website", count: n, target: .web("/admin/delivery")))
        }
        if let n = claimedNotLive, n > 0 {
            out.append(AdminAttentionItem(id: "golive", icon: "storefront", title: "Claimed, not live yet", detail: "Brands that claimed but haven't published", count: n, target: .web("/admin/brands")))
        }
        return out
    }
}

/// How Admin Home lays its figures into Studio Home's look (pure, unit-tested). Only what the admin
/// endpoints return: the overview has paid sales as one 30-day total per currency and orders per
/// day, so the sales hero has no Today/Week and no money delta; orders can be windowed.
enum AdminHomeFigures {
    /// The hero's figure. `currency` nil means `value` is a count of orders.
    struct Hero: Equatable {
        let label: String
        let value: Int
        let currency: String?
        let delta: String?
        var also: [AdminOverview.Sales] = []
    }

    /// The hero's inset card: something real waiting, opened on its own screen (never approved from here).
    struct Card: Equatable {
        let id: String
        let lead: String
        let text: String
        let cta: String
        let page: AdminPage
    }

    /// The quick tiles, in order, for the pages the role has (at most four).
    static let tileOrder: [AdminPage] = [.onboard, .payouts, .review, .support, .users]

    static func tiles(_ pages: [AdminPage]) -> [AdminPage] {
        Array(tileOrder.filter { pages.contains($0) }.prefix(4))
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

    /// Paid sales of the last 30 days per currency, largest first (zero totals left out).
    static func sales(_ overview: AdminOverview?) -> [AdminOverview.Sales] {
        (overview?.sales30 ?? []).filter { $0.minor > 0 }.sorted { $0.minor > $1.minor }
    }

    /// Orders per day (UTC) for the last 7 days, today last.
    static func week(_ overview: AdminOverview?) -> [Int] {
        (overview?.daily ?? []).suffix(7).map(\.orders)
    }

    /// The windows the hero can switch between: orders by day allow all three; the sales total only the month.
    static func ranges(sales: [AdminOverview.Sales], week: [Int]) -> [StudioSalesRange] {
        sales.isEmpty && !week.isEmpty ? StudioSalesRange.allCases : []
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

    /// Platform sales of the last 30 days; with none, orders (in `range`) are the number.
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

    static func card(payoutsWaiting: Int?, pages: [AdminPage]) -> Card? {
        guard let n = payoutsWaiting, n > 0, pages.contains(.payouts) else { return nil }
        return Card(
            id: "payouts",
            lead: "\(n) \(n == 1 ? "payout" : "payouts") waiting for approval",
            text: "Check each one on Payouts before you approve it.",
            cta: "Open payouts",
            page: .payouts
        )
    }

    /// "Ada Obi" → "AO".
    static func initials(_ name: String) -> String {
        let letters = name.split(whereSeparator: \.isWhitespace).prefix(2).compactMap { $0.first.map { String($0).uppercased() } }
        return letters.isEmpty ? "A" : letters.joined()
    }
}

@Observable
@MainActor
final class AdminHomeModel {
    private(set) var counts: AdminQueueCounts?
    private(set) var overview: AdminOverview?
    private(set) var payoutsWaiting: Int?
    private(set) var brandsWaiting: Int?
    private(set) var supportOpen: Int?
    private(set) var loaded = false
    private(set) var error: String?

    func load(admin: AdminStore) async {
        do {
            counts = try await admin.call { try await AdminAPI.queueCounts() }
            error = nil
        } catch {
            if (error as? APIError)?.isCancelled != true { self.error = APIError.message(for: error) }
        }
        // Each figure only when the role may read it; one failing doesn't hide the others.
        if admin.profile?.permissions.contains("abuse.view") == true {
            overview = try? await admin.call { try await AdminAPI.overview() }
        }
        if admin.can(.payouts) {
            if let page = try? await admin.call({ try await AdminAPI.payouts(statuses: AdminPayoutRules.waiting, before: nil) }) {
                payoutsWaiting = page.payouts.count
            }
        }
        if admin.can(.review) {
            if let list = try? await admin.call({ try await AdminAPI.onboardings() }) {
                brandsWaiting = list.filter { $0.status == "submitted" }.count
            }
        } else if let overview {
            brandsWaiting = overview.brands.pendingReview
        }
        if admin.can(.support) {
            if let list = try? await admin.call({ try await AdminAPI.supportCases(filter: "open") }) {
                supportOpen = list.counts?.open ?? list.items.count
            }
        }
        loaded = true
    }

    var attention: [AdminAttentionItem] {
        AdminAttention.items(payoutsWaiting: payoutsWaiting, brandsWaiting: brandsWaiting, supportOpen: supportOpen, deliveryProblems: counts?.delivery, claimedNotLive: counts?.golive)
    }

    /// True when the role can read at least one queue (so "All caught up" means something).
    var readsAnyQueue: Bool {
        [payoutsWaiting, brandsWaiting, supportOpen, counts?.delivery, counts?.golive].contains { $0 != nil }
    }
}

/// What Admin Home asks its store to do.
enum AdminHomeAction: Hashable {
    case close
    case page(AdminPage)
    case web(String)
    case signOut
}

/// Admin Home in Studio Home's look. Data and navigation live here; the look is `AdminHomeContent`.
@MainActor
struct AdminHomeView: View {
    @Environment(AdminStore.self) private var admin
    @Environment(ToastCenter.self) private var toast

    @State private var model = AdminHomeModel()
    @State private var webPage: YouWebPage?
    @State private var signingOut = false
    @State private var range: StudioSalesRange = .month
    @State private var dismissedCard: String = ""

    var body: some View {
        ScrollView {
            AdminHomeContent(
                name: admin.profile?.name ?? "Yard admin",
                role: admin.profile.map { AdminRoleLabel.label($0.role) },
                pages: admin.pages,
                loaded: model.loaded,
                error: model.counts == nil ? model.error : nil,
                overview: model.overview,
                attention: model.attention,
                payoutsWaiting: model.payoutsWaiting,
                readsAnyQueue: model.readsAnyQueue,
                signingOut: signingOut,
                range: $range,
                dismissedCard: $dismissedCard,
                onAction: perform,
                onRetry: { await model.load(admin: admin) }
            )
            // Wide and landscape screens: a readable column, centred.
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
            .yardScrollEdgeProbe()
        }
        .scrollIndicators(.hidden)
        .background(Color.yard.studioCanvas.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .refreshable {
            await model.load(admin: admin)
            Haptics.success()
        }
        .task(id: admin.dataVersion) { await model.load(admin: admin) }
        .youWebPage($webPage)
    }

    private func perform(_ action: AdminHomeAction) {
        switch action {
        case .close: admin.dismiss()
        case .page(let page): admin.push(.page(page))
        case .web(let path): webPage = YouWebPage(url: Config.webURL(path))
        case .signOut: signOut()
        }
    }

    private func signOut() {
        guard !signingOut else { return }
        signingOut = true
        Haptics.impact(.medium)
        Task { @MainActor in
            await admin.signOut()
            signingOut = false
            toast.show("Signed out of Admin")
        }
    }
}

/// Admin Home's look, with no store (the snapshot tests render it from fixtures): Studio Home's
/// violet hero, quick tiles, the Orders and Weekly activity tiles, the rows that need attention,
/// the tools, and Sign out of Admin.
struct AdminHomeContent: View {
    let name: String
    let role: String?
    let pages: [AdminPage]
    let loaded: Bool
    let error: String?
    let overview: AdminOverview?
    let attention: [AdminAttentionItem]
    let payoutsWaiting: Int?
    let readsAnyQueue: Bool
    let signingOut: Bool
    @Binding var range: StudioSalesRange
    @Binding var dismissedCard: String
    var onAction: (AdminHomeAction) -> Void
    var onRetry: () async -> Void
    /// Snapshot tests pass false: no entrance animation, bars at full height.
    var animated: Bool = true

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(
        name: String, role: String?, pages: [AdminPage], loaded: Bool, error: String?, overview: AdminOverview?,
        attention: [AdminAttentionItem], payoutsWaiting: Int?, readsAnyQueue: Bool, signingOut: Bool,
        range: Binding<StudioSalesRange>, dismissedCard: Binding<String>,
        onAction: @escaping (AdminHomeAction) -> Void, onRetry: @escaping () async -> Void, animated: Bool = true
    ) {
        self.name = name
        self.role = role
        self.pages = pages
        self.loaded = loaded
        self.error = error
        self.overview = overview
        self.attention = attention
        self.payoutsWaiting = payoutsWaiting
        self.readsAnyQueue = readsAnyQueue
        self.signingOut = signingOut
        self._range = range
        self._dismissedCard = dismissedCard
        self.onAction = onAction
        self.onRetry = onRetry
        self.animated = animated
    }

    private var sales: [AdminOverview.Sales] { AdminHomeFigures.sales(overview) }
    private var week: [Int] { AdminHomeFigures.week(overview) }

    private var card: AdminHomeFigures.Card? {
        let c = AdminHomeFigures.card(payoutsWaiting: payoutsWaiting, pages: pages)
        return c?.id == dismissedCard ? nil : c
    }

    private var tools: [AdminPage] { pages.filter { $0 != .home } }

    var body: some View {
        VStack(spacing: 0) {
            hero
            VStack(spacing: Spacing.s) {
                quickTiles
                if !loaded {
                    StudioHomeSkeleton(animated: animated)
                } else if let error {
                    EmptyState.error(message: error) { await onRetry() }
                        .padding(.top, Spacing.xl)
                } else {
                    if let overview {
                        HStack(alignment: .top, spacing: Spacing.s) {
                            StudioHomeContrastTile(
                                title: "Orders",
                                systemImage: "shippingbox.fill",
                                value: Formatters.count(overview.orders.last30),
                                caption: "Past 30 days",
                                extra: "\(Formatters.count(overview.orders.paid30)) paid"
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
                    attentionRows
                }
                toolRows
                Button { onAction(.signOut) } label: {
                    StudioHomeRow(
                        title: "Sign out of Admin",
                        detail: "Studio and shopping stay signed in",
                        leading: .icon("rectangle.portrait.and.arrow.right"),
                        tint: Color.yard.danger,
                        busy: signingOut
                    )
                }
                .buttonStyle(PressableButtonStyle())
                .disabled(signingOut)
                .padding(.top, Spacing.m)
            }
            .padding(.horizontal, Spacing.gutter)
            .padding(.top, Spacing.l)
            .padding(.bottom, Spacing.xl)
        }
        .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: range)
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: dismissedCard)
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: loaded)
    }

    // MARK: Hero

    private var hero: some View {
        StudioHomeHero {
            StudioHomeGreeting(initials: AdminHomeFigures.initials(name), name: name, detail: role) {
                StudioHomeHeroButton(systemImage: "xmark", label: "Close Admin") { onAction(.close) }
            }
            figure
            if let card {
                StudioHomeHeroCard(lead: card.lead, text: card.text, onClose: { dismissedCard = card.id }) {
                    Button {
                        Haptics.impact(.light)
                        onAction(.page(card.page))
                    } label: { StudioHomeCTALabel(title: card.cta) }
                    .buttonStyle(PressableButtonStyle(scale: Motion.cardPressScale))
                }
                .padding(.top, 20)
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
    }

    @ViewBuilder
    private var figure: some View {
        let hero = loaded ? AdminHomeFigures.hero(sales: sales, week: week, ordersToday: overview?.today?.orders, orders30: overview?.orders.last30, range: range) : nil
        if hero != nil || (!loaded && error == nil) {
            let ranges = AdminHomeFigures.ranges(sales: sales, week: week)
            let amount = hero.map { h in h.currency.map { Formatters.price(minor: h.value, currency: $0) } ?? Formatters.count(h.value) }
            StudioHomeHeroFigure(
                label: hero?.label ?? "Platform sales",
                amount: amount,
                amountLabel: "\(hero?.label ?? ""): \(amount ?? "")",
                delta: hero?.delta,
                note: hero.flatMap { h -> String? in h.also.isEmpty ? nil : "Also " + h.also.map { Formatters.price(minor: $0.minor, currency: $0.currency) }.joined(separator: " · ") },
                loadingLabel: "Loading figures"
            ) {
                if ranges.count > 1 {
                    StudioHomeRangePicker(selection: $range, options: ranges) { $0.title }
                }
            }
            .padding(.top, Spacing.xl)
        }
    }

    // MARK: Tiles and rows

    @ViewBuilder
    private var quickTiles: some View {
        let tiles = AdminHomeFigures.tiles(pages)
        if !tiles.isEmpty {
            HStack(spacing: Spacing.s) {
                ForEach(Array(tiles.enumerated()), id: \.element) { i, page in
                    Button { Haptics.impact(.light); onAction(.page(page)) } label: {
                        StudioHomeQuickTile(title: AdminHomeFigures.tileTitle(page), systemImage: page.systemImage, accent: i == 0)
                    }
                    .buttonStyle(PressableButtonStyle(scale: 0.95))
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder
    private var attentionRows: some View {
        // The card already shows the payouts waiting; closing it puts them back in the rows.
        let items = attention.filter { card == nil || $0.id != "payouts" }
        if items.isEmpty {
            if readsAnyQueue {
                StudioHomeRow(title: "All caught up", detail: "Nothing is waiting on you right now", leading: .icon("checkmark.circle"))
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

    @ViewBuilder
    private var toolRows: some View {
        if tools.isEmpty {
            Text("Your role has no admin pages in the app yet. Use the Yard website.")
                .font(.callout)
                .foregroundStyle(Color.yard.ink3)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, Spacing.m)
        } else {
            StudioHomeSectionTitle(title: "Tools")
                .frame(maxWidth: .infinity, alignment: .leading)
            ForEach(tools) { page in
                Button {
                    Haptics.selection()
                    onAction(.page(page))
                } label: {
                    StudioHomeRow(title: page.title, detail: AdminHomeFigures.detail(page), leading: .icon(page.systemImage), chevron: true)
                }
                .buttonStyle(PressableButtonStyle())
            }
        }
    }
}
