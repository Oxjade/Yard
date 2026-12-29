import SwiftUI
import UIKit

/// Checkout (website: /checkout, src/components/market/checkout/checkout-flow.tsx + steps.tsx +
/// order-summary.tsx). One scrolling page: contact, delivery address, shipping per brand (from the
/// server's quote), payment method, order summary, and a bottom "Slide to pay · total" slider
/// (`PayBarState`). Payment happens on the provider's hosted page (Paystack / Bachs) opened
/// in-app; see `CheckoutModel`.
@MainActor
struct CheckoutView: View {
    @Environment(CartStore.self) private var cartStore
    @Environment(SessionStore.self) private var session
    @Environment(Router.self) private var router
    @Environment(ToastCenter.self) private var toast

    @State private var model: CheckoutModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var focused: Field?

    enum Field: Hashable {
        case name, phone, line1, line2, city, region, postcode, promo
    }

    /// Previews and snapshots: the location line in a fixed state.
    private let locateState: LocateState

    init() {
        _model = State(initialValue: CheckoutModel())
        locateState = .idle
    }

    /// Previews only.
    init(previewModel: CheckoutModel, locateState: LocateState = .idle) {
        _model = State(initialValue: previewModel)
        self.locateState = locateState
    }

    var body: some View {
        content
            .yardScreenBackground()
            .navigationTitle("")
            .navigationBarTitleDisplayMode(.inline)
            .yardTopChrome()
            .task {
                model.displayCurrency = cartStore.currency
                if model.name.isEmpty, let shopper = session.shopper { model.name = shopper.name }
                await model.loadOptions()
            }
            .task(id: quoteKey) {
                // Debounce typing in the city field; task(id:) cancels the previous run.
                try? await Task.sleep(nanoseconds: 400_000_000)
                if Task.isCancelled { return }
                await model.loadQuotes()
            }
            .task { await model.checkPromoSupport() }
            // The codes are priced again whenever the pieces they take something off change.
            .task(id: model.promoKey) { await model.recheckPromos() }
            .task(id: model.courierKey ?? "") {
                // Live courier prices once the address is complete (debounced like the city), and
                // again every 20 minutes: the server holds a quote for 30.
                try? await Task.sleep(nanoseconds: 600_000_000)
                while !Task.isCancelled {
                    await model.loadCourierQuotes()
                    try? await Task.sleep(nanoseconds: 20 * 60 * 1_000_000_000)
                }
            }
            .onAppear {
                // Only when the server said nobody is signed in, never after a failed read.
                if session.isConfirmedSignedOut { router.present(.signIn) }
            }
            .onDisappear { model.cancelPolling() }
            .onChange(of: model.completedCheckoutId) { _, id in
                guard let id else { return }
                if let note = model.notice { toast.show(note, style: .info) }
                CheckoutDraft(name: model.name, phone: model.phone, line1: model.line1, line2: model.line2, city: model.city, region: model.region, postcode: model.postcode, country: model.country).save()
                cartStore.reset()
                Task { @MainActor in await cartStore.load() }
                router.pop()
                router.push(.orderConfirmation(checkoutId: id))
            }
            .onChange(of: model.needsSignIn) { _, needs in
                if needs {
                    model.needsSignIn = false
                    router.present(.signIn)
                }
            }
            .onChange(of: cartStore.currency) { _, newValue in
                model.displayCurrency = newValue
            }
            // Coordinates from "Use my current location" go once the street is cleared or the city changes.
            .onChange(of: model.city) { _, _ in model.dropStaleCoords() }
            .onChange(of: model.line1) { _, _ in model.dropStaleCoords() }
            .fullScreenCover(item: $model.paymentPage) { page in
                BagPaymentSafariView(url: page.url) {
                    model.paymentPageClosed()
                }
                .ignoresSafeArea()
            }
            .sensoryFeedback(.success, trigger: model.completedCheckoutId)
    }

    /// Re-quotes when the destination, charge currency or the bag's lines change.
    private var quoteKey: String {
        let lines = (cartStore.cart?.lines ?? []).map { "\($0.variantId):\($0.qty)" }.joined(separator: ",")
        return "\(model.chargeCurrency)|\(model.country)|\(model.quoteCity ?? "")|\(lines)"
    }

