import Foundation

// Studio › Shipping: the wire shapes of GET/PUT /api/studio/shipping and
// GET/PUT /api/studio/shipping/courier (website `src/lib/api/contracts/shipping.ts`), and a small
// JSON value so a profile can be sent back with every part this app doesn't edit kept as it came.

// MARK: - JSON value

/// Any JSON value. The shipping profile is kept in this form next to its typed fields, so a save
/// (PUT replaces the whole profile) sends back zones, methods, rate tiers and closures exactly as
/// received, with only the edited fields changed.
enum StudioJSON: Codable, Hashable, Sendable {
    case null
    case bool(Bool)
    case int(Int)
    case double(Double)
    case string(String)
    case array([StudioJSON])
    case object([String: StudioJSON])

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() {
            self = .null
        } else if let v = try? c.decode(Bool.self) {
            self = .bool(v)
        } else if let v = try? c.decode(Int.self) {
            self = .int(v)
        } else if let v = try? c.decode(Double.self) {
            self = .double(v)
        } else if let v = try? c.decode(String.self) {
            self = .string(v)
        } else if let v = try? c.decode([StudioJSON].self) {
            self = .array(v)
        } else {
            self = .object(try c.decode([String: StudioJSON].self))
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let v): try c.encode(v)
        case .int(let v): try c.encode(v)
        case .double(let v): try c.encode(v)
        case .string(let v): try c.encode(v)
        case .array(let v): try c.encode(v)
        case .object(let v): try c.encode(v)
        }
    }

    subscript(key: String) -> StudioJSON? {
        if case .object(let o) = self { return o[key] }
        return nil
    }

    var stringValue: String? {
        if case .string(let v) = self { return v }
        return nil
    }

    var intValue: Int? {
        switch self {
        case .int(let v): return v
        case .double(let v): return v.isFinite && v == v.rounded() ? Int(v) : nil
        default: return nil
        }
    }

    var doubleValue: Double? {
        switch self {
        case .int(let v): return Double(v)
        case .double(let v): return v
        default: return nil
        }
    }

    var boolValue: Bool? {
        if case .bool(let v) = self { return v }
        return nil
    }

    var arrayValue: [StudioJSON]? {
        if case .array(let v) = self { return v }
        return nil
    }

    var objectValue: [String: StudioJSON]? {
        if case .object(let v) = self { return v }
        return nil
    }
}

// MARK: - Shipping profile (GET /api/studio/shipping)

/// `StudioShippingDto`: the typed fields the phone shows, plus the raw zones and closures so a save
/// keeps what isn't edited here.
struct StudioShippingData: Decodable, Equatable, Sendable {
    struct Rate: Equatable, Sendable {
        let minSubtotalMinor: Int
        let amountMinor: Int
    }

    struct Method: Equatable, Sendable {
        /// The method object as received (id, carrierLabel, rates with their ids, and anything newer).
        let raw: [String: StudioJSON]
        /// standard | express | pickup.
        let service: String
        let label: String
        let enabled: Bool
        let transitMin: Int
        let transitMax: Int
        let rates: [Rate]
    }

    struct Zone: Equatable, Sendable {
        let raw: [String: StudioJSON]
        let name: String
        /// domestic | regional | international | custom.
        let kind: String
        /// Market codes; "*" = everywhere no other zone covers.
        let countries: [String]
        let enabled: Bool
        let methods: [Method]
    }

    struct Closure: Equatable, Sendable {
        let dateFrom: String
        let dateTo: String
        let reason: String?
    }

    struct Holiday: Equatable, Sendable {
        let date: String
        let name: String
        let estimated: Bool
    }

    struct PickupOption: Equatable, Sendable {
        let id: String
        let name: String
        let area: String
    }

    let brandName: String
    /// The profile's currency (prices are in it, minor units).
    let currency: String
    let originCountry: String
    let originCity: String
    let timeZone: String
    let handlingMin: Int
    let handlingMax: Int
    let cutoffLocal: String
    /// bit0 = Monday … bit6 = Sunday.
    let workdays: Int
    let localPickup: Bool
    let pickupLocationId: String?
    let updatedAt: String
    /// Nil until a brand member saves (the starter values stand until then).
    let updatedBy: String?
    let zones: [Zone]
    let closures: [Closure]
    /// The closures as received (sent back unchanged: they're edited on the website).
    let rawClosures: [StudioJSON]
    let holidays: [Holiday]
    let pickupOptions: [PickupOption]
    let providerLabel: String?

