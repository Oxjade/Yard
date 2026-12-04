import SwiftUI
import Observation

/// The Payouts filter chips and the statuses behind them.
enum AdminPayoutsFilter: String, CaseIterable, Hashable, Sendable {
    case waiting
    case approved
    case failed
    case all

    var title: String {
        switch self {
        case .waiting: return "Waiting"
        case .approved: return "Approved"
        case .failed: return "Failed"
        case .all: return "All"
        }
    }

    var statuses: [String] {
        switch self {
        case .waiting: return AdminPayoutRules.waiting
        case .approved: return ["approved", "sending", "processing"]
        case .failed: return ["failed"]
        case .all: return []
        }
    }

    var emptyTitle: String {
        switch self {
        case .waiting: return "Nothing waiting for approval"
        case .approved: return "No approved payouts in flight"
        case .failed: return "No failed payouts"
        case .all: return "No payout requests"
        }
    }
}

@Observable
@MainActor
final class AdminPayoutsModel {
    private(set) var items: [AdminPayout] = []
    private(set) var loaded = false
    private(set) var loadingMore = false
    private(set) var error: String?
    private var nextBefore: String?
    private var lastPageFull = false

    var hasMore: Bool { lastPageFull && nextBefore != nil }

    func load(admin: AdminStore, filter: AdminPayoutsFilter) async {
        do {
            let page = try await admin.call { try await AdminAPI.payouts(statuses: filter.statuses, before: nil) }
            items = page.payouts
            nextBefore = page.nextBefore
            lastPageFull = page.payouts.count >= 100
            error = nil
        } catch {
            if (error as? APIError)?.isCancelled != true { self.error = APIError.message(for: error) }
        }
        loaded = true
    }

    func loadMore(admin: AdminStore, filter: AdminPayoutsFilter) async {
        guard hasMore, !loadingMore, let before = nextBefore else { return }
        loadingMore = true
        defer { loadingMore = false }
        if let page = try? await admin.call({ try await AdminAPI.payouts(statuses: filter.statuses, before: before) }) {
            let known = Set(items.map(\.id))
            items.append(contentsOf: page.payouts.filter { !known.contains($0.id) })
            nextBefore = page.nextBefore
            lastPageFull = page.payouts.count >= 100
        }
    }
}

/// Admin › Payouts: brand payout requests, waiting ones first, as on the website's
/// Admin › Finance › Payouts. Each payout needs approvals from two different admins.
@MainActor
struct AdminPayoutsView: View {
    @Environment(AdminStore.self) private var admin
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var model = AdminPayoutsModel()
    @State private var filter: AdminPayoutsFilter = .waiting

    /// Shown as a tab of the Admin bar (its own big title, no navigation bar) rather than pushed.
    let asTabRoot: Bool

    init(asTabRoot: Bool = false) {
        self.asTabRoot = asTabRoot
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.l) {
                if asTabRoot {
                    // A tab's root: the big title, as Studio's tab roots (no navigation bar).
                    Text("Payouts")
                        .yardDisplay(40)
                        .foregroundStyle(Color.yard.ink)
                }
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: Spacing.s) {
                        ForEach(AdminPayoutsFilter.allCases, id: \.self) { f in
                            Chip(f.title, isSelected: filter == f) {
                                Haptics.selection()
                                withAnimation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion)) { filter = f }
                            }
                        }
                    }
                }
                .scrollClipDisabled()
                content
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.top, asTabRoot ? Spacing.s : Spacing.l)
            .padding(.bottom, Spacing.l)
        }
        .yardScreenBackground()
        .navigationTitle(asTabRoot ? "" : "Payouts")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(asTabRoot ? .hidden : .automatic, for: .navigationBar)
        .yardTopChrome()
        .refreshable { await model.load(admin: admin, filter: filter) }
        .task(id: "\(filter.rawValue)|\(admin.dataVersion)") { await model.load(admin: admin, filter: filter) }
    }

    @ViewBuilder
    private var content: some View {
        if !model.loaded {
            StudioRowsSkeleton()
        } else if let error = model.error, model.items.isEmpty {
            EmptyState.error(message: error) { await model.load(admin: admin, filter: filter) }
        } else if model.items.isEmpty {
            EmptyState(title: filter.emptyTitle, message: "New requests from approved brands appear here.", systemImage: "banknote")
        } else {
            LazyVStack(spacing: Spacing.s) {
                ForEach(model.items) { payout in
                    Button {
                        Haptics.selection()
                        admin.push(.payout(id: payout.id))
                    } label: {
                        AdminPayoutRow(payout: payout)
                    }
                    .buttonStyle(PressableButtonStyle())
                }
                if model.hasMore {
                    YardButton("Load older payouts", style: .secondary, size: .medium, isLoading: model.loadingMore) {
                        Task { @MainActor in await model.loadMore(admin: admin, filter: filter) }
                    }
                    .padding(.top, Spacing.s)
                }
            }
        }
    }
}