    @ViewBuilder
    private var content: some View {
        if !session.isSignedIn {
            if !session.hasLoaded {
                CheckoutSkeleton()
            } else {
                EmptyState.signedOut(
                    title: "Sign in to check out",
                    message: "One account keeps the orders from every brand in this bag, and their tracking, in one place. Your bag stays as it is."
                ) { router.present(.signIn) }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .onAppear {
                    if cartStore.cart?.lines.isEmpty == false { Funnel.shared.checkout(.signIn) }
                }
            }
        } else if let cart = model.cart {
            if cart.lines.isEmpty && model.phase != .done {
                EmptyState(title: "Your bag is empty", message: "Add pieces from any brand and they check out together, one order per brand.", systemImage: "bag", actionTitle: "Back to bag") {
                    router.pop()
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                form(cart)
                    .onChange(of: model.funnelStep, initial: true) { _, step in
                        if let step { Funnel.shared.checkoutReached(step) }
                    }
            }
        } else if let error = model.quotes.error {
            EmptyState.error(error) { await model.loadQuotes() }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            CheckoutSkeleton()
        }
    }

    // MARK: Form

    private func form(_ cart: Cart) -> some View {
        // The pay bar scrolls the page: to the first problem (locked slider) or to Payment ("Change").
        ScrollViewReader { scroll in
            formScroll(cart, scroll: scroll)
        }
    }

    private func formScroll(_ cart: Cart, scroll: ScrollViewProxy) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.xl) {
                VStack(alignment: .leading, spacing: Spacing.m) {
                    Text("Checkout")
                        .yardDisplay(44)
                        .foregroundStyle(Color.yard.ink)
                    CheckoutStages(current: checkoutStage)
                }
                .padding(.top, Spacing.s)

                if model.paymentsClosed {
                    BagNotice(systemImage: "clock", text: BagCheckoutOptions.offMessage, tint: Color.yard.violet)
                } else if model.isStub {
                    BagNotice(systemImage: "info.circle", text: "Payments aren't connected in this environment. Nothing will be charged.", tint: Color.yard.violet)
                }
                if let note = model.currencyNotice {
                    BagNotice(systemImage: "dollarsign.circle", text: note)
                }

                contactSection
                    .id(CheckoutPart.contact)
                addressSection
                    .id(CheckoutPart.address)
                shippingSection(cart)
                    .id(CheckoutPart.shipping)
                paymentSection
                    .id(CheckoutPart.payment)
                summarySection(cart)

                Text("Delivery dates are estimates, not guarantees. They skip weekends and public holidays. Import duties, if any, are collected by the courier on delivery.")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.bottom, Spacing.xl)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            payBar(scroll: scroll)
        }
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") { focused = nil }
                    .font(.yardBodyEmphasis)
            }
        }
    }

    private var contactSection: some View {
        CheckoutSection(title: "Contact", subtitle: session.shopper.map { "Order updates go to \($0.email)." }) {
            CheckoutTextField(label: "Full name", text: $model.name, error: model.error(for: "name"), contentType: .name, capitalization: .words)
                .focused($focused, equals: .name)
                .submitLabel(.next)
                .onSubmit { focused = .phone }
            CheckoutTextField(
                label: "Phone",
                text: $model.phone,
                error: model.error(for: "phone"),
                hint: "\(model.countryInfo.dial) · for example \(model.countryInfo.phoneExample)",
                placeholder: model.countryInfo.phoneExample,
                contentType: .telephoneNumber,
                keyboard: .phonePad
            )
            .focused($focused, equals: .phone)
        }
    }

    private var addressSection: some View {
        let rules = model.countryInfo
        let countryField = model.countryField
        return CheckoutSection(title: "Delivery address", subtitle: nil) {
            if let fixed = countryField.fixed {
                // One country in Yard's delivery area: a fixed value with the note under it, never a one-item menu.
                CheckoutFixedField(label: "Country", value: BagMarkets.country(fixed).name, hint: countryField.note)
            } else {
                CheckoutMenuField(label: "Country", value: rules.name, error: nil, hint: countryField.note) {
                    Picker("Country", selection: Binding(get: { model.country }, set: { model.changeCountry($0) })) {
                        ForEach(countryField.options, id: \.self) { code in
                            Text(BagMarkets.country(code).name).tag(code)
                        }
                    }
                }
            }
            UseMyLocationButton(actor: "shopper", initialState: locateState) { fix in
                model.fillFromLocation(fix)
            }
            CheckoutTextField(label: "Street address", text: $model.line1, error: model.error(for: "line1"), contentType: .streetAddressLine1, capitalization: .words)
                .focused($focused, equals: .line1)
                .submitLabel(.next)
                .onSubmit { focused = .line2 }
            CheckoutTextField(label: "Apartment, suite or floor", text: $model.line2, error: nil, optional: true, contentType: .streetAddressLine2, capitalization: .words)
                .focused($focused, equals: .line2)
                .submitLabel(.next)
                .onSubmit { focused = .city }
            CheckoutTextField(label: "City or town", text: $model.city, error: model.error(for: "city"), contentType: .addressCity, capitalization: .words)
                .focused($focused, equals: .city)
                .submitLabel(.next)
                .onSubmit { focused = rules.regionOptions == nil ? Field.region : Field.postcode }
            if let options = rules.regionOptions {
                CheckoutMenuField(
                    label: rules.regionLabel,
                    value: model.region.isEmpty ? "Choose a \(rules.regionLabel.lowercased())" : model.region,
                    isPlaceholder: model.region.isEmpty,
                    optional: !rules.regionRequired,
                    error: model.error(for: "region")
                ) {
                    Picker(rules.regionLabel, selection: $model.region) {
                        Text("Choose a \(rules.regionLabel.lowercased())").tag("")
                        ForEach(options, id: \.self) { r in
                            Text(r).tag(r)
                        }
                    }
                }
            } else {
                CheckoutTextField(label: rules.regionLabel, text: $model.region, error: model.error(for: "region"), optional: !rules.regionRequired, contentType: .addressState, capitalization: .words)
                    .focused($focused, equals: .region)
                    .submitLabel(.next)
                    .onSubmit { focused = .postcode }
            }
            CheckoutTextField(
                label: rules.postcodeLabel,
                text: $model.postcode,
                error: model.error(for: "postcode"),
                hint: "For example \(rules.postcodeExample)",
                optional: !rules.postcodeRequired,
                contentType: .postalCode,
                capitalization: .characters
            )
            .focused($focused, equals: .postcode)
            .submitLabel(.done)
        }
    }

    private func shippingSection(_ cart: Cart) -> some View {
        CheckoutSection(title: "Shipping", subtitle: cart.groups.count > 1 ? "Your order comes from \(cart.groups.count) brands. Each ships separately from its own studio, so parcels can arrive on different days." : nil) {
            if model.quotes.cart == nil && model.quotes.error != nil {
                HStack {
                    Text("Couldn't calculate shipping.")
                        .font(.yardCallout)
                        .foregroundStyle(Color.yard.ink)
                    Spacer()
                    YardButton("Retry", style: .secondary, size: .small, fullWidth: false) {
                        Task { @MainActor in await model.loadQuotes() }
                    }
                }
            }
            if cart.groups.count > 1 {
                let plan = model.deliveryBrands
                orderDeliveryOptions(plan, currency: cart.currency)
                CheckoutParcelsSummary(rows: DeliveryPlan.parcels(plan))
                perBrandLink(plan)
                ForEach(cart.groups) { group in
                    if model.perBrandOpen || model.deliveryNeedsAttention(group.brandId) {
                        brandShipping(group, in: cart)
                    }
                }
            } else {
                ForEach(cart.groups) { group in
                    brandShipping(group, in: cart)
                }
            }
        }
    }

    private func brandShipping(_ group: CartGroup, in cart: Cart) -> some View {
        CheckoutBrandShipping(
            brandName: model.brandName(for: group),
            brandId: group.brandId,
            lines: cart.lines(in: group),
            quote: model.quote(for: group.brandId),
            selected: model.choiceKey(for: group.brandId),
            isLoading: model.quotes.isLoading,
            countryName: model.countryInfo.name,
            gapMessage: model.brandGapMessage(model.brandName(for: group)),
            courier: model.courierState(for: group.brandId),
            onSelect: { key in
                withAnimation(Motion.snappy) { model.choose(key, for: group.brandId) }
            },
            onRetry: {
                Task { @MainActor in await model.loadCourierQuotes() }
            },
            onRemove: { removeBrand(group, in: cart) }
        )
    }

    /// One delivery choice for the whole order (2+ brands): Standard, Express when it differs, and
    /// "Custom" once the shopper chose per brand.
    @ViewBuilder
    private func orderDeliveryOptions(_ plan: [DeliveryPlan.Brand], currency: String) -> some View {
        let selection = DeliveryPlan.selection(plan)
        let standard = DeliveryPlan.quote(.cheapest, brands: plan)
        VStack(alignment: .leading, spacing: Spacing.s) {
            CheckoutOptionRow(
                title: "Standard",
                detail: standard.arrival ?? "Arrival shown once priced",
                isSelected: selection == .standard,
                trailing: AnyView(orderPrice(standard.totalMinor, currency: currency))
            ) {
                withAnimation(Motion.snappy) { model.chooseOrderDelivery(.cheapest) }
            }
            if DeliveryPlan.offersExpress(plan) {
                let express = DeliveryPlan.quote(.fastest, brands: plan)
                CheckoutOptionRow(
                    title: "Express",
                    detail: DeliveryPlan.expressDetail(plan) ?? express.arrival ?? "Arrival shown once priced",
                    isSelected: selection == .express,
                    trailing: AnyView(orderPrice(express.totalMinor, currency: currency))
                ) {
                    withAnimation(Motion.snappy) { model.chooseOrderDelivery(.fastest) }
                }
                if let note = DeliveryPlan.standardOnlyNote(plan) {
                    Text(note)
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink3)
                        .padding(.leading, Spacing.xs)
                }
            }
            if selection == .custom {
                let custom = DeliveryPlan.current(plan)
                CheckoutOptionRow(
                    title: "Custom",
                    detail: custom.arrival ?? "Chosen per brand",
                    isSelected: true,
                    trailing: AnyView(orderPrice(custom.totalMinor, currency: currency))
                ) {
                    withAnimation(Motion.snappy) { model.perBrandOpen = true }
                }
            }
        }
    }

    @ViewBuilder
    private func orderPrice(_ minor: Int?, currency: String) -> some View {
        if let minor {
            if minor == 0 {
                Text("Free").font(.yardBodyEmphasis).foregroundStyle(Color.yard.success)
            } else {
                PriceText(minor: minor, currency: currency, font: .yardBodyEmphasis)
            }
        } else if model.shippingAfterAddress {
            Text("After your address").font(.yardCallout).foregroundStyle(Color.yard.ink2)
        } else {
            Text("—").font(.yardBodyEmphasis).foregroundStyle(Color.yard.ink3)
        }
    }

    /// "Choose per brand" opens each brand's own options inline (collapsed by default).
    private func perBrandLink(_ plan: [DeliveryPlan.Brand]) -> some View {
        Button {
            withAnimation(Motion.snappy) { model.perBrandOpen.toggle() }
        } label: {
            HStack(spacing: Spacing.xs) {
                Text(DeliveryPlan.offersPickup(plan) ? "Choose per brand (store pickup available)" : "Choose per brand")
                    .font(.yardCallout.weight(.semibold))
                    .foregroundStyle(Color.yard.ink)
                Image(systemName: model.perBrandOpen ? "chevron.up" : "chevron.down")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Color.yard.ink2)
                Spacer(minLength: 0)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(model.perBrandOpen ? .isSelected : [])
    }

    private var paymentSection: some View {
        let methods = model.methods
        let selected = model.effectiveMethod
        return CheckoutSection(title: "Payment", subtitle: model.paymentPageNote) {
            VStack(spacing: Spacing.s) {
                ForEach(methods) { m in
                    CheckoutOptionRow(
                        title: m.title(country: model.country),
                        detail: m.detail(country: model.country),
                        systemImage: m.systemImage,
                        isSelected: m == selected,
                        trailing: nil
                    ) {
                        withAnimation(Motion.snappy) { model.method = m }
                    }
                }
            }
            Text(selected.next(country: model.country, providerName: model.providerName))
                .font(.yardCaption)
                .foregroundStyle(Color.yard.ink2)
        }
    }

    private func summarySection(_ cart: Cart) -> some View {
        CheckoutSection(title: "Order summary", subtitle: nil) {
            VStack(spacing: Spacing.m) {
                ForEach(cart.lines) { line in
                    HStack(spacing: Spacing.m) {
                        RemoteImage(url: line.imageURL, maxPixelSize: 200)
                            .frame(width: 48, height: 60)
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(line.title ?? "A piece from your bag")
                                .font(.yardCallout.weight(.semibold))
                                .foregroundStyle(Color.yard.ink)
                                .lineLimit(1)
                            Text([line.brandName, line.variantLabel].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                                .font(.yardCaption)
                                .foregroundStyle(Color.yard.ink2)
                                .lineLimit(1)
                        }
                        Spacer(minLength: Spacing.s)
                        VStack(alignment: .trailing, spacing: 2) {
                            PriceText(minor: line.lineMinor, currency: cart.currency, font: .yardCallout.weight(.semibold))
                            Text("× \(line.qty)")
                                .font(.yardCaption)
                                .foregroundStyle(Color.yard.ink3)
                                .monospacedDigit()
                        }
                    }
                }
            }
            Divider().overlay(Color.yard.line)
            if model.promoOpen || model.canAddPromo {
                CheckoutPromoLine(
                    isOpen: model.promoOpen,
                    hasCode: !model.promoCodes.isEmpty,
                    text: Binding(get: { model.promoDraft }, set: { model.typePromo($0) }),
                    message: model.promoMessage,
                    isChecking: model.promoChecking,
                    focused: $focused,
                    onOpen: {
                        model.openPromo()
                        // The field is there from the next turn on.
                        Task { @MainActor in focused = .promo }
                    },
                    onApply: { applyPromo() }
                )
                .disabled(model.isBusy)
            } else if let message = model.promoMessage {
                CheckoutFieldMessage(error: nil, hint: message)
            }
            CheckoutSummaryRow(title: "Subtotal") {
                PriceText(minor: cart.subtotalMinor, currency: cart.currency, font: .yardBodyEmphasis)
            }
            ForEach(model.promoRows) { row in
                CheckoutPromoRow(
                    code: row.code,
                    amount: row.discountMinor.map { PromoCodes.amountText($0, currency: cart.currency) },
                    isChecking: model.promoChecking
                ) {
                    model.removePromo(row.code)
                }
                .disabled(model.isBusy)
            }
            if model.promosUnchecked {
                VStack(alignment: .leading, spacing: Spacing.s) {
                    CheckoutFieldMessage(error: PromoCodes.unchecked, hint: nil)
                    YardButton("Retry", style: .secondary, size: .small, fullWidth: false) {
                        Task { @MainActor in await model.recheckPromos() }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .disabled(model.isBusy)
            }
            CheckoutSummaryRow(title: cart.groups.count == 1 ? "Shipping" : "Shipping, \(cart.groups.count) brands") {
                if let s = model.shippingMinor {
                    if s == 0 {
                        Text("Free").font(.yardBodyEmphasis).foregroundStyle(Color.yard.success)
                    } else {
                        PriceText(minor: s, currency: cart.currency, font: .yardBodyEmphasis)
                    }
                } else if model.quotes.isLoading {
                    Skeleton(shape: .capsule).frame(width: 56, height: 14)
                } else if model.shippingAfterAddress {
                    Text("After your address").font(.yardCallout).foregroundStyle(Color.yard.ink2)
                } else {
                    Text("—").font(.yardBodyEmphasis).foregroundStyle(Color.yard.ink3)
                }
            }
            if let charges = model.charges {
                if charges.serviceFeeMinor > 0 {
                    CheckoutSummaryRow(title: "Service fee") {
                        PriceText(minor: charges.serviceFeeMinor, currency: cart.currency, font: .yardBodyEmphasis)
                    }
                }
                if charges.vatRateBps > 0 {
                    CheckoutSummaryRow(title: Charges.vatLabel(charges.vatRateBps)) {
                        PriceText(minor: charges.vatMinor, currency: cart.currency, font: .yardBodyEmphasis)
                    }
                }
                if let note = Charges.vatNote(applies: charges.vatRateBps > 0, configuredBps: model.chargesConfig.vatRateBps) {
                    Text(note)
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Divider().overlay(Color.yard.line)
            CheckoutSummaryRow(title: model.totalMinor == nil ? "Subtotal" : "Total", emphasized: true) {
                // Before delivery is priced: the pieces, after any promo code.
                PriceText(minor: model.totalMinor ?? model.itemsMinor, currency: cart.currency, font: .yardNumber(22))
            }
        }
        // The promo code field and its row come and go.
        .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: model.promoOpen)
        .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: model.promoRows)
        .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: model.promosUnchecked)
    }

    // MARK: Pay bar

    private func payBar(scroll: ScrollViewProxy) -> some View {
        let state = model.payBarState
        let reveal: (() -> Void)? = state.canReveal ? { revealPayProblems(scroll: scroll) } : nil
        return VStack(alignment: .leading, spacing: Spacing.s) {
            if model.phase == .confirming || model.phase == .paying {
                HStack(spacing: Spacing.s) {
                    ProgressView().controlSize(.small).tint(Color.yard.violet)
                    Text(model.phase == .paying ? "Taking you to secure payment…" : "Confirming your payment…")
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink2)
                }
            }
            if let error = model.placeError {
                Text(error)
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.danger)
                    .fixedSize(horizontal: false, vertical: true)
            } else if let note = model.notice, model.phase == .idle {
                Text(note)
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let pending = model.pendingCheckoutId, !model.isBusy {
                YardButton("View order status", style: .secondary, size: .small, fullWidth: false) {
                    cartStore.reset()
                    Task { @MainActor in await cartStore.load() }
                    router.pop()
                    router.push(.orderConfirmation(checkoutId: pending))
                }
            }
            VStack(alignment: .leading, spacing: 0) {
                // Kept (inactive) while the payment runs, so the bar doesn't jump as the slide completes.
                if model.methods.count > 1 && model.phase != .done && !model.paymentsClosed {
                    payingWithRow(scroll: scroll)
                        .disabled(model.isBusy)
                        .opacity(model.isBusy ? 0.5 : 1)
                }
                // The total is in the label; locked, it says what's missing (a tap shows where).
                // No success from the slider itself: the knob waits for the payment's answer, and
                // the success haptic stays on `completedCheckoutId` above.
                SlideToConfirm(
                    state.title,
                    isLoading: state.isWorking,
                    isEnabled: !state.isLocked,
                    celebratesOnComplete: false,
                    idleHint: true,
                    accessibilityTitle: state.accessibilityTitle,
                    locksWhenDisabled: state.isLocked
                ) {
                    focused = nil
                    Task { @MainActor in await model.pay() }
                }
                .onLockedTap(reveal)
            }
        }
        .padding(.horizontal, Spacing.gutter)
        .padding(.vertical, Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .yardGlassBar()
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: model.placeError)
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: model.phase)
    }

    /// "Paying with Card · Change" above the slider when there is a real choice of method: jumps
    /// to the Payment section.
    private func payingWithRow(scroll: ScrollViewProxy) -> some View {
        let method = model.effectiveMethod
        let name = method.title(country: model.country)
        return Button {
            focused = nil
            withAnimation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion)) {
                scroll.scrollTo(CheckoutPart.payment, anchor: .top)
            }
        } label: {
            HStack(spacing: Spacing.xs) {
                Image(systemName: method.systemImage)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Color.yard.ink2)
                Text("Paying with \(name)")
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink2)
                    .lineLimit(1)
                Text("·")
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink3)
                Text("Change")
                    .font(.yardCallout.weight(.semibold))
                    .foregroundStyle(Color.yard.ink)
                Spacer(minLength: 0)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Paying with \(name)"))
        .accessibilityHint(Text("Double-tap to change how you pay."))
        .accessibilityAddTraits(.isButton)
    }

    /// The locked slider was tapped: Pay's checks without paying (field errors and the message
    /// show), a warning, and the first problem scrolled into view.
    private func revealPayProblems(scroll: ScrollViewProxy) {
        focused = nil
        model.revealPayProblems()
        Haptics.warning()
        if let part = model.firstPayProblemPart {
            withAnimation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion)) {
                scroll.scrollTo(part, anchor: .top)
            }
        }
    }

    /// Where this checkout is, from its real state: details until the total is known and the
    /// slider is ready, then pay, then done (the bag step is always behind you here).
    private var checkoutStage: CheckoutStages.Stage {
        switch model.phase {
        case .done: return .done
        case .starting, .paying, .confirming: return .pay
        case .idle: return model.payBarState.isReady ? .pay : .details
        }
    }

    // MARK: Actions

    /// Applies the typed promo code. What happened is felt and read out: what it saves, or why it
    /// doesn't work.
    private func applyPromo() {
        let code = PromoCodes.clean(model.promoDraft)
        Task { @MainActor in
            await model.applyPromo()
            if let minor = model.promoRows.first(where: { $0.code == code })?.discountMinor, !model.promoOpen {
                focused = nil
                Haptics.success()
                let saved = Formatters.price(minor: minor, currency: model.cart?.currency ?? model.chargeCurrency)
                UIAccessibility.post(notification: .announcement, argument: "\(code) saves you \(saved).")
            } else if let message = model.promoMessage {
                Haptics.warning()
                UIAccessibility.post(notification: .announcement, argument: message)
            }
        }
    }

    private func removeBrand(_ group: CartGroup, in cart: Cart) {
        let ids = cart.lines(in: group).map { $0.variantId }
        Task { @MainActor in
            do {
                for id in ids {
                    try await cartStore.remove(variantId: id)
                }
                toast.show("Removed \(model.brandName(for: group))'s pieces", style: .info, systemImage: "trash")
            } catch {
                toast.show(error)
            }
        }
    }
}

