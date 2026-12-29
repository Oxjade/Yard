import SwiftUI
import UserNotifications
import Observation

/// Studio › Me: the brand (and brand picker), balance, payouts, inbox, Yard Support, feedback, share, shop
/// colours, shipping, promo codes, notifications, Switch to shopping, Sign out.
@MainActor
struct StudioMeView: View {
    @Environment(StudioStore.self) private var studio
    @Environment(SessionStore.self) private var session
    @Environment(ToastCenter.self) private var toast

    @State private var payouts: StudioPayouts?
    @State private var payoutsError: String?
    @State private var showsBrandPicker = false
    @State private var signingOut = false
    @State private var webPage: YouWebPage?
    @State private var showsFeedback = false
    /// The add / change payout account flow (owner only).
    @State private var editsPayoutAccount = false
    @AppStorage(HiddenAmounts.storageKey) private var amountsHidden: Bool = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.xl) {
                Text("Me")
                    .yardDisplay(40)
                    .foregroundStyle(Color.yard.ink)
                if let brand = studio.activeBrand {
                    brandHeader(brand)
                    if brand.canSeePayouts {
                        balanceCard
                    }
                }
                StudioGroup("Shop") {
                    if studio.can(StudioPermission.inboxRead) {
                        Button { open(.inbox) } label: {
                            SettingsRow("Inbox", icon: .chatCircleDots, value: studio.unreadCount > 0 ? "\(studio.unreadCount) unread" : nil)
                        }
                        .buttonStyle(.plain)
                        divider
                    }
                    Button { open(.thread(.support)) } label: {
                        SettingsRow("Yard Support", icon: .lifebuoy)
                    }
                    .buttonStyle(.plain)
                    divider
                    if FeedbackSupport.shared.isSupported {
                        Button {
                            Haptics.selection()
                            showsFeedback = true
                        } label: {
                            SettingsRow("Send feedback", icon: .chatText)
                        }
                        .buttonStyle(.plain)
                        divider
                    }
                    if let brand = studio.activeBrand {
                        ShareLink(item: Config.webURL("/brands/\(brand.handle)")) {
                            SettingsRow("Share shop", icon: .export)
                        }
                        .buttonStyle(.plain)
                        divider
                    }
                    Button { open(.websitePieces) } label: {
                        SettingsRow("New from your website", icon: .globeSimple, value: studio.websitePieces > 0 ? "\(studio.websitePieces)" : nil)
                    }
                    .buttonStyle(.plain)
                }
                StudioGroup("Settings") {
                    if canPublishShop {
                        Button { open(.shopColours) } label: {
                            SettingsRow("Shop colours", icon: .palette)
                        }
                        .buttonStyle(.plain)
                        divider
                    }
                    Button { open(.shipping) } label: {
                        SettingsRow("Shipping", icon: .truck)
                    }
                    .buttonStyle(.plain)
                    divider
                    // Only once the server says it has them.
                    if StudioPromoCodesSupport.shared.isThere == true {
                        Button { open(.promoCodes) } label: {
                            SettingsRow("Promo codes", icon: .tag)
                        }
                        .buttonStyle(.plain)
                        divider
                    }
                    Button { open(.notificationSettings) } label: {
                        SettingsRow("Notifications", icon: .bell)
                    }
                    .buttonStyle(.plain)
                    divider
                    Button {
                        webPage = YouWebPage(url: Config.webURL("/studio"))
                    } label: {
                        SettingsRow("Studio on the web", icon: .arrowSquareOut)
                    }
                    .buttonStyle(.plain)
                }
                VStack(spacing: Spacing.s) {
                    YardButton("Switch to shopping", icon: .shoppingBag, style: .inverted) {
                        Haptics.impact(.medium)
                        studio.enterShopping()
                    }
                    YardButton("Sign out", style: .ghost, isLoading: signingOut) {
                        signOut()
                    }
                }
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.top, Spacing.s)
            .padding(.bottom, Spacing.xl)
        }
        .yardScreenBackground()
        .toolbar(.hidden, for: .navigationBar)
        .refreshable { await loadPayouts() }
        .task(id: "\(studio.activeBrandId ?? "")|\(studio.dataVersion)") { await loadPayouts() }
        .task(id: studio.activeBrandId) { await StudioPromoCodesSupport.shared.ask(studio: studio) }
        .sheet(isPresented: $showsBrandPicker) {
            StudioBrandPicker()
                .yardSheet(detents: [.medium, .large])
        }
        .fullScreenCover(isPresented: $editsPayoutAccount) {
            // Saving bumps `studio.dataVersion`, which reloads the payouts above.
            StudioPayoutAccountView(existing: payouts?.account) { _ in
                toast.show("Payout account saved", style: .success)
            }
            .yardToastHost(toast)
        }
        .youWebPage($webPage)
        .sheet(isPresented: $showsFeedback) {
            SendFeedbackSheet(studio: studio)
                .yardToastHost(toast)
        }
    }

    /// Only the owner adds or changes where payouts go (the server enforces it too).
    private var canChangePayoutAccount: Bool {
        StudioPayoutAccountLogic.canChangeAccount(role: studio.activeBrand?.role)
    }

    private func openPayoutAccount() {
        Haptics.selection()
        editsPayoutAccount = true
    }

    private var divider: some View {
        Divider().overlay(Color.yard.line).padding(.leading, 60)
    }

    private func open(_ route: StudioRoute) {
        Haptics.selection()
        studio.push(route)
    }

    private func loadPayouts() async {
        guard studio.activeBrand?.canSeePayouts ?? false else { return }
        do {
            payouts = try await studio.call { try await StudioAPI.payouts() }
            payoutsError = nil
        } catch {
            if (error as? APIError)?.isCancelled != true {
                payoutsError = APIError.message(for: error)
            }
        }
    }

    /// Only once the brand session says so (the row never flashes for someone who can't change them).
    private var canPublishShop: Bool {
        guard let profile = studio.profile, profile.brand.id == studio.activeBrandId else { return false }
        return profile.can(StudioPermission.contentPublish)
    }

    private func brandHeader(_ brand: ShopperBrand) -> some View {
        HStack(spacing: Spacing.m) {
            StudioBrandMark(brand: brand, size: 56, sessionOpen: studio.profile != nil)
            VStack(alignment: .leading, spacing: 4) {
                Text(brand.name)
                    .font(.yardTitle)
                    .foregroundStyle(Color.yard.ink)
                    .lineLimit(1)
                HStack(spacing: Spacing.s) {
                    Text("@\(brand.handle)")
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink2)
                    Tag(brand.statusLabel, style: brand.isApproved ? .success : .violet)
                }
            }
            Spacer()
            if studio.studioBrands.count > 1 {
                Button {
                    Haptics.selection()
                    showsBrandPicker = true
                } label: {
                    Label { Text("Switch") } icon: { YardIconView(.arrowsLeftRight, size: 16, scalesWithText: true) }
                        .font(.yardCaptionEmphasis)
                        .foregroundStyle(Color.yard.ink)
                        .padding(.horizontal, Spacing.m)
                        .frame(height: 34)
                        .background(Color.yard.surface2, in: Capsule())
                }
                .buttonStyle(PressableButtonStyle(scale: Motion.pressScale))
                .accessibilityLabel(Text("Switch brand"))
            }
        }
        .padding(Spacing.l)
        .yardCard()
    }

    private var balanceCard: some View {
        StudioBalanceCard(
            balance: payouts?.balance,
            // No balance yet: nothing has been earned.
            emptyCurrency: payouts?.currency,
            error: payoutsError,
            amountsHidden: $amountsHidden,
            onPayouts: { open(.payouts) }
        ) {
            if let data = payouts {
                payoutAccountSection(data)
            }
        }
    }

    /// Where payouts go: bank •••• last4, the name on the account, Verified, Change (owner); Add
    /// for an owner without one; a read-only line for everyone else.
    @ViewBuilder
    private func payoutAccountSection(_ data: StudioPayouts) -> some View {
        Rectangle()
            .fill(Color.yard.onPhoto.opacity(0.12))
            .frame(height: 0.5)
            .accessibilityHidden(true)
        if let account = data.account {
            HStack(alignment: .center, spacing: Spacing.m) {
                BankLogo(code: account.bankCode, name: account.bankName, size: 40)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(StudioPayoutAccountLogic.masked(bankName: account.bankName, last4: account.accountLast4))
                        .font(.yardCallout.weight(.semibold).monospacedDigit())
                        .foregroundStyle(Color.yard.onPhoto)
                        .lineLimit(1)
                    if let name = account.accountName, !name.isEmpty {
                        Text(name)
                            .font(.yardCaption)
                            .foregroundStyle(Color.yard.onPhoto.opacity(0.7))
                            .lineLimit(1)
                    }
                    if account.verified {
                        Label { Text("Verified") } icon: { YardIconView(.sealCheckFill, size: 13, scalesWithText: true) }
                            .font(.yardMicro)
                            .foregroundStyle(Color.yard.acid)
                    } else {
                        Label { Text("Being checked") } icon: { YardIconView(.clock, size: 13, scalesWithText: true) }
                            .font(.yardMicro)
                            .foregroundStyle(Color.yard.onPhoto.opacity(0.6))
                    }
                }
                .accessibilityElement(children: .combine)
                Spacer(minLength: Spacing.s)
                if canChangePayoutAccount {
                    Button {
                        openPayoutAccount()
                    } label: {
                        Text("Change")
                            .font(.yardCaptionEmphasis)
                            .foregroundStyle(Color.yard.onPhoto)
                            .padding(.horizontal, Spacing.m)
                            .frame(minHeight: 32)
                            .background(Color.yard.onPhoto.opacity(0.12), in: Capsule())
                            .contentShape(Capsule())
                    }
                    .buttonStyle(PressableButtonStyle(scale: Motion.pressScale))
                    .accessibilityLabel(Text("Change payout account"))
                }
            }
            if let note = StudioPayoutAccountLogic.cooldownNote(until: account.cooldownDate ?? YardDate.parse(data.rules?.cooldownUntil)) {
                Label { Text(note) } icon: { YardIconView(.clockCounterClockwise, size: 14, scalesWithText: true) }
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.onPhoto.opacity(0.65))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !canChangePayoutAccount {
                payoutOwnerOnlyLine
            }
        } else if canChangePayoutAccount {
            Button {
                openPayoutAccount()
            } label: {
                HStack(spacing: Spacing.m) {
                    YardIconView(.plusBold, size: 18)
                        .foregroundStyle(Color.yard.onAcid)
                        .frame(width: 40, height: 40)
                        .background(Color.yard.acid, in: Circle())
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Add a payout account")
                            .font(.yardCallout.weight(.semibold))
                            .foregroundStyle(Color.yard.onPhoto)
                        Text("The bank account Yard pays your sales into")
                            .font(.yardCaption)
                            .foregroundStyle(Color.yard.onPhoto.opacity(0.6))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: Spacing.s)
                    YardIconView(.caretRightBold, size: 14)
                        .foregroundStyle(Color.yard.onPhoto.opacity(0.5))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(PressableButtonStyle())
        } else {
            payoutOwnerOnlyLine
        }
    }

    private var payoutOwnerOnlyLine: some View {
        Label { Text("Only the owner can change where payouts go") } icon: { YardIconView(.lockSimple, size: 14, scalesWithText: true) }
            .font(.yardCaption)
            .foregroundStyle(Color.yard.onPhoto.opacity(0.6))
            .fixedSize(horizontal: false, vertical: true)
    }

    private func signOut() {
        signingOut = true
        Haptics.impact(.medium)
        Task { @MainActor in
            studio.gate.reset()
            await session.signOut()
            signingOut = false
            toast.show("Signed out")
        }
    }
}

