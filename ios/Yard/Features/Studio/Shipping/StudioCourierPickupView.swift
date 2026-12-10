import SwiftUI

/// Studio › Me › Shipping › Courier pickup (website `courier-pickup.tsx`): where the courier
/// collects, and the parcel used to price products without a weight. GET/PUT
/// /api/studio/shipping/courier. Members without shipping.manage read it only.
@MainActor
struct StudioCourierPickupView: View {
    @Environment(StudioStore.self) private var studio

    @State private var data: StudioCourierSettings?
    @State private var loadError: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.l) {
                if let data {
                    StudioCourierPickupForm(data: data, canManage: canManage) { saved in
                        self.data = saved
                        studio.setCourier(saved)
                    }
                    // A save answers new saved values: the fields start again from them.
                    .id(data.settings?.updatedAt ?? "none")
                } else if let loadError {
                    EmptyState.error(message: loadError) { await load() }
                        .padding(.top, Spacing.xl)
                } else {
                    StudioRowsSkeleton(count: 4)
                }
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.vertical, Spacing.l)
        }
        .scrollDismissesKeyboard(.interactively)
        .yardScreenBackground()
        .navigationTitle("Courier pickup")
        .navigationBarTitleDisplayMode(.inline)
        .yardTopChrome()
        .task(id: studio.activeBrandId) {
            if data == nil { data = studio.activeCourier }
            await load()
        }
    }

    /// Unknown permissions (session not open yet) read as allowed; the server refuses with 403.
    private var canManage: Bool { studio.can(StudioPermissionShipping.manage) }

    private func load() async {
        do {
            let next = try await studio.call { try await StudioAPI.courierSettings() }
            data = next
            loadError = nil
            studio.setCourier(next)
        } catch {
            if (error as? APIError)?.isCancelled != true, data == nil {
                loadError = APIError.message(for: error)
            }
        }
    }
}

/// The form itself: the draft, "Use my current location", the checks and the save.
@MainActor
struct StudioCourierPickupForm: View {
    let data: StudioCourierSettings
    let canManage: Bool
    var onSaved: (StudioCourierSettings) -> Void

    @Environment(StudioStore.self) private var studio
    @Environment(ToastCenter.self) private var toast

    @State private var draft: StudioCourierDraft
    @State private var errors: [String: String] = [:]
    @State private var otherErrors: [String] = []
    @State private var saving = false

