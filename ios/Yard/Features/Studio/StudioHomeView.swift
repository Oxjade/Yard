import SwiftUI
import Observation

/// Which sales window the Home hero shows.
enum StudioSalesRange: String, CaseIterable, Hashable, Sendable {
    case today
    case week
    case month

    var title: String {
        switch self {
        case .today: return "Today"
        case .week: return "Week"
        case .month: return "Month"
        }
    }

    /// The Orders tile's caption.
    var caption: String {
        switch self {
        case .today: return "Today"
        case .week: return "Past 7 days"
        case .month: return "Past 30 days"
        }
    }
}

@Observable
@MainActor
final class StudioHomeModel {
    private(set) var dashboard: StudioDashboard?
    private(set) var loading: Bool = false
    private(set) var error: String?
    /// Suggestions from Yard waiting (the "Yard prepared N products for you" card).
    private(set) var suggestions: [StudioProposal] = []

    /// The 7-day dashboard: its `sales` carries today / week / month, its series the Weekly activity bars.
    func load(studio: StudioStore, force: Bool = false) async {
        if !force, dashboard != nil { return }
        loading = true
        defer { loading = false }
        do {
            let next = try await studio.call { try await StudioAPI.dashboard(days: 7) }
            dashboard = next
            error = nil
            studio.brandCurrency = next.brand.currency
            studio.toShipCount = next.toShip.total
            studio.unreadCount = next.unreadMessages ?? 0
            studio.websitePieces = next.websitePieces
        } catch {
            if (error as? APIError)?.isCancelled != true {
                self.error = APIError.message(for: error)
            }
        }
        if let list = try? await studio.call({ try await StudioAPI.suggestions(status: "pending") }) {
            suggestions = list.pending
            studio.suggestionsPending = list.pending.count
        }
    }
}

/// Studio Home, a wallet: the violet hero with the round quick actions, one card, the Orders and Weekly
/// activity tiles, then the to-do rows and the shop's numbers. Data and navigation live here; the look is `StudioHomeContent`.
@MainActor
struct StudioHomeView: View {
    @Environment(StudioStore.self) private var studio

    @State private var model = StudioHomeModel()
    @State private var range: StudioSalesRange = .month
    @State private var dismissedCard: String = ""
    @AppStorage(HiddenAmounts.storageKey) private var amountsHidden: Bool = false

    var body: some View {
        let brand = studio.activeBrand
        let name = model.dashboard?.brand.name ?? brand?.name ?? "your shop"
        let handle = model.dashboard?.brand.handle ?? brand?.handle ?? ""
        // The violet runs up under the status bar: the backdrop paints it behind the scroll view
        // (a scroll view insets its content below the status bar), and the content keeps its own
        // canvas at least a screen tall so the violet only ever shows above the hero.
        GeometryReader { geo in
            ScrollView {
                StudioHomeContent(
                    brandName: name,
                    initials: brand?.initials ?? String(name.prefix(1)).uppercased(),
                    logoURL: brand.flatMap { ($0.isPrivateLogo && studio.profile == nil) ? nil : $0.logoURL },
                    status: brand?.isRestricted == true ? .restricted : (brand?.isPending == true ? .inReview : .live),
                    dashboard: model.dashboard,
                    error: model.error,
                    suggestions: model.suggestions.count,
                    suggestionsAllNew: model.suggestions.allSatisfy { $0.isNew },
                    showsPayouts: brand?.canSeePayouts ?? false,
                    shareURL: handle.isEmpty ? nil : Config.webURL("/brands/\(handle)"),
                    range: $range,
                    dismissedCard: $dismissedCard,
                    amountsHidden: $amountsHidden,
                    hour: studioHomeCurrentHour(),
                    onAction: perform,
                    onRetry: { await model.load(studio: studio, force: true) },
                    pickupBanner: AnyView(StudioCourierReadyBanner())
                )
                .frame(minHeight: geo.size.height, alignment: .top)
                .background { Color.yard.studioCanvas }
            }
            .scrollIndicators(.hidden)
            .studioHomeScrollBackdrop()
            .toolbar(.hidden, for: .navigationBar)
            .refreshable {
                await model.load(studio: studio, force: true)
                Haptics.success()
            }
            .task(id: "\(studio.activeBrandId ?? "")-\(studio.dataVersion)") {
                await model.load(studio: studio, force: studio.dataVersion > 0)
            }
            .task(id: studio.activeBrandId) {
                await studio.loadCourier()
            }
        }
    }

