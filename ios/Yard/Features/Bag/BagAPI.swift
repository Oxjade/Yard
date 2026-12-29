import Foundation
import Observation

// Bag + checkout endpoints (website: src/app/api/cart, src/app/api/checkout, src/server/payments/checkout.ts).
//
//   GET  /api/cart?currency=&to=&city=     → the cart, with per-brand shipping quotes (+ arrival estimates)
//   GET  /api/checkout/options             → { mode: off|stub|test|live, provider, currencies, charges }
//   POST /api/shipping/quote               → per-brand quotes; with `address` (signed in) live courier rates
//   POST /api/checkout/promo               → what promo codes take off this cart (PromoCodes.swift)
//   POST /api/checkout                     → BagCheckout (201 new / 200 same idempotency key)
//   GET  /api/checkout/{id}                → BagCheckout
//   POST /api/checkout/{id}/verify         → BagCheckout (asks the provider; payment.providerStatus while pending)

// MARK: - Shipping quotes with estimates

/// The shared `ShippingOption` has no arrival estimate; these mirror the server's GroupQuote with it.
struct BagEstimate: Decodable, Hashable, Sendable {
    let arrivalFrom: String?
    let arrivalTo: String?

    var rangeText: String? { BagMarkets.arrivalRange(from: arrivalFrom, to: arrivalTo) }
}

struct BagQuoteOption: Decodable, Hashable, Sendable, Identifiable {
    /// "standard" | "express" | "pickup".
    let service: String
    let label: String
    let available: Bool
    let reason: String?
    let priceMinor: Int
    let currency: String
    let free: Bool
    let estimate: BagEstimate?
    /// What the shopper picks: the service for a brand's own rates, "c:{courier}:{service}" for a
    /// live courier rate (absent from older answers: the service is the key then).
    let key: String?
    /// Business days in transit.
    let transit: [Int]?
    /// A live courier rate: the courier, its own ETA words and until when the price is held.
    let courier: BagCourierInfo?

    /// The choice id the server expects (`optionKey` on the website).
    var optionKey: String { (key?.isEmpty == false ? key : nil) ?? service }
    var id: String { optionKey }
    var isCourier: Bool { courier != nil }

    /// GET /api/cart sends `priceMinor` + `currency`; POST /api/shipping/quote sends `price: { amount, currency }`.
    private struct Price: Decodable {
        let amount: Int
        let currency: String
    }

    enum CodingKeys: String, CodingKey { case service, label, available, reason, priceMinor, currency, free, estimate, key, transit, courier, price }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        service = c.lenient(.service, "standard")
        label = c.lenient(.label, "Standard")
        available = c.lenient(.available, false)
        reason = c.lenientOptional(.reason)
        if let p = c.lenientOptional(.price, as: Price.self) {
            priceMinor = p.amount
            currency = p.currency
        } else {
            priceMinor = c.lenient(.priceMinor, 0)
            currency = c.lenient(.currency, "USD")
        }
        free = c.lenient(.free, false)
        estimate = c.lenientOptional(.estimate)
        key = c.lenientOptional(.key)
        transit = c.lenientOptional(.transit)
        courier = c.lenientOptional(.courier)
    }

    init(service: String, label: String, available: Bool = true, reason: String? = nil, priceMinor: Int, currency: String, free: Bool = false, estimate: BagEstimate? = nil, key: String? = nil, transit: [Int]? = nil, courier: BagCourierInfo? = nil) {
        self.service = service
        self.label = label
        self.available = available
        self.reason = reason
        self.priceMinor = priceMinor
        self.currency = currency
        self.free = free
        self.estimate = estimate
        self.key = key
        self.transit = transit
        self.courier = courier
    }

    /// What delivery costs with this option (0 when free).
    var chargedMinor: Int { free ? 0 : priceMinor }

    /// "Est. arrival 11–16 Nov", "Est. ready 11 Nov" (pickup) or nil.
    var arrivalText: String? {
        if service == "pickup" {
            if let from = estimate?.arrivalFrom, let day = BagMarkets.arrivalRange(from: from, to: from) { return "Est. ready \(day)" }
            return "Ready once packed"
        }
        guard let range = estimate?.rangeText else { return nil }
        return "Est. arrival \(range)"
    }

    /// The option's title: Yard's own label ("Standard" / "Express" for its courier picks, the
    /// pickup point for store pickup). The courier itself is secondary (`viaText`).
    var title: String { label }

    /// The second line under a courier or pickup option (the website's ShippingStep copy): the
    /// courier's own ETA words (else the transit days), or "Collect from the brand's store".
    var detailNote: String? {
        if service == "pickup" { return "Collect from the brand's store" }
        guard let courier else { return nil }
        if let eta = courier.eta?.trimmingCharacters(in: .whitespacesAndNewlines), !eta.isEmpty { return eta }
        if let t = transit, t.count == 2 { return "\(BagQuoteOption.businessDays(t[0], t[1])) in transit" }
        return nil
    }

    /// "via GIG Logistics": the courier Yard picked for this Standard / Express option (shown small,
    /// with its logo when that loads). Nil for a brand's own rates and store pickup.
    var viaText: String? {
        guard service != "pickup", let name = courier?.name.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else { return nil }
        return "via \(name)"
    }

    /// "2 business days", "2–4 business days".
    static func businessDays(_ low: Int, _ high: Int) -> String {
        if low == high { return low == 1 ? "1 business day" : "\(low) business days" }
        return "\(low)–\(high) business days"
    }
}