/// One payout: brand, amount, status, when it was requested and the approvals so far.
struct AdminPayoutRow: View {
    let payout: AdminPayout

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            HStack(alignment: .firstTextBaseline) {
                Text(payout.brandLabel)
                    .font(.yardHeadline)
                    .foregroundStyle(Color.yard.ink)
                    .lineLimit(1)
                Spacer()
                Tag(AdminPayoutRules.label(payout.status), style: AdminPayoutStyle.tag(payout.status))
            }
            HStack {
                Text(approvalsLine)
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
                    .lineLimit(1)
                Spacer()
                Text(payout.amount)
                    .font(.yardBodyEmphasis)
                    .monospacedDigit()
                    .foregroundStyle(Color.yard.ink)
            }
            if let date = YardDate.parse(payout.requestedAt) {
                Text("Requested \(Formatters.relative(date))")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
            }
        }
        .padding(Spacing.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .yardCard()
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var approvalsLine: String {
        let names = payout.approvals.sorted { $0.step < $1.step }.map(\.adminName)
        return names.isEmpty ? "No approvals yet" : "Approved by " + names.joined(separator: ", ")
    }
}

// MARK: - Detail

@Observable
@MainActor
final class AdminPayoutDetailModel {
    enum Decision: Equatable { case approve, reject }

    let payoutId: String
    private(set) var detail: AdminPayoutDetail?
    private(set) var error: String?
    private(set) var busy = false
    private(set) var needsReauth = false
    var actionError: String?
    private var pending: (Decision, String)?

    init(payoutId: String) {
        self.payoutId = payoutId
    }

    func load(admin: AdminStore) async {
        do {
            let id = payoutId
            detail = try await admin.call { try await AdminAPI.payout(id) }
            error = nil
        } catch {
            if (error as? APIError)?.isCancelled != true { self.error = APIError.message(for: error) }
        }
    }

    /// Records the decision. Approving records an approval only; no money moves from the app.
    func decide(_ decision: Decision, text: String, admin: AdminStore) async -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if decision == .reject && trimmed.count < 3 {
            actionError = "Say why (at least 3 characters)."
            return false
        }
        pending = (decision, trimmed)
        busy = true
        actionError = nil
        defer { busy = false }
        do {
            let id = payoutId
            switch decision {
            case .approve:
                _ = try await admin.call { try await AdminAPI.approvePayout(id, note: trimmed.isEmpty ? nil : String(trimmed.prefix(500))) }
            case .reject:
                _ = try await admin.call { try await AdminAPI.rejectPayout(id, reason: String(trimmed.prefix(500))) }
            }
            pending = nil
            needsReauth = false
            await load(admin: admin)
            admin.bumpData()
            return true
        } catch {
            if AdminReauth.isRequired(error) {
                needsReauth = true
            } else {
                actionError = APIError.message(for: error)
                // Another admin decided it meanwhile: show its current state.
                if let api = error as? APIError, api.status == 409 || api.status == 422 { await load(admin: admin) }
            }
            return false
        }
    }

    func retryAfterReauth(admin: AdminStore) async -> Decision? {
        needsReauth = false
        guard let waiting = pending else { return nil }
        let decision = waiting.0
        return await decide(decision, text: waiting.1, admin: admin) ? decision : nil
    }

    func cancelReauth() {
        needsReauth = false
        pending = nil
    }
}

