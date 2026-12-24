import XCTest
import SwiftUI
import UIKit
@testable import Yard

// Studio › Me › payout account: the pure rules (digits, grouping, when to ask the bank, errors,
// Save, owner only), the shapes from the server, and the model's lookup and re-confirmation.

private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}

// MARK: - Rules

final class StudioPayoutAccountLogicTests: XCTestCase {
    func testDigitsKeepTenAsciiDigits() {
        XCTAssertEqual(StudioPayoutAccountLogic.digits(""), "")
        XCTAssertEqual(StudioPayoutAccountLogic.digits("0123 456 789"), "0123456789")
        XCTAssertEqual(StudioPayoutAccountLogic.digits("0123-456-7890-99"), "0123456789", "at most 10 digits")
        XCTAssertEqual(StudioPayoutAccountLogic.digits("01a2b3"), "0123")
        XCTAssertEqual(StudioPayoutAccountLogic.digits("١٢٣"), "", "non-ASCII digits are dropped")
    }

    func testGroupsFourThreeThree() {
        XCTAssertEqual(StudioPayoutAccountLogic.grouped(""), "")
        XCTAssertEqual(StudioPayoutAccountLogic.grouped("0123"), "0123")
        XCTAssertEqual(StudioPayoutAccountLogic.grouped("01234"), "0123 4")
        XCTAssertEqual(StudioPayoutAccountLogic.grouped("0123456"), "0123 456")
        XCTAssertEqual(StudioPayoutAccountLogic.grouped("01234567"), "0123 456 7")
        XCTAssertEqual(StudioPayoutAccountLogic.grouped("0123456789"), "0123 456 789")
        // Round trip: what the field shows filters back to the same digits.
        XCTAssertEqual(StudioPayoutAccountLogic.digits(StudioPayoutAccountLogic.grouped("0123456789")), "0123456789")
    }

    func testLooksUpOnlyWhenCompleteNewAndAvailable() {
        let none: Set<StudioPayoutLookupKey> = []
        XCTAssertFalse(StudioPayoutAccountLogic.shouldLookUp(bankCode: nil, digits: "0123456789", lookupAvailable: true, checked: none))
        XCTAssertFalse(StudioPayoutAccountLogic.shouldLookUp(bankCode: "", digits: "0123456789", lookupAvailable: true, checked: none))
        XCTAssertFalse(StudioPayoutAccountLogic.shouldLookUp(bankCode: "058", digits: "012345678", lookupAvailable: true, checked: none), "9 digits: not yet")
        XCTAssertTrue(StudioPayoutAccountLogic.shouldLookUp(bankCode: "058", digits: "0123456789", lookupAvailable: true, checked: none))
        XCTAssertFalse(StudioPayoutAccountLogic.shouldLookUp(bankCode: "058", digits: "0123456789", lookupAvailable: false, checked: none), "no lookup on this deployment")
        let checked: Set<StudioPayoutLookupKey> = [StudioPayoutLookupKey(bankCode: "058", accountNumber: "0123456789")]
        XCTAssertFalse(StudioPayoutAccountLogic.shouldLookUp(bankCode: "058", digits: "0123456789", lookupAvailable: true, checked: checked), "the same pair isn't asked twice")
        XCTAssertTrue(StudioPayoutAccountLogic.shouldLookUp(bankCode: "044", digits: "0123456789", lookupAvailable: true, checked: checked), "another bank is a new pair")
    }

