import SwiftUI
import PhotosUI
import Observation

// MARK: - Hub: start an onboarding, and the founding brands with their claim status

@Observable
@MainActor
final class AdminFoundingListModel {
    private(set) var items: [AdminFoundingBrand] = []
    private(set) var loading = false
    private(set) var loadingMore = false
    private(set) var error: String?
    private(set) var loaded = false
    private var cursor: String?

    var hasMore: Bool { cursor != nil }

    func load(admin: AdminStore) async {
        loading = true
        defer { loading = false }
        do {
            let page = try await admin.call { try await AdminAPI.foundingBrands(cursor: nil) }
            items = page.items
            cursor = page.nextCursor
            error = nil
        } catch {
            if (error as? APIError)?.isCancelled != true { self.error = APIError.message(for: error) }
        }
        loaded = true
    }

    func loadMore(admin: AdminStore) async {
        guard let cursor, !loadingMore else { return }
        loadingMore = true
        defer { loadingMore = false }
        if let page = try? await admin.call({ try await AdminAPI.foundingBrands(cursor: cursor) }) {
            let known = Set(items.map(\.id))
            items.append(contentsOf: page.items.filter { !known.contains($0.id) })
            self.cursor = page.nextCursor
        }
    }
}

/// Admin › Onboard brands: From website / By hand, then every founding brand with its claim status.
@MainActor
struct AdminOnboardHubView: View {
    @Environment(AdminStore.self) private var admin
    @State private var model = AdminFoundingListModel()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.l) {
                HStack(spacing: Spacing.s) {
                    startTile("From website", detail: "Paste a link", systemImage: "globe", accent: true) {
                        admin.push(.onboardWebsite)
                    }
                    startTile("By hand", detail: "Name, logo, photos", systemImage: "square.and.pencil") {
                        admin.push(.onboardByHand)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                Text("Founding brands")
                    .font(.yardHeadline)
                    .foregroundStyle(Color.yard.ink)
                    .padding(.horizontal, Spacing.xs)
                    .accessibilityAddTraits(.isHeader)
                list
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.vertical, Spacing.l)
        }
        .yardScreenBackground()
        .navigationTitle("Onboard brands")
        .navigationBarTitleDisplayMode(.inline)
        .yardTopChrome()
        .refreshable { await model.load(admin: admin) }
        .task(id: admin.dataVersion) { await model.load(admin: admin) }
    }

    private func startTile(_ title: String, detail: String, systemImage: String, accent: Bool = false, action: @escaping () -> Void) -> some View {
        Button {
            Haptics.impact(.light)
            action()
        } label: {
            VStack(alignment: .leading, spacing: Spacing.s) {
                Image(systemName: systemImage)
                    .font(.system(size: 17, weight: .medium))
                    .foregroundStyle(accent ? Color.yard.onStudioAccent : Color.yard.ink)
                    .frame(width: 38, height: 38)
                    .background(accent ? Color.yard.studioAccent : Color.yard.studioTile2, in: Circle())
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Color.yard.ink)
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(Color.yard.ink2)
            }
            .padding(Spacing.l)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .background(Color.yard.studioTile, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        }
        .buttonStyle(PressableButtonStyle(scale: 0.95))
    }

    @ViewBuilder
    private var list: some View {
        if !model.loaded {
            StudioRowsSkeleton()
        } else if let error = model.error, model.items.isEmpty {
            EmptyState.error(message: error) { await model.load(admin: admin) }
        } else if model.items.isEmpty {
            EmptyState(title: "No founding brands yet", message: "Brands you set up for their owners show here with their claim link.", systemImage: "storefront")
        } else {
            LazyVStack(spacing: Spacing.s) {
                ForEach(model.items) { brand in
                    Button {
                        Haptics.selection()
                        admin.push(.claim(brandId: brand.id))
                    } label: {
                        AdminFoundingRow(brand: brand)
                    }
                    .buttonStyle(PressableButtonStyle())
                }
                if model.hasMore {
                    YardButton("Load more", style: .secondary, size: .medium, isLoading: model.loadingMore) {
                        Task { @MainActor in await model.loadMore(admin: admin) }
                    }
                    .padding(.top, Spacing.s)
                }
            }
        }
    }
}

