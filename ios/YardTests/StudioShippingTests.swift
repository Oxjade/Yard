import XCTest
@testable import Yard

// Studio › Shipping: the courier pickup rules (name, phone, email, kg ↔ grams, box, body, server
// errors, the location fill), the readiness banner, and the shipping profile (form, validation, and
// a body that sends back everything it received).

private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}

private func encodedObject<T: Encodable>(_ value: T) throws -> [String: Any] {
    let data = try JSONEncoder().encode(value)
    return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
}

// MARK: - Courier pickup

final class StudioCourierRulesTests: XCTestCase {
    func testPickupNameIsAPersonsFirstAndLastName() {
        XCTAssertTrue(StudioCourierRules.isPersonName("Ada Okafor"))
        XCTAssertTrue(StudioCourierRules.isPersonName("  Ada   Okafor  "), "trimmed, any spaces between")
        XCTAssertTrue(StudioCourierRules.isPersonName("Ngozi O'Neil-Ade"))
        XCTAssertTrue(StudioCourierRules.isPersonName("Chukwuemeka A. Obi"))
        XCTAssertTrue(StudioCourierRules.isPersonName("Zoë Ågren"), "letters in any script")
        XCTAssertTrue(StudioCourierRules.isPersonName("Ada O’Brien"), "curly apostrophe")
        XCTAssertFalse(StudioCourierRules.isPersonName("Ada"), "one word")
        XCTAssertFalse(StudioCourierRules.isPersonName(""))
        XCTAssertFalse(StudioCourierRules.isPersonName("   "))
        XCTAssertFalse(StudioCourierRules.isPersonName("Kachi Studio 2"), "digits")
        XCTAssertFalse(StudioCourierRules.isPersonName("Ada & Co"))
        XCTAssertFalse(StudioCourierRules.isPersonName("-Ada Obi"), "starts with a letter")
    }

    func testPhoneAndEmail() {
        XCTAssertTrue(StudioCourierRules.isPhone("0803 123 4567"))
        XCTAssertTrue(StudioCourierRules.isPhone("+234 (803) 123-4567"))
        XCTAssertFalse(StudioCourierRules.isPhone("12345"))
        XCTAssertFalse(StudioCourierRules.isPhone("0803-CALL-ME"))
        XCTAssertTrue(StudioCourierRules.isEmail("ada@kachi.ng"))
        XCTAssertFalse(StudioCourierRules.isEmail("ada@kachi"))
        XCTAssertFalse(StudioCourierRules.isEmail("ada kachi.ng"))
    }

    func testKilogramsToGrams() {
        XCTAssertEqual(StudioCourierRules.grams(fromKg: "0.5"), 500)
        XCTAssertEqual(StudioCourierRules.grams(fromKg: "1,25"), 1250, "a comma decimal mark")
        XCTAssertEqual(StudioCourierRules.grams(fromKg: "0.01"), 10)
        XCTAssertEqual(StudioCourierRules.grams(fromKg: "70"), 70_000)
        XCTAssertEqual(StudioCourierRules.grams(fromKg: "0.3333"), 333, "rounded to whole grams")
        XCTAssertNil(StudioCourierRules.grams(fromKg: "0"))
        XCTAssertNil(StudioCourierRules.grams(fromKg: "0.009"))
        XCTAssertNil(StudioCourierRules.grams(fromKg: "70.1"))
        XCTAssertNil(StudioCourierRules.grams(fromKg: ""))
        XCTAssertNil(StudioCourierRules.grams(fromKg: "abc"))
    }

    func testGramsToKilograms() {
        XCTAssertEqual(StudioCourierRules.kgText(grams: 500), "0.5")
        XCTAssertEqual(StudioCourierRules.kgText(grams: 1000), "1")
        XCTAssertEqual(StudioCourierRules.kgText(grams: 1250), "1.25")
        XCTAssertEqual(StudioCourierRules.kgText(grams: 10), "0.01")
        XCTAssertEqual(StudioCourierRules.kgText(grams: 2005), "2.005")
        XCTAssertEqual(StudioCourierRules.kgText(grams: 70_000), "70")
        for g in [10, 333, 500, 1250, 2005, 69_999, 70_000] {
            XCTAssertEqual(StudioCourierRules.grams(fromKg: StudioCourierRules.kgText(grams: g)), g, "round trip \(g) g")
        }
    }

