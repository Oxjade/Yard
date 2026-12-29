import Observation
import SwiftUI

/// The form for a promo code (website: Studio › Promotions › Create / Edit), as a sheet. Once a code has
/// been used, its code, discount and products are shown and can't change: also when someone uses it while
/// the form is open. Closing drops what wasn't saved.
@MainActor
struct StudioPromoCodeEditor: View {
    let model: StudioPromoCodesModel

    private let currency: String
    private let today: String

    @Environment(StudioStore.self) private var studio
    @Environment(ToastCenter.self) private var toast
    @Environment(\.dismiss) private var dismiss

    /// Nil: a new one.
    @State private var code: StudioPromoCode?
    /// The form as it was opened, to tell what changed.
    @State private var initial: StudioPromoCodeForm
    @State private var form: StudioPromoCodeForm
    @State private var submitted: Bool = false
    @State private var serverErrors: [String: String] = [:]
    @State private var otherErrors: [String] = []
    @State private var saving: Bool = false
    @State private var removing: Bool = false
    @State private var deleting: StudioPromoCode?
    @State private var showsProducts: Bool = false

    init(model: StudioPromoCodesModel, code: StudioPromoCode?, shop: StudioPromoShop) {
        self.model = model
        _code = State(initialValue: code)
        let own = code?.currency ?? ""
        self.currency = own.isEmpty ? shop.currency : own
        let day = StudioPromoDay.today(in: shop.zone)
        self.today = day
        let start = code.map { StudioPromoCodeRules.form(from: $0) } ?? StudioPromoCodeRules.newForm(today: day)
        _initial = State(initialValue: start)
        _form = State(initialValue: start)
    }

    private var isDirty: Bool { form != initial }
    private var isLocked: Bool { StudioPromoCodeRules.isLocked(code) }
    private var isBusy: Bool { saving || removing }

    private var localErrors: [String: String] {
        StudioPromoCodeRules.validate(form, changing: code, others: model.codes ?? [], today: today, currency: currency)
    }

    private var errors: [String: String] {
        var e = submitted ? localErrors : [:]
        for (field, message) in serverErrors { e[field] = message }
        return e
    }

    var body: some View {
        let errors = self.errors
        VStack(spacing: 0) {
            YardSheetHeader(code == nil ? "Create promo code" : "Edit promo code") { dismiss() }
            ScrollView {
                VStack(alignment: .leading, spacing: Spacing.l) {
                    ForEach(otherErrors, id: \.self) { message in
                        FeedbackErrorText(message)
                    }
                    if let code, isLocked {
                        StudioPromoCodeRow(code: code, collections: model.collections ?? [])
                        StudioPromoNote("Shoppers have used this code, so the code, its discount and what it applies to stay as they are.")
                    } else {
                        codeField(errors)
                    }
                    noteField(errors)
                    if !isLocked {
                        discount(errors)
                        scope(errors)
                    }
                    dates(errors)
                    limits(errors)
                    if let code {
                        existing(code)
                    }
                }
                .disabled(isBusy)
                .yardScrollEdgeProbe()
                .padding(Spacing.gutter)
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom) { saveBar }
        }
        .background(Color.yard.bg.ignoresSafeArea())
        // Holds what was typed: then only the X closes it.
        .interactiveDismissDisabled(isDirty || isBusy)
        .yardSheet(detents: [.large])
        .task {
            if model.collections == nil { await model.loadCollections(studio: studio) }
        }
        .sheet(isPresented: $showsProducts) {
            StudioPromoProductsSheet(chosen: Binding(
                get: { form.productIds },
                set: { ids in update { $0.productIds = ids } }
            ))
        }
        .studioPromoDeleteDialog($deleting) { remove($0) }
    }

    // MARK: Fields

    private func codeField(_ errors: [String: String]) -> some View {
        CheckoutTextField(
            label: "Code",
            text: Binding(get: { form.code }, set: { text in update { $0.code = StudioPromoCodeRules.typedCode(text) } }),
            error: errors["code"],
            hint: "Not case-sensitive for shoppers.",
            placeholder: "NIGHTBUS15",
            keyboard: .asciiCapable,
            capitalization: .characters
        )
    }

