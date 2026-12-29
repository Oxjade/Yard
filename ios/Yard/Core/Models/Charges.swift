import Foundation

/// What a shopper pays on top of the pieces and their delivery. A port of the website's
/// `src/lib/charges.ts` (keep the two in step):
///
///  - Service fee: Yard's buyer fee, `buyerFeeBps` of the items subtotal (after discounts),
///    clamped to [`buyerFeeMinMinor`, `buyerFeeMaxMinor`]. The min/max are NGN minor units,
///    converted to the checkout currency when it isn't NGN. One fee per checkout.
///  - VAT: off. `vatRateBps` is 0 until the server sends a rate (Yard's owner can turn it on
///    without a new app); with one it applies only when the order is delivered in Nigeria (NG)
///    and charged in NGN, on the items subtotal plus the service fee. Delivery (a brand's rates
///    or a courier's price, store pickup = 0) is a pass-through charge and is NOT in the base.
///
/// The server charges with the same numbers (GET /api/checkout/options `charges`), so the total
/// the bag and checkout show is the `expectedTotalMinor` the server checks. All amounts are
/// integer minor units; each charge line is rounded half up once; no floats reach a final amount.
struct ChargesConfig: Decodable, Hashable, Sendable {
    /// VAT rate in basis points (750 = 7.5%). 0: no VAT, and no VAT row or words anywhere.
    let vatRateBps: Int
    /// Buyer service fee in basis points of the items subtotal (200 = 2%). 0 turns the fee off.
    let buyerFeeBps: Int
    /// Smallest fee, NGN minor units (10000 = ₦100).
    let buyerFeeMinMinor: Int
    /// Largest fee, NGN minor units (250000 = ₦2,500).
    let buyerFeeMaxMinor: Int

    init(vatRateBps: Int, buyerFeeBps: Int, buyerFeeMinMinor: Int, buyerFeeMaxMinor: Int) {
        self.vatRateBps = vatRateBps
        self.buyerFeeBps = buyerFeeBps
        self.buyerFeeMinMinor = buyerFeeMinMinor
        self.buyerFeeMaxMinor = buyerFeeMaxMinor
    }

    /// The server's DEFAULT_CHARGES (used until its `charges` load, or when it sends none): no VAT.
    static let defaults = ChargesConfig(vatRateBps: 0, buyerFeeBps: 200, buyerFeeMinMinor: 10_000, buyerFeeMaxMinor: 250_000)

    enum CodingKeys: String, CodingKey { case vatRateBps, buyerFeeBps, buyerFeeMinMinor, buyerFeeMaxMinor }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let d = ChargesConfig.defaults
        vatRateBps = max(0, c.lenient(.vatRateBps, d.vatRateBps))
        buyerFeeBps = max(0, c.lenient(.buyerFeeBps, d.buyerFeeBps))
        buyerFeeMinMinor = max(0, c.lenient(.buyerFeeMinMinor, d.buyerFeeMinMinor))
        buyerFeeMaxMinor = max(0, c.lenient(.buyerFeeMaxMinor, d.buyerFeeMaxMinor))
    }
}

/// One checkout's charges (the website's `Charges`).
struct ChargeBreakdown: Hashable, Sendable {
    let itemsMinor: Int
    let deliveryMinor: Int
    let serviceFeeMinor: Int
    /// The rate actually applied (0 when VAT doesn't apply).
    let vatRateBps: Int
    let vatMinor: Int
    /// items + delivery + service fee + VAT: what the shopper pays.
    let totalMinor: Int
}

enum Charges {
    /// VAT is charged only on orders delivered here, in this currency.
    static let vatCountry = "NG"
    static let vatCurrency = "NGN"
    /// The currency the fee's min/max are configured in.
    static let feeBaseCurrency = "NGN"

    /// `amount` × `bps` / 10000, rounded half up, exact for any non-negative Int (no overflow:
    /// split into whole ten-thousands and the remainder). Negative input counts as 0.
    static func bpsHalfUp(_ amountMinor: Int, _ bps: Int) -> Int {
        guard amountMinor > 0, bps > 0 else { return 0 }
        let whole = amountMinor / 10_000
        let rest = amountMinor % 10_000
        return whole * bps + (rest * bps + 5_000) / 10_000
    }

    /// The fee's NGN min/max in `currency` (the static FX table, as the website converts).
    private static func feeBound(_ amountMinor: Int, _ currency: String) -> Int {
        currency == feeBaseCurrency ? amountMinor : StaticFX.convert(amountMinor, from: feeBaseCurrency, to: currency)
    }

    /// The buyer service fee for one checkout: bps of the items subtotal, clamped to the min/max (in `currency`).
    static func serviceFee(itemsMinor: Int, currency: String, config: ChargesConfig) -> Int {
        if config.buyerFeeBps <= 0 || itemsMinor <= 0 { return 0 }
        let raw = bpsHalfUp(itemsMinor, config.buyerFeeBps)
        let low = feeBound(config.buyerFeeMinMinor, currency)
        let high = feeBound(config.buyerFeeMaxMinor, currency)
        return min(high, max(low, raw))
    }

