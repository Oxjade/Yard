import Foundation
import Observation

/// Checkout state: the delivery form (with the website's per-country validation), per-brand
/// shipping choices from the server quote, the payment method, and the payment round trip.
///
/// Flow (website: checkout-flow.tsx, lib/stores/orders.ts placeCheckout, confirmation-view.tsx):
///   1. POST /api/checkout with an idempotency key (a retry returns the same checkout).
///   2. The answer carries the provider's hosted page (`payment.authorizationUrl`): open it in-app.
///      With the stub provider there is no page and nothing is charged: go to the confirmation.
///   3. While the page is open, poll GET /api/checkout/{id} (and POST …/verify now and then).
///      When the shopper comes back, verify and poll a little longer.
///   4. Paid → the order confirmation. Failed / expired / left without paying → say so; nothing charged.
@Observable
@MainActor
final class CheckoutModel {
    // MARK: Form

    var name: String = ""
    var phone: String = ""
    var line1: String = ""
    var line2: String = ""
    var city: String = ""
    var region: String = ""
    var postcode: String = ""
    var country: String
    /// The device location, kept with the address when the shopper filled it from there ("Use my
    /// current location") and sent on to the courier (`address.lat/lng`, `shipTo.lat/lng`);
    /// `geoCity` is the city it was filled with, so typing another city (or clearing the street)
    /// drops coordinates that no longer match (website `keepCoordsIfSamePlace`).
    private(set) var lat: Double?
    private(set) var lng: Double?
    private(set) var geoCity: String?
    /// brandId → chosen option key ("standard" / "express" / "pickup", or "c:{courier}:{service}"
    /// for a live courier rate).
    var choices: [String: String] = [:]
    var method: BagPaymentMethod = .card
    /// Set once Pay was tapped: every field's error shows from then on.
    var attempted: Bool = false
    /// The server's field errors from the last attempt (form key → message).
    var serverFieldErrors: [String: String] = [:]

    // MARK: Remote

    let quotes: BagQuoteLoader
    /// Live courier quotes (POST /api/shipping/quote with the address) for the brands that ship by
    /// courier, by brandId. They count only for `courierKey` (the address and bag they answer).
    private(set) var courierQuotes: [String: BagGroupQuote] = [:]
    private(set) var courierLoading: Bool = false
    private(set) var courierError: APIError?
    private(set) var courierLoadedKey: String?
    private(set) var options: BagCheckoutOptions?
    private(set) var optionsFailed: Bool = false
    /// The shopper's display currency (CartStore.currency); the checkout may charge in another.
    var displayCurrency: String = "USD"

    // MARK: Payment state

    enum Phase: Equatable {
        case idle
        /// POST /api/checkout in flight.
        case starting
        /// The provider's page is open.
        case paying
        /// Back from the provider: waiting for its answer.
        case confirming
        /// Paid: the view routes to the confirmation.
        case done
    }

    private(set) var phase: Phase = .idle
    /// Why the last Pay didn't go through (shown above the Pay slider).
    var placeError: String?
    /// A neutral note ("You left the payment page…", "Still waiting for…").
    var notice: String?
    /// The hosted payment page while it is open.
    var paymentPage: BagPaymentPage?
    /// Set when the checkout is paid (or charges nothing): the view routes to OrderConfirmationView.
    private(set) var completedCheckoutId: String?
    /// A checkout still pending after the poll ran out: offer to open its status.
    private(set) var pendingCheckoutId: String?
    /// Set on a 401: the view presents sign-in.
    var needsSignIn: Bool = false

    private var idempotencyKey: String?
    private var keySignature: Data?
    private var keyMethod: BagPaymentMethod?
    private var pollTask: Task<Void, Never>?

    init(quotes: BagQuoteLoader? = nil) {
        self.quotes = quotes ?? BagQuoteLoader()
        self.country = BagMarkets.shipTo
        if let draft = CheckoutDraft.load() {
            name = draft.name
            phone = draft.phone
            line1 = draft.line1
            line2 = draft.line2
            city = draft.city
            region = draft.region
            postcode = draft.postcode
            if BagMarkets.isSupported(draft.country) { country = draft.country }
        }
        // Checkout delivers only inside Yard's delivery area: a shopper browsing as the US starts on Nigeria.
        country = DeliveryArea.checkoutCountry(country, area: deliveryCountries)
    }

    // MARK: Derived