    private func noteField(_ errors: [String: String]) -> some View {
        CheckoutTextField(
            label: "Internal note",
            text: Binding(get: { form.note }, set: { text in update { $0.note = FeedbackText.limited(text, to: StudioPromoCodeRules.noteMax) } }),
            error: errors["note"],
            placeholder: "For the newsletter",
            optional: true
        )
    }

    private func discount(_ errors: [String: String]) -> some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            VStack(alignment: .leading, spacing: Spacing.xs) {
                CheckoutFieldLabel(label: "Discount", optional: false)
                SegmentedPill(
                    selection: Binding(get: { form.discount }, set: { setDiscount($0) }),
                    options: StudioPromoCode.Discount.allCases
                ) { $0 == .percentage ? "Percentage" : "Fixed amount" }
            }
            CheckoutTextField(
                label: form.discount == .percentage ? "Percentage off" : "Amount off (\(currency))",
                text: Binding(get: { form.value }, set: { text in update { $0.value = String(text.prefix(14)) } }),
                error: errors["value"],
                hint: form.discount == .fixed ? "Never more than 90% of the pieces it covers." : nil,
                keyboard: form.discount == .percentage ? .numberPad : .decimalPad,
                capitalization: .never
            )
        }
    }

    private func setDiscount(_ next: StudioPromoCode.Discount) {
        guard next != form.discount else { return }
        update {
            $0.discount = next
            $0.value = next == .percentage ? "10" : ""
        }
    }

    private func scope(_ errors: [String: String]) -> some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            VStack(alignment: .leading, spacing: Spacing.xs) {
                CheckoutFieldLabel(label: "Applies to", optional: false)
                SegmentedPill(
                    selection: Binding(get: { form.scope }, set: { next in update { $0.scope = next } }),
                    options: StudioPromoCode.Scope.allCases
                ) { scopeTitle($0) }
            }
            switch form.scope {
            case .all:
                EmptyView()
            case .collection:
                collectionField(errors["collectionIds"])
            case .products:
                productsField(errors["productIds"])
            }
        }
    }

    private func scopeTitle(_ scope: StudioPromoCode.Scope) -> String {
        switch scope {
        case .all: return "All products"
        case .collection: return "Collection"
        case .products: return "Products"
        }
    }

    private func collectionField(_ error: String?) -> some View {
        let collections = model.collections ?? []
        let name = StudioPromoCodeRules.collectionName(form.collectionId, in: collections)
        let isEmpty = form.collectionId == nil
        return CheckoutMenuField(
            label: "Collection",
            value: isEmpty ? "Choose a collection" : (name ?? "A collection"),
            isPlaceholder: isEmpty,
            error: error,
            hint: model.collections?.isEmpty == true ? "You have no collections yet. Make one on yardstore.space." : nil
        ) {
            ForEach(collections) { collection in
                Button("\(collection.name) (\(collection.productCount))") { update { $0.collectionId = collection.id } }
            }
        }
    }

    /// Looks like the menu field; opens the product list.
    private func productsField(_ error: String?) -> some View {
        let value = form.productIds.isEmpty ? "Choose products" : StudioPromoCodeRules.productsText(form.productIds.count)
        return VStack(alignment: .leading, spacing: Spacing.xs) {
            CheckoutFieldLabel(label: "Products", optional: false)
            Button {
                Haptics.selection()
                showsProducts = true
            } label: {
                HStack {
                    Text(value)
                        .font(.yardBody)
                        .foregroundStyle(form.productIds.isEmpty ? Color.yard.ink3 : Color.yard.ink)
                        .lineLimit(1)
                    Spacer()
                    YardIconView(.caretRightBold, size: 14)
                        .foregroundStyle(Color.yard.ink2)
                }
                .padding(.horizontal, Spacing.m)
                .frame(minHeight: 48)
                .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
                        .strokeBorder(error == nil ? Color.clear : Color.yard.danger, lineWidth: 1)
                )
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("Products, \(value)"))
            CheckoutFieldMessage(error: error, hint: nil)
        }
    }

    // MARK: Days

    private func dates(_ errors: [String: String]) -> some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            StudioGroup("Dates") {
                day("Starts", \.startsOn, from: code == nil ? today : nil, error: errors["startsOn"])
                divider
                toggle("No end date", \.noEnd)
                if !form.noEnd {
                    divider
                    day("Ends", \.endsOn, from: form.startsOn, error: errors["endsOn"])
                }
            }
            caption("Dates follow your brand's time zone: a code starts at midnight on its first day and ends at 23:59 on its last.")
        }
    }

    /// A day, picked from `earliest` on (nil: any day).
    private func day(_ title: String, _ key: WritableKeyPath<StudioPromoCodeForm, String>, from earliest: String?, error: String?) -> some View {
        let first: Date = earliest.flatMap { StudioPromoDay.date($0) } ?? Date(timeIntervalSince1970: 0)
        let picked = Binding<Date>(
            get: { StudioPromoDay.date(form[keyPath: key]) ?? Date() },
            set: { date in update { $0[keyPath: key] = StudioPromoDay.iso(date) } }
        )
        return VStack(alignment: .leading, spacing: Spacing.xs) {
            DatePicker(selection: picked, in: first..., displayedComponents: [.date]) {
                Text(title)
                    .font(.yardBody)
                    .foregroundStyle(Color.yard.ink)
            }
            .environment(\.timeZone, StudioPromoDay.utc)
            if let error {
                CheckoutFieldMessage(error: error, hint: nil)
            }
        }
        .studioPromoFormRow()
    }

    // MARK: Limits

    private func limits(_ errors: [String: String]) -> some View {
        StudioGroup("Limits") {
            toggle("Limit total uses", \.isLimited)
            if form.isLimited {
                CheckoutTextField(
                    label: "Total uses",
                    text: Binding(get: { form.usageLimit }, set: { text in update { $0.usageLimit = String(text.filter { $0.isASCII && $0.isNumber }.prefix(7)) } }),
                    error: errors["usageLimit"],
                    keyboard: .numberPad,
                    capitalization: .never
                )
                .padding(.horizontal, Spacing.l)
                .padding(.bottom, Spacing.m)
            }
            divider
            toggle("One use per customer", \.oncePerCustomer)
        }
    }

    // MARK: A code that exists

    @ViewBuilder
    private func existing(_ code: StudioPromoCode) -> some View {
        StudioGroup {
            toggle("Paused", detail: "Shoppers can't use the code while it's paused.", \.paused)
        }
        YardButton("Delete promo code", icon: .trash, style: .destructive, size: .medium, isLoading: removing) {
            Haptics.selection()
            deleting = code
        }
    }

    // MARK: Save

    private var saveBar: some View {
        YardButton(code == nil ? "Create promo code" : "Save promo code", isLoading: saving) {
            Task { @MainActor in await save() }
        }
        .disabled((code != nil && !isDirty) || removing)
        .padding(.horizontal, Spacing.gutter)
        .padding(.vertical, Spacing.s)
        .studioFlowFooter()
    }

    private func save() async {
        guard !isBusy else { return }
        submitted = true
        serverErrors = [:]
        otherErrors = []
        let wrong = localErrors
        guard wrong.isEmpty else {
            Haptics.error()
            toast.show(wrong.count == 1 ? "One field needs attention." : "\(wrong.count) fields need attention.", style: .error)
            return
        }
        saving = true
        defer { saving = false }
        do {
            try await model.save(form, changing: code, currency: currency, studio: studio)
            Haptics.success()
            toast.show(code == nil ? "Promo code created" : "Promo code saved", style: .success)
            dismiss()
        } catch {
            let api = error as? APIError
            guard api?.isCancelled != true else { return }
            var fields = api?.fields ?? [:]
            if api?.isConflict == true, await usedMeanwhile() {
                fields = StudioPromoCodeRules.withoutFixed(fields)
            }
            let mapped = StudioPromoCodeRules.fieldErrors(fields)
            serverErrors = mapped.fields
            otherErrors = mapped.other
            Haptics.error()
            toast.show(APIError.message(for: error), style: .error)
        }
    }

    /// The server refused a change: someone may have used the code while the form was open. Then what is
    /// fixed goes back to what the code has, and the rest stays as it was typed.
    private func usedMeanwhile() async -> Bool {
        guard let code, !isLocked, let now = await model.latest(code, studio: studio), StudioPromoCodeRules.isLocked(now) else { return false }
        self.code = now
        initial = StudioPromoCodeRules.form(from: now)
        form = StudioPromoCodeRules.fixed(form, to: now)
        return true
    }

    private func remove(_ code: StudioPromoCode) {
        guard !isBusy else { return }
        removing = true
        Task { @MainActor in
            defer { removing = false }
            do {
                try await model.delete(code, studio: studio)
                Haptics.success()
                toast.show("Promo code deleted", style: .success)
                dismiss()
            } catch {
                Haptics.error()
                toast.show(APIError.message(for: error), style: .error)
            }
        }
    }

    // MARK: Helpers

    /// An error goes as soon as something is changed.
    private func update(_ change: (inout StudioPromoCodeForm) -> Void) {
        var next = form
        change(&next)
        form = StudioPromoCodeRules.settled(next)
        serverErrors = [:]
        otherErrors = []
    }

    private var divider: some View {
        Divider().overlay(Color.yard.line).padding(.leading, Spacing.l)
    }

    private func toggle(_ title: String, detail: String? = nil, _ key: WritableKeyPath<StudioPromoCodeForm, Bool>) -> some View {
        Toggle(isOn: Binding(get: { form[keyPath: key] }, set: { on in update { $0[keyPath: key] = on } })) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.yardBody)
                    .foregroundStyle(Color.yard.ink)
                if let detail {
                    caption(detail)
                }
            }
        }
        .tint(Color.yard.acid)
        .studioPromoFormRow()
    }

    private func caption(_ text: String) -> some View {
        Text(text)
            .font(.yardCaption)
            .foregroundStyle(Color.yard.ink3)
            .fixedSize(horizontal: false, vertical: true)
    }
}

