import Foundation

// The pure rules behind Studio › Shipping (unit-tested), mirroring the website:
//  - courier pickup: `courier-pickup.tsx` (draft, toBody, the location fill) and the contract's
//    PICKUP_NAME_RE;
//  - the readiness banner: `courier-ready-banner.tsx`;
//  - the shipping profile: `model.ts` (fromDto, validate, toBody), with every part this app doesn't
//    edit sent back as it came.

enum StudioPermissionShipping {
    static let manage = "shipping.manage"
}

// MARK: - Courier pickup

/// The pickup form's fields as typed. `lat`/`lng`: the pickup point (from "Use my current location",
/// or saved), sent with the address; `geoCity` is the city they belong to.
struct StudioCourierDraft: Equatable, Sendable {
    var contactName: String = ""
    var phone: String = ""
    var email: String = ""
    var address: String = ""
    var city: String = ""
    var state: String = ""
    var country: String = "NG"
    var weight: String = "0.5"
    var length: String = "30"
    var width: String = "25"
    var height: String = "10"
    var lat: Double? = nil
    var lng: Double? = nil
    var geoCity: String? = nil

    /// The saved values (website `toDraft`). On Yard's city pickup point the saved details are Yard's
    /// office: the brand starts from empty fields (the parcel stays).
    static func from(_ d: StudioCourierSettings?) -> StudioCourierDraft {
        var draft = StudioCourierDraft()
        let saved = d?.settings
        let own = saved?.source == "city_default" ? nil : saved
        draft.country = own?.country ?? d?.originCountries.first ?? "NG"
        if draft.country.isEmpty { draft.country = d?.originCountries.first ?? "NG" }
        if let s = own {
            draft.contactName = s.contactName
            draft.phone = s.phone
            draft.email = s.email
            draft.address = s.address
            draft.city = s.city
            draft.state = s.state
            if let lat = s.lat, let lng = s.lng {
                draft.lat = lat
                draft.lng = lng
                draft.geoCity = s.city
            }
        }
        if let s = saved {
            draft.weight = StudioCourierRules.kgText(grams: s.parcelWeightGrams)
            draft.length = String(s.parcelLengthCm)
            draft.width = String(s.parcelWidthCm)
            draft.height = String(s.parcelHeightCm)
        }
        return draft
    }

    /// Drops the coordinates once the address is no longer where they were taken (website `keepCoords`).
    func keepingCoords() -> StudioCourierDraft {
        guard lat != nil, lng != nil else { return self }
        if AddressLocate.keepsCoords(geoCity: geoCity, city: city, line1: address) { return self }
        var next = self
        next.lat = nil
        next.lng = nil
        next.geoCity = nil
        return next
    }
}

enum StudioCourierRules {
    /// The contract's PICKUP_NAME_RE: a first and last name, letters (any script), apostrophes,
    /// hyphens and dots, at least two words.
    static let namePattern = "^\\p{L}[\\p{L}'’.-]*(?:\\s+\\p{L}[\\p{L}'’.-]*)+$"
    static let nameError = "Enter the contact's first and last name, letters only (e.g. Ada Okafor). Not the shop's name."
    static let nameHint = "A person's first and last name, e.g. Ada Okafor. Put the shop or building in the address."
    static let emailHint = "Leave empty to use the brand's account email."