    var countryInfo: BagCountry { BagMarkets.country(country) }
    /// Where Yard delivers (GET /api/checkout/options `deliveryCountries`; Nigeria until it loads).
    var deliveryCountries: [String] { options?.deliveryCountries ?? BagCheckoutOptions.cached?.deliveryCountries ?? DeliveryArea.defaultCountries }
    /// The Country field: a fixed "Nigeria" with its note, or a picker of the area's countries.
    var countryField: (options: [String], fixed: String?, note: String) { DeliveryArea.countryField(deliveryCountries) }
    var provider: String { options?.provider ?? "paystack" }
    var providerName: String { BagMarkets.providerName(provider) }
    /// The Payment section's note: "You pay on Bachs' secure page. …" (Paystack's for Paystack).
    var paymentPageNote: String { "You pay on \(BagMarkets.possessive(providerName)) secure page. Card details are typed there, never in Yard." }
    var optionsReady: Bool { options != nil || optionsFailed }
    var paymentsClosed: Bool { options?.mode == "off" }
    var isStub: Bool { options?.mode == "stub" }
    /// Until the options load (or if they fail) only NGN: the live-safe answer, as on the website.
    var allowedCurrencies: [String] {
        if let list = options?.currencies, !list.isEmpty { return list.map { $0.uppercased() } }
        return ["NGN"]
    }
    var chargeCurrency: String {
        BagMarkets.chargeCurrency(display: displayCurrency, country: countryInfo, allowed: allowedCurrencies)
    }
    var methods: [BagPaymentMethod] {
        BagMarkets.paymentMethods(country: country, currency: chargeCurrency, provider: provider)
    }
    var effectiveMethod: BagPaymentMethod {
        let list = methods
        return list.contains(method) ? method : (list.first ?? .card)
    }
    /// The delivery city for quotes: the address's once typed, else the one saved for the bag.
    var quoteCity: String? {
        let c = city.trimmingCharacters(in: .whitespacesAndNewlines)
        return c.isEmpty ? BagMarkets.shipToCity : String(c.prefix(60))
    }
    var isBusy: Bool { phase == .starting || phase == .paying || phase == .confirming }

    /// The cart priced in the charge currency (from the quote read).
    var cart: Cart? { quotes.cart }

    /// VAT and the buyer service fee config the server charges with (defaults until it loads).
    var chargesConfig: ChargesConfig { options?.charges ?? .defaults }

    /// The brands whose parcel is priced by a live courier (GET /api/cart marks them pending).
    var courierBrandIds: [String] {
        guard let cart else { return [] }
        return cart.groups.map { $0.brandId }.filter { quotes.quote(for: $0)?.courierPending == true }
    }

    /// A brand's quote: the live courier one once it answers this address, else the cart's.
    func quote(for brandId: String) -> BagGroupQuote? {
        if let q = courierQuotes[brandId], let key = courierKey, key == courierLoadedKey { return q }
        return quotes.quote(for: brandId)
    }

    func option(for brandId: String) -> BagQuoteOption? {
        quote(for: brandId)?.option(for: choiceKey(for: brandId))
    }

    /// The option key a brand is priced with: the shopper's own pick for it, else (2+ brands) the
    /// order-level Standard / Express pick, else nil (the quote's default).
    func choiceKey(for brandId: String) -> String? {
        if let picked = choices[brandId] { return picked }
        guard let cart, cart.groups.count >= 2, let q = quote(for: brandId), !q.unavailable else { return nil }
        return DeliveryPlan.pick(orderDelivery, from: q.options)?.optionKey
    }

    /// A shopper's own pick for one brand ("Choose per brand").
    func choose(_ key: String, for brandId: String) {
        choices[brandId] = key
    }

    // MARK: Delivery for the whole order (2+ brands, DeliveryPlan.swift)

    /// The order-level choice the brands follow unless picked per brand: Standard by default.
    private(set) var orderDelivery: DeliveryPlan.Preference = .cheapest
    /// "Choose per brand" is open (collapsed by default).
    var perBrandOpen: Bool = false

    /// Standard / Express for every brand: per-brand picks are let go.
    func chooseOrderDelivery(_ preference: DeliveryPlan.Preference) {
        orderDelivery = preference
        choices = [:]
    }

    /// Every brand's parcel with what the checkout prices for it now.
    var deliveryBrands: [DeliveryPlan.Brand] {
        guard let cart else { return [] }
        return cart.groups.map { (g: CartGroup) -> DeliveryPlan.Brand in
            let q = quote(for: g.brandId)
            let blocked = q?.unavailable ?? true
            // The courier's answer and the cart's quote both carry `brand.originCity`.
            let from = q?.originCity ?? quotes.quote(for: g.brandId)?.originCity
            return DeliveryPlan.Brand(
                brandId: g.brandId,
                name: brandName(for: g),
                options: blocked ? [] : (q?.options ?? []),
                chosen: blocked ? nil : q?.option(for: choiceKey(for: g.brandId)),
                fromCity: from
            )
        }
    }