/// Me's balance card, without the store (the snapshot tests draw it): the available balance with the
/// eye beside its label, pending / in payout / reserve, then `footer` (the payout account).
struct StudioBalanceCard<Footer: View>: View {
    let balance: StudioBalance?
    /// Set once the payouts loaded: with no balance yet the card shows zero in this currency.
    let emptyCurrency: String?
    let error: String?
    @Binding var amountsHidden: Bool
    let onPayouts: () -> Void
    let footer: Footer

    init(
        balance: StudioBalance?, emptyCurrency: String?, error: String?, amountsHidden: Binding<Bool>,
        onPayouts: @escaping () -> Void, @ViewBuilder footer: () -> Footer
    ) {
        self.balance = balance
        self.emptyCurrency = emptyCurrency
        self.error = error
        self._amountsHidden = amountsHidden
        self.onPayouts = onPayouts
        self.footer = footer()
    }

    var body: some View {
        StudioInkCard {
            VStack(alignment: .leading, spacing: Spacing.m) {
                HStack(spacing: Spacing.s) {
                    Text("Available balance")
                        .font(.yardCallout.weight(.semibold))
                        .foregroundStyle(Color.yard.onPhoto.opacity(0.7))
                    AmountsEyeButton(hidden: $amountsHidden, color: Color.yard.onPhoto)
                    Spacer(minLength: Spacing.s)
                    Button(action: onPayouts) {
                        Text("Payouts")
                            .font(.yardCaptionEmphasis)
                            .foregroundStyle(Color.yard.onAcid)
                            .padding(.horizontal, Spacing.m)
                            .frame(height: 30)
                            .background(Color.yard.acid, in: Capsule())
                            // A 44pt hit area around the 30pt pill.
                            .padding(.vertical, 7)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(PressableButtonStyle(scale: Motion.pressScale))
                    .padding(.vertical, -7)
                }
                if let balance {
                    StudioBalanceFigure(minor: balance.availableMinor, currency: balance.currency, hidden: amountsHidden)
                    HStack(spacing: Spacing.l) {
                        miniStat("Pending", balance.pendingMinor, balance.currency)
                        miniStat("In payout", balance.inPayoutMinor, balance.currency)
                        if balance.reserveMinor > 0 {
                            miniStat("Reserve", balance.reserveMinor, balance.currency)
                        }
                    }
                } else if let emptyCurrency, !emptyCurrency.isEmpty {
                    StudioBalanceFigure(minor: 0, currency: emptyCurrency, hidden: amountsHidden)
                } else if let error {
                    Text(error)
                        .font(.yardCallout)
                        .foregroundStyle(Color.yard.onPhoto.opacity(0.75))
                } else if emptyCurrency == nil {
                    Skeleton(cornerRadius: 6).frame(width: 160, height: 36).opacity(0.3)
                }
                footer
            }
        }
    }

    private func miniStat(_ title: String, _ minor: Int, _ currency: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.yardCaption)
                .foregroundStyle(Color.yard.onPhoto.opacity(0.6))
            HideableAmount(amount: Formatters.price(minor: minor, currency: currency), hidden: amountsHidden)
                .font(.yardCallout.weight(.semibold))
                .foregroundStyle(Color.yard.onPhoto)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
        .accessibilityElement(children: .combine)
    }
}