    static func isPersonName(_ raw: String) -> Bool {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return false }
        return s.range(of: namePattern, options: .regularExpression) != nil
    }

    static func isPhone(_ raw: String) -> Bool {
        raw.trimmingCharacters(in: .whitespacesAndNewlines).range(of: "^\\+?[0-9 ()-]{6,24}$", options: .regularExpression) != nil
    }

    static func isEmail(_ raw: String) -> Bool {
        raw.trimmingCharacters(in: .whitespacesAndNewlines).range(of: "^\\S+@\\S+\\.\\S+$", options: .regularExpression) != nil
    }

    /// "0.5" → 500 g ("," as the decimal mark too); nil when it isn't 0.01–70 kg.
    static func grams(fromKg raw: String) -> Int? {
        let text = raw.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
        guard !text.isEmpty, let kg = Double(text), kg.isFinite, kg >= 0.01, kg <= 70 else { return nil }
        return Int((kg * 1000).rounded())
    }

    /// 500 → "0.5", 1000 → "1", 1250 → "1.25", 10 → "0.01" (the website's `String(g / 1000)`).
    static func kgText(grams: Int) -> String {
        let whole = grams / 1000
        let rest = abs(grams % 1000)
        guard rest != 0 else { return String(whole) }
        var fraction = String(format: "%03d", rest)
        while fraction.hasSuffix("0") { fraction.removeLast() }
        return "\(whole).\(fraction)"
    }

    /// A whole centimetre count from 1 to 300.
    static func centimetres(_ raw: String) -> Int? {
        let t = raw.trimmingCharacters(in: .whitespaces)
        guard !t.isEmpty, t.allSatisfy({ $0.isASCII && $0.isNumber }), let n = Int(t), (1...300).contains(n) else { return nil }
        return n
    }

    /// The body to PUT, or the fields to fix (website `toBody`). Error keys are the body's field
    /// names, plus "dims" for the box size.
    static func body(_ d: StudioCourierDraft) -> (body: StudioCourierBody?, errors: [String: String]) {
        var errors: [String: String] = [:]
        let name = d.contactName.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty {
            errors["contactName"] = "Add a contact name."
        } else if !isPersonName(name) {
            errors["contactName"] = nameError
        }
        if !isPhone(d.phone) { errors["phone"] = "Enter a phone number the courier can call." }
        let email = d.email.trimmingCharacters(in: .whitespacesAndNewlines)
        if !email.isEmpty && !isEmail(email) { errors["email"] = "Enter an email address." }
        let address = d.address.trimmingCharacters(in: .whitespacesAndNewlines)
        if address.count < 5 { errors["address"] = "Add the street address." }
        let city = d.city.trimmingCharacters(in: .whitespacesAndNewlines)
        if city.isEmpty { errors["city"] = "Add the city." }
        let grams = grams(fromKg: d.weight)
        if grams == nil { errors["parcelWeightGrams"] = "Use a weight from 0.01 to 70 kg." }
        let l = centimetres(d.length)
        let w = centimetres(d.width)
        let h = centimetres(d.height)
        if l == nil || w == nil || h == nil { errors["dims"] = "Use whole centimetres from 1 to 300." }
        guard errors.isEmpty, let grams, let l, let w, let h else { return (nil, errors) }
        let state = d.state.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasPoint = d.lat != nil && d.lng != nil
        return (StudioCourierBody(
            contactName: name,
            phone: d.phone.trimmingCharacters(in: .whitespacesAndNewlines),
            email: email,
            address: address,
            city: city,
            state: state.isEmpty ? nil : state,
            country: d.country,
            parcelWeightGrams: grams,
            parcelLengthCm: l,
            parcelWidthCm: w,
            parcelHeightCm: h,
            lat: hasPoint ? d.lat : nil,
            lng: hasPoint ? d.lng : nil
        ), [:])
    }

    /// The form's field for a server field error: the body's names, the three box sides as "dims".
    /// Anything else (lat/lng) is nil: show it with the error message.
    static func formField(forServerField key: String) -> String? {
        switch key {
        case "contactName", "phone", "email", "address", "city", "state", "country", "parcelWeightGrams": return key
        case "parcelLengthCm", "parcelWidthCm", "parcelHeightCm": return "dims"
        default: return nil
        }
    }

    /// Server field errors (400 `fields`) keyed by the form's fields, and the ones no field shows.
    static func fieldErrors(_ fields: [String: String]) -> (fields: [String: String], other: [String]) {
        var mapped: [String: String] = [:]
        var other: [String] = []
        for key in fields.keys.sorted() {
            guard let message = fields[key] else { continue }
            if let f = formField(forServerField: key) {
                if mapped[f] == nil { mapped[f] = message }
            } else {
                other.append(message)
            }
        }
        return (mapped, other)
    }

    /// "Use my current location" (website `fill` in courier-pickup.tsx): a place in another country
    /// fills nothing; otherwise the empty street, city and state are filled, and the point goes with
    /// the address while its city is the found one.
    static func fill(_ fix: GeoFix, into draft: StudioCourierDraft) -> (draft: StudioCourierDraft, result: LocateFill) {
        let a = fix.address
        if let found = a.country, found != draft.country {
            return (draft, .refused(message: "Your location is outside \(countryName(draft.country)), where couriers collect. Type the pickup address instead."))
        }
        let filled = AddressLocate.fillEmpty([
            AddressLocate.Field(key: "address", label: "Street address", current: draft.address, next: a.line1),
            AddressLocate.Field(key: "city", label: "City", current: draft.city, next: a.city),
            AddressLocate.Field(key: "state", label: "State", current: draft.state, next: a.region),
        ], approximate: a.approximate)
        var next = draft
        if let v = filled.values["address"] { next.address = v }
        if let v = filled.values["city"] { next.city = v }
        if let v = filled.values["state"] { next.state = v }
        var samePlace = true
        if let foundCity = a.city {
            samePlace = next.city.trimmingCharacters(in: .whitespaces).lowercased() == foundCity.trimmingCharacters(in: .whitespaces).lowercased()
        }
        if samePlace {
            next.lat = fix.lat
            next.lng = fix.lng
            next.geoCity = next.city
        }
        let message = samePlace ? filled.message : "\(filled.message) Your location is in another city, so it isn't sent with this address."
        return (next, .filled(values: filled.values, keepsCoords: samePlace, geoCity: next.city, message: message))
    }

    /// Market names (the website's `countries`), else the code.
    static func countryName(_ code: String) -> String {
        BagMarkets.countries.first { $0.code == code.uppercased() }?.name ?? code
    }

    /// The pickup's status tag: Yard's city point, Verified, Not verified, Not set.
    enum Status: Equatable {
        case cityPoint(String)
        case verified
        case unverified
        case notSet
    }

    static func status(_ d: StudioCourierSettings) -> Status {
        guard let s = d.settings else { return .notSet }
        if let point = s.cityPoint { return .cityPoint(point.city) }
        return s.verified ? .verified : .unverified
    }

    /// Admin's words for each readiness (lib/courier-readiness.ts `courierReadinessLabels`).
    static func readinessLabel(_ readiness: String?, cityPoint: String? = nil) -> String? {
        switch readiness {
        case "ready": return "Ready"
        case "city_default": return cityPoint.map { "Using \($0) pickup point" } ?? "Using city pickup point"
        case "no_profile": return "No shipping settings"
        case "no_pickup": return "No pickup address"
        case "unverified": return "Address not verified"
        case "outside_area": return "Ships from outside provider area"
        case "couriers_off": return "Couriers off"
        default: return nil
        }
    }
}

