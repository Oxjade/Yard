import Foundation

// Promo codes at checkout (website: src/lib/promos.ts, src/app/api/checkout/promo).
//
//   POST /api/checkout/promo  { currency, codes }  → { applied, refused, discountMinor }
//
// Priced from the server's own cart; nothing is taken or stored by asking. The shop pays for the
// discount: it comes off the shop's pieces and never off delivery, and Yard's service fee is
// worked out on the pieces after it. Rules and models here are plain and unit-tested
// (YardTests/PromoCodeTests.swift); the state lives in `CheckoutModel`.

enum PromoCodes {
    /// Codes of several shops can be used in one checkout, up to this many.
    static let maxPerCheckout = 10
    static let minLength = 3
    static let maxLength = 20

    static let tooMany = "You can use up to 10 codes in one order."
    /// The server's words for a code no shop in the cart has. Something that can't be a code gets
    /// the same answer without asking.
    static let unknownCode = "That code doesn't work for the shops in your cart."
    /// The codes on a checkout have no price for its bag yet: the order waits (the website's words).
    static let unchecked = "Your promo code couldn't be checked. Try again, or remove it."
    static let checking = "Your promo code is being checked."

    /// A code as typed → as it is written: capital letters, no spaces. "  welcome 10" → "WELCOME10".
    static func clean(_ raw: String) -> String {
        raw.filter { !$0.isWhitespace }.uppercased()
    }

    /// 3–20 letters A–Z and digits.
    static func isCode(_ code: String) -> Bool {
        (minLength...maxLength).contains(code.count) && code.unicodeScalars.allSatisfy { (s: Unicode.Scalar) -> Bool in
            (s >= "A" && s <= "Z") || (s >= "0" && s <= "9")
        }
    }

    /// What the codes take off the pieces: their sum, never more than the pieces cost.
    static func discount(_ applied: [AppliedPromo], subtotalMinor: Int) -> Int {
        let sum = applied.reduce(0) { $0 + max(0, $1.discountMinor) }
        return min(max(0, subtotalMinor), sum)
    }

    /// A code's row under the subtotal. `discountMinor` is nil until the server has priced it.
    struct Row: Hashable, Sendable, Identifiable {
        let code: String
        let discountMinor: Int?

        var id: String { code }
    }

    /// One row per code: a word two shops both use is one code to the shopper, with what it takes off
    /// at both added up (website: `promosByCode`). `applied` nil: not priced yet.
    static func rows(_ codes: [String], applied: [AppliedPromo]?) -> [Row] {
        codes.map { (code: String) -> Row in
            guard let applied else { return Row(code: code, discountMinor: nil) }
            let minor = applied.filter { $0.code == code }.reduce(0) { $0 + $1.discountMinor }
            return Row(code: code, discountMinor: minor)
        }
    }

    /// "Promo WELCOME10" (a checkout with codes of two shops: "Promo WELCOME10, SAVE20").
    static func rowTitle(_ codes: [String]) -> String {
        let shown = codes.map { clean($0) }.filter { !$0.isEmpty }
        return shown.isEmpty ? "Promo code" : "Promo \(shown.joined(separator: ", "))"
    }

    static func rowTitle(_ code: String?) -> String {
        rowTitle([code ?? ""])
    }

    /// "−₦2,500".
    static func amountText(_ discountMinor: Int, currency: String) -> String {
        "−" + Formatters.price(minor: discountMinor, currency: currency)
    }

    /// The row an order or checkout shows under its subtotal; nil when nothing came off.
    static func row(codes: [String], discountMinor: Int, currency: String) -> (title: String, amount: String)? {
        guard discountMinor > 0 else { return nil }
        return (rowTitle(codes), amountText(discountMinor, currency: currency))
    }
}

/// POST /api/checkout/promo body.
struct CheckoutPromoBody: Encodable, Equatable, Sendable {
    let currency: String
    let codes: [String]
}

/// A code that works for this cart, and what it saves.
struct AppliedPromo: Decodable, Hashable, Sendable, Identifiable {
    let brandId: String
    let brandName: String
    let code: String
    /// "10% off", "₦5,000 off".
    let label: String
    let discountMinor: Int