    private func perform(_ action: StudioHomeAction) {
        switch action {
        case .avatar: studio.select(.me)
        case .inbox, .messages: studio.show(.inbox, in: .me)
        case .add: studio.isQuickAddPresented = true
        case .orders, .ship: studio.select(.orders)
        case .payouts: studio.show(.payouts, in: .me)
        case .suggestions: studio.show(.suggestions(focusAcceptAll: true), in: .products)
        case .support: studio.show(.thread(.support), in: .me)
        case .lowStock:
            studio.lowStockFilterRequested = true
            studio.select(.products)
        case .website: studio.show(.websitePieces, in: .products)
        case .product(let id): studio.show(.product(id: id), in: .products)
        }
    }
}

enum StudioHomeAction: Hashable {
    case avatar, inbox, add, orders, payouts, suggestions, support, ship, lowStock, messages, website
    case product(String)
}

/// The brand's state as Home shows it.
enum StudioHomeBrandStatus: Sendable { case live, inReview, restricted }

/// The card under the hero: one thing worth doing now ("Get set up" in the wallet reference).
struct StudioHomeCard: Equatable {
    enum Action: Equatable { case suggestions, add, share, support }
    let id: String
    let lead: String
    let text: String
    let cta: String
    let action: Action

    var icon: YardIcon {
        switch action {
        case .suggestions: return .sparkle
        case .add: return .hourglass
        case .share: return .package
        case .support: return .warning
        }
    }

    static func pick(status: StudioHomeBrandStatus, dashboard: StudioDashboard?, suggestions: Int, allNew: Bool, brandName: String) -> StudioHomeCard? {
        if status == .restricted {
            return StudioHomeCard(id: "restricted", lead: "Publishing is paused", text: "Yard paused publishing and replies for \(brandName). Ask Yard Support what to change.", cta: "Message Yard Support", action: .support)
        }
        if suggestions > 0 {
            return StudioHomeCard(id: "suggestions", lead: StudioBatchCopy.preparedTitle(suggestions, allNew: allNew), text: "Nothing goes live until you accept.", cta: suggestions == 1 ? "Accept it" : "Accept all", action: .suggestions)
        }
        if status == .inReview {
            return StudioHomeCard(id: "review", lead: "Your shop is in review", text: "Add products now. They go live once Yard approves \(brandName).", cta: "Add a product", action: .add)
        }
        if let d = dashboard, d.sales.month.orders == 0 {
            return StudioHomeCard(id: "first-order", lead: "Get your first order", text: "Share your shop link so people can find you on Yard.", cta: "Share shop", action: .share)
        }
        return nil
    }
}

/// The pill under the amount: what the latest days added ("+₦300,000 past week").
func studioHeroDelta(_ d: StudioDashboard, range: StudioSalesRange) -> String {
    let currency = d.brand.currency
    func signed(_ minor: Int) -> String { (minor < 0 ? "−" : "+") + Formatters.price(minor: abs(minor), currency: currency) }
    switch range {
    case .month: return d.sales.week.orders == 0 ? "No orders past week" : "\(signed(d.sales.week.netMinor)) past week"
    case .week: return d.sales.today.orders == 0 ? "No orders today" : "\(signed(d.sales.today.netMinor)) today"
    case .today:
        let n = d.sales.today.orders
        return n == 0 ? "No orders yet" : "\(n) \(n == 1 ? "order" : "orders")"
    }
}