    private var valid: StudioCourierDraft {
        var d = StudioCourierDraft()
        d.contactName = " Ada Okafor "
        d.phone = "0803 123 4567"
        d.address = "12 Bode Thomas Street, Surulere"
        d.city = "Lagos"
        d.country = "NG"
        return d
    }

    func testBodyFromAValidDraft() throws {
        let built = StudioCourierRules.body(valid)
        XCTAssertEqual(built.errors, [:])
        let body = try XCTUnwrap(built.body)
        XCTAssertEqual(body.contactName, "Ada Okafor")
        XCTAssertEqual(body.email, "", "empty email: the brand's account email is used")
        XCTAssertNil(body.state)
        XCTAssertEqual(body.parcelWeightGrams, 500)
        XCTAssertEqual([body.parcelLengthCm, body.parcelWidthCm, body.parcelHeightCm], [30, 25, 10])
        let json = try encodedObject(body)
        XCTAssertEqual(json["email"] as? String, "")
        XCTAssertNil(json["state"], "an empty state is left out")
        XCTAssertNil(json["lat"])
        XCTAssertNil(json["lng"])
        XCTAssertEqual(Set(json.keys), ["contactName", "phone", "email", "address", "city", "country", "parcelWeightGrams", "parcelLengthCm", "parcelWidthCm", "parcelHeightCm"], "only the strict body's keys")
    }

    func testBodySendsTheLocationOnlyWithBothCoordinates() throws {
        var d = valid
        d.lat = 6.5
        d.lng = 3.35
        d.geoCity = "Lagos"
        d.state = "Lagos"
        let json = try encodedObject(try XCTUnwrap(StudioCourierRules.body(d).body))
        XCTAssertEqual(json["lat"] as? Double, 6.5)
        XCTAssertEqual(json["lng"] as? Double, 3.35)
        XCTAssertEqual(json["state"] as? String, "Lagos")
        d.lng = nil
        let half = try encodedObject(try XCTUnwrap(StudioCourierRules.body(d).body))
        XCTAssertNil(half["lat"], "both or neither")
        XCTAssertNil(half["lng"])
    }

    func testBodyErrors() {
        var d = StudioCourierDraft()
        d.contactName = "Kachi Studio 2"
        d.phone = "123"
        d.email = "nope"
        d.address = "12"
        d.city = " "
        d.weight = "80"
        d.length = "0"
        let built = StudioCourierRules.body(d)
        XCTAssertNil(built.body)
        XCTAssertEqual(built.errors["contactName"], StudioCourierRules.nameError)
        XCTAssertEqual(built.errors["phone"], "Enter a phone number the courier can call.")
        XCTAssertEqual(built.errors["email"], "Enter an email address.")
        XCTAssertEqual(built.errors["address"], "Add the street address.")
        XCTAssertEqual(built.errors["city"], "Add the city.")
        XCTAssertEqual(built.errors["parcelWeightGrams"], "Use a weight from 0.01 to 70 kg.")
        XCTAssertEqual(built.errors["dims"], "Use whole centimetres from 1 to 300.")
        d.contactName = ""
        XCTAssertEqual(StudioCourierRules.body(d).errors["contactName"], "Add a contact name.")
        var dims = valid
        dims.height = "301"
        XCTAssertEqual(StudioCourierRules.body(dims).errors["dims"], "Use whole centimetres from 1 to 300.")
        dims.height = "2.5"
        XCTAssertNotNil(StudioCourierRules.body(dims).errors["dims"], "whole centimetres only")
    }

