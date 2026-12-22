import XCTest
import SwiftUI
@testable import Yard

/// "Hide amounts": what is drawn and spoken in place of money.
final class HiddenAmountsTests: XCTestCase {
    private typealias Part = HiddenAmounts.Part

    func testDecoyPerCurrency() {
        XCTAssertEqual(HiddenAmounts.decoy(currency: "NGN"), "₦000,000")
        XCTAssertEqual(HiddenAmounts.decoy(currency: "GBP"), "£000,000")
        XCTAssertEqual(HiddenAmounts.decoy(currency: "GHS"), "GH₵000,000")
        XCTAssertEqual(HiddenAmounts.decoy(currency: "XAF"), "XAF000,000")
    }

    /// The decoy depends on the currency alone: no digit, sign or length of the amount shows.
    func testDecoyNeverFollowsTheAmount() {
        for currency in ["NGN", "USD", "GBP", "EUR", "GHS", "KES", "ZAR", "MXN"] {
            for minor in [0, 5, 4_500, 115_000_000, 98_765_432_100, -30_000] {
                let amount = Formatters.price(minor: minor, currency: currency)
                XCTAssertEqual(HiddenAmounts.decoy(for: amount), HiddenAmounts.decoy(currency: currency), amount)
            }
        }
    }

    func testDeltaSplitsIntoMoneyAndWords() {
        XCTAssertEqual(HiddenAmounts.parts("+₦300,000 past week"), [Part(text: "+₦300,000", isMoney: true), Part(text: "past week", isMoney: false)])
        XCTAssertEqual(HiddenAmounts.parts("\u{2212}₦5,000 today"), [Part(text: "\u{2212}₦5,000", isMoney: true), Part(text: "today", isMoney: false)])
        XCTAssertEqual(HiddenAmounts.parts("KSh8,296 refunded"), [Part(text: "KSh8,296", isMoney: true), Part(text: "refunded", isMoney: false)])
        XCTAssertEqual(HiddenAmounts.parts("Also £1,250 · $300"), [
            Part(text: "Also", isMoney: false), Part(text: "£1,250", isMoney: true),
            Part(text: "·", isMoney: false), Part(text: "$300", isMoney: true),
        ])
        // A euro amount keeps its no-break space: still one amount.
        let euro = Formatters.price(minor: 125_000, currency: "EUR")
        XCTAssertEqual(HiddenAmounts.parts("\(euro) refunded"), [Part(text: euro, isMoney: true), Part(text: "refunded", isMoney: false)])
    }

    func testCountsAreNotMoney() {
        for line in ["No orders past week", "3 orders", "+12 orders past week", "7-day orders"] {
            XCTAssertEqual(HiddenAmounts.parts(line), [Part(text: line, isMoney: false)])
            XCTAssertEqual(HiddenAmounts.spoken(line, hidden: true), line)
        }
    }

    func testSpokenWordsNeverCarryAHiddenAmount() {
        XCTAssertEqual(HiddenAmounts.spoken("+₦300,000 past week", hidden: false), "+₦300,000 past week")
        XCTAssertEqual(HiddenAmounts.spoken("+₦300,000 past week", hidden: true), "Amount hidden past week")
        XCTAssertEqual(HiddenAmounts.spoken("Also £1,250 · $300", hidden: true), "Also Amount hidden · Amount hidden")
    }

    /// The violet card's figure, drawn: while hidden, two very different amounts give the same picture.
    @MainActor
    func testHiddenPictureNeverFollowsTheAmount() throws {
        func picture(_ minor: Int, _ note: String, hidden: Bool) throws -> SnapshotPixels {
            let view = StudioHomeFigure(
                label: "30-day sales", amount: StudioHomeAmount.money(minor: minor, currency: "NGN"),
                note: note, amountsHidden: .constant(hidden)
            )
            .padding(.vertical, Spacing.xxl)
            .frame(width: 345)
            .background(Color.yard.studioAccent)
            let image = try XCTUnwrap(ImageRenderer(content: view).uiImage)
            return try XCTUnwrap(SnapshotPixels(image))
        }
        func difference(_ a: SnapshotPixels, _ b: SnapshotPixels) -> Int {
            guard a.width == b.width, a.height == b.height else { return 255 }
            var most = 0
            for y in 0..<a.height {
                for x in 0..<a.width {
                    let p = a.rgb(x, y)
                    let q = b.rgb(x, y)
                    most = max(most, abs(p.r - q.r), abs(p.g - q.g), abs(p.b - q.b))
                }
            }
            return most
        }
        for hidden in [true, false] {
            let small = try picture(50_000, "Also £50", hidden: hidden)
            let large = try picture(9_876_543_200, "Also £12,345,678", hidden: hidden)
            let most = difference(small, large)
            if hidden {
                XCTAssertLessThanOrEqual(most, 2, "a hidden amount changes the picture")
            } else {
                XCTAssertGreaterThan(most, 60, "the check sees no difference between shown amounts")
            }
        }
    }

    /// The figure is whole units; VoiceOver reads the exact amount.
    func testFigureDropsTheMinorUnits() {
        let naira = StudioHomeAmount.money(minor: 115_000_050, currency: "NGN")
        XCTAssertEqual(naira.text, "₦1,150,000")
        XCTAssertEqual(naira.symbol, "₦")
        XCTAssertEqual(naira.spoken, Formatters.price(minor: 115_000_050, currency: "NGN"))
        XCTAssertNotEqual(naira.spoken, naira.text)
        XCTAssertEqual(StudioHomeAmount.money(minor: 99, currency: "GBP").text, "£0")
        XCTAssertEqual(StudioHomeAmount.money(minor: 4_500, currency: "JPY").text, Formatters.price(minor: 4_500, currency: "JPY"))
        XCTAssertEqual(StudioHomeAmount.money(minor: -30_050, currency: "NGN").text, Formatters.price(minor: -30_000, currency: "NGN"))
        XCTAssertEqual(StudioHomeAmount.count(661), StudioHomeAmount(symbol: "", text: "661", spoken: "661"))
    }

    func testPreference() {
        XCTAssertEqual(HiddenAmounts.storageKey, "yard.amountsHidden")
        XCTAssertEqual(HiddenAmounts.toggleLabel(hidden: false), "Hide amounts")
        XCTAssertEqual(HiddenAmounts.toggleLabel(hidden: true), "Show amounts")
    }
}