    func testLookupErrors() {
        let notFound = APIError(status: 400, code: "validation", message: "Check the details.", fields: ["accountNumber": "We couldn't find this account at that bank."])
        XCTAssertEqual(StudioPayoutAccountLogic.lookupFailure(notFound), .invalid("We couldn't find this account at that bank."))
        XCTAssertEqual(StudioPayoutAccountLogic.lookupFailure(APIError(status: 400, code: "validation", message: "Check the details.")), .invalid("Check the details."))
        XCTAssertEqual(StudioPayoutAccountLogic.lookupFailure(APIError(status: 403, code: "forbidden", message: "Only the brand owner can change the payout account.")), .invalid("Only the brand owner can change the payout account."))
        XCTAssertEqual(StudioPayoutAccountLogic.lookupFailure(APIError(status: 409, code: "conflict", message: "Can't check accounts.")), .unavailable)
        XCTAssertEqual(StudioPayoutAccountLogic.lookupFailure(APIError(status: 429, code: "rate_limited", message: "Too many checks.")), .retry("Too many checks."))
        XCTAssertEqual(StudioPayoutAccountLogic.lookupFailure(APIError(status: 503, code: "unavailable", message: "Try again.")), .retry("Try again."))
        XCTAssertEqual(StudioPayoutAccountLogic.lookupFailure(APIError(status: 0, code: "cancelled", message: "Cancelled.")), .cancelled)
    }

    func testSaveErrors() {
        let reauth = APIError(status: 403, code: "forbidden", message: "Confirm it's you.", fields: ["reauth": "required", "reauthWith": "password"])
        XCTAssertEqual(StudioPayoutAccountLogic.saveFailure(reauth), .reauth(StudioReauthRequest(methods: ["password"])))
        XCTAssertEqual(StudioPayoutAccountLogic.saveFailure(APIError(status: 403, code: "forbidden", message: "Only the brand owner can change the payout account.")), .message("Only the brand owner can change the payout account."))
        XCTAssertEqual(StudioPayoutAccountLogic.saveFailure(APIError(status: 400, code: "validation", message: "x", fields: ["accountNumber": "Not found."])), .number("Not found."))
        XCTAssertEqual(StudioPayoutAccountLogic.saveFailure(APIError(status: 400, code: "validation", message: "x", fields: ["accountName": "Too short."])), .name("Too short."))
        XCTAssertEqual(StudioPayoutAccountLogic.saveFailure(APIError(status: 429, code: "rate_limited", message: "Too many changes.")), .message("Too many changes."))
        XCTAssertEqual(StudioPayoutAccountLogic.saveFailure(APIError(status: 0, code: "cancelled", message: "Cancelled.")), .cancelled)
    }

    func testCanSave() {
        // The bank can be asked: only with its confirmed name.
        XCTAssertFalse(StudioPayoutAccountLogic.canSave(bankChosen: true, digits: "0123456789", lookupAvailable: true, confirmedName: nil, typedName: "Ada Obi"))
        XCTAssertTrue(StudioPayoutAccountLogic.canSave(bankChosen: true, digits: "0123456789", lookupAvailable: true, confirmedName: "ADA OBI", typedName: ""))
        XCTAssertFalse(StudioPayoutAccountLogic.canSave(bankChosen: false, digits: "0123456789", lookupAvailable: true, confirmedName: "ADA OBI", typedName: ""))
        XCTAssertFalse(StudioPayoutAccountLogic.canSave(bankChosen: true, digits: "012345678", lookupAvailable: true, confirmedName: "ADA OBI", typedName: ""))
        // It can't: a typed name of 2+ characters.
        XCTAssertFalse(StudioPayoutAccountLogic.canSave(bankChosen: true, digits: "0123456789", lookupAvailable: false, confirmedName: nil, typedName: " A "))
        XCTAssertTrue(StudioPayoutAccountLogic.canSave(bankChosen: true, digits: "0123456789", lookupAvailable: false, confirmedName: nil, typedName: "Ad"))
    }

    func testOnlyTheOwnerChangesTheAccount() {
        XCTAssertTrue(StudioPayoutAccountLogic.canChangeAccount(role: "owner"))
        XCTAssertFalse(StudioPayoutAccountLogic.canChangeAccount(role: "admin"))
        XCTAssertFalse(StudioPayoutAccountLogic.canChangeAccount(role: "finance"))
        XCTAssertFalse(StudioPayoutAccountLogic.canChangeAccount(role: nil))
    }

