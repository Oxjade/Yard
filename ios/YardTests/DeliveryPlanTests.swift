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

    // MARK: Set all

    func testSetAllShowsOnlyWhenTwoBrandsHaveTwoDeliveryOptions() {
        let all = brands()
        XCTAssertTrue(DeliveryPlan.showsSetAll(all))
        XCTAssertFalse(DeliveryPlan.showsSetAll([all[0], all[2]]), "pickup doesn't count as a delivery option")
        XCTAssertFalse(DeliveryPlan.showsSetAll([all[0]]))
        let gone = opt("express", 550_000, "2026-12-10", "2026-12-11", available: false)
        let unavailable = [all[0], DeliveryPlan.Brand(brandId: "b2", name: "Lagos Static", options: [bStd, gone], chosen: bStd)]
        XCTAssertFalse(DeliveryPlan.showsSetAll(unavailable), "an unavailable option doesn't count")
    }

    func testCheapestTakesTheLowestPriceNeverPickup() {
        XCTAssertEqual(DeliveryPlan.choices(.cheapest, for: brands()), ["b1": "standard", "b2": "standard", "b3": "standard"])
    }

    func testFastestTakesTheEarliestArrival() {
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

    func testMatchesAndDifference() {
        XCTAssertTrue(DeliveryPlan.matches(.cheapest, brands: brands()))
        XCTAssertFalse(DeliveryPlan.matches(.fastest, brands: brands()))
        XCTAssertTrue(DeliveryPlan.matches(.fastest, brands: brands(aExp, bExp, cStd)))
        XCTAssertEqual(DeliveryPlan.difference(.fastest, brands: brands()), 680_000)
        XCTAssertEqual(DeliveryPlan.difference(.cheapest, brands: brands()), 0)
        XCTAssertEqual(DeliveryPlan.difference(.cheapest, brands: brands(aStd, bExp, cStd)), -230_000)
        XCTAssertNil(DeliveryPlan.difference(.fastest, brands: brands(aStd, bStd, nil)), "not priced yet")
    }

    // MARK: Your parcels

    func testSummaryOrdersByArrivalAndMarksFirstAndLast() throws {
        let s = try XCTUnwrap(DeliveryPlan.summary(brands()))
        XCTAssertEqual(s.rangeLine, "Everything arrives between Thu 10 and Fri 18 Dec")
        XCTAssertEqual(s.rows.map { $0.brandId }, ["b1", "b2", "b3"])
        XCTAssertEqual(s.rows.map { $0.words }, ["10–12 Dec", "11–14 Dec", "15–18 Dec"])
        XCTAssertEqual(s.rows.map { $0.mark }, [.first, nil, .last])
        XCTAssertEqual(s.rows.map { $0.from }, ["from Lagos", "from Abuja", nil])
        XCTAssertEqual(DeliveryPlan.Mark.first.rawValue, "arrives first")
        XCTAssertEqual(DeliveryPlan.Mark.last.rawValue, "arrives last")
    }

    func testSummaryFollowsTheChoices() throws {
        let s = try XCTUnwrap(DeliveryPlan.summary(brands(aStd, bExp, cStd)))
        XCTAssertEqual(s.rows.map { $0.brandId }, ["b2", "b1", "b3"])
        XCTAssertEqual(s.rangeLine, "Everything arrives between Thu 10 and Fri 18 Dec")
    }

    func testPickupIsReadyForPickupAndLeftOutOfTheRange() throws {
        let s = try XCTUnwrap(DeliveryPlan.summary(brands(aPick, bStd, cStd)))
        XCTAssertEqual(s.rangeLine, "Everything arrives between Fri 11 and Fri 18 Dec")
        XCTAssertEqual(s.rows.map { $0.brandId }, ["b2", "b3", "b1"])
        XCTAssertEqual(s.rows.last?.words, "ready for pickup")
        XCTAssertNil(s.rows.last?.mark)
    }

    func testNotPricedYetCoversOnlyTheKnownOnes() throws {
        let s = try XCTUnwrap(DeliveryPlan.summary(brands(aStd, nil, opt("standard", 280_000, nil, nil))))
        XCTAssertEqual(s.rangeLine, "Everything arrives between Thu 10 and Sat 12 Dec")
        XCTAssertEqual(s.rows.map { $0.words }, ["10–12 Dec", "arrival shown once priced", "arrival shown once priced"])
        XCTAssertEqual(s.rows.map { $0.mark }, [nil, nil, nil], "one dated parcel: nothing to mark")
    }

    func testNoneKnownOmitsTheLine() throws {
        let s = try XCTUnwrap(DeliveryPlan.summary(brands(nil, nil, nil)))
        XCTAssertNil(s.rangeLine)
        XCTAssertEqual(s.rows.filter { $0.words == "arrival shown once priced" }.count, 3)
    }

    func testEqualArrivalsAreNotMarkedAndSingleBrandHasNoSummary() throws {
        let s = try XCTUnwrap(DeliveryPlan.summary(brands(aStd, aStd, nil)))
        XCTAssertEqual(s.rows.map { $0.mark }, [nil, nil, nil])
        XCTAssertNil(DeliveryPlan.summary(Array(brands().prefix(1))))
    }

    func testRangeLineAcrossMonthsAndOneDay() {
        XCTAssertEqual(DeliveryPlan.rangeLine(from: "2026-12-30", to: "2027-01-02"), "Everything arrives between Wed 30 Dec and Sat 2 Jan")
        XCTAssertEqual(DeliveryPlan.rangeLine(from: "2026-12-11", to: "2026-12-11"), "Everything arrives on Fri 11 Dec")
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