/// The big available balance of an ink card, or its blurred decoy.
private struct StudioBalanceFigure: View {
    let minor: Int
    let currency: String
    let hidden: Bool

    var body: some View {
        HideableAmount(amount: Formatters.price(minor: minor, currency: currency), hidden: hidden, blur: HiddenAmounts.largeBlur)
            .font(.system(size: 40, weight: .black).width(.compressed))
            .monospacedDigit()
            .foregroundStyle(Color.yard.onPhoto)
            .lineLimit(1)
            .minimumScaleFactor(0.5)
    }
}

/// Pick the brand to run (several memberships).
@MainActor
struct StudioBrandPicker: View {
    @Environment(StudioStore.self) private var studio
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            YardSheetHeader("Your brands") { dismiss() }
            ScrollView {
                VStack(spacing: Spacing.s) {
                    ForEach(studio.brands) { brand in
                        Button {
                            guard brand.canOpenStudio else { return }
                            Haptics.selection()
                            studio.selectBrand(brand.id)
                            dismiss()
                        } label: {
                            HStack(spacing: Spacing.m) {
                                StudioBrandMark(brand: brand, size: 44, sessionOpen: brand.id == studio.activeBrandId && studio.profile != nil)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(brand.name)
                                        .font(.yardBodyEmphasis)
                                        .foregroundStyle(Color.yard.ink)
                                    Text(brand.statusLabel)
                                        .font(.yardCaption)
                                        .foregroundStyle(Color.yard.ink2)
                                }
                                Spacer()
                                if brand.id == studio.activeBrandId {
                                    YardIconView(.checkCircleFill, size: 22)
                                        .foregroundStyle(Color.yard.studio)
                                }
                            }
                            .padding(Spacing.m)
                            .yardCard()
                            .opacity(brand.canOpenStudio ? 1 : 0.5)
                        }
                        .buttonStyle(PressableButtonStyle())
                        .disabled(!brand.canOpenStudio)
                    }
                }
                .yardScrollEdgeProbe()
                .padding(.horizontal, Spacing.gutter)
            }
        }
        .padding(.top, Spacing.l)
        .yardScreenBackground()
    }
}