// MARK: - Pieces

/// A titled card section.
/// Bag › Details › Pay › Done: a compact stage line under the Checkout title. Done stages get a
/// check, the current one is an acid capsule; changes ease (a fade under Reduce Motion).
struct CheckoutStages: View {
    enum Stage: Int, CaseIterable, Sendable {
        case bag
        case details
        case pay
        case done

        var title: String {
            switch self {
            case .bag: return "Bag"
            case .details: return "Details"
            case .pay: return "Pay"
            case .done: return "Done"
            }
        }
    }

    let current: Stage
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(current: Stage) {
        self.current = current
    }

    var body: some View {
        // The four pills when they fit; at large text on a narrow phone, one line that names
        // the step (never pills cut down to "D…").
        ViewThatFits(in: .horizontal) {
            HStack(spacing: Spacing.xs) {
                ForEach(Stage.allCases, id: \.rawValue) { (stage: Stage) in
                    if stage != .bag {
                        Capsule()
                            .fill(stage.rawValue <= current.rawValue ? Color.yard.ink.opacity(0.5) : Color.yard.line)
                            .frame(width: 14, height: 1.5)
                    }
                    pill(stage)
                }
            }
            compact
        }
        .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: current)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Step \(current.rawValue + 1) of \(Stage.allCases.count): \(current.title)"))
    }

    private var compact: some View {
        Text("Step \(current.rawValue + 1) of \(Stage.allCases.count) · \(current.title)")
            .font(.yardCaptionEmphasis)
            .foregroundStyle(Color.yard.onAcid)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, Spacing.s)
            .padding(.vertical, 4)
            .frame(minHeight: 24)
            .background(Color.yard.acid, in: Capsule())
    }

    private func pill(_ stage: Stage) -> some View {
        let isCurrent = stage == current
        let isDone = stage.rawValue < current.rawValue
        return HStack(spacing: 4) {
            if isDone {
                Image(systemName: "checkmark")
                    .font(.system(size: 9, weight: .bold))
                    .transition(.opacity)
            }
            Text(stage.title)
                .font(.yardCaptionEmphasis)
                .lineLimit(1)
        }
        .foregroundStyle(isCurrent ? Color.yard.onAcid : (isDone ? Color.yard.ink : Color.yard.ink3))
        .padding(.horizontal, Spacing.s)
        .frame(minHeight: 24)
        .background(isCurrent ? Color.yard.acid : Color.yard.surface2, in: Capsule())
    }
}