/// A live courier rate's courier (QuoteOptionDto.courier).
struct BagCourierInfo: Decodable, Hashable, Sendable {
    let name: String
    let image: String?
    let eta: String?
    let expiresAt: String?

    var imageURL: URL? { Config.url(for: image) }

    enum CodingKeys: String, CodingKey { case name, image, eta, expiresAt }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = c.lenient(.name, "Courier")
        image = c.lenientOptional(.image)
        eta = c.lenientOptional(.eta)
        expiresAt = c.lenientOptional(.expiresAt)
    }

    init(name: String, image: String? = nil, eta: String? = nil, expiresAt: String? = nil) {
        self.name = name
        self.image = image
        self.eta = eta
        self.expiresAt = expiresAt
    }
}

struct BagGroupQuote: Decodable, Hashable, Sendable {
    let brandId: String
    let brandName: String
    let unavailable: Bool
    let reason: String?
    let options: [BagQuoteOption]
    /// The brand ships with a live courier: its prices come once the full address is in (checkout).
    let courierAtCheckout: Bool
    /// Its parcel delivery is priced by the courier at checkout (no address yet): "At checkout", not a number.
    let courierPending: Bool
    /// The city the parcel ships from (`brand.originCity`, ShippingBrandDto); nil when absent or empty.
    let originCity: String?

    /// The brand who ships it (`brand: { id, name, originCity, originCountry, … }`): the quote route
    /// names the brand here instead of `brandName`; both routes carry the origin city.
    private struct BrandRef: Decodable {
        let name: String?
        let originCity: String?

        enum CodingKeys: String, CodingKey { case name, originCity }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            name = c.lenientOptional(.name)
            originCity = c.lenientOptional(.originCity)
        }
    }

    enum CodingKeys: String, CodingKey { case brandId, brandName, unavailable, reason, options, courierAtCheckout, courierPending, brand }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        brandId = c.lenient(.brandId, "")
        let direct: String = c.lenient(.brandName, "")
        let ref = c.lenientOptional(.brand, as: BrandRef.self)
        if direct.isEmpty, let n = ref?.name {
            brandName = n
        } else {
            brandName = direct
        }
        let origin = ref?.originCity?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        originCity = origin.isEmpty ? nil : origin
        unavailable = c.lenient(.unavailable, false)
        reason = c.lenientOptional(.reason)
        options = c.lenient(.options, [])
        let pending: Bool = c.lenient(.courierPending, false)
        courierPending = pending
        // GET /api/cart marks only `courierPending`; a pending group ships by courier too.
        courierAtCheckout = c.lenient(.courierAtCheckout, false) || pending
    }

    init(brandId: String, brandName: String, unavailable: Bool = false, reason: String? = nil, options: [BagQuoteOption], courierAtCheckout: Bool = false, courierPending: Bool = false, originCity: String? = nil) {
        self.brandId = brandId
        self.brandName = brandName
        self.unavailable = unavailable
        self.reason = reason
        self.options = options
        self.courierAtCheckout = courierAtCheckout || courierPending
        self.courierPending = courierPending
        self.originCity = originCity
    }

    /// The option a bag or checkout prices for a brand (the website's optionFor + priceCart): the
    /// chosen one (by key, or by service for a brand's own rates) when offered, else standard (the
    /// cheapest courier when couriers price it), else the first parcel option; and for a courier
    /// brand the courier couldn't price for the address, its store pickup.
    func option(for choice: String?) -> BagQuoteOption? {
        let available = options.filter { $0.available }
        if let choice, !choice.isEmpty {
            if let hit = available.first(where: { $0.optionKey == choice }) { return hit }
            if let hit = available.first(where: { $0.service == choice && !$0.isCourier }) { return hit }
        }
        if let hit = available.first(where: { $0.service == "standard" }) ?? available.first(where: { $0.service != "pickup" }) { return hit }
        if courierAtCheckout && !courierPending { return available.first { $0.service == "pickup" } }
        return nil
    }

    /// The parcel waits for the courier's price (no address yet) and nothing else is chosen.
    var isPricedAtCheckout: Bool { courierPending && !unavailable }
}