    /// A brand whose own block shows even while "Choose per brand" is closed: the courier is
    /// waiting / asking / failed, it doesn't ship here, or the courier left only store pickup.
    func deliveryNeedsAttention(_ brandId: String) -> Bool {
        switch courierState(for: brandId) {
        case .waitingForAddress, .loading, .failed:
            return true
        case .notCourier, .ready:
            break
        }
        guard let q = quote(for: brandId) else { return true }
        if q.unavailable || option(for: brandId) == nil { return true }
        if q.courierAtCheckout, let reason = q.reason, !reason.isEmpty { return true }
        return false
    }

    /// Where a courier brand's prices are (the same for every courier brand in the bag).
    func courierState(for brandId: String) -> BagCourierState {
        guard courierBrandIds.contains(brandId) else { return .notCourier }
        guard let key = courierKey else { return .waitingForAddress }
        if key == courierLoadedKey, courierQuotes[brandId] != nil { return .ready }
        if courierLoading { return .loading }
        if let e = courierError { return .failed(e.message) }
        return .loading
    }

    /// Shipping across brands, or nil until every brand has an option.
    var shippingMinor: Int? {
        guard let cart, !cart.groups.isEmpty else { return nil }
        var sum = 0
        for g in cart.groups {
            guard let q = quote(for: g.brandId), !q.unavailable, let o = q.option(for: choiceKey(for: g.brandId)) else { return nil }
            sum += o.chargedMinor
        }
        return sum
    }

    /// Items, delivery (0 until known: it's pass-through, outside the VAT base), the service fee
    /// and VAT for the delivery country, priced like the server (src/lib/charges.ts).
    var charges: ChargeBreakdown? {
        guard let cart else { return nil }
        return Charges.compute(itemsMinor: cart.subtotalMinor, deliveryMinor: shippingMinor ?? 0, currency: cart.currency, country: country, config: chargesConfig)
    }

    /// Items + delivery + service fee + VAT: the `expectedTotalMinor` Pay sends. Nil until
    /// shipping is known for every brand.
    var totalMinor: Int? {
        guard shippingMinor != nil, let charges else { return nil }
        return charges.totalMinor
    }

    /// Any courier brand still waiting for its price (no address yet, or the courier is answering).
    var shippingAfterAddress: Bool {
        courierBrandIds.contains { id in
            let state = courierState(for: id)
            return state == .waitingForAddress || state == .loading
        }
    }

    /// Why Pay can't go yet because of shipping or the cart (the website's shippingBlock).
    var shippingBlock: String? { shippingBlockReason?.message }

    /// The same, as a reason: its full message (above the Pay slider after a try) and the short
    /// line the locked slider carries.
    var shippingBlockReason: CheckoutShippingBlock? {
        guard let cart else {
            return quotes.error != nil ? .quoteFailed : .calculating
        }
        if cart.lines.contains(where: { $0.isUnavailable }) {
            return .unavailablePieces
        }
        for g in cart.groups {
            let brand = brandName(for: g)
            switch courierState(for: g.brandId) {
            case .waitingForAddress:
                return .courierNeedsAddress(brand: brand)
            case .loading:
                return .courierLoading(brand: brand)
            case .failed:
                return .courierFailed(brand: brand)
            case .notCourier, .ready:
                break
            }
            guard let q = quote(for: g.brandId) else { return .notReady }
            if q.unavailable || q.option(for: choiceKey(for: g.brandId)) == nil {
                if q.courierAtCheckout {
                    return .courierNotPriced(brand: brand, reason: q.reason)
                }
                return .brandGap(brand: brand, message: brandGapMessage(brand))
            }
        }
        return nil
    }

    /// What the pay bar shows now (`PayBarState`, pure): the slider with the total, locked with
    /// what's missing, working, or done.
    var payBarState: PayBarState {
        PayBarState.make(
            phase: phase,
            paymentsClosed: paymentsClosed,
            optionsReady: optionsReady,
            shippingBlock: shippingBlockReason,
            totalMinor: totalMinor,
            currency: cart?.currency ?? chargeCurrency,
            missingFields: Set(localErrors.keys)
        )
    }

