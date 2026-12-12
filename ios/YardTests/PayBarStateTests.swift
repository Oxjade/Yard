import XCTest
@testable import Yard

// Checkout's pay bar (Features/Bag/PayBarState.swift): "Slide to pay · total" once the total is
// known, locked with what's missing before that, and the locked tap that shows the problems
// without paying (CheckoutModel.revealPayProblems).

private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}

@MainActor
final class PayBarStateTests: XCTestCase {
    private func state(
        phase: CheckoutModel.Phase = .idle,
        closed: Bool = false,
        optionsReady: Bool = true,
        block: CheckoutShippingBlock? = nil,
        total: Int? = 3_041_250,
        missing: Set<String> = []
    ) -> PayBarState {
        PayBarState.make(phase: phase, paymentsClosed: closed, optionsReady: optionsReady, shippingBlock: block, totalMinor: total, currency: "NGN", missingFields: missing)
    }

    func testReadyCarriesTheTotal() {
        let amount = Formatters.price(minor: 3_041_250, currency: "NGN")
        let s = state()
        XCTAssertEqual(s, .ready(amount: amount))
        XCTAssertEqual(s.title, "Slide to pay · \(amount)")
        XCTAssertEqual(s.accessibilityTitle, "Pay \(amount)", "VoiceOver hears Pay and the amount, not \"Slide to\"")
        XCTAssertTrue(s.isReady)
        XCTAssertFalse(s.isLocked)
        XCTAssertFalse(s.isWorking)
        XCTAssertFalse(s.canReveal)
    }

    func testNoTotalYetIsLocked() {
        let s = state(total: nil)
        XCTAssertEqual(s, .locked(message: PayBarState.totalMissingMessage, canReveal: true))
        XCTAssertFalse(s.isReady)
        XCTAssertTrue(s.isLocked)
        XCTAssertTrue(s.canReveal)
        XCTAssertEqual(s.title, s.accessibilityTitle, "locked: VoiceOver reads the lock message")
    }

    func testAShippingBlockSaysWhatIsMissing() {
        XCTAssertEqual(state(block: .courierNeedsAddress(brand: "Acme Studio"), total: nil, missing: ["line1", "city"]), .locked(message: "Add your delivery address to see the total", canReveal: true))
        XCTAssertEqual(state(block: .courierLoading(brand: "Acme Studio"), total: nil), .locked(message: "Getting delivery prices…", canReveal: true))
        // A block wins over a total (a piece went unavailable after pricing).
        XCTAssertEqual(state(block: .unavailablePieces), .locked(message: "Remove unavailable pieces to pay", canReveal: true))
    }

    func testTheCourierLabelNamesWhatIsMissing() {
        let courier = CheckoutShippingBlock.courierNeedsAddress(brand: "Acme Studio")
        let address = "Add your delivery address to see the total"
        XCTAssertEqual(state(block: courier, total: nil, missing: ["line1", "city", "phone"]).title, address)
        XCTAssertEqual(state(block: courier, total: nil, missing: ["region"]).title, address)
        // The address is complete: the courier still waits for contact, so don't point at the address.
        XCTAssertEqual(state(block: courier, total: nil, missing: ["phone"]), .locked(message: PayBarState.contactMissingMessage, canReveal: true))
        XCTAssertEqual(state(block: courier, total: nil, missing: ["name"]).title, PayBarState.contactMissingMessage)
        XCTAssertNotEqual(state(block: courier, total: nil, missing: ["phone"]).title, address)
        XCTAssertEqual(state(block: courier, total: nil).title, PayBarState.totalMissingMessage, "nothing missing locally: not an address problem")
        // Other blocks keep their own label whatever is missing.
        XCTAssertEqual(state(block: .courierLoading(brand: "Acme Studio"), total: nil, missing: ["phone"]).title, "Getting delivery prices…")
        XCTAssertLessThanOrEqual(PayBarState.contactMissingMessage.count, 44)
    }

    func testDeliveryNotPricedYetNamesAnIncompleteAddress() {
        // A new shopper, nothing filled in yet: prices wait for the address, so say so.
        XCTAssertEqual(state(block: .notReady, total: nil, missing: ["line1", "city", "phone"]), .locked(message: PayBarState.addressMissingMessage, canReveal: true))
        XCTAssertEqual(PayBarState.addressMissingMessage, CheckoutShippingBlock.courierNeedsAddress(brand: "Acme Studio").lockLabel)
        // The address is complete (only contact missing): contact doesn't price delivery.
        XCTAssertEqual(state(block: .notReady, total: nil, missing: ["phone"]).title, "Delivery isn't priced yet")
        XCTAssertEqual(state(block: .notReady, total: nil).title, "Delivery isn't priced yet")
    }

    func testOptionsStillLoading() {
        XCTAssertEqual(state(optionsReady: false), .locked(message: "Getting delivery prices…", canReveal: true))
    }

    func testPaymentsPausedHasNoAction() {
        let s = state(closed: true, block: .courierNeedsAddress(brand: "Acme Studio"), total: nil)
        XCTAssertEqual(s, .locked(message: "Payments are paused right now", canReveal: false))
        XCTAssertFalse(s.canReveal)
    }

