import XCTest
@testable import Yard

// The port of src/lib/price-filter.ts (Features/Shop/PriceFilter.swift), mirroring the website's
// src/server/catalog/price-filter.test.ts and the Android PriceFilterTest.

final class PriceFilterTests: XCTestCase {
    private func r(_ min: Double? = nil, _ max: Double? = nil) -> PriceFilterRange { PriceFilterRange(min: min, max: max) }

    func testPresetsPerCurrency() {
        XCTAssertEqual(PriceFilter.presets("NGN"), [r(nil, 10_000), r(10_000, 25_000), r(25_000, 50_000), r(50_000, nil)])
        XCTAssertEqual(PriceFilter.presets("USD"), [r(nil, 6), r(6, 15), r(15, 30), r(30, nil)])
        XCTAssertEqual(PriceFilter.presets("JPY"), [r(nil, 1000), r(1000, 2500), r(2500, 5000), r(5000, nil)])
        for c in ["GBP", "EUR", "GHS", "KES", "ZAR", "KRW", "MXN"] {
            let p = PriceFilter.presets(c)
            XCTAssertEqual(p.count, 4, c)
            let edges = p.flatMap { [$0.min, $0.max].compactMap { $0 } }
            for i in 1..<edges.count { XCTAssertGreaterThanOrEqual(edges[i], edges[i - 1], c) }
        }
        XCTAssertEqual(PriceFilter.niceRound(6.58), 6)
        XCTAssertEqual(PriceFilter.niceRound(993), 1000)
        XCTAssertEqual(PriceFilter.niceRound(16.4), 15)
    }

    func testConvertsRangesOutwards() {
        XCTAssertEqual(PriceFilter.convertRange(r(10_000, 25_000), from: "NGN", to: "USD"), r(6, 17))
        XCTAssertEqual(PriceFilter.convertRange(r(10, nil), from: "USD", to: "USD"), r(10, nil))
    }

    func testLabelsPresetsAndTypedRanges() {
        XCTAssertEqual(PriceFilter.rangeLabel(r(nil, 10_000), currency: "NGN"), "Under ₦10K")
        XCTAssertEqual(PriceFilter.rangeLabel(r(10_000, 25_000), currency: "NGN"), "₦10K–₦25K")
        XCTAssertEqual(PriceFilter.rangeLabel(r(25_000, 50_000), currency: "NGN"), "₦25K–₦50K")
        XCTAssertEqual(PriceFilter.rangeLabel(r(50_000, nil), currency: "NGN"), "₦50K+")
        XCTAssertEqual(PriceFilter.rangeLabel(r(12_000, nil), currency: "NGN"), "From ₦12K")
        XCTAssertEqual(PriceFilter.rangeLabel(r(nil, 8_000), currency: "NGN"), "Up to ₦8K")
        XCTAssertEqual(PriceFilter.rangeLabel(r(6, 15), currency: "USD"), "$6–$15")
        XCTAssertEqual(PriceFilter.rangeLabel(r(nil, 6), currency: "USD"), "Under $6")
        XCTAssertEqual(PriceFilter.rangeLabel(r(30, nil), currency: "USD"), "$30+")
        XCTAssertEqual(PriceFilter.rangeLabel(r(2.5, 8), currency: "GBP"), "£2.50–£8")
        XCTAssertEqual(PriceFilter.rangeLabel(r(), currency: "NGN"), "")
    }

    func testChipLabelInTheShopperCurrency() {
        XCTAssertEqual(PriceFilter.chipLabel(nil, currency: "NGN"), "Price")
        XCTAssertEqual(PriceFilter.chipLabel(PriceFilterValue(range: r(25_000, 50_000), cur: "NGN"), currency: "NGN"), "₦25K–₦50K")
        XCTAssertEqual(PriceFilter.chipLabel(PriceFilterValue(range: r(10_000, 25_000), cur: "NGN"), currency: "USD"), "$6–$17")
    }

    func testParsesATypedBound() {
        XCTAssertEqual(PriceFilter.parseBound("10,000", currency: "NGN"), .value(10_000))
        XCTAssertEqual(PriceFilter.parseBound(" 49.99 ", currency: "USD"), .value(49.99))
        XCTAssertEqual(PriceFilter.parseBound("", currency: "NGN"), .empty)
        XCTAssertEqual(PriceFilter.parseBound(nil, currency: "NGN"), .empty)
        for bad in ["-5", "1e5", "abc", "1.234", "99999999999"] {
            XCTAssertEqual(PriceFilter.parseBound(bad, currency: "USD"), .invalid, bad)
        }
        XCTAssertEqual(PriceFilter.parseBound("1.5", currency: "JPY"), .invalid)
    }

    func testChecksTheFieldsLikeTheWebsite() {
        XCTAssertEqual(PriceFilter.check(min: "10,000", max: "25,000", currency: "NGN").range, r(10_000, 25_000))
        XCTAssertEqual(PriceFilter.check(min: "0", max: "5000", currency: "NGN").range, r(nil, 5_000))
        XCTAssertEqual(PriceFilter.check(min: "50000", max: "100", currency: "NGN").maxError, "Max must be higher than min.")
        XCTAssertTrue(PriceFilter.check(min: "50000", max: "100", currency: "NGN").isCrossField)
        XCTAssertEqual(PriceFilter.check(min: "-1", max: "", currency: "NGN").minError, "Enter an amount of zero or more.")
        XCTAssertEqual(PriceFilter.check(min: "", max: "0", currency: "NGN").maxError, "Enter an amount above zero.")
        XCTAssertEqual(PriceFilter.check(min: "", max: "2000000000", currency: "NGN").maxError, "Enter a smaller amount.")
        XCTAssertFalse(PriceFilter.check(min: "abc", max: "", currency: "NGN").isValid)
        XCTAssertEqual(PriceFilter.check(min: "", max: "", currency: "NGN").range, r())
    }

    func testGroupsForTheFields() {
        XCTAssertEqual(PriceFilter.grouped(10_000, currency: "NGN"), "10,000")
        XCTAssertEqual(PriceFilter.grouped(49.99, currency: "USD"), "49.99")
        XCTAssertEqual(PriceFilter.grouped(1500, currency: "JPY"), "1,500")
    }

    func testBuildsTheRequests() {
        func pairs(_ items: [URLQueryItem]) -> [String] { items.map { "\($0.name)=\($0.value ?? "")" } }
        XCTAssertEqual(pairs(PriceFilter.catalogQuery(nil)), [])
        XCTAssertEqual(pairs(PriceFilter.catalogQuery(PriceFilterValue(range: r(10_000, 25_000), cur: "NGN"))), ["minPrice=10000", "maxPrice=25000", "cur=NGN"])
        XCTAssertEqual(pairs(PriceFilter.catalogQuery(PriceFilterValue(range: r(nil, 49.99), cur: "USD"))), ["maxPrice=49.99", "cur=USD"])
        XCTAssertEqual(pairs(PriceFilter.searchQuery(PriceFilterValue(range: r(10_000, 25_000), cur: "NGN"), currency: "NGN")), ["min=1000000", "max=2500000"])
        XCTAssertEqual(pairs(PriceFilter.searchQuery(PriceFilterValue(range: r(6, nil), cur: "USD"), currency: "USD")), ["min=600"])
        XCTAssertEqual(pairs(PriceFilter.searchQuery(PriceFilterValue(range: r(nil, 10_000), cur: "NGN"), currency: "USD")), ["max=658"])
        XCTAssertEqual(PriceFilter.filterCurrency("xyz"), "NGN")
        XCTAssertEqual(PriceFilter.filterCurrency("usd"), "USD")
    }
}