/// One founding brand: mark, name, @handle · city, claim status.
struct AdminFoundingRow: View {
    let brand: AdminFoundingBrand

    var body: some View {
        let state = AdminClaimState.of(status: brand.status, claimStatus: brand.claimStatus, link: brand.claimLink)
        return HStack(spacing: Spacing.m) {
            AdminBrandMark(name: brand.name, logoPath: brand.logo?.src)
            VStack(alignment: .leading, spacing: 2) {
                Text(brand.name)
                    .font(.yardBodyEmphasis)
                    .foregroundStyle(Color.yard.ink)
                    .lineLimit(1)
                Text("@\(brand.handle) · \(brand.city)")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink2)
                    .lineLimit(1)
            }
            Spacer(minLength: Spacing.s)
            Tag(state.label, style: state.style.tag)
            Image(systemName: "chevron.right")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Color.yard.ink3)
        }
        .padding(Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .yardCard()
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

// MARK: - The brand form both flows share

/// The founding brand's card as reviewed: the same fields and rules as the website's form.
struct AdminBrandDraft: Equatable {
    var name: String = ""
    var handle: String = ""
    var handleEdited = false
    var category: String = ""
    var city: String = ""
    var country: String = "NG"
    var currency: String = "NGN"
    var story: String = ""
    var instagram: String = ""
    var tiktok: String = ""

    /// The first problem that stops Create, or nil.
    var problem: String? {
        if name.trimmingCharacters(in: .whitespacesAndNewlines).count < 2 { return "Enter the brand name." }
        if let p = AdminHandle.problem(handle) { return p }
        if category.isEmpty { return "Choose a category." }
        if city.trimmingCharacters(in: .whitespacesAndNewlines).count < 2 { return "Enter the city." }
        return nil
    }

    func body(key: String) -> AdminFoundingCreateBody {
        func clean(_ s: String) -> String? {
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "@", with: "")
            return t.isEmpty ? nil : t
        }
        let s = story.trimmingCharacters(in: .whitespacesAndNewlines)
        return AdminFoundingCreateBody(
            name: name.trimmingCharacters(in: .whitespacesAndNewlines),
            handle: handle,
            category: category,
            city: city.trimmingCharacters(in: .whitespacesAndNewlines),
            country: country,
            currency: currency,
            story: s.isEmpty ? nil : String(s.prefix(2000)),
            instagram: clean(instagram),
            tiktok: clean(tiktok),
            idempotencyKey: key
        )
    }
}

/// The brand fields: name (fills the handle), handle with a live check, category, city, country,
/// currency, story and socials.
@MainActor
struct AdminBrandForm: View {
    @Binding var draft: AdminBrandDraft
    let categories: [AdminCategory]
    @Environment(AdminStore.self) private var admin
    @State private var handleNote: String?
    @State private var handleOK = false