// MARK: - Readiness banner

/// What Studio Home and Orders show above their content (website `CourierReadyBanner`).
enum StudioCourierBannerKind: Equatable {
    /// "Add your pickup address so shoppers get live courier prices at checkout." `detail` is the
    /// blocker sentence (empty for no_pickup).
    case needsAddress(detail: String)
    /// Live prices are on from Yard's city point: a softer ask for the brand's exact spot.
    case cityPoint(city: String, address: String)

    /// Only states a pickup address fixes (no pickup, not verified, no shipping settings), or Yard's
    /// city point; never "ready", "couriers off" or "outside the provider's area".
    static func pick(_ d: StudioCourierSettings?) -> StudioCourierBannerKind? {
        guard let d, d.available, let readiness = d.readiness else { return nil }
        if readiness == "city_default", let point = d.settings?.cityPoint {
            return .cityPoint(city: point.city, address: point.address)
        }
        let fixable: Set<String> = ["no_pickup", "unverified", "no_profile"]
        guard let blocker = d.blocker, !blocker.isEmpty, fixable.contains(readiness) else { return nil }
        return .needsAddress(detail: readiness == "no_pickup" ? "" : blocker)
    }
}

// MARK: - Shipping profile

/// One delivery method as the phone edits it (Standard / Express; Pickup is shown only).
struct StudioShippingMethodForm: Equatable, Sendable {
    let service: String
    var label: String
    var enabled: Bool
    var transitMin: String
    var transitMax: String
    /// The price for any order (the rate from 0), in the brand's currency as typed.
    var price: String
    /// "Free over" (Standard): the lowest free tier, empty for none.
    var freeOver: String
    /// Price tiers this form doesn't show (kept as they are).
    let otherTiers: Int
}

struct StudioShippingZoneForm: Equatable, Sendable {
    var name: String
    let kind: String
    let countries: [String]
    var enabled: Bool
    var methods: [StudioShippingMethodForm]
}

/// What the phone edits of a shipping profile (website `ShippingForm`, without closures).
struct StudioShippingForm: Equatable, Sendable {
    var originCountry: String
    var originCity: String
    var handlingMin: String
    var handlingMax: String
    var cutoffLocal: String
    var workdays: Int
    var localPickup: Bool
    var pickupLocationId: String?
    var zones: [StudioShippingZoneForm]
}

enum StudioShippingRules {
    static let days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

