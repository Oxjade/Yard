import SwiftUI
import Observation

/// What Studio Home shows. The store keeps it, so coming back to Home, or to Studio, shows the last
/// figure at once while it refreshes.
@Observable
@MainActor
final class StudioHomeModel {
    /// The brand `dashboard` and `suggestions` are for: another brand's never show.
    private(set) var brandId: String?
    private(set) var dashboard: StudioDashboard?
    /// Why nothing could be read; a failed refresh keeps the last figure instead.
    private(set) var error: String?
    /// Suggestions from Yard waiting (the "Yard prepared N products for you" card).
    private(set) var suggestions: [StudioProposal] = []

    /// The 7-day dashboard: its `sales` carries the past 30 days, its series the week's bars.
    func load(studio: StudioStore) async {
        let brand = studio.activeBrandId
        if brand != brandId {
            brandId = brand
            dashboard = nil
            suggestions = []
            error = nil
        }
        do {
            let next = try await studio.call { try await StudioAPI.dashboard(days: 7) }
            guard studio.activeBrandId == brand, brandId == brand else { return }
            dashboard = next
            error = nil
            studio.brandCurrency = next.brand.currency
            studio.toShipCount = next.toShip.total
            studio.unreadCount = next.unreadMessages ?? 0
            studio.websitePieces = next.websitePieces
        } catch {
            guard studio.activeBrandId == brand, brandId == brand else { return }
            if (error as? APIError)?.isCancelled != true {
                self.error = APIError.message(for: error)
            }
        }
        if let list = try? await studio.call({ try await StudioAPI.suggestions(status: "pending") }) {
            guard studio.activeBrandId == brand, brandId == brand else { return }
            suggestions = list.pending
            studio.suggestionsPending = list.pending.count
        }
    }
}

/// Studio Home, a wallet: the violet card with the balance, the round quick actions, one prompt, the
/// Orders and This week cards, then what to do and the shop's numbers. Data and navigation live here;
/// the look is `StudioHomeContent`.
@MainActor
struct StudioHomeView: View {
    @Environment(StudioStore.self) private var studio

    @State private var dismissedCard: String = ""
    @AppStorage(HiddenAmounts.storageKey) private var amountsHidden: Bool = false

