import SwiftUI
import Observation

@Observable
@MainActor
final class AdminReviewModel {
    enum Action: Equatable { case approve, changes, restrict }

    private(set) var items: [AdminOnboarding] = []
    private(set) var loaded = false
    private(set) var error: String?
    private(set) var busyId: String?
    var actionError: String?

    func load(admin: AdminStore) async {
        do {
            let all = try await admin.call { try await AdminAPI.onboardings() }
            items = all.filter { $0.status == "submitted" }
            error = nil
        } catch {
            if (error as? APIError)?.isCancelled != true { self.error = APIError.message(for: error) }
        }
        loaded = true
    }

    /// The website's rules: a note to send back (required), a reason to restrict (8+ characters).
    static func problem(_ action: Action, text: String) -> String? {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        switch action {
        case .approve: return nil
        case .changes: return t.isEmpty ? "Tell the brand what to change." : nil
        case .restrict: return t.count < 8 ? "Give a reason of at least 8 characters." : nil
        }
    }

    func run(_ action: Action, on item: AdminOnboarding, text: String, admin: AdminStore) async -> Bool {
        if let p = Self.problem(action, text: text) {
            actionError = p
            return false
        }
        let note = text.trimmingCharacters(in: .whitespacesAndNewlines)
        busyId = item.id
        actionError = nil
        defer { busyId = nil }
        do {
            let id = item.id
            switch action {
            case .approve:
                try await admin.call { try await AdminAPI.reviewOnboarding(id, approve: true, note: note.isEmpty ? nil : String(note.prefix(1000))) }
            case .changes:
                try await admin.call { try await AdminAPI.reviewOnboarding(id, approve: false, note: String(note.prefix(1000))) }
            case .restrict:
                guard let brandId = item.brandId else {
                    actionError = "This application has no brand yet."
                    return false
                }
                try await admin.call { try await AdminAPI.restrictBrand(brandId, reason: String(note.prefix(500))) }
            }
            if action != .restrict {
                items.removeAll { $0.id == item.id }
            }
            admin.bumpData()
            return true
        } catch {
            actionError = APIError.message(for: error)
            return false
        }
    }
}

/// Admin › Brand review: submitted applications, oldest first; approve, ask for changes (the
/// note goes to the applicant) or restrict the brand, as on the website.
@MainActor
struct AdminReviewView: View {
    @Environment(AdminStore.self) private var admin
    @Environment(ToastCenter.self) private var toast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var model = AdminReviewModel()
    @State private var open: String?
    @State private var composer: AdminReviewModel.Action?
    @State private var text: String = ""

    /// Shown as a tab of the Admin bar (its own big title, no navigation bar) rather than pushed.
    let asTabRoot: Bool