private extension View {
    /// A row of a grouped card with its own control, as in Shop colours.
    func studioPromoFormRow() -> some View {
        padding(.horizontal, Spacing.l)
            .padding(.vertical, Spacing.s)
            .frame(minHeight: 60)
    }
}

// MARK: - Choosing products

@Observable
@MainActor
final class StudioPromoProductsModel {
    private(set) var products: [StudioProduct] = []
    private(set) var nextOffset: Int?
    private(set) var loadedQuery: String?
    private(set) var loadingMore: Bool = false
    private(set) var error: String?

    init() {}

    func load(studio: StudioStore, q: String) async {
        do {
            let page = try await studio.call { try await StudioAPI.products(status: "all", q: q, lowStock: false, offset: 0) }
            products = page.products
            nextOffset = page.nextOffset
            loadedQuery = q
            error = nil
        } catch {
            if (error as? APIError)?.isCancelled != true {
                self.error = APIError.message(for: error)
            }
        }
    }

    func loadMore(studio: StudioStore) async {
        guard let offset = nextOffset, let q = loadedQuery, !loadingMore else { return }
        loadingMore = true
        defer { loadingMore = false }
        if let page = try? await studio.call({ try await StudioAPI.products(status: "all", q: q, lowStock: false, offset: offset) }) {
            guard q == loadedQuery else { return }
            let known = Set(products.map(\.id))
            products.append(contentsOf: page.products.filter { !known.contains($0.id) })
            nextOffset = page.nextOffset
        }
    }
}