    /// How far this page is filled in, as the website's steps (Docs/activity.md): each part counts
    /// once everything before it is right, `review` when the slider can pay. Nil once it is paid.
    var funnelStep: CheckoutFunnelStep? {
        guard phase != .done else { return nil }
        let missing = localErrors
        if missing["name"] != nil || missing["phone"] != nil { return .contact }
        if !missing.isEmpty { return .address }
        if shippingBlockReason != nil { return .shipping }
        if !optionsReady || paymentsClosed || totalMinor == nil { return .payment }
        return .review
    }

    /// "Lagos Uniform doesn't ship to Nigeria. Remove its pieces to continue." (a brand's own gap inside the area).
    func brandGapMessage(_ brand: String) -> String {
        DeliveryArea.brandGapMessage(brand: brand, countryName: countryInfo.name, area: deliveryCountries)
    }

    func brandName(for group: CartGroup) -> String {
        if let cart, let n = cart.lines(in: group).first(where: { !($0.brandName ?? "").isEmpty })?.brandName { return n }
        if let q = quote(for: group.brandId), !q.brandName.isEmpty { return q.brandName }
        return "This brand"
    }

    /// "Payments here are taken in NGN for now…" when the checkout charges in another currency.
    var currencyNotice: String? {
        guard optionsReady else { return nil }
        let charge = chargeCurrency
        let display = displayCurrency.uppercased()
        guard charge != display else { return nil }
        let chargeable = ["NGN", "GHS", "ZAR", "KES", "USD"]
        if chargeable.contains(display) {
            return "Payments here are taken in \(Self.list(allowedCurrencies)) for now, so you'll be charged in \(charge). Every price in this checkout is shown in \(charge)."
        }
        return "\(providerName) can't charge in \(display), so you'll be charged in \(charge). Every price in this checkout is shown in \(charge)."
    }

    private static func list(_ items: [String]) -> String {
        if items.count <= 1 { return items.first ?? "" }
        return items.dropLast().joined(separator: ", ") + " and " + (items.last ?? "")
    }

    // MARK: Validation (rules.ts validateContact / validateAddress)

    var localErrors: [String: String] {
        let rules = countryInfo
        var e: [String: String] = [:]
        if name.trimmingCharacters(in: .whitespacesAndNewlines).count < 2 { e["name"] = "Enter your full name." }
        let p = phone.trimmingCharacters(in: .whitespacesAndNewlines)
        if p.isEmpty {
            e["phone"] = "Enter a phone number so couriers can reach you."
        } else if BagMarkets.parsePhone(p, country: rules) == nil {
            e["phone"] = "Enter a \(rules.name) number, for example \(rules.phoneExample)."
        }
        if line1.trimmingCharacters(in: .whitespacesAndNewlines).count < 3 { e["line1"] = "Enter the street address." }
        if city.trimmingCharacters(in: .whitespacesAndNewlines).count < 2 { e["city"] = "Enter the city or town." }
        if rules.regionRequired {
            let r = region.trimmingCharacters(in: .whitespacesAndNewlines)
            let valid: Bool
            if let options = rules.regionOptions { valid = options.contains(r) } else { valid = r.count >= 2 }
            if !valid {
                e["region"] = rules.regionOptions != nil ? "Choose a \(rules.regionLabel.lowercased())." : "Enter the \(rules.regionLabel.lowercased())."
            }
        }
        let pc = postcode.trimmingCharacters(in: .whitespacesAndNewlines)
        if pc.isEmpty {
            if rules.postcodeRequired { e["postcode"] = "Enter the \(rules.postcodeLabel.lowercased())." }
        } else if pc.range(of: rules.postcodePattern, options: [.regularExpression, .caseInsensitive]) == nil {
            e["postcode"] = "Check the \(rules.postcodeLabel.lowercased()), for example \(rules.postcodeExample)."
        }
        return e
    }

    /// The message to show under a field (local rules after the first attempt, else the server's).
    func error(for key: String) -> String? {
        if attempted, let m = localErrors[key] { return m }
        return serverFieldErrors[key]
    }

    // MARK: Use my current location

    /// The coordinates to send with the address: only while it is still the place they were taken.
    var coordinates: (lat: Double, lng: Double)? {
        guard let lat, let lng, AddressLocate.keepsCoords(geoCity: geoCity, city: city, line1: line1) else { return nil }
        return (lat, lng)
    }

    /// Drops the coordinates for good once the address is no longer their place (the view calls it
    /// when the street or the city changes).
    func dropStaleCoords() {
        guard lat != nil || lng != nil else { return }
        if !AddressLocate.keepsCoords(geoCity: geoCity, city: city, line1: line1) { clearCoords() }
    }

    private func clearCoords() {
        lat = nil
        lng = nil
        geoCity = nil
    }