    func testBankSearch() {
        let banks = [
            StudioBank(code: "044", name: "Access Bank"),
            StudioBank(code: "058", name: "GTBank"),
            StudioBank(code: "50211", name: "Kuda Microfinance Bank"),
            StudioBank(code: "033", name: "United Bank for Africa"),
            StudioBank(code: "999", name: "Émeraude Bank"),
        ]
        XCTAssertEqual(StudioPayoutAccountLogic.filter(banks, query: "  ").map(\.code), banks.map(\.code))
        XCTAssertEqual(StudioPayoutAccountLogic.filter(banks, query: "gt").map(\.code), ["058"])
        XCTAssertEqual(StudioPayoutAccountLogic.filter(banks, query: "bank").map(\.code), ["044", "50211", "033", "999", "058"], "word starts first, then contains")
        XCTAssertEqual(StudioPayoutAccountLogic.filter(banks, query: "emer").map(\.code), ["999"], "accent blind")
        XCTAssertEqual(StudioPayoutAccountLogic.filter(banks, query: "50211").map(\.code), ["50211"], "by code")
        XCTAssertEqual(StudioPayoutAccountLogic.filter(banks, query: "zzz"), [])
    }

    func testMonogramMaskAndCooldown() {
        XCTAssertEqual(StudioPayoutAccountLogic.monogram("GTBank"), "GT")
        XCTAssertEqual(StudioPayoutAccountLogic.monogram("Access Bank"), "AB")
        XCTAssertEqual(StudioPayoutAccountLogic.monogram("First Bank of Nigeria"), "FB")
        XCTAssertEqual(StudioPayoutAccountLogic.monogram(""), "?")
        XCTAssertEqual(StudioPayoutAccountLogic.masked(bankName: "GTBank", last4: "6789"), "GTBank •••• 6789")
        XCTAssertEqual(StudioPayoutAccountLogic.masked(bankName: nil, last4: "6789"), "Bank •••• 6789")
        XCTAssertEqual(StudioPayoutAccountLogic.masked(bankName: "GTBank", last4: nil), "GTBank")

        let now = Date(timeIntervalSince1970: 1_800_000_000)
        XCTAssertNil(StudioPayoutAccountLogic.cooldownNote(until: nil, now: now))
        XCTAssertNil(StudioPayoutAccountLogic.cooldownNote(until: now.addingTimeInterval(-60), now: now), "over: no note")
        let note = StudioPayoutAccountLogic.cooldownNote(until: now.addingTimeInterval(3600), now: now)
        XCTAssertNotNil(note)
        XCTAssertTrue(note?.contains("24 hours") ?? false)
    }
}

// MARK: - Shapes

