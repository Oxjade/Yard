import Foundation

/// The shop's price filter (website `src/lib/price-filter.ts`, docs/APP.md › Shop: price filter):
/// a range in major units of one currency ("₦10,000 to ₦25,000"), both ends included. The quick
/// ranges, labels and parsing are the website's; the catalogue (`GET /api/catalog/products`) takes
/// it as `minPrice` / `maxPrice` / `cur`, the search (`GET /api/search`) as `min` / `max` in minor
/// units of the shopper's currency. Pure, so unit tests cover it.
struct PriceFilterRange: Equatable, Hashable, Sendable {
    var min: Double?
    var max: Double?

    init(min: Double? = nil, max: Double? = nil) {
        self.min = min
        self.max = max
    }

    var isEmpty: Bool { min == nil && max == nil }
}

/// A set price filter: the range and the currency it is in.
struct PriceFilterValue: Equatable, Hashable, Sendable {
    let range: PriceFilterRange
    let cur: String
}

enum PriceFilter {
    /// The highest bound a filter takes, in major units (any currency).
    static let maxMajor: Double = 1_000_000_000

    /// The currencies the catalogue takes as `cur` (others fall back to naira).
    static let currencies: [String] = ["NGN", "USD", "GBP", "EUR", "GHS", "KES", "ZAR", "JPY", "KRW", "MXN"]

    /// Shown under the sheet's title (website PRICE_NOTE).
    static let note = "Brands in other currencies are matched at an indicative rate."

    /// The currency a filter is in for a shopper currency: theirs when the catalogue knows it, else naira.
    static func filterCurrency(_ shopper: String) -> String {
        let c = shopper.uppercased()
        return currencies.contains(c) ? c : "NGN"
    }

