import Foundation

// Where shoppers and sellers reach, stop and hit errors (POST /api/funnel, the server's
// src/lib/funnel.ts): step names and short codes only, never what someone typed.

enum FunnelFlow: String, Encodable, Hashable, Sendable {
    case checkout
    case sellerSetup = "seller_setup"
}

/// The checkout's steps, in order.
enum CheckoutFunnelStep: String, CaseIterable, Sendable {
    case bag
    case signIn = "sign_in"
    case contact
    case address
    case shipping
    case payment
    case review
}

enum CheckoutFunnelError: String, Sendable {
    case placeOrderFailed = "place_order_failed"
    case shippingQuoteFailed = "shipping_quote_failed"
    case shippingQuoteSlow = "shipping_quote_slow"
}

/// The seller setup's steps, in order. The app's short application has no first product and no
/// payments step (SellerApplicationForm).
enum SellerFunnelStep: String, CaseIterable, Sendable {
    case account
    case brand
    case storefront
    case business
    case product
    case payments
    case publish
    case submitted
}

enum SellerFunnelError: String, Sendable {
    case saveFailed = "save_failed"
    case submitFailed = "submit_failed"
    case uploadFailed = "upload_failed"
}

/// The body of POST /api/funnel. The server refuses any other field.
struct FunnelEvent: Encodable, Equatable, Sendable {
    enum Kind: String, Encodable, Sendable {
        case step
        case error
    }

    let flow: FunnelFlow
    let kind: Kind
    let name: String
    var detail: String? = nil
    /// The screen written like a page of the website.
    let path: String
}

/// What was sent in this run through a flow: each step once, the same error at most every ten
/// seconds. Pure, unit-tested.
struct FunnelRun: Sendable {
    /// A flow left alone this long is over: coming back to it is a new run.
    static let idle: TimeInterval = 30 * 60
    static let sameError: TimeInterval = 10

    private var steps: Set<String> = []
    private var errors: [String: Date] = [:]
    private var last: Date? = nil

    init() {}

    mutating func takesStep(_ name: String, at now: Date) -> Bool {
        touch(now)
        return steps.insert(name).inserted
    }

    mutating func takesError(_ name: String, detail: String?, at now: Date) -> Bool {
        touch(now)
        let key = "\(name):\(detail ?? "")"
        if let sent = errors[key], now.timeIntervalSince(sent) < FunnelRun.sameError { return false }
        errors[key] = now
        return true
    }

    private mutating func touch(_ now: Date) {
        if let last, now.timeIntervalSince(last) >= FunnelRun.idle {
            steps = []
            errors = [:]
        }
        last = now
    }
}

/// Reports the funnel's steps and errors. Fire and forget: no screen waits for it, nothing is tried
/// again, and an older server's 404 ends it until the app starts again.
@MainActor
final class Funnel {
    static let shared = Funnel(send: Funnel.request, isEnabled: !ActivityRecorder.isTestRun)

    typealias Send = @Sendable (FunnelEvent) async -> ActivityRecorder.Answer

    private let send: Send
    private var isEnabled: Bool
    private var runs: [FunnelFlow: FunnelRun] = [:]

    init(send: @escaping Send, isEnabled: Bool = true) {
        self.send = send
        self.isEnabled = isEnabled
    }

    // MARK: Checkout

    /// A step's screen shows (its part of the checkout page).
    func checkout(_ step: CheckoutFunnelStep, at now: Date = Date()) {
        report(.checkout, step: step.rawValue, path: step == .bag ? "/bag" : "/checkout", at: now)
    }

    /// Checkout is one page here: how far it is filled in stands for the website's steps
    /// (`CheckoutModel.funnelStep`), so reaching one means the ones before it too.
    func checkoutReached(_ step: CheckoutFunnelStep, at now: Date = Date()) {
        let page: [CheckoutFunnelStep] = [.contact, .address, .shipping, .payment, .review]
        guard let last = page.firstIndex(of: step) else { return }
        for reached in page[...last] { checkout(reached, at: now) }
    }

    func checkout(_ error: CheckoutFunnelError, detail: String? = nil, at now: Date = Date()) {
        report(.checkout, error: error.rawValue, detail: detail, path: "/checkout", at: now)
    }

    /// The order was placed: the next bag is a new run.
    func checkoutFinished() {
        runs[.checkout] = nil
    }

    // MARK: Seller setup

    func sellerSetup(_ step: SellerFunnelStep, at now: Date = Date()) {
        report(.sellerSetup, step: step.rawValue, path: "/studio/onboarding", at: now)
        if step == .submitted { runs[.sellerSetup] = nil }
    }

    /// The short application's screens, in order; the first ones count too when the check for an
    /// application already waiting answers late.
    func sellerSetupReached(_ step: SellerFunnelStep, at now: Date = Date()) {
        let screens: [SellerFunnelStep] = [.brand, .business, .publish]
        guard let last = screens.firstIndex(of: step) else { return }
        for reached in screens[...last] { sellerSetup(reached, at: now) }
    }

    func sellerSetup(_ error: SellerFunnelError, detail: String? = nil, at now: Date = Date()) {
        report(.sellerSetup, error: error.rawValue, detail: detail, path: "/studio/onboarding", at: now)
    }

    /// The seller setup opened: a new run through it.
    func sellerSetupOpened() {
        runs[.sellerSetup] = nil
    }

    // MARK: Sending

    private func report(_ flow: FunnelFlow, step: String, path: String, at now: Date) {
        var run = runs[flow] ?? FunnelRun()
        let takes = run.takesStep(step, at: now)
        runs[flow] = run
        guard takes else { return }
        post(FunnelEvent(flow: flow, kind: .step, name: step, path: path))
    }

    private func report(_ flow: FunnelFlow, error: String, detail: String?, path: String, at now: Date) {
        var run = runs[flow] ?? FunnelRun()
        let takes = run.takesError(error, detail: detail, at: now)
        runs[flow] = run
        guard takes else { return }
        post(FunnelEvent(flow: flow, kind: .error, name: error, detail: detail, path: path))
    }

    private func post(_ event: FunnelEvent) {
        guard isEnabled else { return }
        let send = self.send
        Task { @MainActor [weak self] in
            if await send(event) == .notThere { self?.isEnabled = false }
        }
    }

    private static let request: Send = { event in
        do {
            try await APIClient.shared.send(.post, "/api/funnel", body: event)
            return .done
        } catch {
            return (error as? APIError)?.isNotFound == true ? .notThere : .done
        }
    }

    /// A short code for what went wrong: never the message itself.
    nonisolated static func detail(for error: Error) -> String {
        guard let api = error as? APIError else { return "other" }
        if api.status > 0 { return "http_\(api.status)" }
        return api.code == "network" ? "offline" : "other"
    }

    /// The detail of a quote that took `seconds`, or nil when it was quick enough.
    nonisolated static func slowQuote(_ seconds: TimeInterval) -> String? {
        if seconds >= 10 { return "over_10s" }
        return seconds >= 5 ? "over_5s" : nil
    }
}