    func testServerFieldErrorsLandOnTheirFields() {
        let mapped = StudioCourierRules.fieldErrors([
            "contactName": "Enter the contact's first and last name.",
            "address": "The courier couldn't find this address. Your address is saved but not verified: fix this and save again.",
            "parcelWidthCm": "Too wide.",
            "parcelHeightCm": "Too tall.",
            "lat": "Send lat and lng together.",
        ])
        XCTAssertEqual(mapped.fields["contactName"], "Enter the contact's first and last name.")
        XCTAssertEqual(mapped.fields["address"], "The courier couldn't find this address. Your address is saved but not verified: fix this and save again.")
        XCTAssertEqual(mapped.fields["dims"], "Too tall.", "the box sides share one message (first by key)")
        XCTAssertNil(mapped.fields["lat"])
        XCTAssertEqual(mapped.other, ["Send lat and lng together."])
        XCTAssertEqual(StudioCourierRules.formField(forServerField: "parcelWeightGrams"), "parcelWeightGrams")
        XCTAssertEqual(StudioCourierRules.formField(forServerField: "email"), "email")
    }

    private let settingsJSON = """
    {"available":true,"provider":{"id":"shipbubble","label":"Shipbubble","sandbox":true},"currency":"NGN","originCountries":["NG"],
     "settings":{"contactName":"Ada Okafor","phone":"0803 123 4567","email":"","address":"12 Bode Thomas Street","city":"Lagos","state":"Lagos","country":"NG",
       "parcelWeightGrams":1250,"parcelLengthCm":40,"parcelWidthCm":30,"parcelHeightCm":12,"lat":6.5,"lng":3.35,"verified":true,
       "formattedAddress":"12 Bode Thomas St, Lagos","verifiedAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-01T10:00:00.000Z","source":"brand","cityPoint":null},
     "blocker":null,"readiness":"ready"}
    """

    func testDecodesAndStartsFromTheSavedValues() throws {
        let d = try decode(StudioCourierSettings.self, settingsJSON)
        XCTAssertTrue(d.available)
        XCTAssertEqual(d.provider?.sandbox, true)
        XCTAssertEqual(StudioCourierRules.status(d), .verified)
        let draft = StudioCourierDraft.from(d)
        XCTAssertEqual(draft.contactName, "Ada Okafor")
        XCTAssertEqual(draft.weight, "1.25")
        XCTAssertEqual(draft.length, "40")
        XCTAssertEqual(draft.lat, 6.5)
        XCTAssertEqual(draft.geoCity, "Lagos")
    }

    func testOnYardsCityPointTheFieldsStartEmptyButTheParcelStays() throws {
        let json = settingsJSON
            .replacingOccurrences(of: "\"source\":\"brand\",\"cityPoint\":null", with: "\"source\":\"city_default\",\"cityPoint\":{\"id\":\"cp_1\",\"city\":\"Lagos\",\"address\":\"Yard Lagos, 3 Admiralty Way\"}")
            .replacingOccurrences(of: "\"readiness\":\"ready\"", with: "\"readiness\":\"city_default\"")
        let d = try decode(StudioCourierSettings.self, json)
        XCTAssertEqual(StudioCourierRules.status(d), .cityPoint("Lagos"))
        let draft = StudioCourierDraft.from(d)
        XCTAssertEqual(draft.contactName, "")
        XCTAssertEqual(draft.address, "")
        XCTAssertNil(draft.lat)
        XCTAssertEqual(draft.country, "NG")
        XCTAssertEqual(draft.weight, "1.25", "the parcel stays")
        XCTAssertEqual(StudioCourierBannerKind.pick(d), .cityPoint(city: "Lagos", address: "Yard Lagos, 3 Admiralty Way"))
    }

    func testNothingSavedStartsFromTheWebsitesDefaults() {
        let d = StudioCourierSettings(available: false, provider: nil, currency: "NGN", originCountries: ["NG"], settings: nil, blocker: nil, readiness: "couriers_off")
        let draft = StudioCourierDraft.from(d)
        XCTAssertEqual(draft.country, "NG")
        XCTAssertEqual([draft.weight, draft.length, draft.width, draft.height], ["0.5", "30", "25", "10"])
        XCTAssertEqual(StudioCourierRules.status(d), .notSet)
    }

    func testTypingAnotherCityDropsTheLocation() {
        var d = valid
        d.lat = 6.5
        d.lng = 3.35
        d.geoCity = "Lagos"
        XCTAssertEqual(d.keepingCoords().lat, 6.5)
        d.city = "Abuja"
        let moved = d.keepingCoords()
        XCTAssertNil(moved.lat)
        XCTAssertNil(moved.lng)
        XCTAssertNil(moved.geoCity)
    }