// MARK: - Live courier quotes (checkout, with the address)

/// POST /api/shipping/quote body (quoteBody, strict: nil optionals are left out).
struct BagShippingQuoteBody: Encodable, Sendable {
    struct Line: Encodable, Hashable, Sendable {
        let productId: String
        let variantId: String
        let qty: Int
    }

    struct Group: Encodable, Hashable, Sendable {
        let brandId: String
        let lines: [Line]
    }

    /// The full delivery address: live courier rates need it. Sent exactly as Pay sends `shipTo`,
    /// so the courier price held for this address is the one charged.
    struct Address: Encodable, Hashable, Sendable {
        let name: String
        let phone: String
        let line1: String
        let city: String
        let postcode: String?
        /// The device location from "Use my current location" (both or neither; left out when nil).
        var lat: Double? = nil
        var lng: Double? = nil
    }

    let to: String
    let city: String?
    let currency: String
    let groups: [Group]
    let address: Address
}

/// POST /api/shipping/quote answer: one group per brand asked for.
struct BagShippingQuoteResponse: Decodable, Sendable {
    let groups: [BagGroupQuote]

    enum CodingKeys: String, CodingKey { case groups }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        groups = c.lenient(.groups, [])
    }
}

/// The checkout's live courier prices, for the brands that ship by courier, once the address is in.
enum BagCourierState: Equatable, Sendable {
    /// No brand in the bag ships by courier.
    case notCourier
    /// The address isn't complete yet: the courier prices delivery once it is.
    case waitingForAddress
    case loading
    /// The quote request itself failed (network, server): say so with Retry.
    case failed(String)
    /// The courier answered (its options, or its reason why not, are in the group's quote).
    case ready
}

/// Only the per-brand quotes of GET /api/cart (decoded from the same body as `Cart`).
private struct BagQuoteEnvelope: Decodable {
    struct Group: Decodable {
        let brandId: String
        let shipping: BagGroupQuote?

        enum CodingKeys: String, CodingKey { case brandId, shipping }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            brandId = c.lenient(.brandId, "")
            shipping = c.lenientOptional(.shipping)
        }
    }
    let groups: [Group]

    enum CodingKeys: String, CodingKey { case groups }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        groups = c.lenient(.groups, [])
    }
}

/// Reads the cart priced for a destination (and currency) with per-brand delivery quotes.
/// The bag uses it next to `CartStore` for estimates; the checkout uses it for everything it shows
/// (lines, subtotal and options in the currency it will charge).
@Observable
@MainActor
final class BagQuoteLoader {
    private(set) var cart: Cart?
    /// brandId → quote.
    private(set) var quotes: [String: BagGroupQuote] = [:]
    private(set) var isLoading: Bool = false
    private(set) var error: APIError?
    /// The query the current `cart`/`quotes` answer.
    private(set) var loadedKey: String?

    init() {}

    func quote(for brandId: String) -> BagGroupQuote? { quotes[brandId] }