/// Studio Home's look, with no store: the snapshot tests render it from fixtures.
struct StudioHomeContent: View {
    let brandName: String
    let initials: String
    let logoURL: URL?
    let status: StudioHomeBrandStatus
    let dashboard: StudioDashboard?
    let error: String?
    let suggestions: Int
    let suggestionsAllNew: Bool
    let showsPayouts: Bool
    let shareURL: URL?
    @Binding var range: StudioSalesRange
    @Binding var dismissedCard: String
    /// "Hide amounts" (the device preference): every sum of money on Home blurs, counts stay.
    @Binding var amountsHidden: Bool
    /// The hour of the day (0 to 23), for the greeting.
    let hour: Int
    var onAction: (StudioHomeAction) -> Void
    var onRetry: () async -> Void
    /// Snapshot tests pass false: no entrance animation, bars at full height.
    var animated: Bool = true
    /// The courier readiness banner (Shipping), first under the hero.
    var pickupBanner: AnyView? = nil

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(
        brandName: String, initials: String, logoURL: URL?, status: StudioHomeBrandStatus,
        dashboard: StudioDashboard?, error: String?, suggestions: Int, suggestionsAllNew: Bool,
        showsPayouts: Bool, shareURL: URL?,
        range: Binding<StudioSalesRange>, dismissedCard: Binding<String>,
        amountsHidden: Binding<Bool> = .constant(false), hour: Int = 9,
        onAction: @escaping (StudioHomeAction) -> Void, onRetry: @escaping () async -> Void, animated: Bool = true,
        pickupBanner: AnyView? = nil
    ) {
        self.brandName = brandName
        self.initials = initials
        self.logoURL = logoURL
        self.status = status
        self.dashboard = dashboard
        self.error = error
        self.suggestions = suggestions
        self.suggestionsAllNew = suggestionsAllNew
        self.showsPayouts = showsPayouts
        self.shareURL = shareURL
        self._range = range
        self._dismissedCard = dismissedCard
        self._amountsHidden = amountsHidden
        self.hour = hour
        self.onAction = onAction
        self.onRetry = onRetry
        self.animated = animated
        self.pickupBanner = pickupBanner
    }

    private var card: StudioHomeCard? {
        let c = StudioHomeCard.pick(status: status, dashboard: dashboard, suggestions: suggestions, allNew: suggestionsAllNew, brandName: brandName)
        return c?.id == dismissedCard ? nil : c
    }

