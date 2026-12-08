import XCTest
@testable import Yard

// Multi-brand delivery at checkout: "Set all" (Cheapest / Fastest) and "Your parcels"
// (DeliveryPlan.swift). Mirrors Android DeliveryPlanTest.

private func opt(_ service: String, _ minor: Int, _ from: String?, _ to: String?, key: String? = nil, available: Bool = true, free: Bool = false, label: String? = nil) -> BagQuoteOption {
    BagQuoteOption(
        service: service,
        label: label ?? service.capitalized,
        available: available,
        priceMinor: minor,
        currency: "NGN",
        free: free,
        estimate: (from != nil || to != nil) ? BagEstimate(arrivalFrom: from, arrivalTo: to) : nil,
        key: key
    )
}

final class DeliveryPlanTests: XCTestCase {
    private let aStd = opt("standard", 450_000, "2026-12-10", "2026-12-12")
    private let aExp = opt("express", 900_000, "2026-12-09", "2026-12-10")
    private let aPick = opt("pickup", 0, "2026-12-09", "2026-12-09", free: true)
    private let bStd = opt("standard", 320_000, "2026-12-11", "2026-12-14")
    private let bExp = opt("express", 550_000, "2026-12-10", "2026-12-11")
    private let cStd = opt("standard", 280_000, "2026-12-15", "2026-12-18")

    private func brands() -> [DeliveryPlan.Brand] {
        brands(aStd, bStd, cStd)
    }

    private func brands(_ ca: BagQuoteOption?, _ cb: BagQuoteOption?, _ cc: BagQuoteOption?) -> [DeliveryPlan.Brand] {
        [
            DeliveryPlan.Brand(brandId: "b1", name: "Acme Studio", options: [aStd, aExp, aPick], chosen: ca, fromCity: "Lagos"),
            DeliveryPlan.Brand(brandId: "b2", name: "Lagos Static", options: [bStd, bExp], chosen: cb, fromCity: "Abuja"),
            DeliveryPlan.Brand(brandId: "b3", name: "Kente House", options: [cStd, opt("pickup", 0, nil, nil, free: true, label: "Kente House, Ikeja")], chosen: cc),
        ]
    }

    // MARK: Order-level choice

    func testStandardIsEachBrandsCheapestNeverPickup() {
        XCTAssertEqual(DeliveryPlan.choices(.cheapest, for: brands()), ["b1": "standard", "b2": "standard", "b3": "standard"])
        XCTAssertEqual(DeliveryPlan.Preference.cheapest.title, "Standard")
        XCTAssertEqual(DeliveryPlan.Preference.fastest.title, "Express")
    }

    func testExpressIsEachBrandsFastest() {
        XCTAssertEqual(DeliveryPlan.choices(.fastest, for: brands()), ["b1": "express", "b2": "express", "b3": "standard"])
    }

    func testTiesGoToTheFasterOrTheCheaper() {
        let slowCheap = opt("standard", 300_000, "2026-12-12", "2026-12-14", key: "c:gig:standard")
        let fastCheap = opt("express", 300_000, "2026-12-10", "2026-12-11", key: "c:kwik:express")
        XCTAssertEqual(DeliveryPlan.pick(.cheapest, from: [slowCheap, fastCheap])?.optionKey, "c:kwik:express", "a price tie goes to the faster")
        let dear = opt("express", 700_000, "2026-12-10", "2026-12-11", key: "a")
        let cheap = opt("express", 500_000, "2026-12-10", "2026-12-11", key: "b")
        XCTAssertEqual(DeliveryPlan.pick(.fastest, from: [dear, cheap])?.optionKey, "b", "an arrival tie goes to the cheaper")
    }

    func testNeverPicksUnavailableOrPickupAndFreeCountsAsZero() {
        let dear = opt("standard", 500_000, "2026-12-12", "2026-12-14")
        let gone = opt("express", 100, "2026-12-09", "2026-12-09", available: false)
        let freeSlow = opt("economy", 900_000, "2026-12-20", "2026-12-24", free: true)
        XCTAssertEqual(DeliveryPlan.pick(.cheapest, from: [dear, gone, aPick, freeSlow])?.optionKey, "economy")
        XCTAssertEqual(DeliveryPlan.pick(.fastest, from: [dear, gone, aPick, freeSlow])?.optionKey, "standard")
        XCTAssertNil(DeliveryPlan.pick(.fastest, from: [aPick, gone]))
    }

