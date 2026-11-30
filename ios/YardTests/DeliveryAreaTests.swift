import XCTest
@testable import Yard

// Where Yard delivers (Features/Bag/DeliveryArea.swift), mirroring the website's
// src/lib/delivery-area.test.ts: the words, the server's list, the checkout's country.

private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}

@MainActor
final class DeliveryAreaTests: XCTestCase {
    func testWordsForOneCountry() {
        XCTAssertEqual(DeliveryArea.reason(["NG"]), "Yard delivers within Nigeria only for now.")
        XCTAssertEqual(DeliveryArea.line(["NG"]), "Delivers within Nigeria only for now")
        XCTAssertEqual(DeliveryArea.names(["NG"]), "Nigeria")
        XCTAssertEqual(DeliveryArea.reason(["GB"]), "Yard delivers within the United Kingdom only for now.")
    }

    func testWordsForSeveralCountries() {
        XCTAssertEqual(DeliveryArea.reason(["NG", "GH"]), "Yard delivers to Nigeria and Ghana only for now.")
        XCTAssertEqual(DeliveryArea.reason(["NG", "GH", "KE"]), "Yard delivers to Nigeria, Ghana and Kenya only for now.")
        XCTAssertEqual(DeliveryArea.line(["NG", "GH"]), "Delivers to Nigeria and Ghana only for now")
        XCTAssertEqual(DeliveryArea.names(["NG", "GH"]), "Nigeria or Ghana")
    }

    func testListFromTheServer() {
        XCTAssertEqual(DeliveryArea.countries(from: nil), ["NG"])
        XCTAssertEqual(DeliveryArea.countries(from: []), ["NG"])
        XCTAssertEqual(DeliveryArea.countries(from: ["ng", "GH", "NG", "XX"]), ["NG", "GH"])
        XCTAssertEqual(DeliveryArea.countries(from: ["XX"]), ["NG"])
    }

    func testOptionsDecodeDeliveryCountriesWithAFallback() throws {
        let old = try decode(BagCheckoutOptions.self, #"{"mode":"live","provider":"paystack","currencies":["NGN"]}"#)
        XCTAssertEqual(old.deliveryCountries, ["NG"])
        let new = try decode(BagCheckoutOptions.self, #"{"mode":"live","currencies":["NGN"],"deliveryCountries":["NG","GH"]}"#)
        XCTAssertEqual(new.deliveryCountries, ["NG", "GH"])
    }

    func testOutsideLineOnlyOutsideTheArea() {
        XCTAssertEqual(DeliveryArea.outsideLine(country: "US", area: ["NG"]), "Delivers within Nigeria only for now")
        XCTAssertNil(DeliveryArea.outsideLine(country: "NG", area: ["NG"]))
        XCTAssertNil(DeliveryArea.outsideLine(country: "GH", area: ["NG", "GH"]))
    }

    func testCheckoutCountryField() {
        XCTAssertEqual(DeliveryArea.checkoutCountry("US", area: ["NG"]), "NG")
        XCTAssertEqual(DeliveryArea.checkoutCountry("GH", area: ["NG", "GH"]), "GH")
        let one = DeliveryArea.countryField(["NG"])
        XCTAssertEqual(one.fixed, "NG")
        XCTAssertEqual(one.options, ["NG"])
        XCTAssertEqual(one.note, "Yard delivers within Nigeria only for now.")
        let two = DeliveryArea.countryField(["NG", "GH"])
        XCTAssertNil(two.fixed)
        XCTAssertEqual(two.options, ["NG", "GH"])
    }

    func testBrandGapInsideTheAreaKeepsDoesntShip() {
        XCTAssertEqual(DeliveryArea.brandGapMessage(brand: "Lagos Uniform", countryName: "Nigeria", area: ["NG"]), "Lagos Uniform doesn't ship to Nigeria. Remove its pieces to continue.")
        XCTAssertEqual(DeliveryArea.brandGapMessage(brand: "Lagos Uniform", countryName: "Nigeria", area: ["NG", "GH"]), "Lagos Uniform doesn't ship to Nigeria. Remove its pieces or change the delivery country.")
    }

    func testCheckoutStartsInsideTheAreaAndOffersNothingElse() {
        let saved = BagMarkets.shipTo
        BagCheckoutOptions.cached = nil
        defer { BagMarkets.shipTo = saved }
        BagMarkets.shipTo = "US"
        let m = CheckoutModel(quotes: BagQuoteLoader())
        XCTAssertEqual(m.country, "NG")
        m.changeCountry("US")
        XCTAssertEqual(m.country, "NG", "a country outside the area can't be picked")
        XCTAssertEqual(m.countryField.fixed, "NG")
    }

    func testLocationAbroadSaysWhereYardDelivers() {
        let fix = GeoFix(lat: 40.7, lng: -74.0, address: GeoAddress(line1: "1 Main St", city: "New York", region: "NY", postcode: "10001", country: "US"))
        XCTAssertEqual(
            AddressLocate.fillCheckout(fix, country: BagMarkets.country("NG"), line1: "", city: "", region: "", postcode: "", area: ["NG"]),
            .refused(message: "Your location is in United States, not Nigeria. Yard delivers within Nigeria only for now. Type the delivery address in Nigeria instead.")
        )
    }
}