    static func serviceName(_ service: String) -> String {
        switch service {
        case "standard": return "Standard"
        case "express": return "Express"
        case "pickup": return "Pickup"
        default: return service.capitalized
        }
    }

    /// The base rate (from 0), the lowest free tier, and the rest (website `fromDto`).
    static func split(_ rates: [StudioShippingData.Rate]) -> (base: StudioShippingData.Rate?, free: StudioShippingData.Rate?, others: [StudioShippingData.Rate]) {
        let base = rates.first { $0.minSubtotalMinor == 0 }
        let free = rates.filter { $0.amountMinor == 0 && $0.minSubtotalMinor > 0 }.min { $0.minSubtotalMinor < $1.minSubtotalMinor }
        let others = rates.filter { $0 != base && $0 != free }
        return (base, free, others)
    }

    /// Minor units as a price field shows them: 450000 NGN → "4500", 1250 USD → "12.5", 1205 → "12.05".
    static func inputText(minor: Int, currency: String) -> String {
        let digits = StudioMoney.fractionDigits(currency)
        guard digits > 0 else { return String(minor) }
        var scale = 1
        for _ in 0..<digits { scale *= 10 }
        let whole = minor / scale
        let rest = abs(minor % scale)
        guard rest != 0 else { return String(whole) }
        var fraction = String(rest)
        while fraction.count < digits { fraction = "0" + fraction }
        while fraction.hasSuffix("0") { fraction.removeLast() }
        return "\(whole).\(fraction)"
    }

    static func form(from d: StudioShippingData) -> StudioShippingForm {
        StudioShippingForm(
            originCountry: d.originCountry,
            originCity: d.originCity,
            handlingMin: String(d.handlingMin),
            handlingMax: String(d.handlingMax),
            cutoffLocal: d.cutoffLocal,
            workdays: d.workdays,
            localPickup: d.localPickup,
            pickupLocationId: d.pickupLocationId,
            zones: d.zones.map { (z: StudioShippingData.Zone) -> StudioShippingZoneForm in
                StudioShippingZoneForm(
                    name: z.name,
                    kind: z.kind,
                    countries: z.countries,
                    enabled: z.enabled,
                    methods: z.methods.map { (m: StudioShippingData.Method) -> StudioShippingMethodForm in
                        let parts = split(m.rates)
                        return StudioShippingMethodForm(
                            service: m.service,
                            label: m.label,
                            enabled: m.enabled,
                            transitMin: String(m.transitMin),
                            transitMax: String(m.transitMax),
                            price: inputText(minor: parts.base?.amountMinor ?? 0, currency: d.currency),
                            freeOver: parts.free.map { inputText(minor: $0.minSubtotalMinor, currency: d.currency) } ?? "",
                            otherTiers: parts.others.count
                        )
                    }
                )
            }
        )
    }

    private static func whole(_ s: String) -> Int? {
        let t = s.trimmingCharacters(in: .whitespaces)
        guard !t.isEmpty, t.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
        return Int(t)
    }

    static func isCutoff(_ s: String) -> Bool {
        s.range(of: "^([01]\\d|2[0-3]):[0-5]\\d$", options: .regularExpression) != nil
    }

