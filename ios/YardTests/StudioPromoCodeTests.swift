import XCTest
@testable import Yard

// Studio › Promo codes (PromoCodes/StudioPromoCodeRules.swift): reading the shop's codes, the form's
// rules in the website's words (src/lib/api/contracts/promotions.ts), what is sent when one is made
// or changed, days in the shop's time zone, and the lines on a row.

private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}

private func json(_ body: StudioPromoCodeBody) throws -> [String: Any] {
    try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: Any])
}

final class StudioPromoCodeDecodingTests: XCTestCase {
    func testTheShopsCodes() throws {
        let page = try decode(StudioPromoCodesPage.self, #"""
        { "promotions": [
            { "id": "pc_1", "code": "WELCOME10", "note": "For the newsletter", "discountType": "percentage", "value": 10, "scope": "products",
              "collectionIds": [], "productIds": ["prd_1", "prd_2"], "startsOn": "2027-01-04", "endsOn": "2027-01-31", "usageLimit": 100,
              "oncePerCustomer": true, "paused": false, "used": 12, "savedMinor": 250000, "salesMinor": 2250000, "currency": "NGN",
              "status": "used_up", "createdAt": "2026-12-29T09:00:00.000Z" },
            { "id": "pc_2", "code": "OPEN", "note": "", "discountType": "fixed", "value": 500000, "scope": "all", "collectionIds": [], "productIds": [],
              "startsOn": "2026-12-01", "endsOn": null, "usageLimit": null, "oncePerCustomer": false, "paused": true, "used": 0, "savedMinor": 0,
              "salesMinor": 0, "currency": "NGN", "status": "paused", "createdAt": "2026-12-01T09:00:00.000Z" } ],
          "canEdit": false }
        """#)
        XCTAssertEqual(page.canEdit, false)
        XCTAssertEqual(page.promotions.map(\.code), ["WELCOME10", "OPEN"])
        let first = page.promotions[0]
        XCTAssertEqual(first.discount, .percentage)
        XCTAssertEqual(first.scope, .products)
        XCTAssertEqual(first.productIds, ["prd_1", "prd_2"])
        XCTAssertEqual(first.endsOn, "2027-01-31")
        XCTAssertEqual(first.usageLimit, 100)
        XCTAssertEqual(first.used, 12)
        XCTAssertEqual(first.status, .usedUp)
        let second = page.promotions[1]
        XCTAssertEqual(second.discount, .fixed)
        XCTAssertNil(second.endsOn)
        XCTAssertNil(second.usageLimit)
        XCTAssertTrue(second.paused)
        XCTAssertEqual(second.status, .paused)
    }

    func testReadsWithoutTheOptionalParts() throws {
        let page = try decode(StudioPromoCodesPage.self, #"""
        { "promotions": [
            { "id": "pc_1", "code": "SAVE", "discountType": "percentage", "value": 20, "scope": "all", "startsOn": "2026-12-01" },
            { "id": "pc_2", "code": "HOLD", "discountType": "percentage", "value": 20, "scope": "all", "startsOn": "2026-12-01", "paused": true, "status": "something new" },
            { "id": "pc_3", "code": "ODD", "discountType": "gift", "value": 1, "scope": "all", "startsOn": "2026-12-01" } ] }
        """#)
        XCTAssertNil(page.canEdit, "the role decides")
        XCTAssertEqual(page.promotions.map(\.id), ["pc_1", "pc_2"], "a kind this app doesn't know is left out, not the whole list")
        XCTAssertEqual(page.promotions[0].status, .active)
        XCTAssertEqual(page.promotions[0].used, 0)
        XCTAssertEqual(page.promotions[0].note, "")
        XCTAssertEqual(page.promotions[1].status, .paused)
    }

    func testCollections() throws {
        let page = try decode(StudioCollectionsPage.self, #"""
        { "collections": [ { "id": "col_1", "handle": "night-bus", "name": "Night bus", "productIds": ["prd_1", "prd_2"], "version": 3 }, { "name": "no id" } ] }
        """#)
        XCTAssertEqual(page.collections, [StudioCollection(id: "col_1", name: "Night bus", productCount: 2)])
    }

    func testWhoMayWrite() {
        XCTAssertTrue(StudioPromoCodeRules.canEdit(server: true, role: "viewer"), "the server's word counts")
        XCTAssertFalse(StudioPromoCodeRules.canEdit(server: false, role: "owner"))
        XCTAssertTrue(StudioPromoCodeRules.canEdit(server: nil, role: "owner"))
        XCTAssertTrue(StudioPromoCodeRules.canEdit(server: nil, role: "admin"))
        XCTAssertFalse(StudioPromoCodeRules.canEdit(server: nil, role: "finance"))
        XCTAssertFalse(StudioPromoCodeRules.canEdit(server: nil, role: "yard_setup"))
        XCTAssertFalse(StudioPromoCodeRules.canEdit(server: nil, role: nil))
    }
}

final class StudioPromoCodeFormTests: XCTestCase {
    private let today = "2026-12-29"

    private func errors(_ form: StudioPromoCodeForm, changing code: StudioPromoCode? = nil, others: [StudioPromoCode] = []) -> [String: String] {
        StudioPromoCodeRules.validate(form, changing: code, others: others, today: today, currency: "NGN")
    }

    private func good() -> StudioPromoCodeForm {
        var form = StudioPromoCodeRules.newForm(today: today)
        form.code = "NIGHTBUS15"
        return form
    }

    func testANewFormStartsAsOnTheWebsite() {
        let form = StudioPromoCodeRules.newForm(today: today)
        XCTAssertEqual(form.discount, .percentage)
        XCTAssertEqual(form.value, "10")
        XCTAssertEqual(form.scope, .all)
        XCTAssertEqual(form.startsOn, today)
        XCTAssertTrue(form.noEnd)
        XCTAssertFalse(form.isLimited)
        XCTAssertTrue(form.oncePerCustomer)
        XCTAssertEqual(errors(form), ["code": "Enter a code shoppers will type at checkout."])
        XCTAssertEqual(errors(good()), [:])
    }

    func testTheCode() {
        XCTAssertEqual(StudioPromoCodeRules.typedCode("night bus 15"), "NIGHTBUS15")
        XCTAssertEqual(StudioPromoCodeRules.typedCode("abcdefghijklmnopqrstuvwxyz").count, 20)
        var form = good()
        form.code = "AB"
        XCTAssertEqual(errors(form)["code"], "Use 3 to 20 letters or numbers, no spaces.")
        form.code = "SAVE-20"
        XCTAssertEqual(errors(form)["code"], "Use 3 to 20 letters or numbers, no spaces.")
        let other = StudioPromoCode(id: "pc_1", code: "WELCOME10", value: 10, startsOn: today)
        form.code = "welcome10"
        XCTAssertEqual(errors(form, others: [other])["code"], "You already have a promotion with this code.")
        XCTAssertNil(errors(form, changing: other, others: [other])["code"], "its own code is fine")
    }

    func testThePercentageAndTheAmount() {
        var form = good()
        for wrong in ["", "0", "91", "12.5", "ten", "-5"] {
            form.value = wrong
            XCTAssertEqual(errors(form)["value"], "Enter a whole percentage from 1 to 90.", wrong)
        }
        form.value = "90"
        XCTAssertNil(errors(form)["value"])
        form.discount = .fixed
        for wrong in ["", "0", "."] {
            form.value = wrong
            XCTAssertEqual(errors(form)["value"], "Enter an amount in NGN, more than 0.", wrong)
        }
        form.value = "5,000"
        XCTAssertEqual(StudioPromoCodeRules.value(form, currency: "NGN"), 500_000)
        form.value = "12.5"
        XCTAssertEqual(StudioPromoCodeRules.value(form, currency: "USD"), 1250)
        form.value = "500"
        XCTAssertEqual(StudioPromoCodeRules.value(form, currency: "JPY"), 500, "yen has no smaller unit")
    }

    func testWhatItAppliesTo() {
        var form = good()
        form.scope = .collection
        XCTAssertEqual(errors(form), ["collectionIds": "Choose a collection."])
        form.collectionId = "col_1"
        XCTAssertEqual(errors(form), [:])
        form.scope = .products
        XCTAssertEqual(errors(form), ["productIds": "Choose at least one product."])
        form.productIds = ["prd_1"]
        XCTAssertEqual(errors(form), [:])
    }

    func testTheDays() {
        var form = good()
        form.startsOn = "2026-12-28"
        XCTAssertEqual(errors(form)["startsOn"], "Start today or later.")
        let old = StudioPromoCode(id: "pc_1", code: "NIGHTBUS15", value: 10, startsOn: "2026-12-01")
        XCTAssertNil(errors(form, changing: old)["startsOn"], "a code that exists keeps its first day")
        form = good()
        form.noEnd = false
        form.endsOn = "2026-12-28"
        XCTAssertEqual(errors(form)["endsOn"], "The end date can't be before the start date.")
        form.endsOn = today
        XCTAssertEqual(errors(form), [:], "one day is fine")
        form.startsOn = "2027-02-01"
        XCTAssertEqual(StudioPromoCodeRules.settled(form).endsOn, "2027-02-01", "the last day goes along with the first")
        form.endsOn = "2027-03-01"
        XCTAssertEqual(StudioPromoCodeRules.settled(form), form)
    }

    func testTheLimit() {
        var form = good()
        form.isLimited = true
        XCTAssertEqual(errors(form), [:], "100 is filled in")
        for wrong in ["", "0"] {
            form.usageLimit = wrong
            XCTAssertEqual(errors(form)["usageLimit"], "Allow at least 1 use.", wrong)
        }
        form.usageLimit = "1000001"
        XCTAssertNotNil(errors(form)["usageLimit"])
        let used = StudioPromoCode(id: "pc_1", code: "NIGHTBUS15", value: 10, startsOn: today, used: 12)
        form.usageLimit = "11"
        XCTAssertEqual(errors(form, changing: used)["usageLimit"], "It's been used 12 times already, so the limit can't go below that.")
        form.usageLimit = "12"
        XCTAssertNil(errors(form, changing: used)["usageLimit"])
        form.isLimited = false
        form.usageLimit = ""
        XCTAssertEqual(errors(form), [:], "off: whatever is in the field doesn't count")
    }

    func testTheNote() {
        var form = good()
        form.note = String(repeating: "a", count: 80)
        XCTAssertEqual(errors(form), [:])
        form.note += "a"
        XCTAssertEqual(errors(form), ["note": "Keep the note to 80 characters or fewer."])
    }

    func testServerFieldErrors() {
        let mapped = StudioPromoCodeRules.fieldErrors(["code": "You already have a promotion with this code.", "productIds.3": "Choose products from your shop.", "discountType": "No."])
        XCTAssertEqual(mapped.fields, ["code": "You already have a promotion with this code.", "productIds": "Choose products from your shop."])
        XCTAssertEqual(mapped.other, ["No."])
    }
}

final class StudioPromoCodeBodyTests: XCTestCase {
    private let code = StudioPromoCode(id: "pc_1", code: "SAVE5000", note: "Old", discount: .fixed, value: 500_000, startsOn: "2026-12-01", endsOn: "2026-12-31", usageLimit: 100, oncePerCustomer: true, currency: "NGN")

    func testANewCodeSendsEverything() throws {
        var form = StudioPromoCodeRules.newForm(today: "2026-12-29")
        form.code = "nightbus15"
        form.note = "  For the newsletter "
        form.value = "15"
        // Chosen, then the other kind picked: only the chosen kind goes.
        form.scope = .collection
        form.collectionId = "col_1"
        form.productIds = ["prd_1"]
        let sent = try json(StudioPromoCodeRules.body(form, changing: nil, currency: "NGN"))
        XCTAssertEqual(Set(sent.keys), ["code", "note", "discountType", "value", "scope", "collectionIds", "productIds", "startsOn", "endsOn", "usageLimit", "oncePerCustomer", "paused"])
        XCTAssertEqual(sent["code"] as? String, "NIGHTBUS15")
        XCTAssertEqual(sent["note"] as? String, "For the newsletter")
        XCTAssertEqual(sent["discountType"] as? String, "percentage")
        XCTAssertEqual(sent["value"] as? Int, 15)
        XCTAssertEqual(sent["scope"] as? String, "collection")
        XCTAssertEqual(sent["collectionIds"] as? [String], ["col_1"])
        XCTAssertEqual(sent["productIds"] as? [String], [])
        XCTAssertEqual(sent["startsOn"] as? String, "2026-12-29")
        XCTAssertTrue(sent["endsOn"] is NSNull)
        XCTAssertTrue(sent["usageLimit"] is NSNull)
        XCTAssertEqual(sent["oncePerCustomer"] as? Bool, true)
        XCTAssertEqual(sent["paused"] as? Bool, false)
    }

    func testAChangeSendsOnlyWhatChanged() throws {
        let form = StudioPromoCodeRules.form(from: code)
        XCTAssertEqual(form.value, "5000", "minor units as typed money")
        XCTAssertTrue(StudioPromoCodeRules.body(form, changing: code, currency: "NGN").isEmpty)

        var next = form
        next.note = "New"
        next.noEnd = true
        next.isLimited = false
        let sent = try json(StudioPromoCodeRules.body(next, changing: code, currency: "NGN"))
        XCTAssertEqual(Set(sent.keys), ["note", "endsOn", "usageLimit"])
        XCTAssertEqual(sent["note"] as? String, "New")
        XCTAssertTrue(sent["endsOn"] is NSNull, "no end date: null, not left out")
        XCTAssertTrue(sent["usageLimit"] is NSNull)

        next = form
        next.discount = .percentage
        next.value = "20"
        XCTAssertEqual(StudioPromoCodeRules.body(next, changing: code, currency: "NGN"), StudioPromoCodeBody(discount: .percentage, value: 20))
    }

    func testAUsedCodeKeepsItsCodeDiscountAndProducts() throws {
        let used = StudioPromoCode(id: "pc_1", code: "SAVE5000", discount: .fixed, value: 500_000, startsOn: "2026-12-01", used: 3, currency: "NGN")
        XCTAssertTrue(StudioPromoCodeRules.isLocked(used))
        XCTAssertFalse(StudioPromoCodeRules.isLocked(code))
        XCTAssertFalse(StudioPromoCodeRules.isLocked(nil))
        var form = StudioPromoCodeRules.form(from: used)
        form.code = "OTHER"
        form.value = "1"
        form.scope = .products
        form.paused = true
        XCTAssertEqual(StudioPromoCodeRules.validate(form, changing: used, others: [], today: "2026-12-29", currency: "NGN"), [:])
        XCTAssertEqual(StudioPromoCodeRules.body(form, changing: used, currency: "NGN"), StudioPromoCodeBody(paused: true))
    }

    /// Used while the form was open: the server refuses the change with an error on every fixed field.
    func testACodeUsedMeanwhileKeepsWhatIsFixedAndTheRestAsTyped() {
        let open = StudioPromoCode(id: "pc_1", code: "SAVE5000", discount: .fixed, value: 500_000, startsOn: "2026-12-01", currency: "NGN")
        var form = StudioPromoCodeRules.form(from: open)
        form.discount = .percentage
        form.value = "30"
        form.scope = .products
        form.productIds = ["prd_1"]
        form.note = "Last call"
        XCTAssertFalse(StudioPromoCodeRules.isLocked(open))

        let used = StudioPromoCode(id: "pc_1", code: "SAVE5000", discount: .fixed, value: 500_000, startsOn: "2026-12-01", used: 1, currency: "NGN")
        form = StudioPromoCodeRules.fixed(form, to: used)
        XCTAssertEqual(form.discount, .fixed)
        XCTAssertEqual(form.value, StudioPromoCodeRules.form(from: used).value)
        XCTAssertEqual(form.scope, .all)
        XCTAssertEqual(form.productIds, [])
        XCTAssertEqual(form.note, "Last call")
        XCTAssertEqual(StudioPromoCodeRules.body(form, changing: used, currency: "NGN"), StudioPromoCodeBody(note: "Last call"))

        let message = "This code has been used."
        let errors = ["discountType": message, "value": message, "scope": message, "productIds.0": message, "usageLimit": "Allow at least 1 use."]
        XCTAssertEqual(StudioPromoCodeRules.withoutFixed(errors), ["usageLimit": "Allow at least 1 use."])
    }

    func testPausing() throws {
        let sent = try json(StudioPromoCodeBody(paused: true))
        XCTAssertEqual(Set(sent.keys), ["paused"])
        XCTAssertEqual(sent["paused"] as? Bool, true)
        func with(_ status: StudioPromoCode.Status) -> StudioPromoCode {
            StudioPromoCode(id: "pc_1", code: "SAVE", value: 10, startsOn: "2026-12-01", status: status)
        }
        XCTAssertTrue(StudioPromoCodeRules.canPause(with(.active)))
        XCTAssertTrue(StudioPromoCodeRules.canPause(with(.scheduled)))
        XCTAssertFalse(StudioPromoCodeRules.canPause(with(.paused)))
        XCTAssertFalse(StudioPromoCodeRules.canPause(with(.ended)))
        XCTAssertFalse(StudioPromoCodeRules.canPause(with(.usedUp)))
    }
}

final class StudioPromoCodeWordsTests: XCTestCase {
    func testDays() throws {
        XCTAssertEqual(StudioPromoDay.text("2027-01-04"), "4 Jan 2027")
        XCTAssertEqual(StudioPromoDay.text("2027-01-04", year: false), "4 Jan")
        XCTAssertEqual(StudioPromoDay.text("soon"), "soon")
        let day = try XCTUnwrap(StudioPromoDay.date("2027-01-04"))
        XCTAssertEqual(StudioPromoDay.iso(day), "2027-01-04", "there and back, whatever the phone's zone")
    }

    func testTodayIsTheShopsDay() throws {
        // Half past eleven at night in London is already the new year in Lagos, and still the afternoon before in Los Angeles.
        let now = try XCTUnwrap(YardDate.parse("2026-12-31T23:30:00.000Z"))
        let lagos = StudioPromoShop(currency: "NGN", timeZone: "Africa/Lagos")
        let angeles = StudioPromoShop(currency: "USD", timeZone: "America/Los_Angeles")
        XCTAssertEqual(StudioPromoDay.today(in: lagos.zone, now: now), "2027-01-01")
        XCTAssertEqual(StudioPromoDay.today(in: angeles.zone, now: now), "2026-12-31")
    }

    func testTheDatesOnARow() {
        func dates(_ from: String, _ to: String?) -> String {
            StudioPromoCodeRules.datesText(StudioPromoCode(id: "pc_1", code: "SAVE", value: 10, startsOn: from, endsOn: to))
        }
        XCTAssertEqual(dates("2027-01-04", nil), "From 4 Jan 2027")
        XCTAssertEqual(dates("2026-10-20", "2026-12-31"), "20 Oct to 31 Dec 2026")
        XCTAssertEqual(dates("2026-12-20", "2027-01-04"), "20 Dec 2026 to 4 Jan 2027")
    }

    func testTheDiscountAndWhatItCovers() {
        let percent = StudioPromoCode(id: "pc_1", code: "SAVE", value: 10, startsOn: "2026-12-01")
        XCTAssertEqual(StudioPromoCodeRules.discountText(percent), "10% off")
        let fixed = StudioPromoCode(id: "pc_1", code: "SAVE", discount: .fixed, value: 500_000, startsOn: "2026-12-01", currency: "NGN")
        XCTAssertEqual(StudioPromoCodeRules.discountText(fixed), "\(Formatters.price(minor: 500_000, currency: "NGN")) off")

        let collections = [StudioCollection(id: "col_1", name: "Night bus")]
        func scope(_ scope: StudioPromoCode.Scope, collections ids: [String] = [], products: [String] = []) -> String {
            StudioPromoCodeRules.scopeText(StudioPromoCode(id: "pc_1", code: "SAVE", value: 10, scope: scope, collectionIds: ids, productIds: products, startsOn: "2026-12-01"), collections: collections)
        }
        XCTAssertEqual(scope(.all), "All products")
        XCTAssertEqual(scope(.collection, collections: ["col_1"]), "Night bus")
        XCTAssertEqual(scope(.collection, collections: ["col_9"]), "A collection", "deleted, or not read yet")
        XCTAssertEqual(scope(.products, products: ["prd_1"]), "1 product")
        XCTAssertEqual(scope(.products, products: ["prd_1", "prd_2"]), "2 products")
    }

    func testTheUses() {
        func uses(_ used: Int, limit: Int? = nil, sales: Int = 0) -> String {
            StudioPromoCodeRules.usesText(StudioPromoCode(id: "pc_1", code: "SAVE", value: 10, startsOn: "2026-12-01", usageLimit: limit, used: used, salesMinor: sales, currency: "NGN"))
        }
        XCTAssertEqual(uses(0), "Not used yet")
        XCTAssertEqual(uses(1), "Used 1 time")
        XCTAssertEqual(uses(12), "Used 12 times")
        XCTAssertEqual(uses(12, limit: 100), "Used 12 of 100")
        XCTAssertEqual(uses(12, sales: 12_000_000), "Used 12 times · \(Formatters.price(minor: 12_000_000, currency: "NGN")) in sales")
    }

    func testTheOrderAndTheStatus() {
        func code(_ id: String, _ status: StudioPromoCode.Status, from day: String = "2026-12-01") -> StudioPromoCode {
            StudioPromoCode(id: id, code: "SAVE", value: 10, startsOn: day, status: status)
        }
        let codes = [code("ended", .ended), code("paused", .paused), code("older", .active), code("newer", .active, from: "2026-12-20"), code("next", .scheduled), code("older2", .active)]
        XCTAssertEqual(StudioPromoCodeRules.sorted(codes).map(\.id), ["newer", "older", "older2", "next", "paused", "ended"])
        XCTAssertEqual(StudioPromoCodeRules.statusLabel(.active), "Active")
        XCTAssertEqual(StudioPromoCodeRules.statusLabel(.usedUp), "Limit reached")
    }
}

final class StudioPromoCodesSupportTests: XCTestCase {
    @MainActor
    func testTheRowShowsOnlyOnceTheServerHasThem() {
        let support = StudioPromoCodesSupport()
        XCTAssertNil(support.isThere)
        support.answered(APIError(status: 0, code: "network", message: "Offline"))
        support.answered(APIError(status: 403, code: "forbidden", message: "No"))
        XCTAssertNil(support.isThere, "says nothing about it: asked again next time")
        support.answered(APIError(status: 404, code: "not_found", message: "Not found"))
        XCTAssertEqual(support.isThere, false)
        support.answered(nil)
        XCTAssertEqual(support.isThere, true)
    }
}