// MARK: - Payouts

/// Studio › Payouts: balances, the payout account, why payouts are paused, recent payouts.
@MainActor
struct StudioPayoutsView: View {
    @Environment(StudioStore.self) private var studio
    @Environment(ToastCenter.self) private var toast
    @State private var data: StudioPayouts?
    @State private var error: String?
    /// The add / change payout account flow (owner only).
    @State private var editsAccount = false
    @AppStorage(HiddenAmounts.storageKey) private var amountsHidden: Bool = false

    private var canChangeAccount: Bool {
        StudioPayoutAccountLogic.canChangeAccount(role: studio.activeBrand?.role)
    }

    /// The payout bank as a settings row, with the bank's logo in place of the row icon.
    private func payoutBankRow(_ account: StudioPayoutAccount) -> some View {
        HStack(spacing: Spacing.m) {
            BankLogo(code: account.bankCode, name: account.bankName, size: 36)
                .accessibilityHidden(true)
            Text(account.bankName ?? "Bank account")
                .font(.yardBody)
                .foregroundStyle(Color.yard.ink)
            Spacer(minLength: Spacing.s)
            Text("•••• \(account.accountLast4 ?? "")")
                .font(.yardCallout)
                .foregroundStyle(Color.yard.ink2)
                .lineLimit(1)
        }
        .padding(.horizontal, Spacing.m)
        .padding(.vertical, Spacing.s)
        .frame(minHeight: 52)
        .accessibilityElement(children: .combine)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.l) {
                if let data {
                    if let balance = data.balance {
                        StudioPayoutsBalanceCard(balance: balance, amountsHidden: $amountsHidden)
                    }
                    if let rules = data.rules, rules.onHold {
                        Label { Text(rules.holdReason ?? "Payouts are paused by Yard for now.") } icon: { YardIconView(.pauseCircleFill, size: 20, scalesWithText: true) }
                            .font(.yardCallout)
                            .foregroundStyle(Color.yard.danger)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    StudioGroup("Payout account") {
                        if let account = data.account {
                            payoutBankRow(account)
                            Divider().overlay(Color.yard.line).padding(.leading, 60)
                            if let name = account.accountName, !name.isEmpty {
                                SettingsRow(name, icon: .identificationCard, showsChevron: false)
                                Divider().overlay(Color.yard.line).padding(.leading, 60)
                            }
                            SettingsRow(account.verified ? "Verified" : "Being checked", icon: account.verified ? .sealCheck : .clock, showsChevron: false)
                            Divider().overlay(Color.yard.line).padding(.leading, 60)
                            if canChangeAccount {
                                Button {
                                    Haptics.selection()
                                    editsAccount = true
                                } label: {
                                    SettingsRow("Change payout account", icon: .arrowsLeftRight)
                                }
                                .buttonStyle(.plain)
                            } else {
                                SettingsRow("Only the owner can change where payouts go", icon: .lockSimple, tint: Color.yard.ink2, showsChevron: false)
                            }
                        } else if canChangeAccount {
                            Button {
                                Haptics.selection()
                                editsAccount = true
                            } label: {
                                SettingsRow("Add a payout account", icon: .plusCircle)
                            }
                            .buttonStyle(.plain)
                        } else {
                            SettingsRow("Only the owner can add a payout account", icon: .lockSimple, tint: Color.yard.ink2, showsChevron: false)
                        }
                    }
                    if let account = data.account, let note = StudioPayoutAccountLogic.cooldownNote(until: account.cooldownDate ?? YardDate.parse(data.rules?.cooldownUntil)) {
                        Label { Text(note) } icon: { YardIconView(.clockCounterClockwise, size: 14, scalesWithText: true) }
                            .font(.yardCaption)
                            .foregroundStyle(Color.yard.ink2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    StudioGroup("Recent payouts") {
                        if data.payouts.isEmpty {
                            Text("Your payouts show here.")
                                .font(.yardCallout)
                                .foregroundStyle(Color.yard.ink2)
                                .padding(Spacing.m)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        } else {
                            ForEach(data.payouts) { payout in
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        HideableAmount(amount: payout.amount, hidden: amountsHidden)
                                            .font(.yardBodyEmphasis)
                                            .foregroundStyle(Color.yard.ink)
                                        if let date = YardDate.parse(payout.paidAt ?? payout.requestedAt) {
                                            Text(Formatters.shortDate(date))
                                                .font(.yardCaption)
                                                .foregroundStyle(Color.yard.ink3)
                                        }
                                    }
                                    Spacer()
                                    Tag(payout.status.replacingOccurrences(of: "_", with: " ").capitalized, style: payout.status == "paid" ? .success : (payout.status == "failed" || payout.status == "rejected" ? .danger : .neutral))
                                }
                                .padding(.horizontal, Spacing.m)
                                .frame(minHeight: 56)
                            }
                        }
                    }
                } else if let error {
                    EmptyState.error(message: error) { await load() }
                } else {
                    Skeleton(cornerRadius: 24).frame(height: 140)
                    StudioRowsSkeleton(count: 3)
                }
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.vertical, Spacing.l)
        }
        .yardScreenBackground()
        .navigationTitle("Payouts")
        .navigationBarTitleDisplayMode(.inline)
        .yardTopChrome()
        .refreshable { await load() }
        .task { await load() }
        .fullScreenCover(isPresented: $editsAccount) {
            StudioPayoutAccountView(existing: data?.account) { _ in
                toast.show("Payout account saved", style: .success)
                Task { @MainActor in await load() }
            }
            .yardToastHost(toast)
        }
    }

    private func load() async {
        do {
            data = try await studio.call { try await StudioAPI.payouts() }
            error = nil
        } catch {
            if (error as? APIError)?.isCancelled != true {
                self.error = APIError.message(for: error)
            }
        }
    }
}