    /// "Use my current location": fills the empty address fields only and keeps the coordinates for
    /// the courier when the city is the found one. Returns what to say.
    func fillFromLocation(_ fix: GeoFix) -> LocateFill {
        let result = AddressLocate.fillCheckout(fix, country: countryInfo, line1: line1, city: city, region: region, postcode: postcode, area: deliveryCountries)
        if case .filled(let values, let keepsCoords, let foundCity, _) = result {
            if let v = values["line1"] { line1 = v }
            if let v = values["city"] { city = v }
            if let v = values["region"] { region = v }
            if let v = values["postcode"] { postcode = v }
            if keepsCoords {
                lat = fix.lat
                lng = fix.lng
                geoCity = foundCity
            } else {
                clearCoords()
            }
        }
        return result
    }

    func changeCountry(_ code: String) {
        guard code != country, DeliveryArea.delivers(to: code, area: deliveryCountries) else { return }
        clearCoords()
        country = code
        region = ""
        postcode = ""
        BagMarkets.shipTo = code
    }

    // MARK: Loading

    func loadOptions() async {
        do {
            let loaded = try await APIClient.shared.get("/api/checkout/options", as: BagCheckoutOptions.self)
            options = loaded
            BagCheckoutOptions.cached = loaded
            optionsFailed = false
            // The area may differ from what checkout started with: keep the country inside it.
            let inArea = DeliveryArea.checkoutCountry(country, area: loaded.deliveryCountries)
            if inArea != country {
                clearCoords()
                country = inArea
                region = ""
                postcode = ""
            }
        } catch {
            if let api = error as? APIError, api.isCancelled { return }
            optionsFailed = true
        }
    }

    func loadQuotes() async {
        await quotes.load(currency: chargeCurrency, to: country, city: quoteCity)
        if !Task.isCancelled, let error = quotes.error {
            Funnel.shared.checkout(.shippingQuoteFailed, detail: Funnel.detail(for: error))
        }
    }

    // MARK: Live courier quotes

    /// The delivery address as Pay sends it (`shipTo`); nil until contact and address pass the
    /// local rules (with a phone: no phone, no courier rates).
    var shipToValue: BagStartCheckoutBody.ShipTo? {
        guard localErrors.isEmpty else { return nil }
        return makeShipTo()
    }