    init(data: StudioCourierSettings, canManage: Bool, onSaved: @escaping (StudioCourierSettings) -> Void) {
        self.data = data
        self.canManage = canManage
        self.onSaved = onSaved
        _draft = State(initialValue: StudioCourierDraft.from(data))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.l) {
            header
            if !canManage {
                note("Your role can't change shipping settings. You can read the pickup address.", systemImage: "lock")
            }
            if !otherErrors.isEmpty {
                VStack(alignment: .leading, spacing: Spacing.xs) {
                    ForEach(otherErrors, id: \.self) { message in
                        Label(message, systemImage: "exclamationmark.circle")
                            .font(.yardCaption)
                            .foregroundStyle(Color.yard.danger)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            contactFields
            addressFields
            parcelFields
            if canManage {
                YardButton(data.available ? "Save and verify pickup address" : "Save pickup address", systemImage: "checkmark", style: .primary, isLoading: saving) {
                    Task { @MainActor in await save() }
                }
                .disabled(saving)
            }
        }
    }

    // MARK: Header and status

    private var header: some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            HStack(alignment: .top, spacing: Spacing.m) {
                Image(systemName: "truck.box")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(data.available ? Color.yard.violet : Color.yard.ink3)
                    .frame(width: 40, height: 40)
                    .background(Color.yard.surface2, in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: Spacing.xs) {
                    Text(data.provider.map { "Courier pickup with \($0.label)" } ?? "Courier pickup")
                        .font(.yardHeadline)
                        .foregroundStyle(Color.yard.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    statusTag
                }
                Spacer(minLength: 0)
            }
            Text(intro)
                .font(.yardCaption)
                .foregroundStyle(Color.yard.ink2)
                .fixedSize(horizontal: false, vertical: true)
            if data.provider?.sandbox == true {
                note("Test mode: bookings go to the courier service's sandbox. No courier collects and nothing is charged.", systemImage: "testtube.2")
            }
            if let notice = data.notice, !notice.isEmpty {
                note(notice, systemImage: "exclamationmark.triangle")
            }
            if let point = data.settings?.cityPoint {
                note("Your deliveries start from Yard's \(point.city) pickup point (\(point.address)) for now: riders collect there. Tap \"Use my current location\" at your shop and save, so riders collect from you.", systemImage: "exclamationmark.circle")
            } else if let blocker = data.blocker, !blocker.isEmpty, data.available {
                note(blocker, systemImage: "exclamationmark.circle")
            } else if let s = data.settings, s.verified, let formatted = s.formattedAddress, !formatted.isEmpty {
                HStack(alignment: .firstTextBaseline, spacing: Spacing.xs) {
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundStyle(Color.yard.violet)
                    Text("Couriers collect from \(formatted).")
                        .foregroundStyle(Color.yard.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .font(.yardCaption)
                .accessibilityElement(children: .combine)
            }
        }
        .padding(Spacing.l)
        .yardCard()
    }

    private var intro: String {
        if data.available {
            return "Shoppers paying in \(data.currency) see live courier prices at checkout. You book the pickup from the order; Yard pays the courier, and the shipping the shopper paid never counts toward your earnings."
        }
        return "No courier service is connected on Yard yet. Save your pickup address now and it's checked when one is."
    }

    @ViewBuilder
    private var statusTag: some View {
        switch StudioCourierRules.status(data) {
        case .cityPoint(let city): Tag("Yard's \(city) point", style: .violet)
        case .verified: Tag("Verified", style: .success)
        case .unverified: Tag("Not verified", style: .acid)
        case .notSet: Tag("Not set", style: .neutral)
        }
    }

    private func note(_ text: String, systemImage: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Spacing.s) {
            Image(systemName: systemImage)
                .foregroundStyle(Color.yard.ink2)
            Text(text)
                .foregroundStyle(Color.yard.ink2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.yardCaption)
        .padding(Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    // MARK: Fields

    private var contactFields: some View {
        section("Contact") {
            CheckoutTextField(label: "Contact name", text: text(\.contactName), error: errors["contactName"], hint: StudioCourierRules.nameHint, optional: true, contentType: .name, capitalization: .words)
            CheckoutTextField(label: "Phone", text: text(\.phone), error: errors["phone"], hint: "The courier calls this number on pickup day.", contentType: .telephoneNumber, keyboard: .phonePad, capitalization: .never)
            CheckoutTextField(label: "Email", text: text(\.email), error: errors["email"], hint: StudioCourierRules.emailHint, optional: true, contentType: .emailAddress, keyboard: .emailAddress, capitalization: .never)
        }
    }

    private var addressFields: some View {
        section("Pickup address") {
            CheckoutFixedField(label: "Country", value: StudioCourierRules.countryName(draft.country), hint: errors["country"] ?? "Couriers collect in \(data.originCountries.map { StudioCourierRules.countryName($0) }.joined(separator: ", ")).")
            if canManage {
                UseMyLocationButton(actor: "brand", isEnabled: !saving) { fix in
                    let result = StudioCourierRules.fill(fix, into: draft)
                    draft = result.draft
                    return result.result
                }
            }
            CheckoutTextField(label: "Street address", text: text(\.address), error: errors["address"], hint: "Street, number and area, as a courier would find it. Shoppers never see it.", contentType: .fullStreetAddress, capitalization: .words)
            CheckoutTextField(label: "City", text: text(\.city), error: errors["city"], contentType: .addressCity, capitalization: .words)
            CheckoutTextField(label: "State", text: text(\.state), error: errors["state"], optional: true, contentType: .addressState, capitalization: .words)
            if draft.lat != nil && draft.lng != nil {
                Label("Your location goes with this address, so the courier finds it exactly.", systemImage: "location.fill")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var parcelFields: some View {
        section("Default parcel") {
            CheckoutTextField(label: "Weight per piece (kg)", text: number(\.weight, decimal: true, limit: 6), error: errors["parcelWeightGrams"], hint: "Packed, for products without their own weight.", keyboard: .decimalPad, capitalization: .never)
            VStack(alignment: .leading, spacing: Spacing.xs) {
                CheckoutFieldLabel(label: "Box size (cm)", optional: false)
                HStack(spacing: Spacing.s) {
                    dimension("Length in cm", \.length)
                    Text("×").foregroundStyle(Color.yard.ink3).accessibilityHidden(true)
                    dimension("Width in cm", \.width)
                    Text("×").foregroundStyle(Color.yard.ink3).accessibilityHidden(true)
                    dimension("Height in cm", \.height)
                }
                CheckoutFieldMessage(error: errors["dims"], hint: "Length × width × height of your usual box.")
            }
        }
    }

    private func dimension(_ label: String, _ key: WritableKeyPath<StudioCourierDraft, String>) -> some View {
        TextField("", text: number(key, decimal: false, limit: 3))
            .font(.yardBody.monospacedDigit())
            .foregroundStyle(Color.yard.ink)
            .keyboardType(.numberPad)
            .multilineTextAlignment(.center)
            .padding(.horizontal, Spacing.s)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
                    .strokeBorder(errors["dims"] == nil ? Color.clear : Color.yard.danger, lineWidth: 1)
            )
            .disabled(!canManage)
            .accessibilityLabel(Text(label))
    }

    private func section<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            Text(title)
                .font(.yardHeadline)
                .foregroundStyle(Color.yard.ink)
                .accessibilityAddTraits(.isHeader)
            content()
                .disabled(!canManage)
        }
    }

    /// A text field binding that drops the location once the address no longer matches it.
    private func text(_ key: WritableKeyPath<StudioCourierDraft, String>) -> Binding<String> {
        Binding(
            get: { draft[keyPath: key] },
            set: { value in
                var next = draft
                next[keyPath: key] = value
                draft = next.keepingCoords()
            }
        )
    }

    /// Digits only (and one decimal mark for the weight), at most `limit` characters.
    private func number(_ key: WritableKeyPath<StudioCourierDraft, String>, decimal: Bool, limit: Int) -> Binding<String> {
        Binding(
            get: { draft[keyPath: key] },
            set: { value in
                let kept = value.filter { ($0.isASCII && $0.isNumber) || (decimal && ($0 == "." || $0 == ",")) }
                draft[keyPath: key] = String(kept.prefix(limit))
            }
        )
    }

    // MARK: Save

    private func save() async {
        guard canManage, !saving else { return }
        let built = StudioCourierRules.body(draft)
        errors = built.errors
        otherErrors = []
        guard let body = built.body else {
            Haptics.error()
            toast.show(built.errors.count == 1 ? "One field needs attention." : "\(built.errors.count) fields need attention.", style: .error)
            return
        }
        saving = true
        defer { saving = false }
        do {
            let saved = try await studio.call { try await StudioAPI.saveCourierSettings(body) }
            if let notice = saved.notice, !notice.isEmpty {
                Haptics.warning()
                toast.show("Pickup address saved, not verified yet", style: .info)
            } else {
                Haptics.success()
                let label = saved.provider?.label ?? "the courier service"
                toast.show(saved.settings?.verified == true ? "Pickup address verified with \(label)" : "Pickup address saved", style: .success)
            }
            onSaved(saved)
        } catch {
            guard (error as? APIError)?.isCancelled != true else { return }
            let mapped = StudioCourierRules.fieldErrors((error as? APIError)?.fields ?? [:])
            if !mapped.fields.isEmpty || !mapped.other.isEmpty {
                errors = mapped.fields
                otherErrors = mapped.other
            }
            Haptics.error()
            toast.show(APIError.message(for: error), style: .error)
        }
    }
}

private func courierPreviewData(saved: Bool) -> StudioCourierSettings {
    StudioCourierSettings(
        available: true,
        provider: StudioCourierSettings.Provider(id: "shipbubble", label: "Shipbubble", sandbox: true),
        currency: "NGN",
        originCountries: ["NG"],
        settings: saved ? StudioCourierSettings.Saved(contactName: "Ada Okafor", phone: "0803 123 4567", email: "", address: "12 Bode Thomas Street, Surulere", city: "Lagos", state: "Lagos", country: "NG", parcelWeightGrams: 500, parcelLengthCm: 30, parcelWidthCm: 25, parcelHeightCm: 10, verified: true, formattedAddress: "12 Bode Thomas St, Surulere, Lagos") : nil,
        blocker: saved ? nil : "Add your pickup address.",
        readiness: saved ? "ready" : "no_pickup"
    )
}

#Preview("Courier pickup — dark") {
    ScrollView {
        StudioCourierPickupForm(data: courierPreviewData(saved: true), canManage: true) { _ in }
            .padding()
    }
    .yardScreenBackground()
    .environment(StudioStore.preview())
    .yardPreviewEnvironment()
    .preferredColorScheme(.dark)
}

#Preview("Courier pickup — light") {
    ScrollView {
        StudioCourierPickupForm(data: courierPreviewData(saved: false), canManage: false) { _ in }
            .padding()
    }
    .yardScreenBackground()
    .environment(StudioStore.preview())
    .yardPreviewEnvironment()
    .preferredColorScheme(.light)
}