    init(from decoder: Decoder) throws {
        try self.init(json: try StudioJSON(from: decoder))
    }

    init(json: StudioJSON) throws {
        guard let profile = json["profile"]?.objectValue else {
            throw DecodingError.dataCorrupted(DecodingError.Context(codingPath: [], debugDescription: "No shipping profile."))
        }
        func text(_ key: String, _ fallback: String = "") -> String { profile[key]?.stringValue ?? fallback }
        brandName = json["brand"]?["name"]?.stringValue ?? ""
        currency = profile["currency"]?.stringValue ?? json["brand"]?["currency"]?.stringValue ?? "NGN"
        originCountry = text("originCountry", "NG")
        originCity = text("originCity")
        timeZone = text("timeZone", "Africa/Lagos")
        handlingMin = profile["handlingMin"]?.intValue ?? 1
        handlingMax = profile["handlingMax"]?.intValue ?? 3
        cutoffLocal = text("cutoffLocal", "14:00")
        workdays = profile["workdays"]?.intValue ?? 31
        localPickup = profile["localPickup"]?.boolValue ?? false
        pickupLocationId = profile["pickupLocationId"]?.stringValue
        updatedAt = text("updatedAt")
        updatedBy = profile["updatedBy"]?.stringValue
        zones = (json["zones"]?.arrayValue ?? []).compactMap { z -> Zone? in
            guard let raw = z.objectValue else { return nil }
            let methods = (raw["methods"]?.arrayValue ?? []).compactMap { m -> Method? in
                guard let mr = m.objectValue else { return nil }
                let rates = (mr["rates"]?.arrayValue ?? []).compactMap { r -> Rate? in
                    guard let min = r["minSubtotalMinor"]?.intValue, let amount = r["amountMinor"]?.intValue else { return nil }
                    return Rate(minSubtotalMinor: min, amountMinor: amount)
                }
                return Method(
                    raw: mr,
                    service: mr["service"]?.stringValue ?? "standard",
                    label: mr["label"]?.stringValue ?? "",
                    enabled: mr["enabled"]?.boolValue ?? false,
                    transitMin: mr["transitMin"]?.intValue ?? 0,
                    transitMax: mr["transitMax"]?.intValue ?? 0,
                    rates: rates
                )
            }
            return Zone(
                raw: raw,
                name: raw["name"]?.stringValue ?? "",
                kind: raw["kind"]?.stringValue ?? "custom",
                countries: (raw["countries"]?.arrayValue ?? []).compactMap { $0.stringValue },
                enabled: raw["enabled"]?.boolValue ?? false,
                methods: methods
            )
        }
        let closureList: [StudioJSON] = json["closures"]?.arrayValue ?? []
        rawClosures = closureList
        closures = closureList.compactMap { c -> Closure? in
            guard let from = c["dateFrom"]?.stringValue, let to = c["dateTo"]?.stringValue else { return nil }
            return Closure(dateFrom: from, dateTo: to, reason: c["reason"]?.stringValue)
        }
        holidays = (json["holidays"]?.arrayValue ?? []).compactMap { h -> Holiday? in
            guard let date = h["date"]?.stringValue, let name = h["name"]?.stringValue else { return nil }
            return Holiday(date: date, name: name, estimated: h["estimated"]?.boolValue ?? false)
        }
        pickupOptions = (json["pickupOptions"]?.arrayValue ?? []).compactMap { p -> PickupOption? in
            guard let id = p["id"]?.stringValue else { return nil }
            return PickupOption(id: id, name: p["name"]?.stringValue ?? "", area: p["area"]?.stringValue ?? "")
        }
        providerLabel = json["provider"]?["label"]?.stringValue
    }
}

// MARK: - Courier pickup (GET/PUT /api/studio/shipping/courier)