final class StudioPayoutAccountDecodingTests: XCTestCase {
    func testBanksDecodeLeniently() throws {
        let banks = try decode(StudioPayoutBanks.self, """
        { "country": "NG", "currency": "NGN", "lookup": true,
          "banks": [ { "code": "058", "name": "GTBank" }, { "name": "no code" }, { "code": "044", "name": "Access Bank" } ] }
        """)
        XCTAssertEqual(banks.country, "NG")
        XCTAssertEqual(banks.currency, "NGN")
        XCTAssertTrue(banks.lookup)
        XCTAssertEqual(banks.banks.map(\.code), ["058", "044"], "a bank without a code is skipped")

        let bare = try decode(StudioPayoutBanks.self, #"{ "banks": [] }"#)
        XCTAssertFalse(bare.lookup, "no lookup flag: the name is typed")
        XCTAssertEqual(bare.currency, "NGN")
    }

    func testLookupDecodes() throws {
        let result = try decode(StudioPayoutLookup.self, """
        { "destinationId": "pd_1", "accountName": "ADA OBI", "bankCode": "058", "bankName": "GTBank", "accountLast4": "6789" }
        """)
        XCTAssertEqual(result.accountName, "ADA OBI")
        XCTAssertEqual(result.bankName, "GTBank")
        XCTAssertEqual(result.accountLast4, "6789")
        XCTAssertEqual(result.destinationId, "pd_1")
    }

    func testAccountDecodesWithAnyProvider() throws {
        let account = try decode(StudioPayoutAccount.self, """
        { "country": "NG", "currency": "NGN", "bankCode": "058", "bankName": "GTBank", "accountName": "ADA OBI",
          "accountLast4": "6789", "recipientProvider": "bachs", "verified": true,
          "changedAt": "2026-12-05T10:00:00.000Z", "cooldownUntil": "2026-12-06T10:00:00.000Z" }
        """)
        XCTAssertEqual(account.bankCode, "058")
        XCTAssertEqual(account.recipientProvider, "bachs")
        XCTAssertTrue(account.verified)
        XCTAssertNotNil(account.cooldownDate)

        let odd = try decode(StudioPayoutAccount.self, #"{ "bankName": "GTBank", "recipientProvider": 7, "verified": "yes", "cooldownUntil": null }"#)
        XCTAssertNil(odd.recipientProvider)
        XCTAssertFalse(odd.verified)
        XCTAssertNil(odd.cooldownDate)
    }

    func testPayoutsCarryTheAccount() throws {
        let payouts = try decode(StudioPayouts.self, """
        { "currency": "NGN", "balances": [], "payouts": [],
          "account": { "bankCode": "058", "bankName": "GTBank", "accountName": "ADA OBI", "accountLast4": "6789",
                       "recipientProvider": "paystack", "verified": false, "changedAt": "2026-12-05T10:00:00Z", "cooldownUntil": null } }
        """)
        XCTAssertEqual(payouts.account?.accountName, "ADA OBI")
        XCTAssertEqual(payouts.account?.bankCode, "058")
        XCTAssertNil(payouts.balance)
    }

    func testSaveAnswerAndBody() throws {
        let saved = try decode(StudioPayoutAccountEnvelope.self, #"{ "account": { "bankName": "GTBank", "accountLast4": "6789", "verified": true } }"#)
        XCTAssertEqual(saved.account?.accountLast4, "6789")
        let empty = try decode(StudioPayoutAccountEnvelope.self, "{}")
        XCTAssertNil(empty.account)

        let withName = StudioPayoutAccountBody(country: "NG", currency: "NGN", bankCode: "058", bankName: "GTBank", accountNumber: "0123456789", accountName: "Ada Obi")
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(withName))
        let object = try XCTUnwrap(json as? [String: Any])
        XCTAssertEqual(object["accountName"] as? String, "Ada Obi")
        XCTAssertEqual(object["accountNumber"] as? String, "0123456789")
        XCTAssertEqual(Set(object.keys), ["country", "currency", "bankCode", "bankName", "accountNumber", "accountName"])

        let withoutName = StudioPayoutAccountBody(country: "NG", currency: "NGN", bankCode: "058", bankName: "GTBank", accountNumber: "0123456789", accountName: nil)
        let bareJSON = try JSONSerialization.jsonObject(with: JSONEncoder().encode(withoutName))
        let bare = try XCTUnwrap(bareJSON as? [String: Any])
        XCTAssertNil(bare["accountName"], "left out, not null")
    }
}

// MARK: - Model

@MainActor
final class StudioPayoutAccountModelTests: XCTestCase {
    private final class Calls {
        var lookups: [String] = []
        var saves: [StudioPayoutAccountBody] = []
        var lookupError: Error?
        var saveErrors: [Error] = []
    }

    private let gtb = StudioBank(code: "058", name: "GTBank")

    private func makeStudio() -> StudioStore {
        let name = "studio.payout.tests.\(UUID().uuidString)"
        let store = StudioStore(gate: StudioSessionGate(switcher: { _ in StudioSwitchResult(profile: nil) }), preferences: StudioPreferences(defaults: UserDefaults(suiteName: name)!))
        store.sync(shopper: Shopper(id: "u_1", name: "Ada", email: "a@b.c", brands: [ShopperBrand(id: "b_1", handle: "a", name: "A", role: "owner")]))
        return store
    }

    private func service(_ calls: Calls, lookup: Bool = true) -> StudioPayoutAccountService {
        let gtb = self.gtb
        return StudioPayoutAccountService(
            banks: { StudioPayoutBanks(country: "NG", currency: "NGN", lookup: lookup, banks: [gtb]) },
            lookup: { bankCode, accountNumber in
                calls.lookups.append("\(bankCode):\(accountNumber)")
                if let error = calls.lookupError { throw error }
                return StudioPayoutLookup(destinationId: "pd_1", accountName: "ADA OBI", bankCode: bankCode, bankName: "GTBank", accountLast4: String(accountNumber.suffix(4)))
            },
            save: { body in
                calls.saves.append(body)
                if !calls.saveErrors.isEmpty { throw calls.saveErrors.removeFirst() }
                return StudioPayoutAccount(bankCode: body.bankCode, bankName: body.bankName, accountName: body.accountName, accountLast4: String(body.accountNumber.suffix(4)), verified: true)
            }
        )
    }

    /// Docs/quality.md: a visit of its own, over the Studio screen that opened it.
    func testTheScreenIsWatched() throws {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else {
            throw XCTSkip("No window scene in the test host")
        }
        let screen = StudioPayoutAccountView(service: service(Calls()))
            .environment(makeStudio())
            .yardPreviewEnvironment()
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: screen)
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }
        window.layoutIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        let slot = try XCTUnwrap(ScreenWatch.shared.shown.first { $0.screen.path == "/studio/payouts" }, "it doesn't say that it is open")
        XCTAssertEqual(slot.place, .cover)
    }

