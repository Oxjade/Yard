import Foundation

/// "Use my current location" for address forms, the pure half (docs/APP.md › "Use my current
/// location" for addresses; website `use-my-location.tsx`, checkout `steps.tsx`, `rules.ts`
/// `keepCoordsIfSamePlace`, server `reverse-core.ts` `mapNominatim` / `normaliseRegion`):
///  - an on-device geocoder result (`CLPlacemark`; Android `Address` has the same fields) → the
///    address words, in the shape `POST /api/geo/reverse` answers;
///  - filling only the empty fields, and the line that says so;
///  - the checkout's fill (country check, the form's state list, a postcode the form accepts);
///  - keeping the coordinates only while the address is still the place they were taken.

/// The address words for a location (`POST /api/geo/reverse` 200 body).
struct GeoAddress: Codable, Equatable, Sendable {
    /// Street and number, then the area ("12 Bode Thomas Street, Surulere"); nil when unknown.
    var line1: String?
    var city: String?
    /// State / region as the address forms list it ("Lagos", "Federal Capital Territory").
    var region: String?
    var postcode: String?
    /// ISO 3166-1 alpha-2, upper case.
    var country: String?
    /// True when there's no street (only the area or city is known): ask the person to type it.
    var approximate: Bool

    init(line1: String? = nil, city: String? = nil, region: String? = nil, postcode: String? = nil, country: String? = nil, approximate: Bool = false) {
        self.line1 = line1
        self.city = city
        self.region = region
        self.postcode = postcode
        self.country = country
        self.approximate = approximate
    }

    enum CodingKeys: String, CodingKey { case line1, city, region, postcode, country, approximate }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        line1 = try? c.decodeIfPresent(String.self, forKey: .line1)
        city = try? c.decodeIfPresent(String.self, forKey: .city)
        region = try? c.decodeIfPresent(String.self, forKey: .region)
        postcode = try? c.decodeIfPresent(String.self, forKey: .postcode)
        country = try? c.decodeIfPresent(String.self, forKey: .country)
        approximate = (try? c.decodeIfPresent(Bool.self, forKey: .approximate)) ?? false
    }
}

/// A device fix and the address words found for it.
struct GeoFix: Equatable, Sendable {
    let lat: Double
    let lng: Double
    let address: GeoAddress
}

/// The fields an on-device geocoder gives (`CLPlacemark` names; Android `Address` has the same).
struct GeoPlacemark: Equatable, Sendable {
    var subThoroughfare: String? = nil
    var thoroughfare: String? = nil
    var subLocality: String? = nil
    var locality: String? = nil
    var subAdministrativeArea: String? = nil
    var administrativeArea: String? = nil
    var postalCode: String? = nil
    var isoCountryCode: String? = nil
}

/// Where the fill left the form: the values to set, or why nothing was filled.
enum LocateFill: Equatable {
    /// `values`: field key → new value (only fields that were empty). `keepsCoords`: send lat/lng with this address.
    case filled(values: [String: String], keepsCoords: Bool, geoCity: String, message: String)
    case refused(message: String)

    var message: String {
        switch self {
        case .filled(_, _, _, let message): return message
        case .refused(let message): return message
        }
    }
}

enum AddressLocate {
    static let off = "Location is off — type your address instead."
    static let failed = "Couldn't get your location — type your address instead."
    static let timeout = "Finding your location took too long — type your address instead, or try again."
    static let notFound = "We couldn't find an address at your location. Type your address instead."
    static let rateLimited = "You've used your location a lot just now. Type your address, or try again later."
    static let asking = "Allow location access to continue."
    static let locating = "Finding your location…"
    static let lookingUp = "Looking up your address…"

    private static func text(_ v: String?) -> String? {
        guard let v else { return nil }
        let collapsed = v.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        let t = String(collapsed.prefix(120))
        return t.isEmpty ? nil : t
    }

    private static func same(_ a: String?, _ b: String?) -> Bool {
        guard let a, let b else { return false }
        return a.lowercased() == b.lowercased()
    }

    /// Nigeria's states as checkout lists them: geocoders say "Lagos State", "FCT" or "Federal Capital Territory".
    private static let ngStateAliases: [String: String] = [
        "fct": "Federal Capital Territory",
        "abuja": "Federal Capital Territory",
        "abuja federal capital territory": "Federal Capital Territory",
        "federal capital territory abuja": "Federal Capital Territory",
        "nassarawa": "Nasarawa",
        "akwa-ibom": "Akwa Ibom",
    ]

    /// "Lagos State" → "Lagos", "Greater Accra Region" → "Greater Accra", "FCT" → "Federal Capital Territory".
    static func normaliseRegion(_ raw: String?, country: String?) -> String? {
        guard let r = text(raw) else { return nil }
        if country == "NG" {
            let key = r.lowercased().replacingOccurrences(of: ".", with: "").replacingOccurrences(of: ",", with: "").trimmingCharacters(in: .whitespaces)
            if let alias = ngStateAliases[key] { return alias }
        }
        if r.lowercased() == "federal capital territory" { return "Federal Capital Territory" }
        let stripped = r.replacingOccurrences(of: "\\s+(state|region|province|county)$", with: "", options: [.regularExpression, .caseInsensitive])
            .trimmingCharacters(in: .whitespaces)
        return stripped.isEmpty ? r : stripped
    }