    func testUseMyLocationFillsTheEmptyFields() {
        var d = StudioCourierDraft()
        d.country = "NG"
        let fix = GeoFix(lat: 6.5, lng: 3.35, address: GeoAddress(line1: "12 Bode Thomas Street, Surulere", city: "Lagos", region: "Lagos", country: "NG"))
        let result = StudioCourierRules.fill(fix, into: d)
        XCTAssertEqual(result.draft.address, "12 Bode Thomas Street, Surulere")
        XCTAssertEqual(result.draft.city, "Lagos")
        XCTAssertEqual(result.draft.state, "Lagos")
        XCTAssertEqual(result.draft.lat, 6.5)
        XCTAssertEqual(result.draft.lng, 3.35)
        XCTAssertEqual(result.result.message, "Filled from your location — check it.")

        // A typed city elsewhere keeps the typing and doesn't send the point.
        var typed = StudioCourierDraft()
        typed.city = "Abuja"
        let elsewhere = StudioCourierRules.fill(fix, into: typed)
        XCTAssertEqual(elsewhere.draft.city, "Abuja")
        XCTAssertNil(elsewhere.draft.lat)
        XCTAssertTrue(elsewhere.result.message.hasSuffix("Your location is in another city, so it isn't sent with this address."))

        // Another country fills nothing.
        let abroad = GeoFix(lat: 5.6, lng: -0.2, address: GeoAddress(line1: "Oxford Street", city: "Accra", country: "GH"))
        let refused = StudioCourierRules.fill(abroad, into: d)
        XCTAssertEqual(refused.draft, d)
        XCTAssertEqual(refused.result, .refused(message: "Your location is outside Nigeria, where couriers collect. Type the pickup address instead."))
    }
}

// MARK: - Readiness banner

final class StudioCourierBannerTests: XCTestCase {
    private func settings(_ readiness: String?, available: Bool = true, blocker: String? = "Your pickup address isn't verified yet.") -> StudioCourierSettings {
        StudioCourierSettings(available: available, provider: nil, currency: "NGN", originCountries: ["NG"], settings: nil, blocker: blocker, readiness: readiness)
    }

    func testShowsOnlyForStatesAPickupAddressFixes() {
        XCTAssertEqual(StudioCourierBannerKind.pick(settings("no_pickup", blocker: "Add your pickup address.")), .needsAddress(detail: ""), "no_pickup: the title says it all")
        XCTAssertEqual(StudioCourierBannerKind.pick(settings("unverified")), .needsAddress(detail: "Your pickup address isn't verified yet."))
        XCTAssertEqual(StudioCourierBannerKind.pick(settings("no_profile", blocker: "Set up shipping first.")), .needsAddress(detail: "Set up shipping first."))
        XCTAssertNil(StudioCourierBannerKind.pick(settings("ready", blocker: nil)))
        XCTAssertNil(StudioCourierBannerKind.pick(settings("outside_area")))
        XCTAssertNil(StudioCourierBannerKind.pick(settings("couriers_off")))
        XCTAssertNil(StudioCourierBannerKind.pick(settings("unverified", available: false)), "couriers off on this deployment")
        XCTAssertNil(StudioCourierBannerKind.pick(settings("unverified", blocker: nil)), "nothing to say")
        XCTAssertNil(StudioCourierBannerKind.pick(settings(nil)))
        XCTAssertNil(StudioCourierBannerKind.pick(nil))
        XCTAssertNil(StudioCourierBannerKind.pick(settings("city_default")), "a city point without its details")
    }

    func testReadinessLabels() {
        XCTAssertEqual(StudioCourierRules.readinessLabel("ready"), "Ready")
        XCTAssertEqual(StudioCourierRules.readinessLabel("city_default", cityPoint: "Lagos"), "Using Lagos pickup point")
        XCTAssertEqual(StudioCourierRules.readinessLabel("no_pickup"), "No pickup address")
        XCTAssertNil(StudioCourierRules.readinessLabel(nil))
    }
}