struct CheckoutSection<Content: View>: View {
    let title: String
    let subtitle: String?
    @ViewBuilder let content: () -> Content

    init(title: String, subtitle: String?, @ViewBuilder content: @escaping () -> Content) {
        self.title = title
        self.subtitle = subtitle
        self.content = content
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            VStack(alignment: .leading, spacing: Spacing.xs) {
                Text(title)
                    .font(.yardTitle)
                    .foregroundStyle(Color.yard.ink)
                if let subtitle {
                    Text(subtitle)
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Card {
                VStack(alignment: .leading, spacing: Spacing.m) {
                    content()
                }
            }
        }
    }
}

/// Label + text field + hint/error, on `surface2`.
struct CheckoutTextField: View {
    let label: String
    @Binding var text: String
    let error: String?
    var hint: String? = nil
    var placeholder: String? = nil
    var optional: Bool = false
    var contentType: UITextContentType? = nil
    var keyboard: UIKeyboardType = .default
    var capitalization: TextInputAutocapitalization = .sentences

    init(label: String, text: Binding<String>, error: String?, hint: String? = nil, placeholder: String? = nil, optional: Bool = false, contentType: UITextContentType? = nil, keyboard: UIKeyboardType = .default, capitalization: TextInputAutocapitalization = .sentences) {
        self.label = label
        self._text = text
        self.error = error
        self.hint = hint
        self.placeholder = placeholder
        self.optional = optional
        self.contentType = contentType
        self.keyboard = keyboard
        self.capitalization = capitalization
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            CheckoutFieldLabel(label: label, optional: optional)
            TextField("", text: $text, prompt: Text(placeholder ?? "").foregroundColor(Color.yard.ink3))
                .font(.yardBody)
                .foregroundStyle(Color.yard.ink)
                .textContentType(contentType)
                .keyboardType(keyboard)
                .textInputAutocapitalization(capitalization)
                .autocorrectionDisabled(true)
                .padding(.horizontal, Spacing.m)
                .frame(minHeight: 48)
                .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
                        .strokeBorder(error == nil ? Color.clear : Color.yard.danger, lineWidth: 1)
                )
                .accessibilityLabel(Text(label))
            CheckoutFieldMessage(error: error, hint: hint)
        }
    }
}