/// Admin › Payout: brand, amount, status, approvals and the brand's recent ledger lines (its
/// orders), then Approve or Reject with a note, exactly the website's two actions. The composer
/// restates amount and brand before anything is recorded.
@MainActor
struct AdminPayoutDetailView: View {
    let payoutId: String

    @Environment(AdminStore.self) private var admin
    @Environment(ToastCenter.self) private var toast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var model: AdminPayoutDetailModel
    @State private var composer: AdminPayoutDetailModel.Decision?
    @State private var text: String = ""

    init(payoutId: String) {
        self.payoutId = payoutId
        _model = State(initialValue: AdminPayoutDetailModel(payoutId: payoutId))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.l) {
                if let detail = model.detail {
                    header(detail.payout)
                    actions(detail.payout)
                    approvals(detail.payout)
                    ledger(detail)
                } else if let error = model.error {
                    EmptyState.error(message: error) { await model.load(admin: admin) }
                } else {
                    Skeleton(cornerRadius: 24).frame(height: 140)
                    StudioRowsSkeleton(count: 3)
                }
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.vertical, Spacing.l)
            .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: composer)
        }
        .scrollDismissesKeyboard(.interactively)
        .yardScreenBackground()
        .navigationTitle("Payout")
        .navigationBarTitleDisplayMode(.inline)
        .yardTopChrome()
        .refreshable { await model.load(admin: admin) }
        .task { await model.load(admin: admin) }
        .sensoryFeedback(.error, trigger: model.actionError) { _, new in new != nil }
    }

    private func header(_ payout: AdminPayout) -> some View {
        StudioInkCard {
            VStack(alignment: .leading, spacing: Spacing.s) {
                HStack {
                    Text(payout.brandLabel)
                        .font(.yardCallout.weight(.semibold))
                        .foregroundStyle(Color.yard.onPhoto.opacity(0.7))
                        .lineLimit(1)
                    Spacer()
                    Tag(AdminPayoutRules.label(payout.status), style: AdminPayoutStyle.tag(payout.status))
                }
                Text(payout.amount)
                    .font(.system(size: 40, weight: .black).width(.compressed))
                    .monospacedDigit()
                    .foregroundStyle(Color.yard.onPhoto)
                if let date = YardDate.parse(payout.requestedAt) {
                    Text("Requested \(Formatters.dateTime(date))")
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.acid)
                }
                if let reason = payout.rejectReason, !reason.isEmpty {
                    Text("Rejection reason: \(reason)")
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.onPhoto.opacity(0.75))
                }
                if let note = payout.lastError, !note.isEmpty {
                    Text("Provider note: \(note)")
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.onPhoto.opacity(0.75))
                }
            }
        }
    }

    @ViewBuilder
    private func actions(_ payout: AdminPayout) -> some View {
        let approvedByMe = AdminPayoutRules.approvedBy(admin.profile?.id, payout)
        let canApprove = AdminPayoutRules.canApprove(payout.status) && !approvedByMe
        let canReject = AdminPayoutRules.canReject(payout.status)
        if model.needsReauth {
            AdminReauthPanel {
                Task { @MainActor in
                    if let decision = await model.retryAfterReauth(admin: admin) { done(decision, payout) } else if !model.needsReauth { Haptics.error() }
                }
            } onCancel: {
                model.cancelReauth()
            }
        }
        if let error = model.actionError {
            AdminErrorLine(message: error)
        }
        if AdminPayoutRules.canApprove(payout.status) && approvedByMe {
            Text("You gave the first approval. A different admin must give the second.")
                .font(.yardCallout)
                .foregroundStyle(Color.yard.ink2)
        }
        if canApprove || canReject {
            HStack(spacing: Spacing.s) {
                if canApprove {
                    YardButton("Approve", systemImage: "checkmark", style: composer == .approve ? .inverted : .secondary, size: .medium) {
                        toggle(.approve)
                    }
                }
                if canReject {
                    YardButton("Reject", systemImage: "xmark", style: composer == .reject ? .inverted : .secondary, size: .medium) {
                        toggle(.reject)
                    }
                }
            }
            if let composer {
                composerCard(composer, payout)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
    }

    private func toggle(_ decision: AdminPayoutDetailModel.Decision) {
        Haptics.selection()
        text = ""
        model.actionError = nil
        withAnimation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion)) {
            composer = composer == decision ? nil : decision
        }
    }

    private func composerCard(_ decision: AdminPayoutDetailModel.Decision, _ payout: AdminPayout) -> some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            Text(decision == .approve ? "Record approval" : "Reject payout")
                .font(.yardHeadline)
                .foregroundStyle(Color.yard.ink)
            Text(decision == .approve
                 ? "\(payout.amount) for \(payout.brandLabel). A second, different admin must approve before this payout can be batched. Nothing is sent from the app."
                 : "\(payout.amount) for \(payout.brandLabel). The held amount returns to the brand's available balance.")
                .font(.yardCallout)
                .foregroundStyle(Color.yard.ink2)
                .fixedSize(horizontal: false, vertical: true)
            AdminField(decision == .approve ? "Note (optional)" : "Reason", text: $text, icon: "text.bubble", axis: .vertical)
            YardButton(decision == .approve ? "Record approval" : "Reject payout", style: decision == .approve ? .primary : .destructive, isLoading: model.busy) {
                Haptics.impact(.medium)
                Task { @MainActor in
                    if await model.decide(decision, text: text, admin: admin) {
                        done(decision, payout)
                    } else if !model.needsReauth {
                        Haptics.error()
                    }
                }
            }
            .disabled(decision == .reject && text.trimmingCharacters(in: .whitespacesAndNewlines).count < 3)
        }
        .padding(Spacing.l)
        .yardCard()
    }

    private func done(_ decision: AdminPayoutDetailModel.Decision, _ payout: AdminPayout) {
        Haptics.success()
        composer = nil
        text = ""
        toast.show(decision == .approve ? "Approval recorded · \(payout.amount) for \(payout.brandLabel)" : "Payout rejected · \(payout.amount) for \(payout.brandLabel)", style: .success)
    }

    private func approvals(_ payout: AdminPayout) -> some View {
        StudioGroup("Approvals") {
            if payout.approvals.isEmpty {
                Text("No approvals recorded yet.")
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink2)
                    .padding(Spacing.m)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                ForEach(payout.approvals.sorted { $0.step < $1.step }, id: \.step) { a in
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(a.step == 1 ? "First" : "Second") approval · \(a.adminName)")
                            .font(.yardBodyEmphasis)
                            .foregroundStyle(Color.yard.ink)
                        Text([YardDate.parse(a.at).map { Formatters.dateTime($0) }, a.note].compactMap { $0 }.joined(separator: " · "))
                            .font(.yardCaption)
                            .foregroundStyle(Color.yard.ink3)
                    }
                    .padding(.horizontal, Spacing.m)
                    .padding(.vertical, Spacing.s)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }

    private func ledger(_ detail: AdminPayoutDetail) -> some View {
        let entries = detail.entries ?? []
        return StudioGroup("Recent ledger lines") {
            if entries.isEmpty {
                Text("No ledger lines for this brand yet.")
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink2)
                    .padding(Spacing.m)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                ForEach(entries.prefix(30)) { e in
                    HStack(alignment: .firstTextBaseline) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(e.memo ?? e.kind.replacingOccurrences(of: "_", with: " ").capitalized)
                                .font(.yardCallout)
                                .foregroundStyle(Color.yard.ink)
                                .lineLimit(2)
                            if let date = YardDate.parse(e.at) {
                                Text(Formatters.shortDate(date) + (e.orderId != nil ? " · order" : ""))
                                    .font(.yardCaption)
                                    .foregroundStyle(Color.yard.ink3)
                            }
                        }
                        Spacer()
                        Text(Formatters.price(minor: e.signedMinor, currency: e.currency))
                            .font(.yardCallout.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(e.signedMinor < 0 ? Color.yard.danger : Color.yard.ink)
                    }
                    .padding(.horizontal, Spacing.m)
                    .padding(.vertical, Spacing.s)
                }
            }
        }
    }
}