    var body: some View {
        VStack(spacing: 0) {
            hero
            VStack(spacing: Spacing.s) {
                if let pickupBanner {
                    pickupBanner
                }
                if let card {
                    promptCard(card)
                        .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.opacity.combined(with: .move(edge: .top)))
                }
                if let d = dashboard {
                    HStack(alignment: .top, spacing: Spacing.s) {
                        ordersTile(d)
                        weeklyTile(d)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    todoRows(d)
                    yourShop(d)
                } else if let error {
                    EmptyState.error(message: error) { await onRetry() }
                        .padding(.top, Spacing.xl)
                } else {
                    skeleton
                }
            }
            .padding(.horizontal, Spacing.gutter)
            .padding(.top, Spacing.l)
            .padding(.bottom, Spacing.l)
        }
        .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: range)
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: dismissedCard)
    }

    // MARK: Hero

    private var hero: some View {
        StudioHomeHero {
            StudioHomeGreeting(
                initials: initials,
                logoURL: logoURL,
                isBrand: true,
                line: studioHomeGreeting(hour: hour),
                name: brandName,
                avatarLabel: "\(brandName), open Me",
                onAvatar: { onAction(.avatar) }
            ) {
                let unread = dashboard?.unreadMessages ?? 0
                StudioHomeHeroButton(icon: .chatCircleDots, label: unread > 0 ? "Inbox, \(unread) unread" : "Inbox", dot: unread > 0) {
                    onAction(.inbox)
                }
            }

            let amount = dashboard.map { Formatters.price(minor: window($0).netMinor, currency: $0.brand.currency) }
            StudioHomeHeroFigure(
                label: "Your sales",
                amount: amount,
                spokenLabel: "Net sales, \(range.title.lowercased())",
                delta: dashboard.map { studioHeroDelta($0, range: range) },
                amountsHidden: $amountsHidden
            ) {
                StudioHomeRangePicker(selection: $range, options: StudioSalesRange.allCases) { $0.title }
            }
            .padding(.top, 28)

            quickActions
                .padding(.top, Spacing.xl)
        }
    }

    private func window(_ d: StudioDashboard) -> StudioSalesWindow {
        switch range {
        case .today: return d.sales.today
        case .week: return d.sales.week
        case .month: return d.sales.month
        }
    }

    private func promptCard(_ c: StudioHomeCard) -> some View {
        StudioHomePromptCard(icon: c.icon, lead: c.lead, text: c.text, onClose: { dismissedCard = c.id }) {
            // Only the bulk Accept all keeps the slide look; the rest are plain pills.
            if c.action == .suggestions {
                Button {
                    Haptics.impact(.light)
                    onAction(.suggestions)
                } label: { StudioHomeCTALabel(title: c.cta, slide: true) }
                .buttonStyle(PressableButtonStyle(scale: Motion.cardPressScale))
            } else if c.action == .share, let shareURL {
                ShareLink(item: shareURL) { StudioHomeCTALabel(title: c.cta) }
                    .buttonStyle(PressableButtonStyle(scale: Motion.cardPressScale))
                    .simultaneousGesture(TapGesture().onEnded { Haptics.impact(.light) })
            } else {
                Button {
                    Haptics.impact(.light)
                    onAction(c.action == .add ? .add : .support)
                } label: { StudioHomeCTALabel(title: c.cta) }
                .buttonStyle(PressableButtonStyle(scale: Motion.cardPressScale))
            }
        }
    }

    /// Round buttons in equal columns, inside the violet.
    private var quickActions: some View {
        HStack(alignment: .top, spacing: 0) {
            Button { Haptics.impact(.light); onAction(.add) } label: {
                StudioHomeQuickAction(title: "Add product", icon: .plusBold, primary: true)
            }
            .buttonStyle(PressableButtonStyle(scale: 0.95))
            Button { Haptics.impact(.light); onAction(.orders) } label: {
                StudioHomeQuickAction(title: "Orders", icon: .package)
            }
            .buttonStyle(PressableButtonStyle(scale: 0.95))
            if showsPayouts {
                Button { Haptics.impact(.light); onAction(.payouts) } label: {
                    StudioHomeQuickAction(title: "Payouts", icon: .wallet)
                }
                .buttonStyle(PressableButtonStyle(scale: 0.95))
            }
            if let shareURL {
                ShareLink(item: shareURL) { StudioHomeQuickAction(title: "Share shop", icon: .export) }
                    .buttonStyle(PressableButtonStyle(scale: 0.95))
                    .simultaneousGesture(TapGesture().onEnded { Haptics.impact(.light) })
            }
        }
    }

    // MARK: Tiles

    /// The contrast tile (white in dark, black in light): orders in the picked window.
    private func ordersTile(_ d: StudioDashboard) -> some View {
        let w = window(d)
        return Button { Haptics.selection(); onAction(.orders) } label: {
            StudioHomeContrastTile(
                title: "Orders",
                icon: .packageFill,
                value: Formatters.count(w.orders),
                caption: range.caption,
                extra: w.refundedMinor > 0 ? "\(Formatters.price(minor: w.refundedMinor, currency: d.brand.currency)) refunded" : nil,
                amountsHidden: amountsHidden
            )
        }
        .buttonStyle(PressableButtonStyle())
        .accessibilityElement(children: .combine)
    }

    /// "Weekly activity": seven thin rounded bars on faint tracks, today in violet.
    private func weeklyTile(_ d: StudioDashboard) -> some View {
        let orders = d.sales.week.orders
        return StudioHomeActivityTile(
            title: "Weekly activity",
            caption: orders == 0 ? "No sales yet this week" : "\(orders) \(orders == 1 ? "order" : "orders") this week",
            values: d.series.points.suffix(7).map { max(0, $0.netMinor) },
            accessibilityText: "Net sales each day of the last 7 days, today last",
            animated: animated && !reduceMotion
        )
    }

    // MARK: Rows

    private struct Todo: Identifiable {
        let id: String
        let icon: YardIcon
        let title: String
        let detail: String
        let count: Int
        let action: StudioHomeAction
    }

    private func todos(_ d: StudioDashboard) -> [Todo] {
        var items: [Todo] = []
        if suggestions > 0, card?.action != .suggestions {
            items.append(Todo(id: "suggestions", icon: .sparkle, title: StudioBatchCopy.preparedTitle(suggestions, allNew: suggestionsAllNew),
                              detail: "Accept \(suggestions == 1 ? "it" : "all") in one tap", count: suggestions, action: .suggestions))
        }
        if d.toShip.total > 0 {
            items.append(Todo(id: "ship", icon: .package, title: "Orders to ship", detail: "\(d.toShip.paid) new · \(d.toShip.processing) preparing", count: d.toShip.total, action: .ship))
        }
        if d.lowStock.variants > 0 {
            items.append(Todo(id: "stock", icon: .warning, title: "Low stock",
                              detail: "\(d.lowStock.products) \(d.lowStock.products == 1 ? "product" : "products") at \(d.lowStock.threshold) or fewer", count: d.lowStock.variants, action: .lowStock))
        }
        if let unread = d.unreadMessages, unread > 0 {
            items.append(Todo(id: "inbox", icon: .chatCircleDots, title: "Unread messages", detail: "Customers waiting for a reply", count: unread, action: .messages))
        }
        if d.websitePieces > 0 {
            items.append(Todo(id: "site", icon: .globeSimple, title: "New from your website", detail: "Ready to add to Yard", count: d.websitePieces, action: .website))
        }
        return items
    }

    @ViewBuilder
    private func todoRows(_ d: StudioDashboard) -> some View {
        let items = todos(d)
        if items.isEmpty {
            StudioHomeRow(title: "All caught up", detail: "Nothing is waiting on you right now", leading: .icon(.checkCircle))
        } else {
            ForEach(items) { item in
                Button { Haptics.selection(); onAction(item.action) } label: {
                    StudioHomeRow(title: item.title, detail: item.detail, leading: .icon(item.icon), value: Formatters.count(item.count), chevron: true)
                }
                .buttonStyle(PressableButtonStyle())
            }
        }
    }

    private func yourShop(_ d: StudioDashboard) -> some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            StudioHomeSectionTitle(title: "Your shop")
            StudioHomeRow(
                title: "Shop views",
                detail: "\(Formatters.count(d.storeViews.today)) today · \(Formatters.count(d.storeViews.month)) in 30 days",
                leading: .icon(.storefront),
                value: Formatters.count(d.storeViews.week),
                valueCaption: "7 days"
            )
            if d.topProducts.isEmpty {
                StudioHomeRow(title: "Best sellers", detail: "Your top products of the last \(d.series.days) days show here after your first sales", leading: .icon(.package))
            } else {
                ForEach(d.topProducts) { p in
                    Button { Haptics.selection(); onAction(.product(p.productId)) } label: {
                        StudioHomeRow(title: p.title, detail: "\(p.units) sold", leading: .image(p.imageSrc),
                                      value: Formatters.price(minor: p.revenueMinor, currency: p.currency), hidesValue: amountsHidden, chevron: true)
                    }
                    .buttonStyle(PressableButtonStyle())
                }
            }
        }
    }

    // MARK: Loading

    private var skeleton: some View {
        StudioHomeSkeleton(animated: animated)
    }
}