    private func makeShipTo() -> BagStartCheckoutBody.ShipTo {
        let rules = countryInfo
        let phoneValue = BagMarkets.parsePhone(phone, country: rules) ?? phone.trimmingCharacters(in: .whitespacesAndNewlines)
        let street = [line1, line2]
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: ", ")
        let pc = postcode.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        return BagStartCheckoutBody.ShipTo(
            name: String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80)),
            line1: String(street.prefix(120)),
            city: String(BagMarkets.cityLine(city: city, region: region).prefix(60)),
            postalCode: pc.isEmpty ? nil : String(pc.prefix(20)),
            country: country,
            phone: phoneValue.isEmpty ? nil : phoneValue,
            lat: coordinates?.lat,
            lng: coordinates?.lng
        )
    }

    /// The live courier quote request for the courier brands and this address (nil: nothing to ask).
    var courierRequest: BagShippingQuoteBody? {
        guard let cart, quotes.loadedKey != nil else { return nil }
        let ids = courierBrandIds
        guard !ids.isEmpty, let shipTo = shipToValue, let phone = shipTo.phone, phone.count >= 6 else { return nil }
        var groups: [BagShippingQuoteBody.Group] = []
        for g in cart.groups where ids.contains(g.brandId) {
            let lines: [BagShippingQuoteBody.Line] = cart.lines(in: g).compactMap { l in
                guard let productId = l.productId, !l.isUnavailable else { return nil }
                return BagShippingQuoteBody.Line(productId: productId, variantId: l.variantId, qty: min(20, max(1, l.qty)))
            }
            if !lines.isEmpty { groups.append(BagShippingQuoteBody.Group(brandId: g.brandId, lines: lines)) }
        }
        guard !groups.isEmpty else { return nil }
        let address = BagShippingQuoteBody.Address(name: shipTo.name, phone: phone, line1: shipTo.line1, city: shipTo.city, postcode: shipTo.postalCode, lat: shipTo.lat, lng: shipTo.lng)
        return BagShippingQuoteBody(to: country, city: quoteCity, currency: chargeCurrency, groups: groups, address: address)
    }

    /// Identifies `courierRequest` (nil when there's none): the courier quotes count only for it.
    var courierKey: String? {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        guard let body = courierRequest, let data = try? encoder.encode(body) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    /// Asks the courier for this address (POST /api/shipping/quote with `address`). Without a
    /// request (no courier brand, or the address isn't complete) the old answer is dropped.
    func loadCourierQuotes() async {
        guard let body = courierRequest, let key = courierKey else {
            courierQuotes = [:]
            courierLoadedKey = nil
            courierError = nil
            return
        }
        courierLoading = true
        courierError = nil
        defer { courierLoading = false }
        let asked: TimeInterval = ProcessInfo.processInfo.systemUptime
        do {
            let answer: BagShippingQuoteResponse = try await APIClient.shared.post("/api/shipping/quote", body: body, as: BagShippingQuoteResponse.self)
            reportSlowQuote(since: asked)
            var map: [String: BagGroupQuote] = [:]
            for g in answer.groups { map[g.brandId] = g }
            // The address or bag changed while this was in flight: a newer request follows.
            guard courierKey == key else { return }
            courierQuotes = map
            courierLoadedKey = key
            // A courier brand the courier couldn't price falls back to its store pickup.
            for (brandId, q) in map {
                if let picked = choices[brandId], q.options.contains(where: { $0.available && $0.optionKey == picked }) { continue }
                choices[brandId] = nil
            }
        } catch let e as APIError {
            if e.isCancelled { return }
            courierError = e
            reportSlowQuote(since: asked)
            Funnel.shared.checkout(.shippingQuoteFailed, detail: Funnel.detail(for: e))
        } catch {
            if error is CancellationError { return }
            courierError = APIError.network(error)
            reportSlowQuote(since: asked)
            Funnel.shared.checkout(.shippingQuoteFailed, detail: Funnel.detail(for: error))
        }
    }

    /// Five seconds or more of waiting for the courier's price counts as slow.
    private func reportSlowQuote(since asked: TimeInterval) {
        guard let detail = Funnel.slowQuote(ProcessInfo.processInfo.systemUptime - asked) else { return }
        Funnel.shared.checkout(.shippingQuoteSlow, detail: detail)
    }

    // MARK: Pay

    /// Pay's checks, in order: what to show when a payment can't start yet, or nil.
    private var payProblem: String? {
        if !localErrors.isEmpty { return "Check the highlighted details." }
        if paymentsClosed { return BagCheckoutOptions.offMessage }
        guard optionsReady else { return "Still loading payment options. Try again in a moment." }
        if let block = shippingBlock { return block }
        guard cart != nil, totalMinor != nil else { return "Shipping isn't ready for every brand yet." }
        return nil
    }

    /// The locked Pay slider was tapped: run Pay's checks without starting a payment. Every field's
    /// error shows from now on and the message is the one Pay would show.
    func revealPayProblems() {
        guard !isBusy else { return }
        notice = nil
        attempted = true
        placeError = payProblem
    }

    /// The part of the page holding the first thing to fix (after `revealPayProblems()`), or nil.
    var firstPayProblemPart: CheckoutPart? {
        let errors = localErrors
        if errors["name"] != nil || errors["phone"] != nil { return .contact }
        if !errors.isEmpty { return .address }
        if shippingBlockReason != nil { return .shipping }
        return nil
    }

    func pay() async {
        guard !isBusy else { return }
        placeError = nil
        notice = nil
        pendingCheckoutId = nil
        attempted = true
        serverFieldErrors = [:]
        if let problem = payProblem {
            placeError = problem
            return
        }
        guard let cart, let total = totalMinor else {
            placeError = "Shipping isn't ready for every brand yet."
            return
        }
        CheckoutDraft(name: name, phone: phone, line1: line1, line2: line2, city: city, region: region, postcode: postcode, country: country).save()
        BagMarkets.shipToCity = city

        let shipTo = makeShipTo()
        var shipping: [BagStartCheckoutBody.Choice] = []
        for g in cart.groups {
            guard let o = option(for: g.brandId) else { continue }
            shipping.append(BagStartCheckoutBody.Choice(brandId: g.brandId, option: o))
        }
        var body = BagStartCheckoutBody(idempotencyKey: "", currency: chargeCurrency, shipTo: shipTo, shipping: shipping, expectedTotalMinor: nil, paymentMethod: nil)

        // One key per attempt: the same details (and method) reuse it, so a retry returns the same
        // checkout; anything else that changed gets a fresh key (the server would refuse the old one).
        let signature = try? JSONEncoder().encode(body)
        let chosen = effectiveMethod
        if idempotencyKey == nil || signature != keySignature || keyMethod != chosen {
            idempotencyKey = UUID().uuidString.lowercased()
            keySignature = signature
            keyMethod = chosen
        }
        body.idempotencyKey = idempotencyKey ?? UUID().uuidString.lowercased()
        body.expectedTotalMinor = total
        body.paymentMethod = chosen.rawValue

        phase = .starting
        do {
            let checkout: BagCheckout = try await APIClient.shared.post("/api/checkout", body: body, as: BagCheckout.self)
            handleStarted(checkout)
        } catch let e as APIError {
            phase = .idle
            handleStartError(e)
        } catch {
            phase = .idle
            Funnel.shared.checkout(.placeOrderFailed, detail: Funnel.detail(for: error))
            placeError = "Your order wasn't placed. Nothing was charged. Try again."
        }
    }

    private func handleStartError(_ e: APIError) {
        if e.isCancelled { return }
        Funnel.shared.checkout(.placeOrderFailed, detail: Funnel.detail(for: e))
        if e.isUnauthorized {
            placeError = "Sign in again to continue with your order."
            needsSignIn = true
            return
        }
        if e.isConflict {
            placeError = e.message
            Task { @MainActor in await self.reloadAllQuotes() }
            return
        }
        if e.status == 400, e.fields.keys.contains(where: { $0.hasPrefix("shipping.") }) {
            placeError = "Your cart changed since you last looked. Check it and place your order again."
            Task { @MainActor in await self.reloadAllQuotes() }
            return
        }
        if e.status == 0 {
            placeError = "Couldn't reach Yard. Nothing was placed."
            return
        }
        var mapped: [String: String] = [:]
        for (k, v) in e.fields {
            guard k.hasPrefix("shipTo.") else { continue }
            var key = String(k.dropFirst("shipTo.".count))
            if key == "postalCode" { key = "postcode" }
            mapped[key] = v
        }
        serverFieldErrors = mapped
        if e.status == 503 {
            placeError = e.message
        } else {
            let m = e.message.hasSuffix(".") ? String(e.message.dropLast()) : e.message
            placeError = "\(m). Nothing was placed."
        }
    }

    /// The cart's quotes, then the courier's for the address (after a "prices changed" answer).
    func reloadAllQuotes() async {
        await loadQuotes()
        await loadCourierQuotes()
    }

    private func handleStarted(_ checkout: BagCheckout) {
        if checkout.isSettled {
            finish(checkout.id)
            return
        }
        switch checkout.status {
        case "failed":
            phase = .idle
            idempotencyKey = nil
            Funnel.shared.checkout(.placeOrderFailed, detail: "payment_failed")
            placeError = checkout.failureReason ?? "The payment didn't go through. Nothing was charged. Try again."
            return
        case "expired":
            phase = .idle
            idempotencyKey = nil
            Funnel.shared.checkout(.placeOrderFailed, detail: "checkout_expired")
            placeError = "This checkout expired before payment. Nothing was charged. Place your order again."
            return
        default:
            break
        }
        if let url = checkout.paymentURL {
            phase = .paying
            paymentPage = BagPaymentPage(checkoutId: checkout.id, url: url)
            startPolling(checkout.id, whilePaying: true)
            return
        }
        if checkout.payment?.stub == true {
            // Nothing is charged with the stub provider: the confirmation says so.
            notice = checkout.payment?.message
            finish(checkout.id)
            return
        }
        phase = .idle
        Funnel.shared.checkout(.placeOrderFailed, detail: "no_payment_page")
        placeError = checkout.payment?.message ?? "We couldn't reach the payment provider. Nothing was charged. Try again."
    }

    /// The shopper tapped Done on the payment page.
    func paymentPageClosed() {
        guard let page = paymentPage ?? lastPage else { return }
        paymentPage = nil
        guard phase == .paying else { return }
        phase = .confirming
        startPolling(page.checkoutId, whilePaying: false)
    }

    /// Kept so Done after an automatic close still knows the checkout.
    private var lastPage: BagPaymentPage?

    private func startPolling(_ checkoutId: String, whilePaying: Bool) {
        pollTask?.cancel()
        if let page = paymentPage { lastPage = page }
        pollTask = Task { @MainActor [weak self] in
            guard let self else { return }
            await self.poll(checkoutId, whilePaying: whilePaying)
        }
    }

    private func poll(_ checkoutId: String, whilePaying: Bool) async {
        var round = 0
        // While the page is open: every 3 s, asking the provider every 5th round. After it closes:
        // ask right away, then every 2 s for about 30 s.
        let limit = whilePaying ? Int.max : 15
        while round < limit {
            if Task.isCancelled { return }
            let verify: Bool = whilePaying ? (round % 5 == 4) : (round % 3 == 0)
            if let checkout = try? await fetch(checkoutId, verify: verify) {
                if Task.isCancelled { return }
                if checkout.isSettled {
                    paymentPage = nil
                    finish(checkout.id)
                    return
                }
                if checkout.status == "failed" || checkout.status == "expired" {
                    paymentPage = nil
                    phase = .idle
                    idempotencyKey = nil
                    placeError = checkout.status == "expired"
                        ? "This checkout expired before payment. Nothing was charged. Place your order again."
                        : (checkout.failureReason ?? "The payment didn't go through. Nothing was charged. Try again.")
                    return
                }
                if !whilePaying, checkout.payment?.providerStatus == "abandoned" {
                    phase = .idle
                    notice = "You left the payment page before paying. Nothing was charged. Slide to pay to go back to it."
                    return
                }
            }
            round += 1
            let seconds: UInt64 = whilePaying ? 3 : 2
            try? await Task.sleep(nanoseconds: seconds * 1_000_000_000)
        }
        if Task.isCancelled { return }
        phase = .idle
        pendingCheckoutId = checkoutId
        notice = "We're still waiting for \(providerName) to confirm your payment. If you paid, your order updates shortly."
    }

    private func fetch(_ checkoutId: String, verify: Bool) async throws -> BagCheckout {
        let path = "/api/checkout/\(checkoutId)"
        if verify {
            return try await APIClient.shared.post(path + "/verify", as: BagCheckout.self)
        }
        return try await APIClient.shared.get(path, as: BagCheckout.self)
    }

    private func finish(_ checkoutId: String) {
        pollTask?.cancel()
        pollTask = nil
        idempotencyKey = nil
        phase = .done
        Funnel.shared.checkoutFinished()
        completedCheckoutId = checkoutId
    }

    func cancelPolling() {
        pollTask?.cancel()
        pollTask = nil
    }
}