    init(draft: Binding<AdminBrandDraft>, categories: [AdminCategory]) {
        self._draft = draft
        self.categories = categories
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            AdminField("Brand name", text: $draft.name, icon: "textformat")
                .onChange(of: draft.name) { _, name in
                    if !draft.handleEdited { draft.handle = AdminHandle.slug(from: name) }
                }
            VStack(alignment: .leading, spacing: Spacing.xs) {
                HStack(spacing: Spacing.m) {
                    Image(systemName: "at").foregroundStyle(Color.yard.ink3).frame(width: 22)
                    TextField("handle", text: Binding(get: { draft.handle }, set: { draft.handle = $0.lowercased(); draft.handleEdited = true }))
                        .font(.yardBody)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    if handleOK {
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.yard.success)
                            .transition(.scale.combined(with: .opacity))
                    }
                }
                .padding(.horizontal, Spacing.m)
                .frame(height: 48)
                .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                if let handleNote {
                    Text(handleNote)
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.danger)
                        .padding(.horizontal, Spacing.xs)
                }
            }
            .task(id: draft.handle) { await checkHandle() }
            Menu {
                ForEach(categories) { c in
                    Button(c.name) { draft.category = c.slug }
                }
            } label: {
                pickerLabel(icon: "square.grid.2x2", value: categories.first { $0.slug == draft.category }?.name ?? "Category")
            }
            AdminField("City", text: $draft.city, icon: "mappin.and.ellipse")
            HStack(spacing: Spacing.s) {
                Menu {
                    ForEach(AdminMarkets.countries) { c in
                        Button(c.name) {
                            draft.country = c.code
                            draft.currency = c.currency
                        }
                    }
                } label: {
                    pickerLabel(icon: "globe", value: AdminMarkets.country(draft.country)?.name ?? "Country")
                }
                Menu {
                    ForEach(AdminMarkets.currencies, id: \.self) { code in
                        Button(code) { draft.currency = code }
                    }
                } label: {
                    pickerLabel(icon: "banknote", value: draft.currency)
                }
                .frame(maxWidth: 130)
            }
            AdminField("Story (optional)", text: $draft.story, icon: "text.alignleft", axis: .vertical)
            HStack(spacing: Spacing.s) {
                AdminField("Instagram", text: $draft.instagram, icon: "camera")
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                AdminField("TikTok", text: $draft.tiktok, icon: "music.note")
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
            }
        }
    }

    private func pickerLabel(icon: String, value: String) -> some View {
        HStack(spacing: Spacing.m) {
            Image(systemName: icon).foregroundStyle(Color.yard.ink3).frame(width: 22)
            Text(value)
                .font(.yardBody)
                .foregroundStyle(Color.yard.ink)
                .lineLimit(1)
            Spacer(minLength: 0)
            Image(systemName: "chevron.up.chevron.down")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(Color.yard.ink3)
        }
        .padding(.horizontal, Spacing.m)
        .frame(height: 48)
        .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
    }

    private func checkHandle() async {
        handleOK = false
        let handle = draft.handle
        if handle.isEmpty { handleNote = nil; return }
        if let p = AdminHandle.problem(handle) { handleNote = p; return }
        // Wait for typing to pause; a newer handle cancels this task.
        try? await Task.sleep(nanoseconds: 400_000_000)
        guard !Task.isCancelled else { return }
        do {
            let status = try await admin.call { try await AdminAPI.handleStatus(handle) }
            guard !Task.isCancelled, status.handle == draft.handle else { return }
            withAnimation(Motion.snappy) {
                handleOK = status.available
                handleNote = status.available ? nil : (status.message ?? "That handle is taken.")
            }
        } catch {
            handleNote = nil
        }
    }
}

// MARK: - From website

@Observable
@MainActor
final class AdminWebsiteOnboardModel {
    private(set) var scan: AdminWebsiteScan?
    private(set) var starting = false
    private(set) var creating = false
    var error: String?
    var draft = AdminBrandDraft()
    var ticked: Set<String> = []
    var logoUrl: String?
    var bannerUrl: String?
    var goLiveOnClaim = true
    var watch = true
    var foundingBadge = true
    private var filledFromSuggestion = false
    private let createKey = AdminKey.make()

    var products: [AdminWebsiteScan.Product] { scan?.scanImport.found ?? [] }
    var images: [String] { scan?.suggestion?.images ?? [] }

    func start(url: String, admin: AdminStore) async {
        let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count >= 4 else {
            error = "Paste the brand's website address."
            return
        }
        starting = true
        error = nil
        defer { starting = false }
        do {
            let result = try await admin.call { try await AdminAPI.startWebsiteScan(url: trimmed) }
            apply(result)
            Haptics.success()
        } catch {
            Haptics.error()
            self.error = APIError.message(for: error)
        }
    }

    /// Polls every 2 s while the scan runs (stops when the screen goes away).
    func poll(admin: AdminStore) async {
        while let scan, scan.isScanning, !Task.isCancelled {
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            guard !Task.isCancelled else { return }
            let id = scan.scanImport.id
            if let next = try? await admin.call({ try await AdminAPI.websiteScan(id) }) {
                apply(next)
            }
        }
    }