    var body: some View {
        let model = studio.home
        let brand = studio.activeBrand
        let isLoaded = model.brandId == studio.activeBrandId
        let dashboard: StudioDashboard? = isLoaded ? model.dashboard : nil
        let suggestions: [StudioProposal] = isLoaded ? model.suggestions : []
        let name = dashboard?.brand.name ?? brand?.name ?? "your shop"
        let handle = dashboard?.brand.handle ?? brand?.handle ?? ""
        StudioHomeScroll {
            StudioHomeContent(
                brandName: name,
                initials: brand?.initials ?? String(name.prefix(1)).uppercased(),
                logoURL: brand.flatMap { ($0.isPrivateLogo && studio.profile == nil) ? nil : $0.logoURL },
                status: brand?.isRestricted == true ? .restricted : (brand?.isPending == true ? .inReview : .live),
                dashboard: dashboard,
                error: isLoaded ? model.error : nil,
                suggestions: suggestions.count,
                suggestionsAllNew: suggestions.allSatisfy { $0.isNew },
                showsPayouts: brand?.canSeePayouts ?? false,
                shareURL: handle.isEmpty ? nil : Config.webURL("/brands/\(handle)"),
                dismissedCard: $dismissedCard,
                amountsHidden: $amountsHidden,
                onAction: perform,
                onRetry: { await studio.home.load(studio: studio) },
                pickupBanner: AnyView(StudioCourierReadyBanner())
            )
        }
        .refreshable {
            await studio.home.load(studio: studio)
            Haptics.success()
        }
        // Also runs when a screen pushed on Home closes.
        .task(id: "\(studio.activeBrandId ?? "")-\(studio.dataVersion)") {
            await studio.home.load(studio: studio)
        }
        .task(id: studio.activeBrandId) {
            await studio.loadCourier()
        }
        // The tab stays alive behind the others: coming back refreshes it quietly.
        .onChange(of: studio.selectedTab) { _, tab in
            guard tab == .home else { return }
            Task { await studio.home.load(studio: studio) }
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

/// The prompt under the quick actions: one thing worth doing now.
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
    @Binding var dismissedCard: String
    /// "Hide amounts" (the device preference): every sum of money on Home blurs, counts stay.
    @Binding var amountsHidden: Bool
    var onAction: (StudioHomeAction) -> Void
    var onRetry: () async -> Void
    /// Snapshot tests pass false: no light sweep, bars at full height.
    var animated: Bool = true
    /// The courier readiness banner (Shipping), first under the card.
    var pickupBanner: AnyView? = nil

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(
        brandName: String, initials: String, logoURL: URL?, status: StudioHomeBrandStatus,
        dashboard: StudioDashboard?, error: String?, suggestions: Int, suggestionsAllNew: Bool,
        showsPayouts: Bool, shareURL: URL?,
        dismissedCard: Binding<String>, amountsHidden: Binding<Bool> = .constant(false),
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
        self._dismissedCard = dismissedCard
        self._amountsHidden = amountsHidden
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
        VStack(spacing: StudioHomeSpacing.section) {
            hero
            VStack(spacing: StudioHomeSpacing.section) {
                if let pickupBanner {
                    pickupBanner
                }
                quickActions
                if let card {
                    promptCard(card)
                        .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.opacity.combined(with: .move(edge: .top)))
                }
                if let d = dashboard {
                    HStack(alignment: .top, spacing: Spacing.s) {
                        ordersTile(d)
                        weekTile(d)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    todoRows(d)
                    yourShop(d)
                } else if let error {
                    EmptyState.error(message: error) { await onRetry() }
                } else {
                    StudioHomeSkeleton(animated: animated)
                }
            }
            .padding(.horizontal, Spacing.gutter)
            .padding(.bottom, Spacing.l)
            .yardScrollEdgeProbe()
        }
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: dismissedCard)
    }

    // MARK: Card

    private var hero: some View {
        StudioHomeHero {
            StudioHomeTopRow(
                initials: initials,
                logoURL: logoURL,
                brandName: brandName,
                avatarLabel: "\(brandName), open Me",
                onAvatar: { onAction(.avatar) }
            ) {
                let unread = dashboard?.unreadMessages ?? 0
                StudioHomeHeroButton(icon: .chatCircleDots, label: unread > 0 ? "Inbox, \(unread) unread" : "Inbox", dot: unread > 0) {
                    onAction(.inbox)
                }
            }
        } figure: {
            StudioHomeFigure(
                label: "30-day sales",
                amount: dashboard.map { StudioHomeAmount.money(minor: $0.sales.month.netMinor, currency: $0.brand.currency) },
                // The bars stay, still, when nothing could be read: the error is under the card.
                loadingLabel: error == nil ? "Loading sales" : "Sales didn't load",
                amountsHidden: $amountsHidden,
                animated: animated && error == nil
            )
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

    // MARK: Quick actions

    /// Share shop, Add product in the middle, Payouts. One that isn't available drops out.
    private var quickActions: some View {
        StudioHomeQuickActions(count: 1 + (shareURL == nil ? 0 : 1) + (showsPayouts ? 1 : 0)) {
            if let shareURL {
                ShareLink(item: shareURL) { StudioHomeQuickAction(title: "Share shop", icon: .export) }
                    .buttonStyle(PressableButtonStyle(scale: 0.95))
                    .simultaneousGesture(TapGesture().onEnded { Haptics.impact(.light) })
            }
            Button { Haptics.impact(.light); onAction(.add) } label: {
                StudioHomeQuickAction(title: "Add product", icon: .plusBold, primary: true)
            }
            .buttonStyle(PressableButtonStyle(scale: 0.95))
            if showsPayouts {
                Button { Haptics.impact(.light); onAction(.payouts) } label: {
                    StudioHomeQuickAction(title: "Payouts", icon: .wallet)
                }
                .buttonStyle(PressableButtonStyle(scale: 0.95))
            }
        }
    }

    // MARK: Tiles

    private func ordersTile(_ d: StudioDashboard) -> some View {
        let refunded = d.sales.month.refundedMinor
        return Button { Haptics.selection(); onAction(.orders) } label: {
            StudioHomeOrdersTile(
                count: d.sales.month.orders,
                spokenDetail: refunded > 0
                    ? HiddenAmounts.spoken("\(Formatters.price(minor: refunded, currency: d.brand.currency)) refunded", hidden: amountsHidden)
                    : nil
            )
        }
        .buttonStyle(PressableButtonStyle())
    }

    private func weekTile(_ d: StudioDashboard) -> some View {
        StudioHomeWeekTile(
            values: d.series.points.suffix(7).map { max(0, $0.netMinor) },
            orders: d.sales.week.orders,
            spokenBars: "Net sales each day of the last 7 days, today last",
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

    private func todoRows(_ d: StudioDashboard) -> some View {
        let items = todos(d)
        return StudioHomeSection(title: "To do") {
            if items.isEmpty {
                StudioHomeRow(title: "All caught up", detail: "Nothing is waiting on you right now", leading: .icon(.checkCircle))
            } else {
                ForEach(items) { item in
                    Button { Haptics.selection(); onAction(item.action) } label: {
                        StudioHomeRow(title: item.title, detail: item.detail, leading: .icon(item.icon), value: Formatters.count(item.count))
                    }
                    .buttonStyle(PressableButtonStyle())
                }
            }
        }
    }

    private func yourShop(_ d: StudioDashboard) -> some View {
        StudioHomeSection(title: "Your shop") {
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
                                      value: Formatters.price(minor: p.revenueMinor, currency: p.currency), hidesValue: amountsHidden)
                    }
                    .buttonStyle(PressableButtonStyle())
                }
            }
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