    func testWorkingAndDone() {
        let amount = Formatters.price(minor: 3_041_250, currency: "NGN")
        for phase in [CheckoutModel.Phase.starting, .paying, .confirming] {
            let s = state(phase: phase, closed: true, optionsReady: false)
            XCTAssertEqual(s, .working(amount: amount), "\(phase): the payment's own state wins")
            XCTAssertTrue(s.isWorking)
            XCTAssertFalse(s.isLocked)
            XCTAssertEqual(s.accessibilityTitle, "Pay \(amount)")
        }
        let done = state(phase: .done)
        XCTAssertEqual(done, .done)
        XCTAssertTrue(done.isWorking, "the knob stays at the end until the screen moves on")
        XCTAssertFalse(done.isReady)
    }

    func testLockLabelsAreShortAndMessagesUnchanged() {
        let blocks: [CheckoutShippingBlock] = [
            .calculating, .quoteFailed, .unavailablePieces, .courierNeedsAddress(brand: "Acme Studio"),
            .courierLoading(brand: "Acme Studio"), .courierFailed(brand: "Acme Studio"), .notReady,
            .courierNotPriced(brand: "Acme Studio", reason: nil), .brandGap(brand: "Acme Studio", message: "Acme Studio doesn't ship to Ghana. Remove its pieces to continue."),
        ]
        for block in blocks {
            XCTAssertLessThanOrEqual(block.lockLabel.count, 44, block.lockLabel)
        }
        XCTAssertEqual(CheckoutShippingBlock.courierNeedsAddress(brand: "Acme Studio").message, "Acme Studio ships by courier, priced once your address is in.")
        XCTAssertEqual(CheckoutShippingBlock.courierNotPriced(brand: "Acme Studio", reason: nil).message, "Acme Studio ships by courier. Its courier price isn't ready yet.")
        XCTAssertEqual(CheckoutShippingBlock.brandGap(brand: "Acme Studio", message: "Acme Studio doesn't ship to Ghana.").message, "Acme Studio doesn't ship to Ghana.")
    }

    // MARK: The model

    private let cartJSON = #"""
    { "id": "cart_1", "currency": "NGN", "itemCount": 1, "subtotalMinor": 2500000, "issues": [], "removedSample": 0,
      "lines": [ { "variantId": "v1", "productId": "p1", "brandId": "b1", "title": "Tee", "qty": 1, "available": 4, "unitMinor": 2500000, "lineMinor": 2500000, "status": "ok", "brandName": "Acme Studio" } ],
      "groups": [ { "brandId": "b1", "variantIds": ["v1"], "subtotalMinor": 2500000 } ] }
    """#

    private func courierModel() throws -> CheckoutModel {
        let cart = try decode(Cart.self, cartJSON)
        let quote = BagGroupQuote(brandId: "b1", brandName: "Acme Studio", options: [], courierPending: true)
        let m = CheckoutModel(quotes: BagQuoteLoader.preview(cart: cart, quotes: [quote]))
        m.country = "NG"
        m.name = ""
        m.phone = ""
        m.line1 = ""
        m.line2 = ""
        m.city = ""
        m.region = ""
        m.postcode = ""
        return m
    }

    func testTheModelLocksUntilTheCourierCanPrice() throws {
        let m = try courierModel()
        XCTAssertNil(m.totalMinor)
        XCTAssertEqual(m.shippingBlockReason, .courierNeedsAddress(brand: "Acme Studio"))
        XCTAssertEqual(m.shippingBlock, "Acme Studio ships by courier, priced once your address is in.")
        // No checkout options in a test (they load from the network): the bar waits for them.
        XCTAssertEqual(m.payBarState, .locked(message: PayBarState.optionsLoadingMessage, canReveal: true))
    }

    func testRevealShowsTheProblemsWithoutPaying() throws {
        let m = try courierModel()
        XCTAssertNil(m.error(for: "name"), "no errors before a try")
        m.revealPayProblems()
        XCTAssertTrue(m.attempted)
        XCTAssertEqual(m.placeError, "Check the highlighted details.", "the message Pay would show")
        XCTAssertEqual(m.error(for: "name"), "Enter your full name.")
        XCTAssertEqual(m.phase, .idle, "no payment started")
        XCTAssertEqual(m.firstPayProblemPart, .contact)

        m.name = "Ada Obi"
        m.phone = "0803 123 4567"
        XCTAssertEqual(m.firstPayProblemPart, .address)
    }

    func testAnEmptyPhoneWithACompleteAddressIsNotAnAddressProblem() throws {
        let m = try courierModel()
        m.name = "Ada Obi"
        m.line1 = "12 Admiralty Way"
        m.city = "Lekki"
        m.region = "Lagos"
        XCTAssertEqual(Set(m.localErrors.keys), ["phone"])
        let block = try XCTUnwrap(m.shippingBlockReason)
        XCTAssertEqual(block, .courierNeedsAddress(brand: "Acme Studio"), "no phone, no courier request")
        let label = PayBarState.lockMessage(for: block, missingFields: Set(m.localErrors.keys))
        XCTAssertEqual(label, PayBarState.contactMissingMessage)
        XCTAssertNotEqual(label, "Add your delivery address to see the total")

        m.phone = "0803 123 4567"
        m.line1 = ""
        let addressBlock = try XCTUnwrap(m.shippingBlockReason)
        XCTAssertEqual(PayBarState.lockMessage(for: addressBlock, missingFields: Set(m.localErrors.keys)), "Add your delivery address to see the total")
    }
}