    func load(currency: String, to country: String, city: String?) async {
        let key = "\(currency)|\(country)|\(city ?? "")"
        isLoading = true
        defer { isLoading = false }
        var query: [URLQueryItem] = [
            URLQueryItem(name: "currency", value: currency),
            URLQueryItem(name: "to", value: country),
        ]
        if let city, !city.isEmpty { query.append(URLQueryItem(name: "city", value: String(city.prefix(60)))) }
        do {
            let data = try await APIClient.shared.data(.get, "/api/cart", query: query)
            let payload = data.isEmpty ? Data("{}".utf8) : data
            let decoder = JSONDecoder()
            let decodedCart: Cart
            let envelope: BagQuoteEnvelope
            do {
                decodedCart = try decoder.decode(Cart.self, from: payload)
                envelope = try decoder.decode(BagQuoteEnvelope.self, from: payload)
            } catch {
                throw APIError.decoding(error)
            }
            var map: [String: BagGroupQuote] = [:]
            for g in envelope.groups {
                if let q = g.shipping { map[g.brandId] = q }
            }
            cart = decodedCart
            quotes = map
            loadedKey = key
            self.error = nil
        } catch let e as APIError {
            if !e.isCancelled { self.error = e }
        } catch {
            if !(error is CancellationError) { self.error = APIError.network(error) }
        }
    }

    /// Previews only.
    static func preview(cart: Cart?, quotes: [BagGroupQuote]) -> BagQuoteLoader {
        let l = BagQuoteLoader()
        l.cart = cart
        var map: [String: BagGroupQuote] = [:]
        for q in quotes { map[q.brandId] = q }
        l.quotes = map
        l.loadedKey = "preview"
        return l
    }
}

// MARK: - Checkout

/// GET /api/checkout/options.
struct BagCheckoutOptions: Decodable, Sendable {
    /// "off" | "stub" | "test" | "live".
    let mode: String
    /// "paystack" | "bachs" | "stub" | "off".
    let provider: String
    let currencies: [String]
    /// The VAT rate and buyer service fee the server charges (src/lib/charges.ts); an older server
    /// sends none: the defaults.
    let charges: ChargesConfig
    /// Where Yard delivers (DeliveryArea.swift); an older server sends none: Nigeria.
    let deliveryCountries: [String]

    enum CodingKeys: String, CodingKey { case mode, provider, currencies, charges, deliveryCountries }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        mode = c.lenient(.mode, "live")
        provider = c.lenient(.provider, "paystack")
        currencies = c.lenient(.currencies, ["NGN"])
        charges = c.lenient(.charges, ChargesConfig.defaults)
        deliveryCountries = DeliveryArea.countries(from: c.lenientOptional(.deliveryCountries, as: [String].self))
    }

    init(mode: String, provider: String, currencies: [String], charges: ChargesConfig = .defaults, deliveryCountries: [String] = DeliveryArea.defaultCountries) {
        self.mode = mode
        self.provider = provider
        self.currencies = currencies
        self.charges = charges
        self.deliveryCountries = DeliveryArea.countries(from: deliveryCountries)
    }

    /// The options for the bag and product page (no payment state needed), loaded once; nil when they can't load.
    @MainActor
    static func loadShared() async -> BagCheckoutOptions? {
        if let cached { return cached }
        guard let options = try? await APIClient.shared.get("/api/checkout/options", as: BagCheckoutOptions.self) else { return nil }
        cached = options
        return options
    }

    /// The charges config for the bag; the defaults when it can't load.
    @MainActor
    static func loadCharges() async -> ChargesConfig {
        await loadShared()?.charges ?? .defaults
    }

    /// Where Yard delivers; Nigeria when the options can't load (the server refuses anywhere else anyway).
    @MainActor
    static func loadDeliveryCountries() async -> [String] {
        await loadShared()?.deliveryCountries ?? DeliveryArea.defaultCountries
    }

    /// The last options loaded (the checkout refreshes it).
    @MainActor static var cached: BagCheckoutOptions?

    /// The server's PAYMENTS_OFF_MESSAGE (src/server/payments/config.ts); POST /api/checkout answers
    /// 503 with the same words while payments are off.
    static let offMessage = "Payments open soon. Your cart is saved — you can place your order once payments open."
}