    func testAnOptionWithoutAnEstimateIsNeverTheFastest() {
        let unknown = opt("express", 100_000, nil, nil)
        XCTAssertEqual(DeliveryPlan.pick(.fastest, from: [unknown, aStd])?.optionKey, "standard")
    }

    func testOrderTotalsAndArrival() {
        let standard = DeliveryPlan.quote(.cheapest, brands: brands())
        XCTAssertEqual(standard.totalMinor, 450_000 + 320_000 + 280_000)
        XCTAssertEqual(standard.arrival, "Everything arrives by Fri 18 Dec")
        let express = DeliveryPlan.quote(.fastest, brands: brands())
        XCTAssertEqual(express.totalMinor, 900_000 + 550_000 + 280_000)
        XCTAssertEqual(DeliveryPlan.quote(.fastest, brands: Array(brands().prefix(2))).arrival, "Everything arrives by Fri 11 Dec")
        var unpriced = brands(aStd, bStd, nil)
        unpriced[2] = DeliveryPlan.Brand(brandId: "b3", name: "Kente House", options: [], chosen: nil)
        XCTAssertNil(DeliveryPlan.quote(.cheapest, brands: unpriced).totalMinor, "a brand not priced yet: no total")
        XCTAssertEqual(DeliveryPlan.current(brands(aStd, bExp, cStd)), DeliveryPlan.Quote(totalMinor: 450_000 + 550_000 + 280_000, arrival: "Everything arrives by Fri 18 Dec"))
        XCTAssertEqual(DeliveryPlan.current(brands(aPick, bStd, cStd)).arrival, "Everything arrives by Fri 18 Dec", "pickup is left out of the arrival")
        XCTAssertNil(DeliveryPlan.current(brands(nil, nil, nil)).arrival)
    }

    func testExpressOnlyWhenItDiffersWithAStandardOnlyNote() {
        XCTAssertTrue(DeliveryPlan.offersExpress(brands()))
        XCTAssertEqual(DeliveryPlan.standardOnlyNote(brands()), "Kente House ships Standard only")
        let twoSlow = brands() + [DeliveryPlan.Brand(brandId: "b4", name: "Ember Goods", options: [cStd], chosen: cStd)]
        XCTAssertEqual(DeliveryPlan.standardOnlyNote(twoSlow), "2 brands ship Standard only")
        XCTAssertNil(DeliveryPlan.standardOnlyNote(Array(brands().prefix(2))))
        let onlyStandard = [
            DeliveryPlan.Brand(brandId: "b1", name: "A", options: [aStd, aPick], chosen: aStd),
            DeliveryPlan.Brand(brandId: "b3", name: "K", options: [cStd], chosen: cStd),
        ]
        XCTAssertFalse(DeliveryPlan.offersExpress(onlyStandard))
        XCTAssertNil(DeliveryPlan.standardOnlyNote(onlyStandard))
    }

    func testExpressSubtitleSaysWhatItSpeedsUp() {
        XCTAssertEqual(DeliveryPlan.expressDetail(brands()), "2 parcels arrive sooner, by Fri 11 Dec", "Kente House bounds both: say what Express speeds up")
        XCTAssertEqual(DeliveryPlan.expressDetail(Array(brands().prefix(2))), "Everything arrives by Fri 11 Dec", "Express brings the whole order forward")
        let all = brands()
        XCTAssertEqual(DeliveryPlan.expressDetail([all[0], all[2]]), "1 parcel arrives sooner, by Thu 10 Dec")
        let undated = [
            DeliveryPlan.Brand(brandId: "b1", name: "A", options: [opt("standard", 1, nil, nil), opt("express", 2, nil, nil)], chosen: nil),
            DeliveryPlan.Brand(brandId: "b2", name: "B", options: [opt("standard", 1, nil, nil), opt("express", 2, nil, nil)], chosen: nil),
        ]
        XCTAssertNil(DeliveryPlan.expressDetail(undated), "no estimates: nothing to say")
    }

