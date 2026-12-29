import Observation
import SwiftUI
import UIKit

/// Whether the server has promo codes. Me shows the row once it says so (an older server answers 404).
@Observable
@MainActor
final class StudioPromoCodesSupport {
    static let shared = StudioPromoCodesSupport()
    /// Nil until the server has answered.
    private(set) var isThere: Bool?

    init() {}

    /// Asks once: a failure that says nothing about it (offline, not allowed) is asked again next time.
    func ask(studio: StudioStore) async {
        guard isThere == nil else { return }
        do {
            _ = try await studio.call { try await StudioAPI.promoCodes() }
            answered(nil)
        } catch {
            answered(error)
        }
    }

    func answered(_ error: Error?) {
        if error == nil {
            isThere = true
        } else if (error as? APIError)?.isNotFound == true {
            isThere = false
        }
    }
}

@Observable
@MainActor
final class StudioPromoCodesModel {
    private(set) var codes: [StudioPromoCode]?
    /// The shop's owner and admins; everyone else reads.
    private(set) var canEdit: Bool = false
    private(set) var shop: StudioPromoShop?
    /// Nil until they were read (a code for a collection, or the form).
    private(set) var collections: [StudioCollection]?
    private(set) var error: String?

    init() {}

    /// Previews: already loaded.
    init(preview codes: [StudioPromoCode], canEdit: Bool = true, collections: [StudioCollection] = []) {
        self.codes = codes
        self.canEdit = canEdit
        self.collections = collections
        shop = StudioPromoShop(currency: "NGN", timeZone: "Africa/Lagos")
    }

    func load(studio: StudioStore) async {
        do {
            let page = try await studio.call { try await StudioAPI.promoCodes() }
            StudioPromoCodesSupport.shared.answered(nil)
            shop = try await shopNow(studio: studio)
            canEdit = StudioPromoCodeRules.canEdit(server: page.canEdit, role: studio.activeBrand?.role)
            codes = page.promotions
            error = nil
            if page.promotions.contains(where: { $0.scope == .collection }) {
                await loadCollections(studio: studio)
            }
        } catch {
            if (error as? APIError)?.isCancelled != true {
                self.error = APIError.message(for: error)
            }
        }
    }

    /// Home's figures carry the shop's currency and time zone; without them the dashboard is asked.
    private func shopNow(studio: StudioStore) async throws -> StudioPromoShop {
        if studio.home.brandId == studio.activeBrandId, let brand = studio.home.dashboard?.brand {
            return StudioPromoShop(currency: brand.currency, timeZone: brand.timeZone)
        }
        let dashboard = try await studio.call { try await StudioAPI.dashboard(days: 7) }
        return StudioPromoShop(currency: dashboard.brand.currency, timeZone: dashboard.brand.timeZone)
    }

    func loadCollections(studio: StudioStore) async {
        if let list = try? await studio.call({ try await StudioAPI.collections() }) {
            collections = list
        }
    }

    /// Makes the code, or changes what the form changed.
    func save(_ form: StudioPromoCodeForm, changing code: StudioPromoCode?, currency: String, studio: StudioStore) async throws {
        let body = StudioPromoCodeRules.body(form, changing: code, currency: currency)
        if let code {
            guard !body.isEmpty else { return }
            let saved = try await studio.call { try await StudioAPI.updatePromoCode(code.id, body) }
            keep(saved)
        } else {
            let made = try await studio.call { try await StudioAPI.createPromoCode(body) }
            keep(made)
        }
    }

    /// The code as the server has it now; as it was when the list can't be read.
    func latest(_ code: StudioPromoCode, studio: StudioStore) async -> StudioPromoCode? {
        await load(studio: studio)
        return codes?.first { $0.id == code.id }
    }

    func setPaused(_ code: StudioPromoCode, _ paused: Bool, studio: StudioStore) async throws {
        let body = StudioPromoCodeBody(paused: paused)
        let saved = try await studio.call { try await StudioAPI.updatePromoCode(code.id, body) }
        keep(saved)
    }

    func delete(_ code: StudioPromoCode, studio: StudioStore) async throws {
        do {
            try await studio.call { try await StudioAPI.deletePromoCode(code.id) }
        } catch let error as APIError where error.isNotFound {
            // Someone else deleted it first.
        }
        codes?.removeAll { $0.id == code.id }
    }

    private func keep(_ code: StudioPromoCode) {
        var next = codes ?? []
        if let index = next.firstIndex(where: { $0.id == code.id }) {
            next[index] = code
        } else {
            next.insert(code, at: 0)
        }
        codes = next
    }
}

