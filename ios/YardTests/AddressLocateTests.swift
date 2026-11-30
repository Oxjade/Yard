import XCTest
@testable import Yard

// "Use my current location" (Features/Bag/AddressLocate.swift): geocoder result → form fields,
// fill-empty, coordinate dropping. Mirrors the Android AddressLocateTest and the website's
// reverse-core / keepCoordsIfSamePlace tests.

@MainActor
final class AddressLocateTests: XCTestCase {
    private let ng = BagMarkets.country("NG")
    private let gb = BagMarkets.country("GB")

    func testPlacemarkToAddressLikeTheServer() {
        XCTAssertEqual(
            AddressLocate.fromPlacemark(GeoPlacemark(subThoroughfare: "12", thoroughfare: "Bode Thomas Street", subLocality: "Surulere", locality: "Lagos", subAdministrativeArea: "Surulere", administrativeArea: "Lagos State", postalCode: "101283", isoCountryCode: "ng")),
            GeoAddress(line1: "12 Bode Thomas Street, Surulere", city: "Lagos", region: "Lagos", postcode: "101283", country: "NG", approximate: false)
        )
        XCTAssertEqual(
            AddressLocate.fromPlacemark(GeoPlacemark(thoroughfare: "Aminu Kano Crescent", subLocality: "Wuse II", locality: "Abuja", administrativeArea: "Federal Capital Territory", postalCode: "904101", isoCountryCode: "NG")),
            GeoAddress(line1: "Aminu Kano Crescent, Wuse II", city: "Abuja", region: "Federal Capital Territory", postcode: "904101", country: "NG", approximate: false)
        )
        // No town: the LGA is the area and the state's city is the city.
        XCTAssertEqual(
            AddressLocate.fromPlacemark(GeoPlacemark(thoroughfare: "Admiralty Way", subAdministrativeArea: "Eti-Osa", administrativeArea: "Lagos", isoCountryCode: "NG")),
            GeoAddress(line1: "Admiralty Way, Eti-Osa", city: "Lagos", region: "Lagos", postcode: nil, country: "NG", approximate: false)
        )
        XCTAssertEqual(
            AddressLocate.fromPlacemark(GeoPlacemark(subLocality: "Garki", locality: "Abuja", administrativeArea: "FCT", isoCountryCode: "NG")),
            GeoAddress(line1: "Garki", city: "Abuja", region: "Federal Capital Territory", postcode: nil, country: "NG", approximate: true)
        )
        XCTAssertEqual(
            AddressLocate.fromPlacemark(GeoPlacemark(subLocality: "Ibadan", locality: "Ibadan", administrativeArea: "Oyo State", isoCountryCode: "NG")),
            GeoAddress(line1: nil, city: "Ibadan", region: "Oyo", postcode: nil, country: "NG", approximate: true)
        )
        XCTAssertEqual(AddressLocate.fromPlacemark(GeoPlacemark(subThoroughfare: "12", thoroughfare: "12 Allen Avenue", locality: "Ikeja", isoCountryCode: "NG"))?.line1, "12 Allen Avenue")
        XCTAssertNil(AddressLocate.fromPlacemark(GeoPlacemark()))
        XCTAssertNil(AddressLocate.fromPlacemark(GeoPlacemark(isoCountryCode: "NGA")))
    }

    func testRegionNames() {
        XCTAssertEqual(AddressLocate.normaliseRegion("Lagos State", country: "NG"), "Lagos")
        XCTAssertEqual(AddressLocate.normaliseRegion("FCT", country: "NG"), "Federal Capital Territory")
        XCTAssertEqual(AddressLocate.normaliseRegion("Federal Capital Territory", country: "NG"), "Federal Capital Territory")
        XCTAssertEqual(AddressLocate.normaliseRegion("Akwa Ibom State", country: "NG"), "Akwa Ibom")
        XCTAssertEqual(AddressLocate.normaliseRegion("Greater Accra Region", country: "GH"), "Greater Accra")
        XCTAssertEqual(AddressLocate.normaliseRegion("Western Cape", country: "ZA"), "Western Cape")
        XCTAssertNil(AddressLocate.normaliseRegion(nil, country: "NG"))
    }

    func testFillsOnlyEmptyFields() {
        let r = AddressLocate.fillEmpty([
            AddressLocate.Field(key: "line1", label: "Street address", current: "", next: "12 Bode Thomas Street"),
            AddressLocate.Field(key: "city", label: "City", current: "Ikeja", next: "Lagos"),
            AddressLocate.Field(key: "region", label: "State", current: "lagos", next: "Lagos"),
        ], approximate: false)
        XCTAssertEqual(r.values, ["line1": "12 Bode Thomas Street"])
        XCTAssertEqual(r.message, "Filled from your location — check it. Kept the city you typed.")
        XCTAssertEqual(
            AddressLocate.fillEmpty([AddressLocate.Field(key: "city", label: "City", current: "", next: "Lagos")], approximate: true).message,
            "Filled from your location — add your street and number, and check it."
        )
        XCTAssertEqual(
            AddressLocate.fillEmpty([AddressLocate.Field(key: "city", label: "City", current: "Lagos", next: "Lagos")], approximate: false).message,
            "Your address fields are already filled, so nothing was changed."
        )
    }