    func testSelectionIsStandardExpressOrCustom() {
        XCTAssertEqual(DeliveryPlan.selection(brands()), .standard)
        XCTAssertEqual(DeliveryPlan.selection(brands(aExp, bExp, cStd)), .express)
        XCTAssertEqual(DeliveryPlan.selection(brands(aExp, bStd, cStd)), .custom)
        XCTAssertEqual(DeliveryPlan.selection(brands(aPick, bStd, cStd)), .custom, "pickup chosen for a brand: custom")
        let unpriced = brands().map { DeliveryPlan.Brand(brandId: $0.brandId, name: $0.name, options: [], chosen: nil) }
        XCTAssertEqual(DeliveryPlan.selection(unpriced), .standard, "nothing to pick yet: Standard")
    }

    func testPickupOffered() {
        XCTAssertTrue(DeliveryPlan.offersPickup(brands()))
        XCTAssertFalse(DeliveryPlan.offersPickup([DeliveryPlan.Brand(brandId: "b2", name: "L", options: [bStd, bExp], chosen: bStd)]))
    }

    // MARK: Your parcels

    func testParcelsInArrivalOrderWithFirstAndLast() {
        let rows = DeliveryPlan.parcels(brands())
        XCTAssertEqual(rows.map { $0.brandId }, ["b1", "b2", "b3"])
        XCTAssertEqual(rows.map { $0.words }, ["10–12 Dec", "11–14 Dec", "15–18 Dec"])
        XCTAssertEqual(rows.map { $0.mark }, [.first, nil, .last])
        XCTAssertEqual(rows.map { $0.from }, ["from Lagos", "from Abuja", nil])
        XCTAssertEqual(rows.map { $0.option?.priceMinor }, [450_000, 320_000, 280_000])
        XCTAssertEqual(DeliveryPlan.Mark.first.rawValue, "arrives first")
        XCTAssertEqual(DeliveryPlan.Mark.last.rawValue, "arrives last")
    }

    func testParcelsFollowTheChoices() {
        XCTAssertEqual(DeliveryPlan.parcels(brands(aStd, bExp, cStd)).map { $0.brandId }, ["b2", "b1", "b3"])
    }

    func testPickupIsReadyForPickupAfterTheDatedOnes() {
        let rows = DeliveryPlan.parcels(brands(aPick, bStd, cStd))
        XCTAssertEqual(rows.map { $0.brandId }, ["b2", "b3", "b1"])
        XCTAssertEqual(rows.last?.words, "ready for pickup")
        XCTAssertNil(rows.last?.mark)
    }

    func testNotPricedYet() {
        let rows = DeliveryPlan.parcels(brands(aStd, nil, opt("standard", 280_000, nil, nil)))
        XCTAssertEqual(rows.map { $0.words }, ["10–12 Dec", "arrival shown once priced", "arrival shown once priced"])
        XCTAssertTrue(rows[1].isPending)
        XCTAssertNil(rows[1].option)
        XCTAssertEqual(rows.map { $0.mark }, [nil, nil, nil], "one dated parcel: nothing to mark")
    }

    func testEqualArrivalsAreNotMarked() {
        XCTAssertEqual(DeliveryPlan.parcels(brands(aStd, aStd, nil)).map { $0.mark }, [nil, nil, nil])
    }

    func testArrivesBy() {
        XCTAssertEqual(DeliveryPlan.arrivesBy("2027-01-02"), "Everything arrives by Sat 2 Jan")
        XCTAssertNil(DeliveryPlan.arrivesBy("soon"))
    }

    // MARK: Ship-from (the quote's brand.originCity)

    func testOriginCityDecodesLenientlyFromTheQuoteBrand() throws {
        let json = #"{"groups":[{"brandId":"b1","brand":{"id":"b1","name":"Acme","originCity":"Lagos","originCountry":"NG"},"options":[]},{"brandId":"b2","options":[]},{"brandId":"b3","brand":{"name":"Kente","originCity":"  "},"options":[]},{"brandId":"b4","brand":{"name":"Odd","originCity":7},"options":[]},{"brandId":"b5","brand":"odd","options":[]}]}"#
        let groups = try JSONDecoder().decode(BagShippingQuoteResponse.self, from: Data(json.utf8)).groups
        XCTAssertEqual(groups.count, 5)
        XCTAssertEqual(groups[0].originCity, "Lagos")
        XCTAssertEqual(groups[0].brandName, "Acme")
        XCTAssertNil(groups[1].originCity)
        XCTAssertNil(groups[2].originCity, "empty → omitted")
        XCTAssertNil(groups[3].originCity, "an odd value is ignored")
        XCTAssertEqual(groups[3].brandName, "Odd")
        XCTAssertNil(groups[4].originCity)
    }
}