/// A full-width tile row: violet-tinted icon disc (or a product photo), title + detail, value, chevron.
/// `tint` colours the icon and title (Sign out in red); `busy` swaps the chevron for a spinner;
/// `hidesValue` blurs a `value` that is money while amounts are hidden.
struct StudioHomeRow: View {
    enum Leading { case icon(YardIcon), image(String?) }
    let title: String
    let detail: String?
    var leading: Leading
    var value: String? = nil
    var valueCaption: String? = nil
    var hidesValue: Bool = false
    var chevron: Bool = false
    var tint: Color? = nil
    var busy: Bool = false

    var body: some View {
        HStack(spacing: Spacing.m) {
            switch leading {
            case .icon(let icon):
                YardIconView(icon, size: 20)
                    .foregroundStyle(tint ?? Color.yard.studioAccentInk)
                    .frame(width: 40, height: 40)
                    .background(tint?.opacity(0.14) ?? Color.yard.studioAccentTint, in: Circle())
            case .image(let path):
                RemoteImage(path: path, contentMode: .fill, maxPixelSize: 150)
                    .frame(width: 40, height: 40)
                    .background(Color.yard.studioTile2)
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(tint ?? Color.yard.ink)
                    .lineLimit(2)
                if let detail, !detail.isEmpty {
                    Text(detail)
                        .font(.caption)
                        .foregroundStyle(Color.yard.ink2)
                        .lineLimit(2)
                }
            }
            Spacer(minLength: 0)
            if let value {
                VStack(alignment: .trailing, spacing: 1) {
                    HideableAmount(amount: value, hidden: hidesValue)
                        .font(.body.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(Color.yard.ink)
                        .lineLimit(1)
                    if let valueCaption {
                        Text(valueCaption)
                            .font(.caption)
                            .foregroundStyle(Color.yard.ink2)
                    }
                }
            }
            if busy {
                ProgressView()
                    .tint(tint ?? Color.yard.ink3)
            } else if chevron {
                YardIconView(.caretRightBold, size: 14)
                    .foregroundStyle(Color.yard.ink3)
            }
        }
        .padding(.horizontal, Spacing.l)
        .padding(.vertical, Spacing.m)
        .frame(maxWidth: .infinity, minHeight: 72, alignment: .leading)
        .background(Color.yard.studioTile, in: RoundedRectangle(cornerRadius: StudioHomeRadius.tile, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: StudioHomeRadius.tile, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// Seven 8pt bars on faint full-height tracks; today (last) is violet. Grows in unless `animated` is false.
struct StudioWeekBars: View {
    let values: [Int]
    var animated: Bool
    @State private var grown: Bool

    init(values: [Int], animated: Bool = true) {
        self.values = values
        self.animated = animated
        _grown = State(initialValue: !animated)
    }

    var body: some View {
        let slots = 7
        let padded = Array(repeating: Int?.none, count: max(0, slots - values.count)) + values.suffix(slots).map { Optional($0) }
        let maxValue = max(1, values.max() ?? 1)
        GeometryReader { geo in
            let w: CGFloat = 8
            let gap = (geo.size.width - w * CGFloat(slots)) / CGFloat(slots - 1)
            ZStack(alignment: .bottomLeading) {
                ForEach(0..<slots, id: \.self) { i in
                    let isToday = i == slots - 1
                    let v = padded[i] ?? 0
                    let h = v > 0 ? w + (geo.size.height - w) * CGFloat(v) / CGFloat(maxValue) * (grown ? 1 : 0) : 0
                    ZStack(alignment: .bottom) {
                        Capsule().fill(isToday ? Color.yard.studioAccent.opacity(0.22) : Color.yard.ink.opacity(0.07))
                        if v > 0 {
                            Capsule().fill(isToday ? Color.yard.studioAccent : Color.yard.ink).frame(height: max(w, h))
                        }
                    }
                    .frame(width: w, height: geo.size.height)
                    .offset(x: CGFloat(i) * (w + gap))
                }
            }
        }
        .onAppear {
            guard !grown else { return }
            withAnimation(.spring(response: 0.7, dampingFraction: 0.85)) { grown = true }
        }
    }
}

#Preview("Studio home — dark") {
    NavigationStack { StudioHomeView() }
        .yardPreviewEnvironment()
        .environment(StudioStore.preview())
        .preferredColorScheme(.dark)
}

#Preview("Studio home — light") {
    NavigationStack { StudioHomeView() }
        .yardPreviewEnvironment()
        .environment(StudioStore.preview())
        .preferredColorScheme(.light)
}