/// Why Pay can't go yet because of shipping or the cart (`CheckoutModel.shippingBlockReason`).
enum CheckoutShippingBlock: Equatable, Sendable {
    case calculating
    case quoteFailed
    case unavailablePieces
    case courierNeedsAddress(brand: String)
    case courierLoading(brand: String)
    case courierFailed(brand: String)
    case notReady
    case courierNotPriced(brand: String, reason: String?)
    case brandGap(brand: String, message: String)

    /// The full message Pay shows (unchanged wording).
    var message: String {
        switch self {
        case .calculating: return "Shipping is still being calculated."
        case .quoteFailed: return "Couldn't calculate shipping. Retry to continue."
        case .unavailablePieces: return "Some pieces in your bag aren't available any more. Remove them to continue."
        case .courierNeedsAddress(let brand): return "\(brand) ships by courier, priced once your address is in."
        case .courierLoading(let brand): return "Getting courier prices for \(brand)…"
        case .courierFailed(let brand): return "Couldn't get courier prices for \(brand). Retry to continue."
        case .notReady: return "Shipping isn't ready for every brand yet."
        case .courierNotPriced(let brand, let reason): return "\(brand) ships by courier. \(reason ?? "Its courier price isn't ready yet.")"
        case .brandGap(_, let message): return message
        }
    }