/// Label + a menu picker that looks like a field.
struct CheckoutMenuField<Options: View>: View {
    let label: String
    let value: String
    var isPlaceholder: Bool = false
    var optional: Bool = false
    let error: String?
    var hint: String? = nil
    @ViewBuilder let picker: () -> Options

    init(label: String, value: String, isPlaceholder: Bool = false, optional: Bool = false, error: String?, hint: String? = nil, @ViewBuilder picker: @escaping () -> Options) {
        self.label = label
        self.value = value
        self.isPlaceholder = isPlaceholder
        self.optional = optional
        self.error = error
        self.hint = hint
        self.picker = picker
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            CheckoutFieldLabel(label: label, optional: optional)
            Menu {
                picker()
            } label: {
                HStack {
                    Text(value)
                        .font(.yardBody)
                        .foregroundStyle(isPlaceholder ? Color.yard.ink3 : Color.yard.ink)
                        .lineLimit(1)
                    Spacer()
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.system(size: 12, weight: .semibold))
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
            .accessibilityLabel(Text("\(label), \(value)"))
            CheckoutFieldMessage(error: error, hint: hint)
        }
    }
}

/// Label + a value that can't be changed here (the checkout's only delivery country), with a note.
struct CheckoutFixedField: View {
    let label: String
    let value: String
    let hint: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            CheckoutFieldLabel(label: label, optional: false)
            Text(value)
                .font(.yardBody)
                .foregroundStyle(Color.yard.ink)
                .lineLimit(1)
                .padding(.horizontal, Spacing.m)
                .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text("\(label), \(value)"))
            CheckoutFieldMessage(error: nil, hint: hint)
        }
    }
}

/// The order summary's promo code line: "Add promo code" ("Add another promo code" with one on), or
/// the field with Apply once it is open. What a code saves is `CheckoutPromoRow`, under the subtotal.
struct CheckoutPromoLine: View {
    let isOpen: Bool
    var hasCode: Bool = false
    @Binding var text: String
    /// Why the code doesn't work, or a note about another one while the field is closed.
    let message: String?
    let isChecking: Bool
    var focused: FocusState<CheckoutView.Field?>.Binding
    let onOpen: () -> Void
    let onApply: () -> Void

