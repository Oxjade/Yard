import SwiftUI

/// Studio › Me › Shipping (website `/studio/shipping`, `shipping-view.tsx`): where parcels leave
/// from, handling time, the zones with their delivery methods and prices, holidays and closures,
/// and the courier pickup. GET/PUT /api/studio/shipping (PUT replaces the whole profile, so the
/// body carries everything received, edited or not: `StudioShippingRules.body`).
///
/// Edited on the phone: origin country and city, free store pickup, handling time, cutoff, ship
/// days, each zone's switch (and a custom zone's name), and Standard/Express per zone (switch,
/// name, days in transit, price, "free over"). Read-only here, kept as they are on save and edited
/// on yardstore.space: a zone's countries, adding or removing zones, extra price tiers, closures.
@MainActor
struct StudioShippingView: View {
    @Environment(StudioStore.self) private var studio

    @State private var data: StudioShippingData?
    @State private var loadError: APIError?
    @State private var webPage: YouWebPage?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.l) {
                Text("How long you take to dispatch, where you ship and what it costs. Product pages, the bag and checkout estimate delivery from these settings.")
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                StudioCourierReadyBanner()
                if let data {
                    StudioShippingEditor(data: data, canManage: canManage, onWeb: openWeb) { saved in
                        self.data = saved
                    }
                    .id("\(studio.activeBrandId ?? "")|\(data.updatedAt)")
                } else if let loadError {
                    if loadError.isNotFound {
                        notSetUp(loadError)
                    } else {
                        EmptyState.error(message: loadError.message) { await load() }
                    }
                    StudioShippingPickupRow(courier: studio.activeCourier)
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
        .navigationTitle("Shipping")
        .navigationBarTitleDisplayMode(.inline)
        .yardTopChrome()
        .refreshable {
            await load()
            await studio.loadCourier(force: true)
        }
        .task(id: studio.activeBrandId) {
            await load()
            await studio.loadCourier()
        }
        .youWebPage($webPage)
    }

    /// Unknown permissions (session not open yet) read as allowed; the server refuses with 403.
    private var canManage: Bool { studio.can(StudioPermissionShipping.manage) }

    private func openWeb() {
        Haptics.selection()
        webPage = YouWebPage(url: Config.webURL("/studio/shipping"))
    }

    /// No profile yet (404): the website shows the server's sentence; set-up starts there.
    private func notSetUp(_ error: APIError) -> some View {
        EmptyState(
            title: "Shipping isn't set up yet",
            message: "\(error.message) Set your dispatch, zones and prices on yardstore.space; they show here once saved.",
            icon: .truck,
            actionTitle: "Set up on yardstore.space",
            action: openWeb
        )
    }

    private func load() async {
        do {
            let next = try await studio.call { try await StudioAPI.shipping() }
            data = next
            loadError = nil
        } catch let error as APIError {
            guard !error.isCancelled else { return }
            if data == nil || error.isNotFound {
                data = nil
                loadError = error
            }
        } catch {
            if data == nil { loadError = APIError(status: 0, code: "unknown", message: APIError.message(for: error)) }
        }
    }
}

// MARK: - Editor

@MainActor
struct StudioShippingEditor: View {
    let data: StudioShippingData
    let canManage: Bool
    var onWeb: () -> Void
    var onSaved: (StudioShippingData) -> Void

    @Environment(StudioStore.self) private var studio
    @Environment(ToastCenter.self) private var toast

    private let initial: StudioShippingForm
    @State private var form: StudioShippingForm
    @State private var submitted = false
    @State private var serverErrors: [String: String] = [:]
    @State private var otherErrors: [String] = []
    @State private var saving = false

    init(data: StudioShippingData, canManage: Bool, onWeb: @escaping () -> Void, onSaved: @escaping (StudioShippingData) -> Void) {
        self.data = data
        self.canManage = canManage
        self.onWeb = onWeb
        self.onSaved = onSaved
        let start = StudioShippingRules.form(from: data)
        self.initial = start
        _form = State(initialValue: start)
    }

    private var dirty: Bool { form != initial }

    private var errors: [String: String] {
        var e = submitted ? StudioShippingRules.validate(form, currency: data.currency) : [:]
        for (k, v) in serverErrors { e[k] = v }
        return e
    }