    private static let eps = 1e-6
    /// The preset edges in naira: under ₦10k, ₦10k–25k, ₦25k–50k, ₦50k and up.
    private static let ngnEdges: [Double] = [10_000, 25_000, 50_000]
    /// Round numbers a preset edge snaps to (times a power of ten).
    private static let nice: [Double] = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]

    private static func rate(from: String, to: String) -> Double {
        if from == to { return 1 }
        guard let f = StaticFX.perUsd[from], let t = StaticFX.perUsd[to] else { return 1 }
        return t / f
    }

    private static func minorDigits(_ currency: String) -> Int { MoneyFormatter.info(for: currency).minor }

    private static func pow10(_ n: Int) -> Double {
        var v = 1.0
        for _ in 0..<Swift.max(0, n) { v *= 10 }
        return v
    }

    /// The round number nearest `n` (by ratio): 6.58 → 6, 16.4 → 15, 993 → 1000.
    static func niceRound(_ n: Double) -> Double {
        guard n > 0 else { return 0 }
        let p = pow(10.0, log10(n).rounded(.down))
        var best = nice[0] * p
        for k in nice where Swift.abs(log((k * p) / n)) < Swift.abs(log(best / n)) {
            best = k * p
        }
        return best
    }

    /// The four quick ranges for a currency, in its major units. Naira keeps its own round edges; any
    /// other currency gets the same edges converted and snapped to round numbers (≈ $6, $15, $30).
    static func presets(_ currency: String) -> [PriceFilterRange] {
        var edges: [Double] = []
        for edge in ngnEdges {
            let converted = currency == "NGN" ? edge : niceRound(edge * rate(from: "NGN", to: currency))
            if converted > (edges.last ?? 0) { edges.append(converted) }
        }
        guard let first = edges.first, let last = edges.last else { return [] }
        var out: [PriceFilterRange] = [PriceFilterRange(max: first)]
        if edges.count > 1 {
            for i in 1..<edges.count { out.append(PriceFilterRange(min: edges[i - 1], max: edges[i])) }
        }
        out.append(PriceFilterRange(min: last))
        return out
    }

    /// A range in major units of `from` as major units of `to`, rounded outwards to whole units for display.
    static func convertRange(_ range: PriceFilterRange, from: String, to: String) -> PriceFilterRange {
        if from == to { return range }
        let r = rate(from: from, to: to)
        return PriceFilterRange(
            min: range.min.map { ($0 * r + eps).rounded(.down) },
            max: range.max.map { ($0 * r - eps).rounded(.up) }
        )
    }

    // MARK: Labels

    /// One bound, short: "₦10K", "$15", "£2.50".
    static func boundLabel(_ major: Double, currency: String) -> String {
        let info = MoneyFormatter.info(for: currency)
        if major >= 1000 { return info.symbol + Formatters.compactNumber(major) }
        let minor = Int((major * pow10(info.minor)).rounded())
        return MoneyFormatter.format(minor: minor, currency: currency)
    }

    /// The label of a range: "Under ₦10K" (a preset's open bottom), "₦10K–₦25K", "₦50K+", or for a
    /// typed range "Up to ₦8K" / "From ₦12K". Empty for no range.
    static func rangeLabel(_ range: PriceFilterRange, currency: String) -> String {
        if let min = range.min, let max = range.max {
            return "\(boundLabel(min, currency: currency))–\(boundLabel(max, currency: currency))"
        }
        let preset = presets(currency)
        if let max = range.max {
            let isPreset = preset.contains { $0.min == nil && $0.max == max }
            return isPreset ? "Under \(boundLabel(max, currency: currency))" : "Up to \(boundLabel(max, currency: currency))"
        }
        if let min = range.min {
            let isPreset = preset.contains { $0.max == nil && $0.min == min }
            return isPreset ? "\(boundLabel(min, currency: currency))+" : "From \(boundLabel(min, currency: currency))"
        }
        return ""
    }

    /// The Price chip's title: "Price" until a range is set, then its label in the shopper's currency.
    static func chipLabel(_ value: PriceFilterValue?, currency: String) -> String {
        guard let value, !value.range.isEmpty else { return "Price" }
        let shown = filterCurrency(currency)
        return rangeLabel(convertRange(value.range, from: value.cur, to: shown), currency: shown)
    }

    // MARK: Parsing and fields

    enum Bound: Equatable {
        case empty
        case invalid
        case value(Double)
    }

    private static func stripped(_ text: String) -> String {
        text.filter { !$0.isWhitespace && $0 != "," && $0 != "_" }
    }

    /// One bound as typed: digits with an optional decimal part (at most the currency's minor digits),
    /// thousands separators and spaces ignored. `.empty` when blank; `.invalid` when malformed or above the cap.
    static func parseBound(_ value: String?, currency: String) -> Bound {
        guard let value else { return .empty }
        let v = stripped(value)
        if v.isEmpty { return .empty }
        let digits = minorDigits(currency)
        let pattern = digits > 0 ? "^\\d{1,10}(\\.\\d{1,\(digits)})?$" : "^\\d{1,10}$"
        guard v.range(of: pattern, options: .regularExpression) != nil, let n = Double(v) else { return .invalid }
        return n.isFinite && n <= maxMajor ? .value(n) : .invalid
    }

    /// The fields' errors (website `validateRange`): format errors on their own field, "max below min" on Max.
    struct FieldCheck: Equatable {
        var minError: String? = nil
        var maxError: String? = nil
        var range: PriceFilterRange? = nil
        var isValid: Bool { minError == nil && maxError == nil }
        var isCrossField: Bool { maxError == PriceFilter.maxBelowMin }
    }

    static let maxBelowMin = "Max must be higher than min."

    static func check(min minText: String, max maxText: String, currency: String) -> FieldCheck {
        let lo = parseBound(minText, currency: currency)
        let hi = parseBound(maxText, currency: currency)
        var minError: String? = nil
        var maxError: String? = nil
        if lo == .invalid { minError = looksTooBig(minText) ? "Enter a smaller amount." : "Enter an amount of zero or more." }
        if hi == .invalid { maxError = looksTooBig(maxText) ? "Enter a smaller amount." : "Enter an amount above zero." }
        var a: Double? = nil
        var b: Double? = nil
        if case .value(let n) = lo { a = n }
        if case .value(let n) = hi {
            b = n
            if n <= 0 { maxError = "Enter an amount above zero." }
        }
        if minError == nil, maxError == nil, let a, let b, a > b { maxError = maxBelowMin }
        if minError != nil || maxError != nil { return FieldCheck(minError: minError, maxError: maxError) }
        // A minimum of 0 is no minimum (the website sends `min || undefined`).
        let lower: Double? = (a ?? 0) > 0 ? a : nil
        return FieldCheck(range: PriceFilterRange(min: lower, max: b))
    }

    private static func looksTooBig(_ text: String) -> Bool {
        let v = stripped(text)
        guard v.range(of: "^\\d+(\\.\\d+)?$", options: .regularExpression) != nil, let n = Double(v) else { return false }
        return n > maxMajor
    }

    /// A bound as the fields show it: "10,000", "49.99".
    static func grouped(_ major: Double, currency: String) -> String {
        let f = NumberFormatter()
        f.locale = Locale(identifier: "en_US")
        f.numberStyle = .decimal
        f.minimumFractionDigits = 0
        f.maximumFractionDigits = minorDigits(currency)
        return f.string(from: NSNumber(value: major)) ?? String(major)
    }

    /// A bound as the API takes it: plain decimal, at most the currency's minor digits ("10000", "49.99").
    static func plain(_ major: Double, currency: String) -> String {
        var s = String(format: "%.\(minorDigits(currency))f", major)
        if s.contains(".") {
            while s.hasSuffix("0") { s.removeLast() }
            if s.hasSuffix(".") { s.removeLast() }
        }
        return s
    }

    // MARK: Requests

    /// `minPrice` / `maxPrice` / `cur` for GET /api/catalog/products (nothing when no range is set).
    static func catalogQuery(_ value: PriceFilterValue?) -> [URLQueryItem] {
        guard let value, !value.range.isEmpty else { return [] }
        var items: [URLQueryItem] = []
        if let min = value.range.min { items.append(URLQueryItem(name: "minPrice", value: plain(min, currency: value.cur))) }
        if let max = value.range.max { items.append(URLQueryItem(name: "maxPrice", value: plain(max, currency: value.cur))) }
        items.append(URLQueryItem(name: "cur", value: value.cur))
        return items
    }

    /// `min` / `max` for GET /api/search: minor units of the search's `currency` (website `catalogSearchQuery`).
    static func searchQuery(_ value: PriceFilterValue?, currency: String) -> [URLQueryItem] {
        guard let value, !value.range.isEmpty else { return [] }
        func minorIn(_ major: Double) -> String {
            let own = Int((major * pow10(minorDigits(value.cur))).rounded())
            return String(StaticFX.convert(own, from: value.cur, to: currency.uppercased()))
        }
        var items: [URLQueryItem] = []
        if let min = value.range.min { items.append(URLQueryItem(name: "min", value: minorIn(min))) }
        if let max = value.range.max { items.append(URLQueryItem(name: "max", value: minorIn(max))) }
        return items
    }
}