    var body: some View {
        if isOpen {
            VStack(alignment: .leading, spacing: Spacing.xs) {
                CheckoutFieldLabel(label: "Promo code", optional: false)
                HStack(spacing: Spacing.s) {
                    TextField("", text: $text)
                        .font(.yardBody)
                        .foregroundStyle(Color.yard.ink)
                        .keyboardType(.asciiCapable)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled(true)
                        .submitLabel(.done)
                        .onSubmit(onApply)
                        .focused(focused, equals: .promo)
                        .padding(.horizontal, Spacing.m)
                        .frame(minHeight: 48)
                        .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
                                .strokeBorder(message == nil ? Color.clear : Color.yard.danger, lineWidth: 1)
                        )
                        .accessibilityLabel(Text("Promo code"))
                    YardButton("Apply", style: .secondary, size: .medium, isLoading: isChecking, fullWidth: false, action: onApply)
                        .disabled(PromoCodes.clean(text).isEmpty)
                }
                CheckoutFieldMessage(error: message, hint: nil)
            }
        } else {
            VStack(alignment: .leading, spacing: 0) {
                Button(action: onOpen) {
                    HStack(spacing: Spacing.xs) {
                        Text(hasCode ? "Add another promo code" : "Add promo code")
                            .font(.yardCallout.weight(.semibold))
                            .foregroundStyle(Color.yard.ink)
                        Spacer(minLength: 0)
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                CheckoutFieldMessage(error: nil, hint: message)
            }
        }
    }
}

/// "Promo WELCOME10   −₦2,500" with a button that takes the code off. Without an amount until the
/// server has priced the code for this bag, as the Shipping row until delivery is.
struct CheckoutPromoRow: View {
    let code: String
    let amount: String?
    var isChecking: Bool = false
    let onRemove: () -> Void

    var body: some View {
        HStack(spacing: Spacing.xs) {
            Text(PromoCodes.rowTitle(code))
                .font(.yardCallout)
                .foregroundStyle(Color.yard.ink2)
            Button(action: onRemove) {
                Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Color.yard.ink3)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("Remove promo code \(code)"))
            // The tap area is 44 points; the row stays as tall as its neighbours.
            .padding(.vertical, -12)
            Spacer(minLength: Spacing.s)
            if let amount {
                Text(amount)
                    .font(.yardBodyEmphasis.monospacedDigit())
                    .foregroundStyle(Color.yard.ink)
                    .fixedSize()
            } else if isChecking {
                Skeleton(shape: .capsule).frame(width: 56, height: 14)
            } else {
                Text("—").font(.yardBodyEmphasis).foregroundStyle(Color.yard.ink3)
            }
        }
    }
}

struct CheckoutFieldLabel: View {
    let label: String
    let optional: Bool

    var body: some View {
        HStack(spacing: Spacing.xs) {
            Text(label)
                .font(.yardCaptionEmphasis)
                .foregroundStyle(Color.yard.ink2)
            if optional {
                Text("Optional")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
            }
        }
    }
}

struct CheckoutFieldMessage: View {
    let error: String?
    let hint: String?

    @Environment(\.yardIconSet) private var iconSet

    var body: some View {
        if let error {
            Label {
                Text(error)
            } icon: {
                if iconSet == .yard {
                    YardIconView(.warningCircle, size: 16, scalesWithText: true)
                } else {
                    Image(systemName: "exclamationmark.circle")
                }
            }
                .font(.yardCaption)
                .foregroundStyle(Color.yard.danger)
                .fixedSize(horizontal: false, vertical: true)
        } else if let hint {
            Text(hint)
                .font(.yardCaption)
                .foregroundStyle(Color.yard.ink3)
        }
    }
}

/// A selectable row (shipping option, payment method): radio, title, detail, trailing value.
struct CheckoutOptionRow: View {
    let title: String
    let detail: String?
    var systemImage: String? = nil
    /// A logo before the title.
    var imageURL: URL? = nil
    /// "via GIG Logistics" under the detail (Yard's courier pick), with the courier's small logo.
    var via: String? = nil
    var viaImageURL: URL? = nil
    let isSelected: Bool
    let trailing: AnyView?
    let action: () -> Void

    init(title: String, detail: String?, systemImage: String? = nil, imageURL: URL? = nil, via: String? = nil, viaImageURL: URL? = nil, isSelected: Bool, trailing: AnyView?, action: @escaping () -> Void) {
        self.title = title
        self.detail = detail
        self.systemImage = systemImage
        self.imageURL = imageURL
        self.via = via
        self.viaImageURL = viaImageURL
        self.isSelected = isSelected
        self.trailing = trailing
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: Spacing.m) {
                ZStack {
                    Circle()
                        .strokeBorder(isSelected ? Color.yard.acid : Color.yard.ink3, lineWidth: isSelected ? 0 : 1.5)
                        .background(Circle().fill(isSelected ? Color.yard.acid : Color.clear))
                    if isSelected {
                        Image(systemName: "checkmark")
                            .font(.system(size: 10, weight: .heavy))
                            .foregroundStyle(Color.yard.onAcid)
                    }
                }
                .frame(width: 22, height: 22)
                if let systemImage {
                    Image(systemName: systemImage)
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(Color.yard.ink)
                        .frame(width: 22)
                }
                if let imageURL {
                    RemoteImage(url: imageURL, maxPixelSize: 96)
                        .frame(width: 28, height: 28)
                        .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                        .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.yardBodyEmphasis)
                        .foregroundStyle(Color.yard.ink)
                    if let detail {
                        Text(detail)
                            .font(.yardCaption)
                            .foregroundStyle(Color.yard.ink2)
                            .multilineTextAlignment(.leading)
                    }
                    if let via {
                        CourierVia(text: via, imageURL: viaImageURL)
                            .padding(.top, 2)
                    }
                }
                Spacer(minLength: Spacing.s)
                if let trailing { trailing }
            }
            .padding(Spacing.m)
            .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
                    .strokeBorder(isSelected ? Color.yard.ink : Color.clear, lineWidth: 1)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(PressableButtonStyle())
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

/// "via GIG Logistics" with the courier's small logo (website: delivery-bits.tsx CourierVia). The
/// logo shows only once it has loaded; one that fails is simply left out.
struct CourierVia: View {
    let text: String
    let imageURL: URL?
    @State private var logo: UIImage?

    init(text: String, imageURL: URL?) {
        self.text = text
        self.imageURL = imageURL
        self._logo = State(initialValue: imageURL.flatMap { ImagePipeline.shared.cachedImage(for: $0, maxPixelSize: 48) })
    }