    func testLooksUpOnceAtTenDigitsAndReusesTheAnswer() async {
        let calls = Calls()
        let studio = makeStudio()
        let model = StudioPayoutAccountModel(service: service(calls), debounceNanos: 0)
        await model.loadBanks(studio: studio)
        XCTAssertEqual(model.banks, [gtb])
        model.choose(gtb, studio: studio)
        XCTAssertEqual(model.step, .account)

        XCTAssertEqual(model.setNumber("0123 456 78", studio: studio), "0123 456 78")
        await model.waitForLookup()
        XCTAssertEqual(calls.lookups, [], "9 digits: no lookup")
        XCTAssertEqual(model.lookup, .idle)
        XCTAssertFalse(model.canSave)

        XCTAssertEqual(model.setNumber("01234567899", studio: studio), "0123 456 789", "an 11th digit is dropped")
        XCTAssertEqual(model.lookup, .checking(bankName: "GTBank"))
        await model.waitForLookup()
        XCTAssertEqual(calls.lookups, ["058:0123456789"])
        XCTAssertEqual(model.confirmedName, "ADA OBI")
        XCTAssertTrue(model.canSave)

        model.setNumber("012345678", studio: studio)
        model.setNumber("0123456789", studio: studio)
        await model.waitForLookup()
        XCTAssertEqual(calls.lookups.count, 1, "the same bank and number aren't asked again")
        XCTAssertEqual(model.confirmedName, "ADA OBI")
    }

    func testAChangeCancelsTheCheckInFlight() async {
        let calls = Calls()
        let studio = makeStudio()
        let model = StudioPayoutAccountModel(service: service(calls), debounceNanos: 0)
        await model.loadBanks(studio: studio)
        model.choose(gtb, studio: studio)
        model.setNumber("0123456789", studio: studio)
        model.setNumber("0123456780", studio: studio)
        await model.waitForLookup()
        XCTAssertEqual(calls.lookups, ["058:0123456780"], "only the latest number is checked")
        XCTAssertEqual(model.confirmed?.accountLast4, "6780")
    }

    func testTheBanksNoIsShownAndNotAskedAgain() async {
        let calls = Calls()
        calls.lookupError = APIError(status: 400, code: "validation", message: "Check the details.", fields: ["accountNumber": "We couldn't find this account at that bank."])
        let studio = makeStudio()
        let model = StudioPayoutAccountModel(service: service(calls), debounceNanos: 0)
        await model.loadBanks(studio: studio)
        model.choose(gtb, studio: studio)
        model.setNumber("0123456789", studio: studio)
        await model.waitForLookup()
        XCTAssertEqual(model.numberError, "We couldn't find this account at that bank.")
        XCTAssertFalse(model.canSave)

        model.setNumber("012345678", studio: studio)
        XCTAssertNil(model.numberError)
        model.setNumber("0123456789", studio: studio)
        await model.waitForLookup()
        XCTAssertEqual(calls.lookups.count, 1)
        XCTAssertEqual(model.numberError, "We couldn't find this account at that bank.")
    }