    var id: String { "\(brandId) \(code)" }

    enum CodingKeys: String, CodingKey { case brandId, brandName, code, label, discountMinor }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        code = try c.decode(String.self, forKey: .code)
        brandId = c.lenient(.brandId, "")
        brandName = c.lenient(.brandName, "")
        label = c.lenient(.label, "")
        discountMinor = max(0, c.lenient(.discountMinor, 0))
    }

    init(brandId: String, brandName: String, code: String, label: String, discountMinor: Int) {
        self.brandId = brandId
        self.brandName = brandName
        self.code = code
        self.label = label
        self.discountMinor = discountMinor
    }
}

/// A code that doesn't work now, with the sentence to show under the field.
struct RefusedPromo: Decodable, Hashable, Sendable {
    let code: String
    let message: String

    enum CodingKeys: String, CodingKey { case code, message }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        code = c.lenient(.code, "")
        message = c.lenient(.message, PromoCodes.unknownCode)
    }

    init(code: String, message: String) {
        self.code = code
        self.message = message
    }
}

/// POST /api/checkout/promo answer.
struct CheckoutPromoAnswer: Decodable, Equatable, Sendable {
    let applied: [AppliedPromo]
    let refused: [RefusedPromo]

    enum CodingKeys: String, CodingKey { case applied, refused }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        applied = c.lenient(.applied, LenientArray<AppliedPromo>()).items
        refused = c.lenient(.refused, LenientArray<RefusedPromo>()).items
    }

    init(applied: [AppliedPromo], refused: [RefusedPromo] = []) {
        self.applied = applied
        self.refused = refused
    }

    /// The sentence to show for the refused codes: the server's own. `naming` puts the code before
    /// it, for when the field doesn't hold the code (and always when there are several). Nil when
    /// nothing was refused.
    func refusedMessage(naming: Bool) -> String? {
        guard let first = refused.first else { return nil }
        if refused.count == 1, !naming || first.code.isEmpty { return first.message }
        return refused.map { "\($0.code): \($0.message)" }.joined(separator: "\n")
    }
}

/// Whether the server takes promo codes. The line isn't shown until it says so.
enum CheckoutPromoSupport {
    /// GET /api/checkout/promo, asked once: reading is no try, so it doesn't count towards the
    /// limit on guesses. A server that has the call only takes POST there and answers 405; an older
    /// one looks for a checkout called "promo" and answers 404. Nil: no telling (offline, signed
    /// out, an error), ask again later.
    static func isThere(getStatus status: Int) -> Bool? {
        switch status {
        case 200..<300, 405: return true
        case 404: return false
        default: return nil
        }
    }

    /// POST on an older server: 405 (it can only read a checkout by its id there) or 404.
    static func isMissing(postStatus status: Int) -> Bool {
        status == 404 || status == 405
    }

    /// The answer, kept until the app starts again, so the next checkout shows the line at once.
    @MainActor static var isKnownThere: Bool = false
    /// The codes on this checkout, kept while the person goes back to the bag and returns. They are
    /// checked again before they count, and let go once the order is placed.
    @MainActor static var keptCodes: [String] = []
}

/// A list of codes in a DTO: plain strings, or objects with a `code`. Anything else is left out.
struct PromoCodeList: Decodable, Hashable, Sendable {
    let codes: [String]

    private struct Item: Decodable {
        let code: String?

        enum CodingKeys: String, CodingKey { case code }
        init(from decoder: Decoder) throws {
            if let plain = try? decoder.singleValueContainer().decode(String.self) {
                code = plain
            } else if let c = try? decoder.container(keyedBy: CodingKeys.self) {
                code = c.lenientOptional(.code)
            } else {
                code = nil
            }
        }
    }

    init(from decoder: Decoder) throws {
        let items = try decoder.singleValueContainer().decode([Item].self)
        codes = items.compactMap { $0.code }.filter { !$0.isEmpty }
    }

    init(codes: [String]) {
        self.codes = codes
    }
}