    private func apply(_ result: AdminWebsiteScan) {
        scan = result
        if !filledFromSuggestion, let s = result.suggestion, !result.isScanning {
            filledFromSuggestion = true
            draft.name = s.name
            draft.handle = s.handle
            draft.handleEdited = true
            draft.category = s.category ?? ""
            draft.city = s.city
            if let c = s.country, AdminMarkets.country(c) != nil { draft.country = c }
            if let c = s.currency, AdminMarkets.currencies.contains(c) { draft.currency = c }
            draft.story = s.story
            draft.instagram = s.instagram ?? ""
            draft.tiktok = s.tiktok ?? ""
            logoUrl = s.logo
            bannerUrl = s.banner
            ticked = AdminImportPick.defaultTicked(result.scanImport.found ?? [], brandCurrency: draft.currency)
        }
    }

    func create(admin: AdminStore) async -> AdminFoundingBrand? {
        guard let scan else { return nil }
        if let problem = draft.problem {
            error = problem
            return nil
        }
        creating = true
        error = nil
        defer { creating = false }
        let currency = draft.currency
        let category = draft.category
        let choices = products.filter { ticked.contains($0.key) }.compactMap { AdminImportPick.choice($0, brandCurrency: currency, fallbackCategory: category) }
        let body = AdminWebsiteCreateBody(brand: draft.body(key: createKey), logoUrl: logoUrl, bannerUrl: bannerUrl, products: choices, goLiveOnClaim: goLiveOnClaim, watch: watch, foundingBadge: foundingBadge)
        do {
            let id = scan.scanImport.id
            let result = try await admin.call { try await AdminAPI.createFromWebsite(id, body) }
            self.scan = result
            return result.created?.brand
        } catch {
            self.error = APIError.message(for: error)
            return nil
        }
    }
}