    var body: some View {
        let errors = self.errors
        VStack(alignment: .leading, spacing: Spacing.l) {
            if !canManage {
                infoNote("Your role can't change shipping settings. You can read these settings.", icon: .lockSimple)
            }
            if submitted && !errors.isEmpty {
                infoNote(errors.count == 1 ? "One field needs attention." : "\(errors.count) fields need attention.", icon: .warningCircleFill, danger: true)
            }
            ForEach(otherErrors, id: \.self) { message in
                infoNote(message, icon: .warningCircleFill, danger: true)
            }
            dispatch(errors)
            handling(errors)
            zones(errors)
            holidays
            providers
            if canManage {
                saveRow
            }
        }
        .disabled(saving)
    }

    // MARK: Dispatch

    private func dispatch(_ errors: [String: String]) -> some View {
        card("Dispatch", detail: "Where your parcels leave from. Shoppers see the city, never your address.") {
            CheckoutMenuField(label: "Ships from", value: StudioCourierRules.countryName(form.originCountry), error: errors["originCountry"]) {
                ForEach(BagMarkets.countries) { c in
                    Button(c.name) { update { $0.originCountry = c.code } }
                }
            }
            .disabled(!canManage)
            CheckoutTextField(label: "City", text: binding(\.originCity), error: errors["originCity"], contentType: .addressCity, capitalization: .words)
                .disabled(!canManage)
            Toggle(isOn: Binding(
                get: { form.localPickup },
                set: { on in
                    update {
                        $0.localPickup = on
                        if on && $0.pickupLocationId == nil { $0.pickupLocationId = data.pickupOptions.first?.id }
                    }
                }
            )) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Free pickup from your store")
                        .font(.yardBody)
                        .foregroundStyle(Color.yard.ink)
                    Text(data.pickupOptions.isEmpty ? "Publish a store or showroom in Locations to offer pickup." : "Offered to shoppers in the same city as the store, free, once the parcel is packed.")
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .tint(Color.yard.acid)
            .disabled(!canManage || data.pickupOptions.isEmpty)
            if form.localPickup {
                let chosen = data.pickupOptions.first { $0.id == form.pickupLocationId }
                CheckoutMenuField(label: "Pickup point", value: chosen.map { "\($0.name), \($0.area)" } ?? "Choose a store or showroom", isPlaceholder: chosen == nil, error: errors["pickupLocationId"], hint: "Only your published, approved stores and showrooms.") {
                    ForEach(data.pickupOptions, id: \.id) { p in
                        Button("\(p.name), \(p.area)") { update { $0.pickupLocationId = p.id } }
                    }
                }
                .disabled(!canManage)
            }
        }
    }

    // MARK: Handling