    init(asTabRoot: Bool = false) {
        self.asTabRoot = asTabRoot
        _open = State(initialValue: nil)
        _composer = State(initialValue: nil)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.l) {
                if asTabRoot {
                    // A tab's root: the big title, as Studio's tab roots (no navigation bar).
                    Text("Brand review")
                        .yardDisplay(40)
                        .foregroundStyle(Color.yard.ink)
                }
                if !model.loaded {
                    StudioRowsSkeleton()
                } else if let error = model.error, model.items.isEmpty {
                    EmptyState.error(message: error) { await model.load(admin: admin) }
                } else if model.items.isEmpty {
                    EmptyState(title: "No brands waiting", message: "New applications land here for review.", systemImage: "checkmark.seal")
                } else {
                    LazyVStack(spacing: Spacing.s) {
                        ForEach(model.items) { item in
                            card(item)
                        }
                    }
                }
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.top, asTabRoot ? Spacing.s : Spacing.l)
            .padding(.bottom, Spacing.l)
            .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: open)
            .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: composer)
        }
        .scrollDismissesKeyboard(.interactively)
        .yardScreenBackground()
        .navigationTitle(asTabRoot ? "" : "Brand review")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(asTabRoot ? .hidden : .automatic, for: .navigationBar)
        .yardTopChrome()
        .refreshable { await model.load(admin: admin) }
        .task { await model.load(admin: admin) }
        .sensoryFeedback(.error, trigger: model.actionError) { _, new in new != nil }
    }

    private func card(_ item: AdminOnboarding) -> some View {
        let isOpen = open == item.id
        return VStack(alignment: .leading, spacing: Spacing.m) {
            Button {
                Haptics.selection()
                open = isOpen ? nil : item.id
                composer = nil
                text = ""
                model.actionError = nil
            } label: {
                HStack(spacing: Spacing.m) {
                    AdminBrandMark(name: item.name, logoPath: item.brandLogoSrc)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(item.name)
                            .font(.yardBodyEmphasis)
                            .foregroundStyle(Color.yard.ink)
                            .lineLimit(1)
                        Text(subtitle(item))
                            .font(.yardCaption)
                            .foregroundStyle(Color.yard.ink2)
                            .lineLimit(1)
                    }
                    Spacer(minLength: Spacing.s)
                    if item.risk?.level == "high" {
                        Tag("Risky", style: .danger)
                    }
                    Image(systemName: "chevron.down")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Color.yard.ink3)
                        .rotationEffect(.degrees(isOpen ? 180 : 0))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if isOpen {
                details(item)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .padding(Spacing.l)
        .yardCard()
    }

    private func subtitle(_ item: AdminOnboarding) -> String {
        let handle = item.data?.brand?.handle.map { "@\($0)" }
        let place = item.data?.business?.city
        let when = item.submittedAt.flatMap { YardDate.parse($0) }.map { "sent \(Formatters.relative($0))" }
        return [handle, place, when].compactMap { $0 }.joined(separator: " · ")
    }

    @ViewBuilder
    private func details(_ item: AdminOnboarding) -> some View {
        if let about = item.data?.brand?.description, !about.isEmpty {
            Text(about)
                .font(.yardCallout)
                .foregroundStyle(Color.yard.ink2)
                .fixedSize(horizontal: false, vertical: true)
        }
        if let short = item.data?.short {
            let links = [short.instagram.map { "Instagram @\($0)" }, short.website].compactMap { $0 }
            if !links.isEmpty {
                Text(links.joined(separator: " · "))
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
            }
        }
        if let reasons = item.risk?.reasons, item.risk?.level == "high", !reasons.isEmpty {
            Label(reasons.joined(separator: " · "), systemImage: "exclamationmark.triangle.fill")
                .font(.yardCaption)
                .foregroundStyle(Color.yard.danger)
                .fixedSize(horizontal: false, vertical: true)
        }
        if let error = model.actionError {
            AdminErrorLine(message: error)
        }
        HStack(spacing: Spacing.s) {
            YardButton("Approve", style: composer == .approve ? .inverted : .secondary, size: .small) { pick(.approve) }
            YardButton("Changes", style: composer == .changes ? .inverted : .secondary, size: .small) { pick(.changes) }
            if item.brandId != nil {
                YardButton("Restrict", style: composer == .restrict ? .inverted : .secondary, size: .small) { pick(.restrict) }
            }
        }
        if let composer {
            VStack(alignment: .leading, spacing: Spacing.m) {
                Text(explanation(composer))
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                AdminField(placeholder(composer), text: $text, icon: "text.bubble", axis: .vertical)
                YardButton(confirmTitle(composer), style: composer == .approve ? .primary : .destructive, isLoading: model.busyId == item.id) {
                    Haptics.impact(.medium)
                    Task { @MainActor in
                        if await model.run(composer, on: item, text: text, admin: admin) {
                            Haptics.success()
                            toast.show(doneMessage(composer, item), style: .success)
                            self.composer = nil
                            text = ""
                        } else {
                            Haptics.error()
                        }
                    }
                }
            }
            .transition(.opacity.combined(with: .move(edge: .top)))
        }
    }

    private func pick(_ action: AdminReviewModel.Action) {
        Haptics.selection()
        text = ""
        model.actionError = nil
        composer = composer == action ? nil : action
    }

    private func explanation(_ action: AdminReviewModel.Action) -> String {
        switch action {
        case .approve: return "The brand becomes verified and can publish its products and storefront."
        case .changes: return "The applicant sees your note, edits the application and sends it again."
        case .restrict: return "The brand is restricted on Yard. Your reason is recorded in the audit log."
        }
    }

    private func placeholder(_ action: AdminReviewModel.Action) -> String {
        switch action {
        case .approve: return "Note (optional)"
        case .changes: return "What should they change?"
        case .restrict: return "Reason"
        }
    }

    private func confirmTitle(_ action: AdminReviewModel.Action) -> String {
        switch action {
        case .approve: return "Approve brand"
        case .changes: return "Send back for changes"
        case .restrict: return "Restrict brand"
        }
    }

    private func doneMessage(_ action: AdminReviewModel.Action, _ item: AdminOnboarding) -> String {
        switch action {
        case .approve: return "\(item.name) approved"
        case .changes: return "Sent back to \(item.name)"
        case .restrict: return "\(item.name) restricted"
        }
    }
}