/// Onboard › From website: paste the link, Yard scans the site, review what it found, create.
@MainActor
struct AdminWebsiteOnboardView: View {
    @Environment(AdminStore.self) private var admin
    @Environment(ToastCenter.self) private var toast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var model = AdminWebsiteOnboardModel()
    @State private var url: String = ""
    @State private var consent = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.l) {
                if let scan = model.scan {
                    progress(scan)
                    if !scan.isScanning {
                        review(scan)
                    }
                } else {
                    startCard
                }
                if let error = model.error {
                    AdminErrorLine(message: error)
                }
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.vertical, Spacing.l)
            .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: model.scan?.scanImport.status)
        }
        .scrollDismissesKeyboard(.interactively)
        .yardScreenBackground()
        .navigationTitle("From website")
        .navigationBarTitleDisplayMode(.inline)
        .yardTopChrome()
        .task(id: model.scan?.scanImport.id) { await model.poll(admin: admin) }
        .sensoryFeedback(.error, trigger: model.error) { _, new in new != nil }
    }

    private var startCard: some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            Text("Paste the brand's own shop address. Yard reads its name, logo, photos and products, and you check them before anything is created.")
                .font(.yardCallout)
                .foregroundStyle(Color.yard.ink2)
                .fixedSize(horizontal: false, vertical: true)
            AdminField("https://brand.com", text: $url, icon: "link")
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Toggle(isOn: $consent) {
                Text("The brand agreed to us building their Yard store from their website.")
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink)
            }
            .tint(Color.yard.acid)
            .onChange(of: consent) { _, _ in Haptics.selection() }
            YardButton("Scan website", systemImage: "sparkle.magnifyingglass", isLoading: model.starting) {
                Task { @MainActor in await model.start(url: url, admin: admin) }
            }
            .disabled(!consent || url.trimmingCharacters(in: .whitespaces).isEmpty)
        }
        .padding(Spacing.l)
        .yardCard()
    }

    @ViewBuilder
    private func progress(_ scan: AdminWebsiteScan) -> some View {
        let p = scan.scanImport.progress
        HStack(spacing: Spacing.m) {
            if scan.isScanning {
                ProgressView().tint(Color.yard.ink)
            } else {
                Image(systemName: scan.scanImport.status == "failed" ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                    .foregroundStyle(scan.scanImport.status == "failed" ? Color.yard.danger : Color.yard.success)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(scan.isScanning ? "Scanning the website…" : (scan.scanImport.status == "failed" ? "The scan stopped" : "Scan finished"))
                    .font(.yardBodyEmphasis)
                    .foregroundStyle(Color.yard.ink)
                Text(scan.scanImport.error ?? p?.note ?? "\(p?.productsFound ?? model.products.count) products found · \(p?.pagesFetched ?? 0) pages read")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                    .contentTransition(.numericText())
            }
            Spacer(minLength: 0)
        }
        .padding(Spacing.l)
        .yardCard()
    }

    @ViewBuilder
    private func review(_ scan: AdminWebsiteScan) -> some View {
        if let duplicates = scan.duplicates, !duplicates.isEmpty {
            VStack(alignment: .leading, spacing: Spacing.s) {
                Label("This may already be on Yard", systemImage: "exclamationmark.triangle.fill")
                    .font(.yardHeadline)
                    .foregroundStyle(Color.yard.danger)
                ForEach(duplicates) { d in
                    Text("\(d.name) · @\(d.handle)\(d.claimed ? " · claimed" : (d.founding ? " · founding" : ""))")
                        .font(.yardCallout)
                        .foregroundStyle(Color.yard.ink)
                }
            }
            .padding(Spacing.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .yardCard()
        }
        if let why = scan.suggestion?.why, !why.isEmpty {
            Text(why.joined(separator: " · "))
                .font(.yardCaption)
                .foregroundStyle(Color.yard.ink3)
                .padding(.horizontal, Spacing.xs)
        }
        StudioGroup("Brand") {
            AdminBrandForm(draft: $model.draft, categories: (scan.scanImport.categories ?? []).map { AdminCategory(slug: $0.slug, name: $0.name) })
                .padding(Spacing.m)
        }
        if !model.images.isEmpty {
            imagePicker("Logo", selection: $model.logoUrl)
            imagePicker("Banner", selection: $model.bannerUrl)
        }
        productsGroup
        StudioGroup("When the owner claims") {
            toggleRow("Go live when they claim", isOn: $model.goLiveOnClaim)
            Divider().overlay(Color.yard.line).padding(.leading, Spacing.m)
            toggleRow("Watch the website for new products", isOn: $model.watch)
            Divider().overlay(Color.yard.line).padding(.leading, Spacing.m)
            toggleRow("Founding badge", isOn: $model.foundingBadge)
        }
        YardButton("Create brand", systemImage: "storefront.fill", isLoading: model.creating) {
            Haptics.impact(.medium)
            Task { @MainActor in
                if let brand = await model.create(admin: admin) {
                    Haptics.success()
                    toast.show("\(brand.name) created", style: .success)
                    admin.bumpData()
                    if !admin.path.isEmpty { admin.path.removeLast() }
                    admin.push(.claim(brandId: brand.id))
                } else {
                    Haptics.error()
                }
            }
        }
    }

    private func imagePicker(_ title: String, selection: Binding<String?>) -> some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            Text(title)
                .font(.yardHeadline)
                .foregroundStyle(Color.yard.ink)
                .padding(.horizontal, Spacing.xs)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: Spacing.s) {
                    Button {
                        Haptics.selection()
                        selection.wrappedValue = nil
                    } label: {
                        Text("None")
                            .font(.yardCaptionEmphasis)
                            .foregroundStyle(Color.yard.ink2)
                            .frame(width: 72, height: 72)
                            .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: Radius.small, style: .continuous).strokeBorder(selection.wrappedValue == nil ? Color.yard.studio : Color.clear, lineWidth: 2))
                    }
                    .buttonStyle(.plain)
                    ForEach(model.images.prefix(24), id: \.self) { src in
                        Button {
                            Haptics.selection()
                            selection.wrappedValue = src
                        } label: {
                            RemoteImage(url: URL(string: src) ?? Config.url(for: src), contentMode: .fill, maxPixelSize: 240)
                                .frame(width: 72, height: 72)
                                .clipShape(RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                                .overlay(RoundedRectangle(cornerRadius: Radius.small, style: .continuous).strokeBorder(selection.wrappedValue == src ? Color.yard.studio : Color.clear, lineWidth: 2))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text("\(title) option"))
                        .accessibilityAddTraits(selection.wrappedValue == src ? .isSelected : [])
                    }
                }
            }
            .scrollClipDisabled()
        }
    }

    private var productsGroup: some View {
        let currency = model.draft.currency
        return StudioGroup("Products · \(model.ticked.count) of \(model.products.count)") {
            if model.products.isEmpty {
                Text("No products found. You can add them in Studio later.")
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink2)
                    .padding(Spacing.m)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                ForEach(model.products.prefix(200)) { p in
                    let blocker = AdminImportPick.blocker(p, brandCurrency: currency)
                    Button {
                        guard blocker == nil else { return }
                        Haptics.selection()
                        if model.ticked.contains(p.key) { model.ticked.remove(p.key) } else { model.ticked.insert(p.key) }
                    } label: {
                        HStack(spacing: Spacing.m) {
                            RemoteImage(url: p.images?.first.flatMap { URL(string: $0) }, contentMode: .fill, maxPixelSize: 150)
                                .frame(width: 44, height: 44)
                                .background(Color.yard.surface2)
                                .clipShape(RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                            VStack(alignment: .leading, spacing: 2) {
                                Text(p.title)
                                    .font(.yardCallout.weight(.semibold))
                                    .foregroundStyle(Color.yard.ink)
                                    .lineLimit(2)
                                Text(blocker ?? p.duplicate?.reason ?? (p.priceMinor.map { Formatters.price(minor: $0, currency: currency) } ?? ""))
                                    .font(.yardCaption)
                                    .foregroundStyle(blocker != nil || p.duplicate != nil ? Color.yard.danger : Color.yard.ink2)
                                    .lineLimit(1)
                            }
                            Spacer(minLength: 0)
                            Image(systemName: model.ticked.contains(p.key) ? "checkmark.circle.fill" : "circle")
                                .font(.system(size: 20))
                                .foregroundStyle(model.ticked.contains(p.key) ? Color.yard.studio : Color.yard.ink3)
                        }
                        .padding(.horizontal, Spacing.m)
                        .padding(.vertical, Spacing.s)
                        .contentShape(Rectangle())
                        .opacity(blocker == nil ? 1 : 0.55)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(model.ticked.contains(p.key) ? .isSelected : [])
                }
            }
        }
    }

    private func toggleRow(_ title: String, isOn: Binding<Bool>) -> some View {
        Toggle(isOn: isOn) {
            Text(title).font(.yardBody).foregroundStyle(Color.yard.ink)
        }
        .tint(Color.yard.acid)
        .padding(.horizontal, Spacing.m)
        .frame(minHeight: 52)
        .onChange(of: isOn.wrappedValue) { _, _ in Haptics.selection() }
    }
}