    var body: some View {
        HStack(spacing: 6) {
            if let logo {
                Image(uiImage: logo)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 16, height: 16)
                    .background(Color.white, in: RoundedRectangle(cornerRadius: 3, style: .continuous))
                    .clipShape(RoundedRectangle(cornerRadius: 3, style: .continuous))
                    .accessibilityHidden(true)
            }
            Text(text)
                .font(.yardCaption)
                .foregroundStyle(Color.yard.ink3)
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .task(id: imageURL) {
            guard logo == nil, let imageURL else { return }
            logo = try? await ImagePipeline.shared.image(for: imageURL, maxPixelSize: 48)
        }
    }
}

/// One brand's delivery block in the checkout: its options from the quote (a brand that ships by
/// courier: Yard's Standard / Express picks for the address, plus its store pickup), the "doesn't ship
/// here" block, or the courier's state (waiting for the address, asking, failed with Retry).
struct CheckoutBrandShipping: View {
    let brandName: String
    /// Finds the brand's logo (cart lines carry none).
    var brandId: String? = nil
    let lines: [CartLine]
    let quote: BagGroupQuote?
    /// The chosen option key (nil: the default the quote picks).
    let selected: String?
    let isLoading: Bool
    let countryName: String
    /// "Lagos Uniform doesn't ship to Nigeria. Remove its pieces to continue." (CheckoutModel.brandGapMessage).
    var gapMessage: String? = nil
    var courier: BagCourierState = .notCourier
    let onSelect: (String) -> Void
    var onRetry: () -> Void = {}
    let onRemove: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            HStack(spacing: Spacing.s) {
                BrandLogo(name: brandName, size: 28, brandId: brandId)
                VStack(alignment: .leading, spacing: 0) {
                    Text(brandName)
                        .font(.yardHeadline)
                        .foregroundStyle(Color.yard.ink)
                        .lineLimit(1)
                    let pieces = lines.reduce(0) { $0 + $1.qty }
                    Text(pieces == 1 ? "1 piece" : "\(pieces) pieces")
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink2)
                }
                Spacer(minLength: Spacing.s)
                HStack(spacing: -10) {
                    ForEach(Array(lines.prefix(4))) { line in
                        RemoteImage(url: line.imageURL, maxPixelSize: 120)
                            .frame(width: 34, height: 34)
                            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .strokeBorder(Color.yard.surface, lineWidth: 2)
                            )
                    }
                }
                .accessibilityHidden(true)
            }

            if courier == .waitingForAddress {
                courierNote("\(brandName) ships by courier, priced once your address is in.", retry: false)
            } else if courier == .loading {
                VStack(alignment: .leading, spacing: Spacing.s) {
                    Text("Getting courier prices for your address…")
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink2)
                    Skeleton(cornerRadius: Radius.small).frame(height: 60)
                }
                .accessibilityElement(children: .combine)
            } else if case .failed(let message) = courier {
                courierNote("Couldn't get courier prices for \(brandName). \(message)", retry: true)
            } else if let quote {
                if quote.unavailable || quote.option(for: selected) == nil {
                    VStack(alignment: .leading, spacing: Spacing.s) {
                        if quote.courierAtCheckout {
                            // Ships by courier: never a fixed price in place of the courier's.
                            Text("\(brandName) ships by courier. \(quote.reason ?? "")")
                                .font(.yardCallout)
                                .foregroundStyle(Color.yard.ink)
                                .fixedSize(horizontal: false, vertical: true)
                            YardButton("Retry", style: .secondary, size: .small, fullWidth: false, action: onRetry)
                        } else {
                            Text(gapMessage ?? "\(brandName) doesn't ship to \(countryName). Remove its pieces or change the delivery country.")
                                .font(.yardCallout)
                                .foregroundStyle(Color.yard.ink)
                            if let reason = quote.reason, !reason.isEmpty {
                                Text(reason)
                                    .font(.yardCaption)
                                    .foregroundStyle(Color.yard.ink3)
                            }
                        }
                        YardButton("Remove \(brandName)'s pieces", style: .secondary, size: .small, fullWidth: false, action: onRemove)
                    }
                    .padding(Spacing.m)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                } else {
                    let current = quote.option(for: selected)
                    VStack(spacing: Spacing.s) {
                        ForEach(quote.options.filter { $0.available }) { option in
                            CheckoutOptionRow(
                                title: option.title,
                                detail: detail(option),
                                via: option.viaText,
                                viaImageURL: option.courier?.imageURL,
                                isSelected: option.optionKey == current?.optionKey,
                                trailing: AnyView(price(option))
                            ) {
                                onSelect(option.optionKey)
                            }
                        }
                    }
                    if quote.courierAtCheckout, let reason = quote.reason, !reason.isEmpty {
                        // The courier couldn't price this address: store pickup only.
                        HStack(alignment: .firstTextBaseline, spacing: Spacing.s) {
                            Image(systemName: "truck.box")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(Color.yard.ink2)
                            Text("\(reason) Store pickup is still available.")
                                .font(.yardCaption)
                                .foregroundStyle(Color.yard.ink2)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                            YardButton("Retry", style: .secondary, size: .small, fullWidth: false, action: onRetry)
                        }
                    }
                }
            } else if isLoading {
                VStack(spacing: Spacing.s) {
                    Skeleton(cornerRadius: Radius.small).frame(height: 60)
                    Skeleton(cornerRadius: Radius.small).frame(height: 60)
                }
                .accessibilityLabel(Text("Loading shipping options for \(brandName)"))
            } else {
                Text("Shipping for \(brandName) couldn't be calculated.")
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink2)
            }
        }
    }

    /// Arrival, then the courier's own ETA or "Collect from the brand's store".
    private func detail(_ option: BagQuoteOption) -> String {
        let arrival = option.arrivalText ?? "Estimated arrival unavailable"
        guard let note = option.detailNote else { return arrival }
        return "\(arrival)\n\(note)"
    }

    private func courierNote(_ text: String, retry: Bool) -> some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            HStack(alignment: .top, spacing: Spacing.s) {
                Image(systemName: "truck.box")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Color.yard.ink2)
                Text(text)
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if retry {
                YardButton("Retry", style: .secondary, size: .small, fullWidth: false, action: onRetry)
            }
        }
        .padding(Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
    }

    @ViewBuilder
    private func price(_ option: BagQuoteOption) -> some View {
        if option.free {
            Text("Free")
                .font(.yardBodyEmphasis)
                .foregroundStyle(Color.yard.success)
        } else {
            PriceText(minor: option.priceMinor, currency: option.currency, font: .yardBodyEmphasis)
        }
    }
}