/// The shop's products with a tick each: what a code is for.
@MainActor
struct StudioPromoProductsSheet: View {
    @Binding var chosen: [String]

    @Environment(StudioStore.self) private var studio
    @Environment(\.dismiss) private var dismiss

    @State private var model = StudioPromoProductsModel()
    @State private var search: String = ""
    @State private var query: String = ""

    var body: some View {
        VStack(spacing: 0) {
            YardSheetHeader("Choose products", subtitle: chosen.isEmpty ? nil : "\(StudioPromoCodeRules.productsText(chosen.count)) chosen") { dismiss() }
            ScrollView {
                VStack(alignment: .leading, spacing: Spacing.m) {
                    searchField
                    if !chosen.isEmpty {
                        Button("Clear selection") {
                            Haptics.selection()
                            chosen = []
                        }
                        .font(.yardCallout.weight(.semibold))
                        .foregroundStyle(Color.yard.violet)
                    }
                    content
                }
                .yardScrollEdgeProbe()
                .padding(Spacing.gutter)
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom) {
                YardButton("Done") { dismiss() }
                    .padding(.horizontal, Spacing.gutter)
                    .padding(.vertical, Spacing.s)
                    .studioFlowFooter()
            }
        }
        .background(Color.yard.bg.ignoresSafeArea())
        .yardSheet(detents: [.large])
        .task(id: query) { await model.load(studio: studio, q: query) }
        .onChange(of: search) { _, value in
            // Search once typing pauses, as in Products.
            let snapshot = value
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 350_000_000)
                if snapshot == search { query = snapshot.trimmingCharacters(in: .whitespacesAndNewlines) }
            }
        }
    }

    private var searchField: some View {
        HStack(spacing: Spacing.s) {
            YardIconView(.magnifyingGlass, size: 20, scalesWithText: true).foregroundStyle(Color.yard.ink3)
            TextField("Search your products", text: $search)
                .font(.yardBody)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .onSubmit { query = search.trimmingCharacters(in: .whitespacesAndNewlines) }
        }
        .padding(.horizontal, Spacing.m)
        .frame(height: 44)
        .background(Color.yard.surface2, in: Capsule())
    }

    @ViewBuilder
    private var content: some View {
        if model.loadedQuery == nil {
            if let error = model.error {
                EmptyState.error(message: error) { await model.load(studio: studio, q: query) }
            } else {
                StudioRowsSkeleton()
            }
        } else if model.products.isEmpty {
            if query.isEmpty {
                EmptyState(title: "No products here yet", message: "Add a product first, then choose it here.", icon: .squaresFour)
            } else {
                EmptyState(title: "Nothing matches “\(query)”", icon: .magnifyingGlass)
            }
        } else {
            LazyVStack(spacing: Spacing.s) {
                ForEach(model.products) { product in
                    row(product)
                }
                if model.nextOffset != nil {
                    YardButton("Load more", style: .secondary, size: .medium, isLoading: model.loadingMore) {
                        Task { @MainActor in await model.loadMore(studio: studio) }
                    }
                }
            }
        }
    }

    private func row(_ product: StudioProduct) -> some View {
        let isChosen = chosen.contains(product.id)
        return Button {
            Haptics.selection()
            if isChosen { chosen.removeAll { $0 == product.id } } else { chosen.append(product.id) }
        } label: {
            HStack(spacing: Spacing.m) {
                StudioSelectMark(isSelected: isChosen)
                RemoteImage(url: product.imageURL, contentMode: .fill, maxPixelSize: 200) {
                    BrandArtwork(name: product.title, style: .initials)
                }
                .frame(width: 52, height: 52)
                .clipShape(RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                VStack(alignment: .leading, spacing: 4) {
                    Text(product.title)
                        .font(.yardBodyEmphasis)
                        .foregroundStyle(Color.yard.ink)
                        .lineLimit(1)
                    Text(product.price)
                        .font(.yardCallout)
                        .foregroundStyle(Color.yard.ink2)
                }
                Spacer(minLength: 0)
            }
            .padding(Spacing.m)
            .yardCard()
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(PressableButtonStyle())
        .accessibilityAddTraits(isChosen ? .isSelected : [])
    }
}

// MARK: - Previews

@MainActor
private struct StudioPromoCodeEditorPreview: View {
    let code: StudioPromoCode?

    var body: some View {
        StudioPromoCodeEditor(
            model: StudioPromoCodesModel(preview: StudioPromoCodeFixtures.codes, collections: StudioPromoCodeFixtures.collections),
            code: code,
            shop: StudioPromoShop(currency: "NGN", timeZone: "Africa/Lagos")
        )
        .environment(StudioStore.preview())
        .yardPreviewEnvironment()
    }
}

#Preview("Create promo code — dark") {
    StudioPromoCodeEditorPreview(code: nil)
        .preferredColorScheme(.dark)
}

#Preview("Edit promo code — light") {
    StudioPromoCodeEditorPreview(code: StudioPromoCodeFixtures.codes[0])
        .preferredColorScheme(.light)
}