// MARK: - Shipping profile

final class StudioShippingProfileTests: XCTestCase {
    /// GET /api/studio/shipping, with a key a newer server might add on a zone, a method and a rate.
    static let json = """
    {"brand":{"id":"b_1","name":"Kachi Studio","currency":"NGN","country":"NG"},
     "profile":{"originCountry":"NG","originCity":"Lagos","timeZone":"Africa/Lagos","handlingMin":1,"handlingMax":3,"cutoffLocal":"14:00","workdays":31,
       "localPickup":false,"pickupLocationId":null,"providerId":"manual","currency":"NGN","updatedAt":"2026-12-01T10:00:00.000Z","updatedBy":"usr_1"},
     "zones":[
       {"id":"sz_1","name":"Domestic","kind":"domestic","countries":["NG"],"enabled":true,"futureZoneFlag":"keep",
        "methods":[
          {"id":"sm_1","service":"standard","label":"Standard","enabled":true,"transitMin":2,"transitMax":5,"carrierLabel":"GIG",
           "rates":[{"id":"sr_1","minSubtotalMinor":0,"amountMinor":250000},{"id":"sr_2","minSubtotalMinor":5000000,"amountMinor":0},{"id":"sr_3","minSubtotalMinor":2000000,"amountMinor":150000,"futureRateFlag":1}]},
          {"id":"sm_2","service":"express","label":"Express","enabled":false,"transitMin":1,"transitMax":2,"carrierLabel":null,"futureMethodFlag":true,
           "rates":[{"id":"sr_4","minSubtotalMinor":0,"amountMinor":500000}]},
          {"id":"sm_3","service":"pickup","label":"Pickup","enabled":false,"transitMin":0,"transitMax":0,"carrierLabel":null,
           "rates":[{"id":"sr_5","minSubtotalMinor":0,"amountMinor":0}]}
        ]},
       {"id":"sz_2","name":"International","kind":"international","countries":["*"],"enabled":false,
        "methods":[{"id":"sm_4","service":"standard","label":"Standard","enabled":true,"transitMin":7,"transitMax":14,"carrierLabel":null,
           "rates":[{"id":"sr_6","minSubtotalMinor":0,"amountMinor":2500000}]}]}
     ],
     "closures":[{"id":"sc_1","dateFrom":"2026-12-24","dateTo":"2026-12-27","reason":"Christmas"},{"id":"sc_2","dateFrom":"2027-01-01","dateTo":"2027-01-01","reason":null}],
     "holidays":[{"date":"2026-12-25","name":"Christmas Day","country":"NG","kind":"public","estimated":false}],
     "destinationHolidays":{},
     "pickupOptions":[{"id":"loc_1","name":"Kachi Store","kind":"store","area":"Lekki, Lagos","citySlug":"lagos"}],
     "provider":{"id":"manual","label":"Your rates","kind":"manual"},
     "carriers":[]}
    """

    private func data() throws -> StudioShippingData {
        try decode(StudioShippingData.self, Self.json)
    }

    private func raw() throws -> [String: StudioJSON] {
        try XCTUnwrap(try decode(StudioJSON.self, Self.json).objectValue)
    }

    /// The body as the server would read it (encoded, then decoded again).
    private func wire(_ body: StudioJSON) throws -> StudioJSON {
        try JSONDecoder().decode(StudioJSON.self, from: JSONEncoder().encode(body))
    }