    /// A geocoder result → the address words (the server's `mapNominatim` rules): house number +
    /// street, then the area → line1; the town, else (Nigeria) the state's city, else the LGA → city;
    /// the state → region. Nil when it says nothing at all.
    static func fromPlacemark(_ p: GeoPlacemark) -> GeoAddress? {
        var cc: String? = text(p.isoCountryCode)?.uppercased()
        if let code = cc, code.range(of: "^[A-Z]{2}$", options: .regularExpression) == nil { cc = nil }
        let road = text(p.thoroughfare)
        let number = text(p.subThoroughfare)
        let town = text(p.locality)
        // Lagos is often mapped without a city: the LGA is the area people name, and the city is the state's.
        let lga = text(p.subAdministrativeArea)
        let area: String? = text(p.subLocality) ?? (town == nil ? lga : nil)
        let region = normaliseRegion(p.administrativeArea, country: cc)
        var city: String? = town
        if city == nil {
            if cc == "NG", let region {
                city = region == "Federal Capital Territory" ? "Abuja" : region
            } else {
                city = lga
            }
        }
        // Geocoders sometimes put the number in the street already ("12 Bode Thomas Street").
        var street: String? = nil
        if let road {
            if let number, !road.hasPrefix(number + " ") { street = "\(number) \(road)" } else { street = road }
        }
        var areaPart: String? = nil
        if let area, !same(area, city), !same(area, road) { areaPart = area }
        let joined = [street, areaPart].compactMap { $0 }.joined(separator: ", ")
        let line1: String? = joined.isEmpty ? nil : joined
        let postcode = text(p.postalCode).map { String($0.prefix(20)) }
        if line1 == nil && city == nil && region == nil && cc == nil { return nil }
        return GeoAddress(line1: line1, city: city, region: region, postcode: postcode, country: cc, approximate: street == nil)
    }

    /// One field for `fillEmpty`: its key, its label (for the "kept" line), what's typed and what was found.
    struct Field {
        let key: String
        let label: String
        let current: String
        let next: String?
    }

    /// Fills the empty fields from the found address and names the ones it kept (website `fillEmpty`).
    static func fillEmpty(_ fields: [Field], approximate: Bool) -> (values: [String: String], message: String) {
        var values: [String: String] = [:]
        var kept: [String] = []
        for f in fields {
            guard let next = f.next, !next.trimmingCharacters(in: .whitespaces).isEmpty else { continue }
            let current = f.current.trimmingCharacters(in: .whitespaces)
            if current.isEmpty {
                values[f.key] = next
            } else if current.lowercased() != next.trimmingCharacters(in: .whitespaces).lowercased() {
                kept.append(f.label.lowercased())
            }
        }
        let filled = !values.isEmpty
        var message: String
        if !filled {
            message = "Your address fields are already filled, so nothing was changed."
        } else if approximate {
            message = "Filled from your location — add your street and number, and check it."
        } else {
            message = "Filled from your location — check it."
        }
        if filled && !kept.isEmpty { message += " Kept the \(kept.joined(separator: " and ")) you typed." }
        return (values, message)
    }

    /// The checkout's delivery address from a fix (website `AddressStep` fill): a location in another
    /// country fills nothing; the state must be one the form lists; the postcode must fit the
    /// country's pattern. The coordinates go with the address only when its city is the found one.
    /// `area` is Yard's delivery area (DeliveryArea.swift): a location outside it says where Yard
    /// delivers instead of "change the country above".
    static func fillCheckout(_ fix: GeoFix, country: BagCountry, line1: String, city: String, region: String, postcode: String, area: [String]? = nil) -> LocateFill {
        let a = fix.address
        if let found = a.country, found != country.code {
            if let area, !DeliveryArea.delivers(to: found, area: area) {
                let known = BagMarkets.countries.first(where: { $0.code == found })
                let place = known.map { "in \($0.name), not" } ?? "outside"
                return .refused(message: "Your location is \(place) \(country.name). \(DeliveryArea.reason(area)) Type the delivery address in \(DeliveryArea.names(area)) instead.")
            }
            if let known = BagMarkets.countries.first(where: { $0.code == found }) {
                return .refused(message: "Your location is in \(known.name), not \(country.name). Change the country above if you're sending it there, or type your address.")
            }
            return .refused(message: "Your location is outside \(country.name). Change the country above if you're sending it there, or type your address.")
        }
        var foundRegion: String? = a.region
        if let options = country.regionOptions, let r = a.region {
            foundRegion = options.first { $0.lowercased() == r.lowercased() }
        }
        var foundPostcode: String? = nil
        if let pc = a.postcode, pc.range(of: country.postcodePattern, options: [.regularExpression, .caseInsensitive]) != nil {
            foundPostcode = pc
        }
        let result = fillEmpty([
            Field(key: "line1", label: "Street address", current: line1, next: a.line1),
            Field(key: "city", label: "City", current: city, next: a.city),
            Field(key: "region", label: country.regionLabel, current: region, next: foundRegion),
            Field(key: "postcode", label: country.postcodeLabel, current: postcode, next: foundPostcode),
        ], approximate: a.approximate)
        let nextCity = result.values["city"] ?? city
        var samePlace = true
        if let foundCity = a.city {
            samePlace = nextCity.trimmingCharacters(in: .whitespaces).lowercased() == foundCity.trimmingCharacters(in: .whitespaces).lowercased()
        }
        return .filled(
            values: result.values,
            keepsCoords: samePlace,
            geoCity: nextCity,
            message: samePlace ? result.message : "\(result.message) Your location is in another city, so it isn't sent with this address."
        )
    }

    /// Website `keepCoordsIfSamePlace`: coordinates stay only while the city is the one they were
    /// filled with and the street isn't empty.
    static func keepsCoords(geoCity: String?, city: String, line1: String) -> Bool {
        (geoCity ?? "").trimmingCharacters(in: .whitespaces).lowercased() == city.trimmingCharacters(in: .whitespaces).lowercased()
            && !line1.trimmingCharacters(in: .whitespaces).isEmpty
    }
}