// MARK: - By hand

@Observable
@MainActor
final class AdminManualOnboardModel {
    var draft = AdminBrandDraft()
    private(set) var categories: [AdminCategory] = []
    var logo: UIImage?
    var banner: UIImage?
    private(set) var saving = false
    var error: String?
    private let createKey = AdminKey.make()
    private var created: AdminFoundingBrand?

    func loadCategories() async {
        guard categories.isEmpty else { return }
        let list = (try? await StudioAPI.categories()) ?? []
        categories = list.map { AdminCategory(slug: $0.slug, name: $0.name) }
    }

    /// Creates the brand (once; a retry reuses the key), then uploads the logo and banner and sets them.
    func create(admin: AdminStore) async -> AdminFoundingBrand? {
        if let problem = draft.problem {
            error = problem
            return nil
        }
        saving = true
        error = nil
        defer { saving = false }
        do {
            let brand: AdminFoundingBrand
            if let created {
                brand = created
            } else {
                let body = draft.body(key: createKey)
                brand = try await admin.call { try await AdminAPI.createFounding(body) }
                created = brand
            }
            var patch = AdminFoundingPatchBody()
            if let logo, let jpeg = AdminImageJPEG.square(logo) {
                patch.logoMediaId = try await admin.call { try await AdminAPI.uploadBrandImage(brandId: brand.id, jpeg: jpeg) }
            }
            if let banner, let jpeg = AdminImageJPEG.wide(banner) {
                patch.bannerMediaId = try await admin.call { try await AdminAPI.uploadBrandImage(brandId: brand.id, jpeg: jpeg) }
            }
            if patch.logoMediaId != nil || patch.bannerMediaId != nil {
                let body = patch
                try await admin.call { try await AdminAPI.updateFounding(brand.id, body) }
            }
            return brand
        } catch {
            self.error = created == nil ? APIError.message(for: error) : "\(created?.name ?? "The brand") was created, but its photos didn't upload: \(APIError.message(for: error)) Try again."
            return nil
        }
    }
}