/// The Payouts screen's balance card, without the store.
struct StudioPayoutsBalanceCard: View {
    let balance: StudioBalance
    @Binding var amountsHidden: Bool

    private var pending: String { "Pending \(Formatters.price(minor: balance.pendingMinor, currency: balance.currency))" }
    private var inPayout: String { "In payout \(Formatters.price(minor: balance.inPayoutMinor, currency: balance.currency))" }

    var body: some View {
        StudioInkCard {
            VStack(alignment: .leading, spacing: Spacing.s) {
                HStack(spacing: Spacing.s) {
                    Text("Available")
                        .font(.yardCallout)
                        .foregroundStyle(Color.yard.onPhoto.opacity(0.7))
                    AmountsEyeButton(hidden: $amountsHidden, color: Color.yard.onPhoto)
                }
                StudioBalanceFigure(minor: balance.availableMinor, currency: balance.currency, hidden: amountsHidden)
                ViewThatFits(in: .horizontal) {
                    HideableAmountLine(text: "\(pending) · \(inPayout)", hidden: amountsHidden)
                    VStack(alignment: .leading, spacing: 2) {
                        HideableAmountLine(text: pending, hidden: amountsHidden)
                        HideableAmountLine(text: inPayout, hidden: amountsHidden)
                    }
                }
                .font(.yardCaption)
                .foregroundStyle(Color.yard.acid)
            }
        }
    }
}