    func testJSONValueKeepsIntsBoolsAndNulls() throws {
        let v = try decode(StudioJSON.self, #"{"a":1,"b":true,"c":null,"d":1.5,"e":"x","f":[0,false]}"#)
        XCTAssertEqual(v["a"], .int(1))
        XCTAssertEqual(v["b"], .bool(true))
        XCTAssertEqual(v["c"], .null)
        XCTAssertEqual(v["d"], .double(1.5))
        XCTAssertEqual(v["e"], .string("x"))
        XCTAssertEqual(v["f"], .array([.int(0), .bool(false)]))
        XCTAssertEqual(try wire(v), v, "encodes back the same")
    }

    func testFormFromTheProfile() throws {
        let d = try data()
        XCTAssertEqual(d.currency, "NGN")
        XCTAssertEqual(d.zones.count, 2)
        XCTAssertEqual(d.closures.count, 2)
        let f = StudioShippingRules.form(from: d)
        XCTAssertEqual(f.originCity, "Lagos")
        XCTAssertEqual(f.handlingMin, "1")
        XCTAssertEqual(f.workdays, 31)
        let standard = f.zones[0].methods[0]
        XCTAssertEqual(standard.price, "2500", "₦2,500 base rate")
        XCTAssertEqual(standard.freeOver, "50000", "free over ₦50,000")
        XCTAssertEqual(standard.otherTiers, 1, "the ₦20,000 tier is kept, not shown")
        XCTAssertEqual(f.zones[0].methods[1].otherTiers, 0)
        XCTAssertEqual(f.zones[1].methods[0].price, "25000")
        XCTAssertEqual(StudioShippingRules.validate(f, currency: d.currency), [:])
    }

    func testAnUneditedSaveSendsBackEverythingReceived() throws {
        let d = try data()
        let source = try raw()
        let body = try wire(StudioShippingRules.body(StudioShippingRules.form(from: d), data: d))
        XCTAssertEqual(body["zones"], source["zones"], "zones, methods, rates, ids, carrier labels and unknown keys as received")
        XCTAssertEqual(body["closures"], source["closures"], "closures are edited on the website: sent back as they are")
        XCTAssertEqual(body["originCountry"], .string("NG"))
        XCTAssertEqual(body["cutoffLocal"], .string("14:00"))
        XCTAssertEqual(body["handlingMax"], .int(3))
        XCTAssertEqual(body["pickupLocationId"], .null, "null is sent, not left out")
        let keys = Set(body.objectValue?.keys.map { $0 } ?? [])
        XCTAssertEqual(keys, ["originCountry", "originCity", "handlingMin", "handlingMax", "cutoffLocal", "workdays", "localPickup", "pickupLocationId", "zones", "closures"], "only the strict body's top-level keys (no timeZone, updatedAt…)")
    }

    func testEditingAPriceKeepsTheOtherTiersAndIds() throws {
        let d = try data()
        var f = StudioShippingRules.form(from: d)
        f.zones[0].methods[0].price = "3,000"
        f.zones[0].methods[0].label = "  Standard delivery "
        f.originCity = " Lagos Island "
        let body = try wire(StudioShippingRules.body(f, data: d))
        XCTAssertEqual(body["originCity"], .string("Lagos Island"))
        let method = try XCTUnwrap(body["zones"]?.arrayValue?[0]["methods"]?.arrayValue?[0])
        XCTAssertEqual(method["label"], .string("Standard delivery"))
        XCTAssertEqual(method["carrierLabel"], .string("GIG"), "untouched keys stay")
        XCTAssertEqual(method["id"], .string("sm_1"))
        let rates = try XCTUnwrap(method["rates"]?.arrayValue)
        XCTAssertEqual(rates.count, 3)
        XCTAssertEqual(rates[0]["id"], .string("sr_1"))
        XCTAssertEqual(rates[0]["amountMinor"], .int(300000))
        XCTAssertEqual(rates[1]["minSubtotalMinor"], .int(5000000), "free tier kept")
        XCTAssertEqual(rates[2]["futureRateFlag"], .int(1), "the extra tier as received")
        // Other methods and zones are untouched.
        let source = try raw()
        XCTAssertEqual(body["zones"]?.arrayValue?[1], source["zones"]?.arrayValue?[1])
        XCTAssertEqual(body["zones"]?.arrayValue?[0]["methods"]?.arrayValue?[1], source["zones"]?.arrayValue?[0]["methods"]?.arrayValue?[1])
        XCTAssertEqual(body["zones"]?.arrayValue?[0]["futureZoneFlag"], .string("keep"))
    }

    func testFreeOverAddsMovesOrRemovesTheFreeTier() {
        let raw: [StudioJSON] = [
            .object(["id": .string("r1"), "minSubtotalMinor": .int(0), "amountMinor": .int(1000)]),
            .object(["id": .string("r2"), "minSubtotalMinor": .int(9000), "amountMinor": .int(0)]),
            .object(["id": .string("r3"), "minSubtotalMinor": .int(4000), "amountMinor": .int(500)]),
        ]
        XCTAssertEqual(StudioShippingRules.rates(raw: raw, price: 1000, freeOver: 9000), raw, "unchanged: exactly as received")
        let moved = StudioShippingRules.rates(raw: raw, price: 1000, freeOver: 8000)
        XCTAssertEqual(moved.map { $0["minSubtotalMinor"] }, [.int(0), .int(8000), .int(4000)])
        XCTAssertEqual(moved[1]["id"], .string("r2"), "the free tier keeps its id")
        let removed = StudioShippingRules.rates(raw: raw, price: 1000, freeOver: nil)
        XCTAssertEqual(removed.map { $0["id"] }, [.string("r1"), .string("r3")])
        let clash = StudioShippingRules.rates(raw: raw, price: 1000, freeOver: 4000)
        XCTAssertEqual(clash.map { $0["minSubtotalMinor"] }, [.int(0), .int(4000)], "a tier starting at the new free amount gives way")
        let fresh = StudioShippingRules.rates(raw: [.object(["minSubtotalMinor": .int(0), "amountMinor": .int(700)])], price: 700, freeOver: 5000)
        XCTAssertEqual(fresh.count, 2)
        XCTAssertEqual(fresh[1], .object(["minSubtotalMinor": .int(5000), "amountMinor": .int(0)]))
        XCTAssertEqual(StudioShippingRules.rates(raw: [], price: 300, freeOver: nil), [.object(["minSubtotalMinor": .int(0), "amountMinor": .int(300)])], "a missing base rate is added")
    }

    func testPickupFollowsTheDispatchSwitch() throws {
        let d = try data()
        var f = StudioShippingRules.form(from: d)
        f.localPickup = true
        f.pickupLocationId = "loc_1"
        f.zones[1].enabled = true
        let body = try wire(StudioShippingRules.body(f, data: d))
        XCTAssertEqual(body["localPickup"], .bool(true))
        XCTAssertEqual(body["pickupLocationId"], .string("loc_1"))
        XCTAssertEqual(body["zones"]?.arrayValue?[0]["methods"]?.arrayValue?[2]["enabled"], .bool(true))
        XCTAssertEqual(body["zones"]?.arrayValue?[1]["enabled"], .bool(true))
    }

    func testValidationMirrorsTheWebsite() throws {
        let d = try data()
        var f = StudioShippingRules.form(from: d)
        f.originCity = " "
        f.handlingMin = "5"
        f.handlingMax = "2"
        f.cutoffLocal = "25:00"
        f.workdays = 0
        f.localPickup = true
        f.pickupLocationId = nil
        f.zones[0].methods[0].price = "abc"
        f.zones[0].methods[0].freeOver = "0"
        f.zones[0].methods[0].transitMax = "61"
        f.zones[0].methods[0].label = ""
        let e = StudioShippingRules.validate(f, currency: "NGN")
        XCTAssertEqual(e["originCity"], "Enter the city you ship from.")
        XCTAssertEqual(e["handlingMax"], "The longest time can't be shorter than the shortest.")
        XCTAssertEqual(e["cutoffLocal"], "Use a time like 14:00.")
        XCTAssertEqual(e["workdays"], "Choose at least one day.")
        XCTAssertEqual(e["pickupLocationId"], "Choose the store or showroom shoppers collect from.")
        XCTAssertEqual(e["zones.0.methods.0.price"], "Enter a price in NGN, or 0 for free.")
        XCTAssertEqual(e["zones.0.methods.0.freeOver"], "Enter an order amount in NGN, or leave it empty.")
        XCTAssertEqual(e["zones.0.methods.0.transitMax"], "Use 0 to 60 days.")
        XCTAssertEqual(e["zones.0.methods.0.label"], "Give it a name.")

        var off = StudioShippingRules.form(from: d)
        off.zones[0].enabled = false
        XCTAssertEqual(StudioShippingRules.validate(off, currency: "NGN")["zones"], "Turn on at least one zone, or shoppers can't check out.")
        var noMethod = StudioShippingRules.form(from: d)
        noMethod.zones[0].methods[0].enabled = false
        XCTAssertEqual(StudioShippingRules.validate(noMethod, currency: "NGN")["zones.0.methods"], "Turn on Standard or Express, or turn the zone off.")
    }

    func testServerFieldErrorsLandOnTheirFields() {
        let mapped = StudioShippingRules.fieldErrors([
            "originCity": "Enter the city you ship from.",
            "zones.0.methods.1.rates": "Add a price for orders of any size (from 0).",
            "zones.0.methods.0.rates.2.minSubtotalMinor": "Two prices start at the same order amount.",
            "zones.1.countries.0": "Choose one of Yard's markets.",
            "zones.0.methods.0.transitMax": "The longest time can't be shorter than the shortest.",
            "closures.0.dateTo": "Keep a closure to 60 days or less.",
            "localPickup": "Pickup needs a store.",
        ])
        XCTAssertEqual(mapped.fields["originCity"], "Enter the city you ship from.")
        XCTAssertEqual(mapped.fields["zones.0.methods.1.price"], "Add a price for orders of any size (from 0).")
        XCTAssertEqual(mapped.fields["zones.0.methods.0.price"], "Two prices start at the same order amount.")
        XCTAssertEqual(mapped.fields["zones.1.name"], "Choose one of Yard's markets.")
        XCTAssertEqual(mapped.fields["zones.0.methods.0.transitMax"], "The longest time can't be shorter than the shortest.")
        XCTAssertEqual(mapped.fields["pickupLocationId"], "Pickup needs a store.")
        XCTAssertEqual(mapped.other, ["Keep a closure to 60 days or less."], "closures are edited on the website")
    }

    func testPriceInputText() {
        XCTAssertEqual(StudioShippingRules.inputText(minor: 250000, currency: "NGN"), "2500")
        XCTAssertEqual(StudioShippingRules.inputText(minor: 1250, currency: "USD"), "12.5")
        XCTAssertEqual(StudioShippingRules.inputText(minor: 1205, currency: "USD"), "12.05")
        XCTAssertEqual(StudioShippingRules.inputText(minor: 0, currency: "NGN"), "0")
        XCTAssertEqual(StudioShippingRules.inputText(minor: 1500, currency: "JPY"), "1500")
        for (minor, cur) in [(250000, "NGN"), (1205, "USD"), (99, "GBP"), (1500, "JPY")] {
            XCTAssertEqual(StudioMoney.minor(from: StudioShippingRules.inputText(minor: minor, currency: cur), currency: cur), minor, "round trip \(minor) \(cur)")
        }
    }

    func testCountriesLabelAndCutoffTime() {
        XCTAssertEqual(StudioShippingRules.countriesLabel(["*"]), "Everywhere no other zone covers")
        XCTAssertEqual(StudioShippingRules.countriesLabel(["NG"]), "Nigeria")
        XCTAssertEqual(StudioShippingRules.countriesLabel(["NG", "GH", "KE", "ZA", "GB"]), "Nigeria, Ghana, Kenya and 2 more")
        XCTAssertEqual(StudioShippingTime.text(StudioShippingTime.date("14:30")), "14:30")
        XCTAssertEqual(StudioShippingTime.text(StudioShippingTime.date("00:05")), "00:05")
        XCTAssertEqual(StudioShippingTime.day("2026-12-25"), "Fri 25 Dec")
    }
}

// MARK: - Deep links

final class StudioShippingLinkTests: XCTestCase {
    func testShippingLinks() {
        XCTAssertEqual(StudioLink(url: URL(string: "yard://studio/shipping")!), .shipping(pickup: false))
        XCTAssertEqual(StudioLink(path: "/studio/shipping#courier-pickup"), .shipping(pickup: true))
        XCTAssertEqual(StudioLink.shipping(pickup: true).tab, .me)
        XCTAssertEqual(StudioLink.shipping(pickup: true).routes, [.shipping, .courierPickup])
        XCTAssertEqual(StudioLink.shipping(pickup: false).routes, [.shipping])
    }
}