    /// Field errors keyed by the body's paths (website `validate`, for the fields edited here).
    static func validate(_ f: StudioShippingForm, currency: String) -> [String: String] {
        var e: [String: String] = [:]
        if f.originCity.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { e["originCity"] = "Enter the city you ship from." }
        let hMin = whole(f.handlingMin)
        let hMax = whole(f.handlingMax)
        if hMin == nil || (hMin ?? 0) > 30 { e["handlingMin"] = "Use 0 to 30 business days." }
        if hMax == nil || (hMax ?? 0) > 30 {
            e["handlingMax"] = "Use 0 to 30 business days."
        } else if let hMin, let hMax, hMin > hMax {
            e["handlingMax"] = "The longest time can't be shorter than the shortest."
        }
        if !isCutoff(f.cutoffLocal) { e["cutoffLocal"] = "Use a time like 14:00." }
        if f.workdays & 127 == 0 { e["workdays"] = "Choose at least one day." }
        if f.localPickup && f.pickupLocationId == nil { e["pickupLocationId"] = "Choose the store or showroom shoppers collect from." }
        if !f.zones.contains(where: { $0.enabled }) { e["zones"] = "Turn on at least one zone, or shoppers can't check out." }
        var names: Set<String> = []
        for (i, z) in f.zones.enumerated() {
            let name = z.name.trimmingCharacters(in: .whitespacesAndNewlines)
            if name.isEmpty {
                e["zones.\(i).name"] = "Name the zone."
            } else if name.count > 40 {
                e["zones.\(i).name"] = "Keep it to 40 characters."
            } else if names.contains(name.lowercased()) {
                e["zones.\(i).name"] = "Another zone has this name."
            }
            names.insert(name.lowercased())
            if z.enabled && !z.methods.contains(where: { $0.enabled && $0.service != "pickup" }) {
                e["zones.\(i).methods"] = "Turn on Standard or Express, or turn the zone off."
            }
            for (k, m) in z.methods.enumerated() where m.service != "pickup" {
                let at = "zones.\(i).methods.\(k)"
                let label = m.label.trimmingCharacters(in: .whitespacesAndNewlines)
                if label.isEmpty { e["\(at).label"] = "Give it a name." } else if label.count > 40 { e["\(at).label"] = "Keep it to 40 characters." }
                let tMin = whole(m.transitMin)
                let tMax = whole(m.transitMax)
                if tMin == nil || (tMin ?? 0) > 60 { e["\(at).transitMin"] = "Use 0 to 60 days." }
                if tMax == nil || (tMax ?? 0) > 60 {
                    e["\(at).transitMax"] = "Use 0 to 60 days."
                } else if let tMin, let tMax, tMin > tMax {
                    e["\(at).transitMax"] = "The longest time can't be shorter than the shortest."
                }
                if StudioMoney.minor(from: m.price, currency: currency) == nil { e["\(at).price"] = "Enter a price in \(currency), or 0 for free." }
                if !m.freeOver.trimmingCharacters(in: .whitespaces).isEmpty {
                    let t = StudioMoney.minor(from: m.freeOver, currency: currency)
                    if t == nil || t == 0 { e["\(at).freeOver"] = "Enter an order amount in \(currency), or leave it empty." }
                }
            }
        }
        return e
    }

    private static func rate(_ min: Int, _ amount: Int) -> StudioJSON {
        .object(["minSubtotalMinor": .int(min), "amountMinor": .int(amount)])
    }

    /// A method's rates after an edit. Unchanged price and "free over": the rates exactly as
    /// received. Otherwise the base rate and the free tier are updated in place (ids kept) and every
    /// other tier is kept, except one starting at the new free amount (website `toBody`).
    static func rates(raw: [StudioJSON], price: Int, freeOver: Int?) -> [StudioJSON] {
        let typed: [(json: StudioJSON, rate: StudioShippingData.Rate?)] = raw.map { r in
            if let min = r["minSubtotalMinor"]?.intValue, let amount = r["amountMinor"]?.intValue {
                return (r, StudioShippingData.Rate(minSubtotalMinor: min, amountMinor: amount))
            }
            return (r, nil)
        }
        let parts = split(typed.compactMap { $0.rate })
        if let base = parts.base, base.amountMinor == price, parts.free?.minSubtotalMinor == freeOver {
            return raw
        }
        let baseIndex = typed.firstIndex { $0.rate != nil && $0.rate == parts.base }
        let freeIndex = typed.firstIndex { $0.rate != nil && $0.rate == parts.free }
        var out: [StudioJSON] = []
        if let i = baseIndex, case .object(var o) = typed[i].json {
            o["amountMinor"] = .int(price)
            out.append(.object(o))
        } else {
            out.append(rate(0, price))
        }
        if let t = freeOver {
            if let i = freeIndex, case .object(var o) = typed[i].json {
                o["minSubtotalMinor"] = .int(t)
                out.append(.object(o))
            } else {
                out.append(rate(t, 0))
            }
        }
        for (i, entry) in typed.enumerated() where i != baseIndex && i != freeIndex {
            let min = entry.rate?.minSubtotalMinor
            if min == 0 { continue }
            if let t = freeOver, min == t { continue }
            out.append(entry.json)
        }
        return out
    }

