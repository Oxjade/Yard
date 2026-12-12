import Foundation

/// What checkout's pay bar shows (pure, unit-tested in `YardTests/PayBarStateTests.swift`).
///
/// - `ready`: the total is known. "Slide to pay · ₦18,500"; sliding runs Pay, whose checks still
///   show any field error (and the knob springs back).
/// - `locked`: no total yet, a shipping block, options still loading, or payments paused. The
///   slider is dimmed, can't be dragged and says what is missing; `canReveal` → a tap shows the
///   problems (`CheckoutModel.revealPayProblems()`).
/// - `working`: starting, on the provider's page or confirming: the knob waits with a spinner.
/// - `done`: paid; the screen moves on to the confirmation.
enum PayBarState: Equatable, Sendable {
    case ready(amount: String)
    case locked(message: String, canReveal: Bool)
    case working(amount: String?)
    case done

    static let pausedMessage = "Payments are paused right now"
    static let optionsLoadingMessage = "Getting delivery prices…"
    static let totalMissingMessage = "Delivery isn't priced yet"

    static func make(
        phase: CheckoutModel.Phase,
        paymentsClosed: Bool,
        optionsReady: Bool,
        shippingBlock: CheckoutShippingBlock?,
        totalMinor: Int?,
        currency: String
    ) -> PayBarState {
        let amount: String? = totalMinor.map { Formatters.price(minor: $0, currency: currency) }
        switch phase {
        case .done:
            return .done
        case .starting, .paying, .confirming:
            return .working(amount: amount)
        case .idle:
            break
        }
        if paymentsClosed { return .locked(message: pausedMessage, canReveal: false) }
        if !optionsReady { return .locked(message: optionsLoadingMessage, canReveal: true) }
        if let block = shippingBlock { return .locked(message: block.lockLabel, canReveal: true) }
        guard let amount else { return .locked(message: totalMissingMessage, canReveal: true) }
        return .ready(amount: amount)
    }

    /// The slider's label: the amount while it can pay, else what is missing.
    var title: String {
        switch self {
        case .ready(let amount): return "Slide to pay · \(amount)"
        case .working(let amount): return amount.map { "Slide to pay · \($0)" } ?? "Slide to pay"
        case .locked(let message, _): return message
        case .done: return "Paid"
        }
    }

    /// What VoiceOver reads: "Pay ₦18,500" (never "Slide to…"), or the lock message.
    var accessibilityTitle: String {
        switch self {
        case .ready(let amount): return "Pay \(amount)"
        case .working(let amount): return amount.map { "Pay \($0)" } ?? "Pay"
        case .locked(let message, _): return message
        case .done: return "Paid"
        }
    }

    /// The slider can be slid (or double-tapped) to pay.
    var isReady: Bool {
        if case .ready = self { return true }
        return false
    }

    /// The knob waits at the end with a spinner (and stays there once paid, until the screen moves on).
    var isWorking: Bool {
        switch self {
        case .working, .done: return true
        case .ready, .locked: return false
        }
    }

    var isLocked: Bool {
        if case .locked = self { return true }
        return false
    }

    /// Locked, and a tap shows what is missing.
    var canReveal: Bool {
        if case .locked(_, let canReveal) = self { return canReveal }
        return false
    }
}