    private func handling(_ errors: [String: String]) -> some View {
        card("Handling time", detail: "Business days from an order to handing the parcel over. Weekends you don't ship on, public holidays and your closures don't count.") {
            VStack(alignment: .leading, spacing: Spacing.xs) {
                CheckoutFieldLabel(label: "Dispatch within (business days)", optional: false)
                HStack(spacing: Spacing.s) {
                    smallNumber("Fewest business days", binding(\.handlingMin), invalid: errors["handlingMin"] != nil)
                    Text("to").font(.yardCallout).foregroundStyle(Color.yard.ink3)
                    smallNumber("Most business days", binding(\.handlingMax), invalid: errors["handlingMax"] != nil)
                }
                CheckoutFieldMessage(error: errors["handlingMin"] ?? errors["handlingMax"], hint: "Shoppers see \u{201C}Usually dispatches in\u{2026}\u{201D} with these numbers.")
            }
            VStack(alignment: .leading, spacing: Spacing.xs) {
                CheckoutFieldLabel(label: "Order cutoff", optional: false)
                DatePicker("Order cutoff", selection: cutoffBinding, displayedComponents: .hourAndMinute)
                    .labelsHidden()
                    .environment(\.timeZone, StudioShippingTime.utc)
                    .disabled(!canManage)
                CheckoutFieldMessage(error: errors["cutoffLocal"], hint: "Orders after this time (\(timeZoneName) time) count from the next business day.")
            }
            VStack(alignment: .leading, spacing: Spacing.xs) {
                CheckoutFieldLabel(label: "Ships on", optional: false)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: Spacing.xs) { dayChips(0..<7) }
                    VStack(alignment: .leading, spacing: Spacing.xs) {
                        HStack(spacing: Spacing.xs) { dayChips(0..<4) }
                        HStack(spacing: Spacing.xs) { dayChips(4..<7) }
                    }
                }
                CheckoutFieldMessage(error: errors["workdays"], hint: nil)
            }
        }
    }

    private var timeZoneName: String {
        (data.timeZone.split(separator: "/").last.map(String.init) ?? data.timeZone).replacingOccurrences(of: "_", with: " ")
    }

    private func dayChips(_ range: Range<Int>) -> some View {
        ForEach(Array(range), id: \.self) { i in
            let on = form.workdays & (1 << i) != 0
            Chip(StudioShippingRules.days[i], isSelected: on, isEnabled: canManage) {
                Haptics.selection()
                update { $0.workdays ^= (1 << i) }
            }
        }
    }

    private var cutoffBinding: Binding<Date> {
        Binding(
            get: { StudioShippingTime.date(form.cutoffLocal) },
            set: { value in update { $0.cutoffLocal = StudioShippingTime.text(value) } }
        )
    }

    // MARK: Zones

    private func zones(_ errors: [String: String]) -> some View {
        card("Zones & rates", detail: "Prices per order to your brand, in \(data.currency). The first zone that lists a country prices it; International covers every market no other zone does.") {
            if let message = errors["zones"] {
                CheckoutFieldMessage(error: message, hint: nil)
            }
            ForEach(Array(form.zones.indices), id: \.self) { i in
                zoneCard(i, errors)
            }
            webLink("Add or remove zones and change their countries on yardstore.space.")
        }
    }

    private func zoneCard(_ i: Int, _ errors: [String: String]) -> some View {
        let z = form.zones[i]
        return VStack(alignment: .leading, spacing: Spacing.m) {
            Toggle(isOn: Binding(get: { form.zones[i].enabled }, set: { on in update { $0.zones[i].enabled = on } })) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(z.kind == "custom" ? "Custom zone" : z.name)
                        .font(.yardBodyEmphasis)
                        .foregroundStyle(z.enabled ? Color.yard.ink : Color.yard.ink2)
                    Text(StudioShippingRules.countriesLabel(z.countries))
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .tint(Color.yard.acid)
            .disabled(!canManage)
            .accessibilityLabel(Text("Ship to \(z.name)"))
            if z.kind == "custom" {
                CheckoutTextField(label: "Zone name", text: Binding(get: { form.zones[i].name }, set: { v in update { $0.zones[i].name = String(v.prefix(40)) } }), error: errors["zones.\(i).name"], capitalization: .words)
                    .disabled(!canManage)
            } else if let message = errors["zones.\(i).name"] {
                CheckoutFieldMessage(error: message, hint: nil)
            }
            if let message = errors["zones.\(i).methods"] {
                CheckoutFieldMessage(error: message, hint: nil)
            }
            if z.enabled {
                ForEach(Array(z.methods.indices), id: \.self) { k in
                    Divider().overlay(Color.yard.line)
                    methodRows(i, k, errors)
                }
            } else {
                Text("Shoppers here see \u{201C}Doesn't ship to \(z.kind == "international" ? "their country" : StudioShippingRules.countriesLabel(z.countries))\u{201D}.")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(Spacing.m)
        .background(Color.yard.surface2.opacity(z.enabled ? 0.6 : 0.3), in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
    }

    @ViewBuilder
    private func methodRows(_ i: Int, _ k: Int, _ errors: [String: String]) -> some View {
        let m = form.zones[i].methods[k]
        let at = "zones.\(i).methods.\(k)"
        if m.service == "pickup" {
            VStack(alignment: .leading, spacing: 2) {
                Text("Pickup")
                    .font(.yardCallout.weight(.semibold))
                    .foregroundStyle(Color.yard.ink)
                Text(pickupLine)
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } else {
            VStack(alignment: .leading, spacing: Spacing.m) {
                Toggle(isOn: Binding(get: { form.zones[i].methods[k].enabled }, set: { on in update { $0.zones[i].methods[k].enabled = on } })) {
                    Text(StudioShippingRules.serviceName(m.service))
                        .font(.yardCallout.weight(.semibold))
                        .foregroundStyle(Color.yard.ink)
                }
                .tint(Color.yard.acid)
                .disabled(!canManage)
                .accessibilityLabel(Text("Offer \(StudioShippingRules.serviceName(m.service)) to \(form.zones[i].name)"))
                if m.enabled {
                    CheckoutTextField(label: "Name shoppers see", text: methodText(i, k, \.label, limit: 40), error: errors["\(at).label"], capitalization: .words)
                        .disabled(!canManage)
                    VStack(alignment: .leading, spacing: Spacing.xs) {
                        CheckoutFieldLabel(label: "In transit (business days)", optional: false)
                        HStack(spacing: Spacing.s) {
                            smallNumber("Fewest days in transit", methodNumber(i, k, \.transitMin), invalid: errors["\(at).transitMin"] != nil)
                            Text("to").font(.yardCallout).foregroundStyle(Color.yard.ink3)
                            smallNumber("Most days in transit", methodNumber(i, k, \.transitMax), invalid: errors["\(at).transitMax"] != nil)
                        }
                        CheckoutFieldMessage(error: errors["\(at).transitMin"] ?? errors["\(at).transitMax"], hint: nil)
                    }
                    HStack(alignment: .top, spacing: Spacing.s) {
                        CheckoutTextField(label: "Price (\(data.currency))", text: methodText(i, k, \.price, limit: 14), error: errors["\(at).price"], keyboard: .decimalPad, capitalization: .never)
                        if m.service == "standard" {
                            CheckoutTextField(label: "Free over", text: methodText(i, k, \.freeOver, limit: 14), error: errors["\(at).freeOver"], optional: true, keyboard: .decimalPad, capitalization: .never)
                        }
                    }
                    .disabled(!canManage)
                    if m.otherTiers > 0 {
                        Text(m.otherTiers == 1 ? "1 more price tier is kept as it is. Edit tiers on yardstore.space." : "\(m.otherTiers) more price tiers are kept as they are. Edit tiers on yardstore.space.")
                            .font(.yardCaption)
                            .foregroundStyle(Color.yard.ink3)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                } else {
                    Text("Not offered to this zone.")
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink3)
                }
            }
        }
    }

    private var pickupLine: String {
        if form.localPickup, let p = data.pickupOptions.first(where: { $0.id == form.pickupLocationId }) {
            return "Free, from \(p.name), \(p.area), for shoppers in that city."
        }
        return "Off. Turn on \u{201C}Free pickup from your store\u{201D} under Dispatch to offer it."
    }

    // MARK: Holidays and closures (read-only)

    private var holidays: some View {
        card("Holidays & closures", detail: "\(StudioCourierRules.countryName(data.originCountry))'s public holidays don't count as dispatch days. Closures are days your studio is shut.") {
            VStack(alignment: .leading, spacing: Spacing.s) {
                Text("Public holidays")
                    .font(.yardCaptionEmphasis)
                    .foregroundStyle(Color.yard.ink2)
                if data.holidays.isEmpty {
                    Text("No upcoming holidays on Yard's calendar for this country.")
                        .font(.yardCallout)
                        .foregroundStyle(Color.yard.ink2)
                } else {
                    ForEach(Array(data.holidays.prefix(8).enumerated()), id: \.offset) { _, h in
                        HStack(alignment: .firstTextBaseline, spacing: Spacing.m) {
                            Text(StudioShippingTime.day(h.date))
                                .font(.yardCallout.monospacedDigit())
                                .foregroundStyle(Color.yard.ink2)
                                .frame(width: 96, alignment: .leading)
                            Text(h.name)
                                .font(.yardCallout)
                                .foregroundStyle(Color.yard.ink)
                                .fixedSize(horizontal: false, vertical: true)
                            if h.estimated {
                                Tag("estimated", style: .neutral)
                            }
                            Spacer(minLength: 0)
                        }
                    }
                }
                Text("Yard keeps this calendar. Dates marked estimated depend on the moon or an official announcement.")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Divider().overlay(Color.yard.line)
            VStack(alignment: .leading, spacing: Spacing.s) {
                Text("Your closures")
                    .font(.yardCaptionEmphasis)
                    .foregroundStyle(Color.yard.ink2)
                if data.closures.isEmpty {
                    Label { Text("No closures. Every working day counts.") } icon: { YardIconView(.calendarBlank, size: 20, scalesWithText: true) }
                        .font(.yardCallout)
                        .foregroundStyle(Color.yard.ink2)
                } else {
                    ForEach(Array(data.closures.enumerated()), id: \.offset) { _, c in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(c.dateFrom == c.dateTo ? StudioShippingTime.day(c.dateFrom) : "\(StudioShippingTime.day(c.dateFrom)) – \(StudioShippingTime.day(c.dateTo))")
                                .font(.yardCallout.monospacedDigit())
                                .foregroundStyle(Color.yard.ink)
                            if let reason = c.reason, !reason.isEmpty {
                                Text(reason)
                                    .font(.yardCaption)
                                    .foregroundStyle(Color.yard.ink2)
                            }
                        }
                    }
                }
                webLink("Add or change closures on yardstore.space. Saving here keeps them as they are.")
            }
        }
    }

    // MARK: Providers

    private var providers: some View {
        card("Delivery providers", detail: "Where your rates and estimates come from, and where couriers collect.") {
            HStack(alignment: .firstTextBaseline, spacing: Spacing.s) {
                YardIconView(.truck, size: 20, scalesWithText: true)
                    .foregroundStyle(Color.yard.violet)
                Text("Your rates are active. Prices and transit times come from the zones above. Never guaranteed: shoppers always see estimates. When a courier prices an order, checkout offers the courier instead, and falls back to these whenever the courier can't answer.")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            StudioShippingPickupRow(courier: studio.activeCourier)
        }
    }

    // MARK: Save

    private var saveRow: some View {
        VStack(spacing: Spacing.s) {
            YardButton("Save shipping", icon: .checkBold, style: .primary, isLoading: saving) {
                Task { @MainActor in await save() }
            }
            .disabled(!dirty || saving)
            if dirty {
                YardButton("Discard changes", style: .ghost, size: .medium) {
                    Haptics.selection()
                    form = initial
                    submitted = false
                    serverErrors = [:]
                    otherErrors = []
                }
            } else if data.updatedBy != nil, let date = YardDate.parse(data.updatedAt) {
                Text("Saved \(date.formatted(date: .abbreviated, time: .shortened))")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
            }
        }
    }

    private func save() async {
        guard canManage, dirty, !saving else { return }
        submitted = true
        serverErrors = [:]
        otherErrors = []
        let local = StudioShippingRules.validate(form, currency: data.currency)
        guard local.isEmpty else {
            Haptics.error()
            toast.show(local.count == 1 ? "One field needs attention." : "\(local.count) fields need attention.", style: .error)
            return
        }
        saving = true
        defer { saving = false }
        let body = StudioShippingRules.body(form, data: data)
        do {
            let next = try await studio.call { try await StudioAPI.saveShipping(body) }
            Haptics.success()
            toast.show("Saved — product pages and checkout now use these settings.", style: .success)
            onSaved(next)
            await studio.loadCourier(force: true)
        } catch {
            guard (error as? APIError)?.isCancelled != true else { return }
            let mapped = StudioShippingRules.fieldErrors((error as? APIError)?.fields ?? [:])
            serverErrors = mapped.fields
            otherErrors = mapped.other
            Haptics.error()
            toast.show(APIError.message(for: error), style: .error)
        }
    }

    // MARK: Helpers

    private func update(_ change: (inout StudioShippingForm) -> Void) {
        var next = form
        change(&next)
        form = next
        serverErrors = [:]
        otherErrors = []
    }

    private func binding(_ key: WritableKeyPath<StudioShippingForm, String>) -> Binding<String> {
        Binding(get: { form[keyPath: key] }, set: { v in update { $0[keyPath: key] = v } })
    }

    private func methodText(_ i: Int, _ k: Int, _ key: WritableKeyPath<StudioShippingMethodForm, String>, limit: Int) -> Binding<String> {
        Binding(
            get: { form.zones[i].methods[k][keyPath: key] },
            set: { v in update { $0.zones[i].methods[k][keyPath: key] = String(v.prefix(limit)) } }
        )
    }

    private func methodNumber(_ i: Int, _ k: Int, _ key: WritableKeyPath<StudioShippingMethodForm, String>) -> Binding<String> {
        Binding(
            get: { form.zones[i].methods[k][keyPath: key] },
            set: { v in update { $0.zones[i].methods[k][keyPath: key] = String(v.filter { $0.isASCII && $0.isNumber }.prefix(2)) } }
        )
    }

    private func smallNumber(_ label: String, _ text: Binding<String>, invalid: Bool) -> some View {
        TextField("", text: text)
            .font(.yardBody.monospacedDigit())
            .foregroundStyle(Color.yard.ink)
            .keyboardType(.numberPad)
            .multilineTextAlignment(.center)
            .frame(width: 64, height: 48)
            .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
                    .strokeBorder(invalid ? Color.yard.danger : Color.clear, lineWidth: 1)
            )
            .disabled(!canManage)
            .accessibilityLabel(Text(label))
    }

    private func card<Content: View>(_ title: String, detail: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            VStack(alignment: .leading, spacing: Spacing.xs) {
                Text(title)
                    .font(.yardHeadline)
                    .foregroundStyle(Color.yard.ink)
                    .accessibilityAddTraits(.isHeader)
                Text(detail)
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            content()
        }
        .padding(Spacing.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .yardCard()
    }

    private func webLink(_ text: String) -> some View {
        Button(action: onWeb) {
            HStack(alignment: .firstTextBaseline, spacing: Spacing.xs) {
                YardIconView(.arrowSquareOut, size: 16, scalesWithText: true)
                Text(text)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .font(.yardCaption)
            .foregroundStyle(Color.yard.violet)
        }
        .buttonStyle(.plain)
    }

    private func infoNote(_ text: String, icon: YardIcon, danger: Bool = false) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Spacing.s) {
            YardIconView(icon, size: 20, scalesWithText: true)
                .foregroundStyle(danger ? Color.yard.danger : Color.yard.ink2)
            Text(text)
                .foregroundStyle(danger ? Color.yard.ink : Color.yard.ink2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.yardCallout)
        .padding(Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Courier pickup row

/// Shipping › Delivery providers: the courier pickup's state, opening the pickup screen.
@MainActor
struct StudioShippingPickupRow: View {
    let courier: StudioCourierSettings?
    @Environment(StudioStore.self) private var studio

    var body: some View {
        Button {
            Haptics.selection()
            studio.push(.courierPickup)
        } label: {
            SettingsRow("Courier pickup address", icon: .mapPin, value: value)
                .padding(.horizontal, Spacing.m)
                .background(Color.yard.surface2.opacity(0.6), in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private var value: String? {
        guard let courier else { return nil }
        switch StudioCourierRules.status(courier) {
        case .cityPoint(let city): return "Yard's \(city) point"
        case .verified: return "Verified"
        case .unverified: return "Not verified"
        case .notSet: return "Not set"
        }
    }
}

// MARK: - Times and days

/// "14:00" ↔ a Date for the time picker (read and written in UTC, so no zone shifts it), and
/// "2026-12-25" → "Fri 25 Dec".
enum StudioShippingTime {
    static let utc: TimeZone = TimeZone(identifier: "UTC") ?? TimeZone(secondsFromGMT: 0) ?? .current

    private static var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = utc
        return c
    }

    static func date(_ text: String) -> Date {
        let parts = text.split(separator: ":").compactMap { Int($0) }
        let hour = parts.count == 2 ? parts[0] : 14
        let minute = parts.count == 2 ? parts[1] : 0
        return calendar.date(from: DateComponents(year: 2000, month: 1, day: 1, hour: hour, minute: minute)) ?? Date(timeIntervalSince1970: 0)
    }

    static func text(_ date: Date) -> String {
        let c = calendar.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }

    private static let dayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = utc
        f.dateFormat = "EEE d MMM"
        return f
    }()

    private static let isoFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = utc
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    static func day(_ iso: String) -> String {
        guard let d = isoFormatter.date(from: iso) else { return iso }
        return dayFormatter.string(from: d)
    }
}

#Preview("Shipping — dark") {
    NavigationStack {
        StudioShippingView()
    }
    .environment(StudioStore.preview())
    .yardPreviewEnvironment()
    .preferredColorScheme(.dark)
}

#Preview("Shipping — light") {
    NavigationStack {
        StudioShippingView()
    }
    .environment(StudioStore.preview())
    .yardPreviewEnvironment()
    .preferredColorScheme(.light)
}