/// Studio › Me › Promo codes (website: Studio › Promotions): the shop's codes for checkout. Tap one to
/// change it, hold it to copy, pause or delete. The owner and admins write; everyone else reads.
@MainActor
struct StudioPromoCodesView: View {
    /// What the form is open on.
    private enum Editing: Identifiable {
        case new
        case existing(StudioPromoCode)

        var id: String { code?.id ?? "new" }

        var code: StudioPromoCode? {
            switch self {
            case .new: return nil
            case .existing(let code): return code
            }
        }
    }

    @Environment(StudioStore.self) private var studio
    @Environment(ToastCenter.self) private var toast

    @State private var model: StudioPromoCodesModel
    @State private var editing: Editing?
    @State private var deleting: StudioPromoCode?

    init() {
        _model = State(initialValue: StudioPromoCodesModel())
    }

    /// Previews only.
    init(previewModel: StudioPromoCodesModel) {
        _model = State(initialValue: previewModel)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.l) {
                if let codes = model.codes {
                    if codes.isEmpty {
                        empty
                    } else {
                        list(codes)
                    }
                } else if let error = model.error {
                    EmptyState.error(message: error) { await model.load(studio: studio) }
                } else {
                    StudioRowsSkeleton(count: 4)
                }
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.vertical, Spacing.l)
        }
        .yardScreenBackground()
        .navigationTitle("Promo codes")
        .navigationBarTitleDisplayMode(.inline)
        .yardTopChrome()
        .toolbar {
            if model.canEdit && !(model.codes ?? []).isEmpty {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        open(.new)
                    } label: {
                        YardIconView(.plusBold, size: 22)
                    }
                    .accessibilityLabel(Text("Create promo code"))
                }
            }
        }
        .refreshable { await model.load(studio: studio) }
        .task(id: studio.activeBrandId) { await model.load(studio: studio) }
        .sheet(item: $editing) { editing in
            if let shop = model.shop {
                StudioPromoCodeEditor(model: model, code: editing.code, shop: shop)
                    .yardToastHost(toast)
            }
        }
        .studioPromoDeleteDialog($deleting) { delete($0) }
    }

    private static let readOnly = "Your Studio role can view promo codes but cannot manage them."

    @ViewBuilder
    private var empty: some View {
        if model.canEdit {
            EmptyState(
                title: "Create your first promo code",
                message: "A discount code shoppers type at checkout. You fund the discount; it comes off the item price.",
                icon: .tag,
                actionTitle: "Create promo code"
            ) {
                open(.new)
            }
        } else {
            EmptyState(title: "No promo codes yet", message: Self.readOnly, icon: .tag)
        }
    }

    @ViewBuilder
    private func list(_ codes: [StudioPromoCode]) -> some View {
        Text("Discount codes shoppers type at checkout. You fund the discount; it comes off the item price.")
            .font(.yardCallout)
            .foregroundStyle(Color.yard.ink2)
            .fixedSize(horizontal: false, vertical: true)
        if !model.canEdit {
            StudioPromoNote(Self.readOnly)
        }
        LazyVStack(spacing: Spacing.s) {
            ForEach(StudioPromoCodeRules.sorted(codes)) { code in
                row(code)
                    .contextMenu { actions(code) }
            }
        }
    }

    @ViewBuilder
    private func row(_ code: StudioPromoCode) -> some View {
        if model.canEdit {
            Button {
                open(.existing(code))
            } label: {
                StudioPromoCodeRow(code: code, collections: model.collections ?? [])
            }
            .buttonStyle(PressableButtonStyle())
        } else {
            StudioPromoCodeRow(code: code, collections: model.collections ?? [])
        }
    }

    @ViewBuilder
    private func actions(_ code: StudioPromoCode) -> some View {
        Button {
            copy(code)
        } label: {
            Label("Copy code", systemImage: "doc.on.doc")
        }
        if model.canEdit {
            if StudioPromoCodeRules.canPause(code) {
                Button {
                    setPaused(code, true)
                } label: {
                    Label("Pause", systemImage: "pause")
                }
            } else if code.status == .paused {
                Button {
                    setPaused(code, false)
                } label: {
                    Label("Resume", systemImage: "play")
                }
            }
            Button(role: .destructive) {
                deleting = code
            } label: {
                Label("Delete", systemImage: "trash")
            }
        }
    }

    // MARK: Actions

    private func open(_ what: Editing) {
        Haptics.selection()
        editing = what
    }

    private func copy(_ code: StudioPromoCode) {
        UIPasteboard.general.string = code.code
        Haptics.success()
        toast.show("Code copied", style: .success)
    }

    /// The tag changes in place, so there is nothing more to say when it works.
    private func setPaused(_ code: StudioPromoCode, _ paused: Bool) {
        Haptics.selection()
        Task { @MainActor in
            do {
                try await model.setPaused(code, paused, studio: studio)
            } catch {
                Haptics.error()
                toast.show(APIError.message(for: error), style: .error)
            }
        }
    }

    private func delete(_ code: StudioPromoCode) {
        Task { @MainActor in
            do {
                try await model.delete(code, studio: studio)
                Haptics.success()
                toast.show("Promo code deleted", style: .success)
            } catch {
                Haptics.error()
                toast.show(APIError.message(for: error), style: .error)
            }
        }
    }
}