/// `CourierSettingsDto`.
struct StudioCourierSettings: Decodable, Equatable, Sendable {
    struct Provider: Decodable, Equatable, Sendable {
        let id: String
        let label: String
        let sandbox: Bool

        init(id: String, label: String, sandbox: Bool) {
            self.id = id
            self.label = label
            self.sandbox = sandbox
        }

        enum CodingKeys: String, CodingKey { case id, label, sandbox }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.lenient(.id, "")
            label = c.lenient(.label, "the courier service")
            sandbox = c.lenient(.sandbox, false)
        }
    }

    struct CityPoint: Decodable, Equatable, Sendable {
        let id: String
        let city: String
        let address: String

        init(id: String, city: String, address: String) {
            self.id = id
            self.city = city
            self.address = address
        }

        enum CodingKeys: String, CodingKey { case id, city, address }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.lenient(.id, "")
            city = c.lenient(.city, "")
            address = c.lenient(.address, "")
        }
    }

    struct Saved: Decodable, Equatable, Sendable {
        var contactName: String
        var phone: String
        var email: String
        var address: String
        var city: String
        var state: String
        var country: String
        var parcelWeightGrams: Int
        var parcelLengthCm: Int
        var parcelWidthCm: Int
        var parcelHeightCm: Int
        var lat: Double?
        var lng: Double?
        var verified: Bool
        var formattedAddress: String?
        var verifiedAt: String?
        var updatedAt: String
        /// brand | yard | link | city_default ("city_default": Yard's city pickup point's details, not the brand's).
        var source: String
        var cityPoint: CityPoint?

        init(contactName: String, phone: String, email: String, address: String, city: String, state: String, country: String, parcelWeightGrams: Int, parcelLengthCm: Int, parcelWidthCm: Int, parcelHeightCm: Int, lat: Double? = nil, lng: Double? = nil, verified: Bool = false, formattedAddress: String? = nil, verifiedAt: String? = nil, updatedAt: String = "", source: String = "brand", cityPoint: CityPoint? = nil) {
            self.contactName = contactName
            self.phone = phone
            self.email = email
            self.address = address
            self.city = city
            self.state = state
            self.country = country
            self.parcelWeightGrams = parcelWeightGrams
            self.parcelLengthCm = parcelLengthCm
            self.parcelWidthCm = parcelWidthCm
            self.parcelHeightCm = parcelHeightCm
            self.lat = lat
            self.lng = lng
            self.verified = verified
            self.formattedAddress = formattedAddress
            self.verifiedAt = verifiedAt
            self.updatedAt = updatedAt
            self.source = source
            self.cityPoint = cityPoint
        }

        enum CodingKeys: String, CodingKey {
            case contactName, phone, email, address, city, state, country, parcelWeightGrams, parcelLengthCm, parcelWidthCm, parcelHeightCm, lat, lng, verified, formattedAddress, verifiedAt, updatedAt, source, cityPoint
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            contactName = c.lenient(.contactName, "")
            phone = c.lenient(.phone, "")
            email = c.lenient(.email, "")
            address = c.lenient(.address, "")
            city = c.lenient(.city, "")
            state = c.lenient(.state, "")
            country = c.lenient(.country, "")
            parcelWeightGrams = c.lenient(.parcelWeightGrams, 500)
            parcelLengthCm = c.lenient(.parcelLengthCm, 30)
            parcelWidthCm = c.lenient(.parcelWidthCm, 25)
            parcelHeightCm = c.lenient(.parcelHeightCm, 10)
            lat = c.lenientOptional(.lat)
            lng = c.lenientOptional(.lng)
            verified = c.lenient(.verified, false)
            formattedAddress = c.lenientOptional(.formattedAddress)
            verifiedAt = c.lenientOptional(.verifiedAt)
            updatedAt = c.lenient(.updatedAt, "")
            source = c.lenient(.source, "brand")
            cityPoint = c.lenientOptional(.cityPoint)
        }
    }

    /// A courier aggregator is connected on this deployment.
    var available: Bool
    var provider: Provider?
    /// Courier rates are offered only in this currency and from these countries.
    var currency: String
    var originCountries: [String]
    var settings: Saved?
    /// Why shoppers don't see courier rates for this brand yet, when they don't.
    var blocker: String?
    /// ready | city_default | no_profile | no_pickup | unverified | outside_area | couriers_off.
    var readiness: String?
    /// After a save: the address was saved but couldn't be verified yet.
    var notice: String?

    init(available: Bool, provider: Provider?, currency: String, originCountries: [String], settings: Saved?, blocker: String?, readiness: String?, notice: String? = nil) {
        self.available = available
        self.provider = provider
        self.currency = currency
        self.originCountries = originCountries
        self.settings = settings
        self.blocker = blocker
        self.readiness = readiness
        self.notice = notice
    }

    enum CodingKeys: String, CodingKey { case available, provider, currency, originCountries, settings, blocker, readiness, notice }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        available = c.lenient(.available, false)
        provider = c.lenientOptional(.provider)
        currency = c.lenient(.currency, "NGN")
        originCountries = c.lenient(.originCountries, [String]())
        settings = c.lenientOptional(.settings)
        blocker = c.lenientOptional(.blocker)
        readiness = c.lenientOptional(.readiness)
        notice = c.lenientOptional(.notice)
    }
}