/// "Your parcels" under the order's delivery choice (2+ brands): each brand in arrival order with
/// its chosen option's arrival, price and courier, "arrives first" / "arrives last". Read-only.
struct CheckoutParcelsSummary: View {
    let rows: [DeliveryPlan.Row]

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            Text("Your parcels")
                .font(.yardHeadline)
                .foregroundStyle(Color.yard.ink)
                .padding(.top, Spacing.xs)
            VStack(spacing: Spacing.m) {
                ForEach(rows) { row in
                    HStack(alignment: .top, spacing: Spacing.s) {
                        BrandLogo(name: row.name, size: 28, brandId: row.brandId)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(row.name)
                                .font(.yardCallout.weight(.semibold))
                                .foregroundStyle(Color.yard.ink)
                                .lineLimit(1)
                            if let from = row.from {
                                Text(from)
                                    .font(.yardCaption)
                                    .foregroundStyle(Color.yard.ink3)
                                    .lineLimit(1)
                            }
                            if let via = row.option?.viaText {
                                CourierVia(text: via, imageURL: row.option?.courier?.imageURL)
                            }
                        }
                        Spacer(minLength: Spacing.s)
                        VStack(alignment: .trailing, spacing: 4) {
                            Text(row.words)
                                .font(.yardCallout)
                                .foregroundStyle(row.isPending ? Color.yard.ink3 : Color.yard.ink)
                                .multilineTextAlignment(.trailing)
                            if let option = row.option {
                                if option.free {
                                    Text("Free").font(.yardCaptionEmphasis).foregroundStyle(Color.yard.success)
                                } else {
                                    PriceText(minor: option.priceMinor, currency: option.currency, font: .yardCaption, color: Color.yard.ink2)
                                }
                            }
                            if let mark = row.mark {
                                Text(mark.rawValue)
                                    .font(.yardCaptionEmphasis)
                                    .foregroundStyle(mark == .first ? Color.yard.onAcid : Color.yard.ink2)
                                    .padding(.horizontal, Spacing.s)
                                    .frame(minHeight: 22)
                                    .background(mark == .first ? Color.yard.acid : Color.yard.surface2, in: Capsule())
                            }
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
        .animation(Motion.snappy, value: rows)
    }
}

struct CheckoutSummaryRow<Value: View>: View {
    let title: String
    var emphasized: Bool = false
    @ViewBuilder let value: () -> Value

    init(title: String, emphasized: Bool = false, @ViewBuilder value: @escaping () -> Value) {
        self.title = title
        self.emphasized = emphasized
        self.value = value
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title)
                .font(emphasized ? .yardHeadline : .yardCallout)
                .foregroundStyle(emphasized ? Color.yard.ink : Color.yard.ink2)
            Spacer(minLength: Spacing.s)
            value()
        }
    }
}

/// Loading placeholder shaped like the checkout.
struct CheckoutSkeleton: View {
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.xl) {
                Skeleton(cornerRadius: 8).frame(width: 200, height: 40)
                ForEach(0..<3, id: \.self) { _ in
                    VStack(alignment: .leading, spacing: Spacing.m) {
                        Skeleton(shape: .capsule).frame(width: 140, height: 18)
                        VStack(spacing: Spacing.m) {
                            Skeleton(cornerRadius: Radius.small).frame(height: 48)
                            Skeleton(cornerRadius: Radius.small).frame(height: 48)
                        }
                        .padding(Spacing.l)
                        .yardCard()
                    }
                }
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
        }
        .scrollDisabled(true)
        .accessibilityLabel(Text("Loading checkout"))
    }
}

// MARK: - Previews

@MainActor
private func checkoutPreviewModel() -> CheckoutModel {
    let cart = Cart(
        id: "cart_preview",
        currency: "NGN",
        itemCount: 2,
        subtotalMinor: 6_840_000,
        lines: [
            CartLine(variantId: "v1", productId: "p1", brandId: "b1", title: "Boxy heavyweight tee", variantLabel: "Size M", qty: 1, available: 4, unitMinor: 2_280_000, lineMinor: 2_280_000, brandName: "Acme Studio"),
            CartLine(variantId: "v2", productId: "p2", brandId: "b1", title: "Cargo pant", variantLabel: "Size 32", qty: 1, available: 2, unitMinor: 4_560_000, lineMinor: 4_560_000, brandName: "Acme Studio"),
        ],
        groups: [],
        issues: [],
        removedSample: 0,
        destination: Cart.Destination(country: "NG", city: "Lagos")
    )
    let quotes = BagQuoteLoader.preview(cart: cart, quotes: [
        BagGroupQuote(brandId: "b1", brandName: "Acme Studio", options: [
            BagQuoteOption(service: "standard", label: "Standard", priceMinor: 450_000, currency: "NGN", estimate: BagEstimate(arrivalFrom: "2026-11-18", arrivalTo: "2026-11-20")),
            BagQuoteOption(service: "express", label: "Express", priceMinor: 900_000, currency: "NGN", estimate: BagEstimate(arrivalFrom: "2026-11-16", arrivalTo: "2026-11-17")),
        ]),
    ])
    let model = CheckoutModel(quotes: quotes)
    model.name = "Ada Obi"
    return model
}

#Preview("CheckoutView — dark") {
    NavigationStack { CheckoutView(previewModel: checkoutPreviewModel()) }
        .yardPreviewEnvironment()
        .preferredColorScheme(.dark)
}

#Preview("CheckoutView — light") {
    NavigationStack { CheckoutView(previewModel: checkoutPreviewModel()) }
        .yardPreviewEnvironment()
        .preferredColorScheme(.light)
}

/// The promo code line in each state (previews only).
private struct CheckoutPromoPreview: View {
    @FocusState private var focused: CheckoutView.Field?

    var body: some View {
        CheckoutSection(title: "Order summary", subtitle: nil) {
            line(isOpen: false)
            line(isOpen: true, text: "WELCOME10", isChecking: true)
            line(isOpen: true, text: "SAVE20", message: "This code has ended.")
            line(isOpen: false, hasCode: true)
            CheckoutPromoRow(code: "WELCOME10", amount: PromoCodes.amountText(250_000, currency: "NGN")) {}
            CheckoutPromoRow(code: "SAVE20", amount: nil, isChecking: true) {}
            CheckoutPromoRow(code: "SAVE20", amount: nil) {}
            CheckoutFieldMessage(error: PromoCodes.unchecked, hint: nil)
        }
        .padding(Spacing.gutter)
        .frame(maxHeight: .infinity, alignment: .top)
        .yardScreenBackground()
    }

    private func line(isOpen: Bool, hasCode: Bool = false, text: String = "", message: String? = nil, isChecking: Bool = false) -> some View {
        CheckoutPromoLine(isOpen: isOpen, hasCode: hasCode, text: .constant(text), message: message, isChecking: isChecking, focused: $focused, onOpen: {}, onApply: {})
    }
}

#Preview("Promo code — dark") {
    CheckoutPromoPreview()
        .preferredColorScheme(.dark)
}

#Preview("Promo code — light") {
    CheckoutPromoPreview()
        .preferredColorScheme(.light)
}