// MARK: - Parts

/// One code: what it takes off and from what, its days, how often it was used, and its status.
struct StudioPromoCodeRow: View {
    let code: StudioPromoCode
    let collections: [StudioCollection]

    var body: some View {
        HStack(alignment: .top, spacing: Spacing.m) {
            VStack(alignment: .leading, spacing: 4) {
                Text(code.code)
                    .font(.yardBodyEmphasis)
                    .foregroundStyle(Color.yard.ink)
                Text("\(StudioPromoCodeRules.discountText(code)) · \(StudioPromoCodeRules.scopeText(code, collections: collections))")
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink2)
                Text(StudioPromoCodeRules.datesText(code))
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
                Text(StudioPromoCodeRules.usesText(code))
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
                if !code.note.isEmpty {
                    Text(code.note)
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink2)
                }
            }
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: Spacing.s)
            Tag(StudioPromoCodeRules.statusLabel(code.status), style: style)
        }
        .padding(Spacing.m)
        .yardCard()
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var style: Tag.Style {
        switch code.status {
        case .active: return .success
        case .scheduled: return .violet
        case .paused, .ended, .usedUp: return .neutral
        }
    }
}

/// A quiet line with a lock: what this person, or this code, can't do.
struct StudioPromoNote: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Spacing.s) {
            YardIconView(.lockSimple, size: 20, scalesWithText: true)
            Text(text)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.yardCallout)
        .foregroundStyle(Color.yard.ink2)
        .padding(Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

extension View {
    /// Deleting a code asks first, from the list and from the form.
    @MainActor
    func studioPromoDeleteDialog(_ code: Binding<StudioPromoCode?>, delete: @escaping (StudioPromoCode) -> Void) -> some View {
        confirmationDialog(
            "Delete \(code.wrappedValue?.code ?? "")?",
            isPresented: Binding(get: { code.wrappedValue != nil }, set: { if !$0 { code.wrappedValue = nil } }),
            titleVisibility: .visible,
            presenting: code.wrappedValue
        ) { asked in
            Button("Delete promo code", role: .destructive) { delete(asked) }
            Button("Keep", role: .cancel) {}
        } message: { _ in
            Text("It's removed from Studio. Orders that already used it keep their discount. This can't be undone; pause it instead if you might bring it back.")
        }
    }
}

// MARK: - Previews

enum StudioPromoCodeFixtures {
    static let collections: [StudioCollection] = [
        StudioCollection(id: "col_1", name: "Night bus", productCount: 8),
        StudioCollection(id: "col_2", name: "Rainy season", productCount: 12),
    ]

    static let codes: [StudioPromoCode] = [
        StudioPromoCode(id: "pc_1", code: "NIGHTBUS15", note: "For the newsletter", value: 15, scope: .collection, collectionIds: ["col_1"], startsOn: "2026-12-01", used: 12, savedMinor: 1_800_000, salesMinor: 12_000_000),
        StudioPromoCode(id: "pc_2", code: "JANUARY", discount: .fixed, value: 500_000, startsOn: "2027-01-04", endsOn: "2027-01-31", usageLimit: 100, status: .scheduled),
        StudioPromoCode(id: "pc_3", code: "WELCOME10", value: 10, scope: .products, productIds: ["prd_1", "prd_2"], startsOn: "2026-10-20", endsOn: "2026-12-31", paused: true, status: .paused),
    ]
}

#Preview("Promo codes — dark") {
    NavigationStack {
        StudioPromoCodesView(previewModel: StudioPromoCodesModel(preview: StudioPromoCodeFixtures.codes, collections: StudioPromoCodeFixtures.collections))
    }
    .environment(StudioStore.preview())
    .yardPreviewEnvironment()
    .preferredColorScheme(.dark)
}

#Preview("Promo codes — light") {
    NavigationStack {
        StudioPromoCodesView(previewModel: StudioPromoCodesModel(preview: StudioPromoCodeFixtures.codes, canEdit: false, collections: StudioPromoCodeFixtures.collections))
    }
    .environment(StudioStore.preview())
    .yardPreviewEnvironment()
    .preferredColorScheme(.light)
}