// MARK: - Notification settings

/// Studio › Notifications: the four push switches and "New orders by email" (per person and brand),
/// and a test push.
@MainActor
struct StudioNotificationSettingsView: View {
    @Environment(StudioStore.self) private var studio
    @Environment(ToastCenter.self) private var toast

    @State private var prefs: StudioPushPrefsEnvelope?
    @State private var error: String?
    @State private var testing = false
    @State private var systemAllowed = true

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.l) {
                if !systemAllowed {
                    VStack(alignment: .leading, spacing: Spacing.s) {
                        Text("Notifications are off for Yard on this iPhone.")
                            .font(.yardBodyEmphasis)
                            .foregroundStyle(Color.yard.ink)
                        YardButton("Turn on", icon: .bellRinging, style: .primary, size: .medium) {
                            Task { @MainActor in
                                if await NotificationsPermission.status() == .denied {
                                    NotificationsPermission.openSystemSettings()
                                } else {
                                    systemAllowed = await NotificationsPermission.request()
                                }
                            }
                        }
                    }
                    .padding(Spacing.l)
                    .yardCard()
                }
                if let prefs {
                    // The email switch only from a server that has it.
                    let hasEmail = prefs.push.ordersEmail != nil
                    StudioGroup(hasEmail ? "Notifications" : "Push notifications") {
                        toggle("New orders", .package, \.orders, prefs)
                        divider
                        if hasEmail {
                            toggle("New orders by email", .envelopeSimple, \.emailsOrders, prefs)
                            divider
                        }
                        toggle("Messages", .chatCircleDots, \.messages, prefs)
                        divider
                        toggle("Low stock", .warning, \.lowStock, prefs)
                        divider
                        toggle("Payouts", .wallet, \.payouts, prefs)
                    }
                } else if let error {
                    EmptyState.error(message: error) { await load() }
                } else {
                    StudioRowsSkeleton(count: 2)
                }
                YardButton("Send a test notification", icon: .paperPlaneTilt, style: .secondary, isLoading: testing) {
                    test()
                }
                Text("Switches are yours alone and for this brand only.")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.vertical, Spacing.l)
        }
        .yardScreenBackground()
        .navigationTitle("Notifications")
        .navigationBarTitleDisplayMode(.inline)
        .yardTopChrome()
        .task {
            let status = await NotificationsPermission.status()
            systemAllowed = status == .authorized || status == .provisional || status == .ephemeral
            await load()
        }
    }

    private var divider: some View {
        Divider().overlay(Color.yard.line).padding(.leading, 60)
    }

    private func toggle(_ title: String, _ icon: YardIcon, _ key: WritableKeyPath<StudioPushPrefs, Bool>, _ current: StudioPushPrefsEnvelope) -> some View {
        SettingsRow(title, icon: icon) {
            Toggle("", isOn: Binding(
                get: { (prefs ?? current).push[keyPath: key] },
                set: { value in save(key, value) }
            ))
            .labelsHidden()
            .tint(Color.yard.acid)
        }
    }

    private func load() async {
        do {
            prefs = try await studio.call { try await StudioAPI.pushPrefs() }
            error = nil
        } catch {
            if (error as? APIError)?.isCancelled != true {
                self.error = APIError.message(for: error)
            }
        }
    }

    private func save(_ key: WritableKeyPath<StudioPushPrefs, Bool>, _ value: Bool) {
        guard var next = prefs else { return }
        let previous = next
        next.push[keyPath: key] = value
        prefs = next
        Haptics.selection()
        Task { @MainActor in
            do {
                prefs = try await studio.call { try await StudioAPI.savePushPrefs(next) }
            } catch {
                prefs = previous
                Haptics.error()
                toast.show(APIError.message(for: error), style: .error)
            }
        }
    }

    private func test() {
        testing = true
        Haptics.impact(.light)
        Task { @MainActor in
            defer { testing = false }
            // Make sure this iPhone is registered as a Studio device first.
            if await NotificationsPermission.request() {
                await YardPushCenter.shared.uploadTokenIfPossible()
            }
            do {
                let result = try await studio.call { try await StudioAPI.testPush() }
                if result.devices == 0 {
                    Haptics.warning()
                    toast.show("This iPhone isn't registered for Studio notifications yet.", style: .error)
                } else if !result.delivered {
                    Haptics.warning()
                    toast.show("Yard can't send notifications right now.", style: .error)
                } else {
                    Haptics.success()
                    toast.show("Test sent. It should arrive in a moment.", style: .success)
                }
            } catch {
                Haptics.error()
                toast.show(APIError.message(for: error), style: .error)
            }
        }
    }
}