    /// Whether VAT applies: on, delivered in Nigeria, charged in NGN.
    static func vatApplies(country: String?, currency: String, config: ChargesConfig) -> Bool {
        config.vatRateBps > 0 && country == vatCountry && currency == vatCurrency
    }

    /// The checkout's charges. `country` is the delivery country (nil when not known yet: no VAT).
    /// VAT base = items + service fee; delivery is pass-through and never in the base.
    static func compute(itemsMinor: Int, deliveryMinor: Int, currency: String, country: String?, config: ChargesConfig) -> ChargeBreakdown {
        let items = max(0, itemsMinor)
        let delivery = max(0, deliveryMinor)
        let fee = serviceFee(itemsMinor: items, currency: currency, config: config)
        let rate = vatApplies(country: country, currency: currency, config: config) ? config.vatRateBps : 0
        let vat = rate > 0 ? bpsHalfUp(items + fee, rate) : 0
        return ChargeBreakdown(itemsMinor: items, deliveryMinor: delivery, serviceFeeMinor: fee, vatRateBps: rate, vatMinor: vat, totalMinor: items + delivery + fee + vat)
    }

    /// Splits `totalMinor` across parts in proportion to `weights` (largest remainder): every part
    /// is an integer, the parts sum to the total exactly, and leftover units go to the largest
    /// fractional remainders (ties: the earlier part). All-zero weights put everything on the first.
    static func splitProRata(_ totalMinor: Int, _ weights: [Int]) -> [Int] {
        let total = max(0, totalMinor)
        if weights.isEmpty { return [] }
        let w = weights.map { max(0, $0) }
        let sum = w.reduce(0, +)
        if sum == 0 { return w.indices.map { $0 == 0 ? total : 0 } }
        var parts: [Int] = []
        var rems: [(i: Int, r: Int)] = []
        for (i, x) in w.enumerated() {
            let product = total.multipliedFullWidth(by: x)
            let (q, r) = sum.dividingFullWidth(product)
            parts.append(q)
            rems.append((i: i, r: r))
        }
        var left = total - parts.reduce(0, +)
        rems.sort { a, b in a.r == b.r ? a.i < b.i : a.r > b.r }
        for item in rems {
            if left <= 0 { break }
            parts[item.i] += 1
            left -= 1
        }
        return parts
    }

    /// The VAT that goes back with a partial refund of `refundItemsMinor` worth of items (never
    /// more than the VAT not yet refunded; the fee's VAT stays).
    static func vatForPartialRefund(subtotalMinor: Int, serviceFeeMinor: Int, vatMinor: Int, refundItemsMinor: Int, vatRefundedMinor: Int = 0) -> Int {
        if vatMinor <= 0 || refundItemsMinor <= 0 { return 0 }
        let base = subtotalMinor + serviceFeeMinor
        if base <= 0 { return 0 }
        let items = min(refundItemsMinor, subtotalMinor)
        // vat × items / base, rounded half up, in exact integer steps.
        let num = vatMinor.multipliedFullWidth(by: items)
        let (q, r) = base.dividingFullWidth(num)
        let share = q + ((r * 2 >= base) ? 1 : 0)
        return max(0, min(share, vatMinor - vatRefundedMinor))
    }

    /// "VAT (7.5%)".
    static func vatLabel(_ rateBps: Int) -> String {
        var pct = String(format: "%.2f", Double(rateBps) / 100)
        while pct.hasSuffix("0") { pct.removeLast() }
        if pct.hasSuffix(".") { pct.removeLast() }
        return "VAT (\(pct)%)"
    }

    /// The one line of copy the bag and checkout show about VAT (nil when VAT is off).
    static func vatNote(applies: Bool, configuredBps: Int) -> String? {
        if configuredBps <= 0 { return nil }
        return applies ? "VAT is charged on the pieces and the service fee, not on delivery." : "VAT applies only to orders delivered in Nigeria."
    }
}

/// The website's static FX (`src/lib/money.ts` convert + `src/config/markets.ts` perUsd).
enum StaticFX {
    static let perUsd: [String: Double] = [
        "USD": 1, "NGN": 1520, "GBP": 0.78, "EUR": 0.92, "GHS": 15.4, "KES": 129, "ZAR": 18.1, "JPY": 151, "KRW": 1370, "MXN": 17.6,
    ]

    /// Same steps as the website: to major, to USD, to the target, to minor, rounded.
    static func convert(_ amount: Int, from: String, to: String) -> Int {
        if from == to { return amount }
        guard let fromRate = perUsd[from], let toRate = perUsd[to] else { return amount }
        let majorFrom = Double(amount) / pow10(MoneyFormatter.info(for: from).minor)
        let usd = majorFrom / fromRate
        let majorTo = usd * toRate
        return Int((majorTo * pow10(MoneyFormatter.info(for: to).minor)).rounded(.toNearestOrAwayFromZero))
    }

    private static func pow10(_ n: Int) -> Double {
        var v = 1.0
        for _ in 0..<max(0, n) { v *= 10 }
        return v
    }
}