/// The server's CheckoutView (named apart from the `CheckoutView` screen).
struct BagCheckout: Decodable, Sendable {
    struct Payment: Decodable, Sendable {
        let id: String
        /// "paystack" | "bachs" | "stub".
        let provider: String
        let status: String
        let authorizationUrl: String?
        /// True for the stub: nothing is charged and the app must say so.
        let stub: Bool
        let message: String?
        /// Only on a verify answer while pending: "abandoned" = left the provider's page without paying.
        let providerStatus: String?

        enum CodingKeys: String, CodingKey { case id, provider, status, authorizationUrl, stub, message, providerStatus }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.lenient(.id, "")
            provider = c.lenient(.provider, "paystack")
            status = c.lenient(.status, "initialized")
            authorizationUrl = c.lenientOptional(.authorizationUrl)
            stub = c.lenient(.stub, false)
            message = c.lenientOptional(.message)
            providerStatus = c.lenientOptional(.providerStatus)
        }
    }

    let id: String
    /// "pending_payment" | "paid" | "failed" | "expired" | "review".
    let status: String
    let currency: String
    /// The pieces after any promo codes.
    let subtotalMinor: Int
    /// What the codes took off (0 without one, or from an older server), and the codes.
    let discountMinor: Int
    let promoCodes: [String]
    let shippingMinor: Int
    /// VAT and Yard's buyer service fee for the whole checkout (0 on older checkouts or servers).
    let vatMinor: Int
    let vatRateBps: Int
    let serviceFeeMinor: Int
    let totalMinor: Int
    let orderIds: [String]
    let failureReason: String?
    let payment: Payment?

    enum CodingKeys: String, CodingKey { case id, status, currency, subtotalMinor, discountMinor, promoCodes, shippingMinor, vatMinor, vatRateBps, serviceFeeMinor, totalMinor, orderIds, failureReason, payment }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        status = c.lenient(.status, "pending_payment")
        currency = c.lenient(.currency, "USD")
        subtotalMinor = c.lenient(.subtotalMinor, 0)
        discountMinor = max(0, c.lenient(.discountMinor, 0))
        promoCodes = c.lenientOptional(.promoCodes, as: PromoCodeList.self)?.codes ?? []
        shippingMinor = c.lenient(.shippingMinor, 0)
        vatMinor = c.lenient(.vatMinor, 0)
        vatRateBps = c.lenient(.vatRateBps, 0)
        serviceFeeMinor = c.lenient(.serviceFeeMinor, 0)
        totalMinor = c.lenient(.totalMinor, 0)
        orderIds = c.lenient(.orderIds, [])
        failureReason = c.lenientOptional(.failureReason)
        payment = c.lenientOptional(.payment)
    }

    var isPending: Bool { status == "pending_payment" }
    /// Paid, or paid and held for review: either way the orders exist and the confirmation explains.
    var isSettled: Bool { status == "paid" || status == "review" }
    var paymentURL: URL? {
        guard let raw = payment?.authorizationUrl, !raw.isEmpty else { return nil }
        return URL(string: raw)
    }
}

/// POST /api/checkout body (startCheckoutBody, strict: nil optionals are left out).
struct BagStartCheckoutBody: Encodable, Sendable {
    struct ShipTo: Encodable, Sendable {
        let name: String
        let line1: String
        let city: String
        let postalCode: String?
        let country: String
        let phone: String?
        /// Exactly what the courier quote sent (`address.lat/lng`), or the held courier price isn't found again.
        var lat: Double? = nil
        var lng: Double? = nil
    }

    struct Choice: Encodable, Sendable {
        let brandId: String
        let service: String
        /// The chosen option's key when it isn't the service itself (a live courier rate, "c:{courier}:{service}").
        let option: String?

        init(brandId: String, service: String, option: String? = nil) {
            self.brandId = brandId
            self.service = service
            self.option = option
        }

        /// The choice for an option: its service, plus its key when that differs.
        init(brandId: String, option o: BagQuoteOption) {
            self.brandId = brandId
            self.service = o.service
            self.option = o.optionKey != o.service ? o.optionKey : nil
        }
    }

    var idempotencyKey: String
    let currency: String
    let shipTo: ShipTo
    let shipping: [Choice]
    var expectedTotalMinor: Int?
    var paymentMethod: String?
    /// The codes that take something off (left out without one: an older server knows no such field).
    var promoCodes: [String]? = nil
}