/// `courierSettingsBody` (strict on the server: only these keys). `state`, `lat` and `lng` are left
/// out when nil; `contactName` is "" to use the brand owner's name, `email` "" the brand's account email.
struct StudioCourierBody: Encodable, Equatable, Sendable {
    let contactName: String
    let phone: String
    let email: String
    let address: String
    let city: String
    let state: String?
    let country: String
    let parcelWeightGrams: Int
    let parcelLengthCm: Int
    let parcelWidthCm: Int
    let parcelHeightCm: Int
    let lat: Double?
    let lng: Double?

    enum CodingKeys: String, CodingKey {
        case contactName, phone, email, address, city, state, country, parcelWeightGrams, parcelLengthCm, parcelWidthCm, parcelHeightCm, lat, lng
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(contactName, forKey: .contactName)
        try c.encode(phone, forKey: .phone)
        try c.encode(email, forKey: .email)
        try c.encode(address, forKey: .address)
        try c.encode(city, forKey: .city)
        try c.encodeIfPresent(state, forKey: .state)
        try c.encode(country, forKey: .country)
        try c.encode(parcelWeightGrams, forKey: .parcelWeightGrams)
        try c.encode(parcelLengthCm, forKey: .parcelLengthCm)
        try c.encode(parcelWidthCm, forKey: .parcelWidthCm)
        try c.encode(parcelHeightCm, forKey: .parcelHeightCm)
        // Both or neither (the server's bothOrNeither rule).
        if let lat, let lng {
            try c.encode(lat, forKey: .lat)
            try c.encode(lng, forKey: .lng)
        }
    }
}

// MARK: - API

extension StudioAPI {
    /// GET /api/studio/shipping (any member). 404 "Shipping isn't set up for this brand yet." when
    /// the brand has no profile.
    static func shipping() async throws -> StudioShippingData {
        try await APIClient.shared.get("/api/studio/shipping", as: StudioShippingData.self)
    }

    /// PUT /api/studio/shipping (shipping.manage): replaces the whole profile; answers the new one.
    static func saveShipping(_ body: StudioJSON) async throws -> StudioShippingData {
        try await APIClient.shared.put("/api/studio/shipping", body: body, as: StudioShippingData.self)
    }

    /// GET /api/studio/shipping/courier (any member).
    static func courierSettings() async throws -> StudioCourierSettings {
        try await APIClient.shared.get("/api/studio/shipping/courier", as: StudioCourierSettings.self)
    }

    /// PUT /api/studio/shipping/courier (shipping.manage): saves and, with a courier connected,
    /// verifies the pickup address. A refusal is a 400 on `address` (the address is saved, unverified).
    static func saveCourierSettings(_ body: StudioCourierBody) async throws -> StudioCourierSettings {
        try await APIClient.shared.put("/api/studio/shipping/courier", body: body, as: StudioCourierSettings.self)
    }
}