    /// The PUT /api/studio/shipping body: the edited fields over the profile as received. Zones,
    /// methods, rates and closures go back with every key they came with (ids, carrier labels,
    /// tiers, anything newer); the top level carries only the body's own keys (the server refuses
    /// others, like `timeZone` or `updatedAt`).
    static func body(_ f: StudioShippingForm, data d: StudioShippingData) -> StudioJSON {
        var zones: [StudioJSON] = []
        for (i, zone) in d.zones.enumerated() {
            var z = zone.raw
            let edit: StudioShippingZoneForm? = i < f.zones.count ? f.zones[i] : nil
            if let edit {
                z["name"] = .string(edit.name.trimmingCharacters(in: .whitespacesAndNewlines))
                z["enabled"] = .bool(edit.enabled)
            }
            var methods: [StudioJSON] = []
            for (k, method) in zone.methods.enumerated() {
                var m = method.raw
                let me: StudioShippingMethodForm? = (edit != nil && k < edit!.methods.count) ? edit!.methods[k] : nil
                if method.service == "pickup" {
                    // Pickup follows Dispatch's one switch (the server applies the same rule).
                    m["enabled"] = .bool(f.localPickup)
                } else if let me {
                    m["label"] = .string(me.label.trimmingCharacters(in: .whitespacesAndNewlines))
                    m["enabled"] = .bool(me.enabled)
                    m["transitMin"] = .int(whole(me.transitMin) ?? method.transitMin)
                    m["transitMax"] = .int(whole(me.transitMax) ?? method.transitMax)
                    let price = StudioMoney.minor(from: me.price, currency: d.currency) ?? 0
                    let freeText = me.freeOver.trimmingCharacters(in: .whitespaces)
                    let free: Int? = freeText.isEmpty ? nil : StudioMoney.minor(from: freeText, currency: d.currency)
                    m["rates"] = .array(rates(raw: method.raw["rates"]?.arrayValue ?? [], price: price, freeOver: (free ?? 0) > 0 ? free : nil))
                }
                methods.append(.object(m))
            }
            z["methods"] = .array(methods)
            zones.append(.object(z))
        }
        return .object([
            "originCountry": .string(f.originCountry),
            "originCity": .string(f.originCity.trimmingCharacters(in: .whitespacesAndNewlines)),
            "handlingMin": .int(whole(f.handlingMin) ?? d.handlingMin),
            "handlingMax": .int(whole(f.handlingMax) ?? d.handlingMax),
            "cutoffLocal": .string(f.cutoffLocal),
            "workdays": .int(f.workdays),
            "localPickup": .bool(f.localPickup),
            "pickupLocationId": f.pickupLocationId.map { StudioJSON.string($0) } ?? .null,
            "zones": .array(zones),
            "closures": .array(d.rawClosures),
        ])
    }

    /// The field a server error belongs to on the phone: the edited paths as they are; a method's
    /// rates or tiers → its price; a zone's countries or kind → its name. Nil: a part edited on the
    /// website (closures) — shown with the error message.
    static func formField(forServerField key: String) -> String? {
        let top: Set<String> = ["originCountry", "originCity", "handlingMin", "handlingMax", "cutoffLocal", "workdays", "localPickup", "pickupLocationId", "zones"]
        if top.contains(key) { return key == "localPickup" ? "pickupLocationId" : key }
        let parts = key.split(separator: ".").map(String.init)
        guard parts.count >= 3, parts[0] == "zones", let i = Int(parts[1]) else { return nil }
        if parts[2] == "methods" {
            if parts.count == 3 { return "zones.\(i).methods" }
            guard let k = Int(parts[3]) else { return "zones.\(i).methods" }
            let at = "zones.\(i).methods.\(k)"
            guard parts.count >= 5 else { return "\(at).label" }
            switch parts[4] {
            case "label", "transitMin", "transitMax", "freeOver", "price": return "\(at).\(parts[4])"
            case "rates": return "\(at).price"
            default: return "\(at).label"
            }
        }
        return "zones.\(i).name"
    }

    static func fieldErrors(_ fields: [String: String]) -> (fields: [String: String], other: [String]) {
        var mapped: [String: String] = [:]
        var other: [String] = []
        for key in fields.keys.sorted() {
            guard let message = fields[key] else { continue }
            if let f = formField(forServerField: key) {
                if mapped[f] == nil { mapped[f] = message }
            } else {
                other.append(message)
            }
        }
        return (mapped, other)
    }

    /// "Nigeria", "Ghana, Kenya and 3 more", "Everywhere no other zone covers" (website `countriesLabel`).
    static func countriesLabel(_ list: [String]) -> String {
        if list.contains("*") { return "Everywhere no other zone covers" }
        let names = list.map { StudioCourierRules.countryName($0) }
        if names.count > 3 { return "\(names.prefix(3).joined(separator: ", ")) and \(names.count - 3) more" }
        return names.joined(separator: ", ")
    }
}
