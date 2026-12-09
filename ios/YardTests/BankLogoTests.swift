import XCTest
import UIKit
@testable import Yard

// Bank logos (BankLogo.swift, BankLogoIndex.swift, Resources/BankLogos.xcassets): match by the
// Paystack bank code first, then by the normalised name; no match keeps the generic symbol.
final class BankLogoTests: XCTestCase {
    func testNormaliseDropsFillerWordsAndPunctuation() {
        XCTAssertEqual(BankLogos.normalise("Guaranty Trust Bank PLC."), "guaranty trust")
        XCTAssertEqual(BankLogos.normalise("Zenith Bank Nigeria Limited"), "zenith")
        XCTAssertEqual(BankLogos.normalise("Kuda Microfinance Bank Ltd"), "kuda")
        XCTAssertEqual(BankLogos.normalise("  Moniepoint MFB "), "moniepoint")
        XCTAssertEqual(BankLogos.normalise("U&C Microfinance Bank"), "u c")
        XCTAssertEqual(BankLogos.normalise("Bank"), "")
        XCTAssertEqual(BankLogos.normalise(""), "")
    }

    func testMatchesByCode() {
        XCTAssertEqual(BankLogos.entry(code: "058", name: nil)?.slug, "guaranty-trust-bank")
        XCTAssertEqual(BankLogos.entry(code: "044", name: "anything")?.slug, "access-bank")
        XCTAssertEqual(BankLogos.entry(code: " 057 ", name: nil)?.slug, "zenith-bank")
    }

    func testCodeWinsOverName() {
        XCTAssertEqual(BankLogos.entry(code: "057", name: "Access Bank")?.slug, "zenith-bank")
    }

    func testFallsBackToNameWhenCodeIsUnknownOrMissing() {
        XCTAssertEqual(BankLogos.entry(code: "999999999", name: "Access Bank PLC")?.slug, "access-bank")
        XCTAssertEqual(BankLogos.entry(code: nil, name: "GUARANTY TRUST BANK")?.slug, "guaranty-trust-bank")
        XCTAssertEqual(BankLogos.entry(code: "", name: "Zenith Bank Nigeria")?.slug, "zenith-bank")
        XCTAssertEqual(BankLogos.entry(code: nil, name: "Kuda Microfinance Bank")?.slug, "kuda-bank")
    }

    func testNoMatchGivesNil() {
        XCTAssertNil(BankLogos.entry(code: nil, name: nil))
        XCTAssertNil(BankLogos.entry(code: "000000", name: "Bank of Nowhere Imaginary"))
        // A name that is only filler words never matches a bank.
        XCTAssertNil(BankLogos.entry(code: nil, name: "Bank PLC"))
    }

    func testIndexIsWellFormed() {
        XCTAssertGreaterThan(BankLogos.entries.count, 250)
        let slugs = BankLogos.entries.map(\.slug)
        XCTAssertEqual(Set(slugs).count, slugs.count, "slugs are unique")
        for entry in BankLogos.entries {
            XCTAssertFalse(entry.code.isEmpty, entry.name)
            XCTAssertFalse(entry.name.isEmpty, entry.slug)
            XCTAssertEqual(entry.assetName, "bank-" + entry.slug)
        }
    }

    func testEveryIndexedLogoIsBundled() {
        for entry in BankLogos.entries {
            XCTAssertNotNil(UIImage(named: entry.assetName, in: Bundle.main, compatibleWith: nil), entry.assetName)
        }
    }
}