    func testCheckoutFillMapsToTheFormsLists() {
        let fix = GeoFix(lat: 9.07, lng: 7.49, address: GeoAddress(line1: "Aminu Kano Crescent, Wuse II", city: "Abuja", region: "Federal Capital Territory", postcode: "9041", country: "NG"))
        guard case .filled(let values, let keeps, let geoCity, _) = AddressLocate.fillCheckout(fix, country: ng, line1: "", city: "", region: "", postcode: "") else {
            return XCTFail("expected a fill")
        }
        XCTAssertEqual(values, ["line1": "Aminu Kano Crescent, Wuse II", "city": "Abuja", "region": "Federal Capital Territory"])
        XCTAssertTrue(keeps)
        XCTAssertEqual(geoCity, "Abuja")
        var odd = fix.address
        odd.region = "Somewhere"
        guard case .filled(let oddValues, _, _, _) = AddressLocate.fillCheckout(GeoFix(lat: 9.07, lng: 7.49, address: odd), country: ng, line1: "", city: "", region: "", postcode: "") else {
            return XCTFail("expected a fill")
        }
        XCTAssertNil(oddValues["region"])
    }

    func testAnotherCityTypedDropsTheCoordinates() {
        let fix = GeoFix(lat: 6.4969, lng: 3.3537, address: GeoAddress(line1: "12 Bode Thomas Street, Surulere", city: "Lagos", region: "Lagos", country: "NG"))
        let r = AddressLocate.fillCheckout(fix, country: ng, line1: "", city: "Ibadan", region: "", postcode: "")
        guard case .filled(_, let keeps, _, let message) = r else { return XCTFail("expected a fill") }
        XCTAssertFalse(keeps)
        XCTAssertEqual(message, "Filled from your location — check it. Kept the city you typed. Your location is in another city, so it isn't sent with this address.")
    }

    func testCountryMismatchFillsNothing() {
        let fix = GeoFix(lat: 6.5, lng: 3.35, address: GeoAddress(line1: "12 Bode Thomas Street", city: "Lagos", region: "Lagos", country: "NG"))
        XCTAssertEqual(
            AddressLocate.fillCheckout(fix, country: gb, line1: "", city: "", region: "", postcode: ""),
            .refused(message: "Your location is in Nigeria, not United Kingdom. Change the country above if you're sending it there, or type your address.")
        )
        var elsewhere = fix.address
        elsewhere.country = "BR"
        XCTAssertEqual(
            AddressLocate.fillCheckout(GeoFix(lat: 6.5, lng: 3.35, address: elsewhere), country: gb, line1: "", city: "", region: "", postcode: ""),
            .refused(message: "Your location is outside United Kingdom. Change the country above if you're sending it there, or type your address.")
        )
    }

    func testCoordinatesStayOnlyWithTheirPlace() {
        XCTAssertTrue(AddressLocate.keepsCoords(geoCity: "Lagos", city: "Lagos", line1: "14 Bode Thomas St"))
        XCTAssertTrue(AddressLocate.keepsCoords(geoCity: "Lagos", city: "lagos ", line1: "12 Bode Thomas St"))
        XCTAssertFalse(AddressLocate.keepsCoords(geoCity: "Lagos", city: "Ibadan", line1: "12 Bode Thomas St"))
        XCTAssertFalse(AddressLocate.keepsCoords(geoCity: "Lagos", city: "Lagos", line1: "  "))
        XCTAssertFalse(AddressLocate.keepsCoords(geoCity: nil, city: "Lagos", line1: "12 Bode Thomas St"))
    }

    func testCheckoutSendsCoordinatesUntilThePlaceChanges() throws {
        let m = CheckoutModel(quotes: BagQuoteLoader())
        m.changeCountry("NG")
        m.name = "Ada Obi"
        m.phone = "0803 123 4567"
        m.line1 = ""
        m.city = ""
        m.region = ""
        m.postcode = ""
        let fix = GeoFix(lat: 6.4969, lng: 3.3537, address: GeoAddress(line1: "12 Bode Thomas Street, Surulere", city: "Lagos", region: "Lagos", postcode: "101283", country: "NG"))
        XCTAssertEqual(m.fillFromLocation(fix).message, "Filled from your location — check it.")
        XCTAssertEqual(m.line1, "12 Bode Thomas Street, Surulere")
        XCTAssertEqual(m.region, "Lagos")
        let shipTo = try XCTUnwrap(m.shipToValue)
        XCTAssertEqual(shipTo.lat, 6.4969)
        XCTAssertEqual(shipTo.lng, 3.3537)
        let json = String(decoding: try JSONEncoder().encode(shipTo), as: UTF8.self)
        XCTAssertTrue(json.contains("\"lat\":6.4969"), json)
        m.line1 = "14 Bode Thomas Street"
        m.dropStaleCoords()
        XCTAssertNotNil(m.coordinates)
        m.city = "Ibadan"
        m.dropStaleCoords()
        XCTAssertNil(m.lat)
        m.city = "Lagos"
        m.dropStaleCoords()
        XCTAssertNil(m.coordinates)
        let plain = String(decoding: try JSONEncoder().encode(try XCTUnwrap(m.shipToValue)), as: UTF8.self)
        XCTAssertFalse(plain.contains("lat"), plain)
    }
}