    /// The short line on the locked Pay slider (`courierNeedsAddress`: `PayBarState.lockMessage`
    /// names the part of the details still missing).
    var lockLabel: String {
        switch self {
        case .calculating, .courierLoading: return "Getting delivery prices…"
        case .quoteFailed, .courierFailed: return "Couldn't get delivery prices"
        case .unavailablePieces: return "Remove unavailable pieces to pay"
        case .courierNeedsAddress: return "Add your delivery address to see the total"
        case .notReady, .courierNotPriced: return "Delivery isn't priced yet"
        case .brandGap(let brand, _): return "\(brand) doesn't ship here"
        }
    }
}

/// A part of the checkout page (scroll targets: the first problem, the pay bar's "Change").
enum CheckoutPart: Hashable, Sendable {
    case contact
    case address
    case shipping
    case payment
}

/// The delivery details, kept on the device so the next checkout starts filled in.
struct CheckoutDraft: Codable, Sendable {
    var name: String
    var phone: String
    var line1: String
    var line2: String
    var city: String
    var region: String
    var postcode: String
    var country: String

    private static let key = "yard.checkout.draft"

    static func load() -> CheckoutDraft? {
        guard let data = UserDefaults.standard.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(CheckoutDraft.self, from: data)
    }

    func save() {
        if let data = try? JSONEncoder().encode(self) {
            UserDefaults.standard.set(data, forKey: CheckoutDraft.key)
        }
    }

    static func clear() {
        UserDefaults.standard.removeObject(forKey: key)
    }
}