    func testNoLookupMeansATypedName() async {
        let calls = Calls()
        let studio = makeStudio()
        let model = StudioPayoutAccountModel(service: service(calls, lookup: false), debounceNanos: 0)
        await model.loadBanks(studio: studio)
        XCTAssertFalse(model.lookupAvailable)
        model.choose(gtb, studio: studio)
        model.setNumber("0123456789", studio: studio)
        await model.waitForLookup()
        XCTAssertEqual(calls.lookups, [], "never asks the bank")
        XCTAssertFalse(model.canSave)
        model.typedName = " Ada Obi "
        XCTAssertTrue(model.canSave)

        let saved = await model.save(studio: studio)
        XCTAssertTrue(saved)
        XCTAssertEqual(calls.saves, [StudioPayoutAccountBody(country: "NG", currency: "NGN", bankCode: "058", bankName: "GTBank", accountNumber: "0123456789", accountName: "Ada Obi")])
    }

    func testConflictSwitchesToATypedName() async {
        let calls = Calls()
        calls.lookupError = APIError(status: 409, code: "conflict", message: "Can't check accounts here.")
        let studio = makeStudio()
        let model = StudioPayoutAccountModel(service: service(calls), debounceNanos: 0)
        await model.loadBanks(studio: studio)
        model.choose(gtb, studio: studio)
        model.setNumber("0123456789", studio: studio)
        await model.waitForLookup()
        XCTAssertFalse(model.lookupAvailable)
        XCTAssertNotNil(model.lookupUnavailableNote)
        XCTAssertEqual(model.lookup, .idle)
        model.typedName = "Ada Obi"
        XCTAssertTrue(model.canSave)
    }

    func testReauthThenTheSameSaveIsRetried() async {
        let calls = Calls()
        calls.saveErrors = [APIError(status: 403, code: "forbidden", message: "Confirm it's you.", fields: ["reauth": "required", "reauthWith": "google"])]
        let studio = makeStudio()
        let model = StudioPayoutAccountModel(service: service(calls), debounceNanos: 0)
        await model.loadBanks(studio: studio)
        model.choose(gtb, studio: studio)
        model.setNumber("0123456789", studio: studio)
        await model.waitForLookup()

        let first = await model.save(studio: studio)
        XCTAssertFalse(first)
        XCTAssertEqual(model.reauth?.providerLabel, "Google")
        XCTAssertFalse(model.canSave, "save waits for the confirmation")
        XCTAssertNil(model.saveError)

        let second = await model.retryAfterReauth(studio: studio)
        XCTAssertTrue(second)
        XCTAssertNil(model.reauth)
        XCTAssertEqual(calls.saves.count, 2)
        XCTAssertEqual(calls.saves[0], calls.saves[1], "the same body is sent again")
        XCTAssertEqual(calls.saves[1].accountName, "ADA OBI", "the bank's name")
        XCTAssertEqual(model.saved?.accountLast4, "6789")
    }

    func testOwnerOnlyRefusalIsShown() async {
        let calls = Calls()
        calls.saveErrors = [APIError(status: 403, code: "forbidden", message: "Only the brand owner can change the payout account.")]
        let studio = makeStudio()
        let model = StudioPayoutAccountModel(service: service(calls), debounceNanos: 0)
        await model.loadBanks(studio: studio)
        model.choose(gtb, studio: studio)
        model.setNumber("0123456789", studio: studio)
        await model.waitForLookup()
        let saved = await model.save(studio: studio)
        XCTAssertFalse(saved)
        XCTAssertNil(model.reauth)
        XCTAssertEqual(model.saveError, "Only the brand owner can change the payout account.")
    }
}