/// JPEGs for the founding brand's logo (square) and banner (wide, up to 2000 px).
enum AdminImageJPEG {
    static func square(_ image: UIImage) -> Data? {
        guard case .success(let upright) = ProfilePhotoPrep.image(from: image) else { return nil }
        return ProfilePhotoCrop.renderJPEG(upright, frame: 300, zoom: 1, offset: .zero)
    }

    static func wide(_ image: UIImage, maxSide: CGFloat = 2000) -> Data? {
        let size = image.size
        guard size.width >= 1, size.height >= 1 else { return nil }
        let scale = min(1, maxSide / max(size.width, size.height))
        let target = CGSize(width: (size.width * scale).rounded(), height: (size.height * scale).rounded())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let rendered = UIGraphicsImageRenderer(size: target, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: target))
        }
        return rendered.jpegData(compressionQuality: 0.85)
    }
}

/// Onboard › By hand: the brand card, logo and banner from the camera roll, create.
@MainActor
struct AdminManualOnboardView: View {
    @Environment(AdminStore.self) private var admin
    @Environment(ToastCenter.self) private var toast

    @State private var model = AdminManualOnboardModel()
    @State private var logoItem: PhotosPickerItem?
    @State private var bannerItem: PhotosPickerItem?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.l) {
                StudioGroup("Brand") {
                    AdminBrandForm(draft: $model.draft, categories: model.categories)
                        .padding(Spacing.m)
                }
                StudioGroup("Photos") {
                    HStack(spacing: Spacing.m) {
                        PhotosPicker(selection: $logoItem, matching: .images) {
                            photoTile("Logo", image: model.logo, width: 96)
                        }
                        PhotosPicker(selection: $bannerItem, matching: .images) {
                            photoTile("Banner", image: model.banner, width: nil)
                        }
                    }
                    .padding(Spacing.m)
                }
                if let error = model.error {
                    AdminErrorLine(message: error)
                }
                YardButton("Create brand", systemImage: "storefront.fill", isLoading: model.saving) {
                    Haptics.impact(.medium)
                    Task { @MainActor in
                        if let brand = await model.create(admin: admin) {
                            Haptics.success()
                            toast.show("\(brand.name) created", style: .success)
                            admin.bumpData()
                            if !admin.path.isEmpty { admin.path.removeLast() }
                            admin.push(.claim(brandId: brand.id))
                        } else {
                            Haptics.error()
                        }
                    }
                }
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.vertical, Spacing.l)
        }
        .scrollDismissesKeyboard(.interactively)
        .yardScreenBackground()
        .navigationTitle("By hand")
        .navigationBarTitleDisplayMode(.inline)
        .yardTopChrome()
        .task { await model.loadCategories() }
        .onChange(of: logoItem) { _, item in
            Task { @MainActor in
                if let item, let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data) {
                    model.logo = image
                    Haptics.selection()
                }
            }
        }
        .onChange(of: bannerItem) { _, item in
            Task { @MainActor in
                if let item, let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data) {
                    model.banner = image
                    Haptics.selection()
                }
            }
        }
    }

    private func photoTile(_ title: String, image: UIImage?, width: CGFloat?) -> some View {
        ZStack {
            RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
                .fill(Color.yard.surface2)
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
                    .clipShape(RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
            } else {
                VStack(spacing: Spacing.xs) {
                    Image(systemName: "photo.badge.plus")
                        .font(.system(size: 20, weight: .medium))
                    Text(title)
                        .font(.yardCaptionEmphasis)
                }
                .foregroundStyle(Color.yard.ink2)
            }
        }
        .frame(width: width, height: 96)
        .frame(maxWidth: width == nil ? .infinity : nil)
        .clipped()
        .contentShape(Rectangle())
        .accessibilityLabel(Text(image == nil ? "Add \(title.lowercased())" : "Change \(title.lowercased())"))
    }
}
