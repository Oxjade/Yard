import Foundation

/// The checkout's multi-brand delivery logic, kept pure (no state, no network) so it is tested on
/// its own (`YardTests/DeliveryPlanTests.swift`, mirrored by Android's `DeliveryPlanTest`):
///
/// - "Set all": the Cheapest / Fastest option per brand (never store pickup, never an unavailable
///   option), shown only when 2+ brands have 2+ delivery options to choose from.
/// - "Your parcels": the chosen options in arrival order, "arrives first" / "arrives last", and the
///   "Everything arrives between …" line over the priced, dated parcel options.
///
/// Arrival dates are the quote's calendar days ("2026-12-09"), which compare as strings.
enum DeliveryPlan {
    enum Preference: String, CaseIterable, Hashable, Sendable {
        case cheapest
        case fastest

        var title: String {
            switch self {
            case .cheapest: return "Cheapest"
            case .fastest: return "Fastest"
            }
        }
    }

    /// One brand's parcel: what the quote offers and what the checkout prices for it now.
    struct Brand: Hashable, Sendable {
        let brandId: String
        let name: String
        /// The quote's options (any availability; the plan filters).
        let options: [BagQuoteOption]
        /// The option the checkout prices for the brand now (nil: not priced yet, or blocked).
        let chosen: BagQuoteOption?
        /// The city the parcel ships from, when the server says.
        let fromCity: String?

        init(brandId: String, name: String, options: [BagQuoteOption], chosen: BagQuoteOption?, fromCity: String? = nil) {
            self.brandId = brandId
            self.name = name
            self.options = options
            self.chosen = chosen
            self.fromCity = fromCity
        }

        /// Available parcel options (store pickup is never auto-selected).
        var deliveryOptions: [BagQuoteOption] {
            options.filter { $0.available && $0.service != "pickup" }
        }
    }

    // MARK: Set all

    /// "Set all" shows when 2+ brands each have 2+ delivery options.
    static func showsSetAll(_ brands: [Brand]) -> Bool {
        guard brands.count >= 2 else { return false }
        return brands.filter { $0.deliveryOptions.count >= 2 }.count >= 2
    }

    /// The option `preference` picks among one brand's options (nil: no parcel option to pick).
    static func pick(_ preference: Preference, from options: [BagQuoteOption]) -> BagQuoteOption? {
        let candidates = options.filter { $0.available && $0.service != "pickup" }
        guard var best = candidates.first else { return nil }
        for o in candidates.dropFirst() where isBetter(o, than: best, for: preference) {
            best = o
        }
        return best
    }

    /// brandId → option key for every brand `preference` can set (other brands keep their choice).
    static func choices(_ preference: Preference, for brands: [Brand]) -> [String: String] {
        var out: [String: String] = [:]
        for b in brands {
            if let o = pick(preference, from: b.options) { out[b.brandId] = o.optionKey }
        }
        return out
    }

    /// The current choices already are what `preference` would set (every brand it can set).
    static func matches(_ preference: Preference, brands: [Brand]) -> Bool {
        var any = false
        for b in brands {
            guard let o = pick(preference, from: b.options) else { continue }
            any = true
            if b.chosen?.optionKey != o.optionKey { return false }
        }
        return any
    }

    /// What delivery would cost with `preference` minus what it costs now (nil until every brand
    /// is priced). "+₦2,300" on the segment.
    static func difference(_ preference: Preference, brands: [Brand]) -> Int? {
        var now = 0
        var then = 0
        for b in brands {
            guard let chosen = b.chosen else { return nil }
            now += chosen.chargedMinor
            then += (pick(preference, from: b.options) ?? chosen).chargedMinor
        }
        return then - now
    }

    /// Cheapest: lower price, a tie goes to the faster. Fastest: earlier arrival, a tie goes to the cheaper.
    private static func isBetter(_ a: BagQuoteOption, than b: BagQuoteOption, for preference: Preference) -> Bool {
        switch preference {
        case .cheapest:
            if a.chargedMinor != b.chargedMinor { return a.chargedMinor < b.chargedMinor }
            return arrivesSooner(a, than: b)
        case .fastest:
            if arrivesSooner(a, than: b) { return true }
            if arrivesSooner(b, than: a) { return false }
            return a.chargedMinor < b.chargedMinor
        }
    }

    /// (last day, first day) of an option's estimate; nil without both.
    static func arrivalKey(_ o: BagQuoteOption?) -> (to: String, from: String)? {
        guard let from = o?.estimate?.arrivalFrom, let to = o?.estimate?.arrivalTo,
              YardDate.parse(from) != nil, YardDate.parse(to) != nil else { return nil }
        return (to, from)
    }

    /// Strictly sooner: an earlier last day, then an earlier first day; an option without an
    /// estimate never beats one with.
    private static func arrivesSooner(_ a: BagQuoteOption, than b: BagQuoteOption) -> Bool {
        guard let ka = arrivalKey(a) else { return false }
        guard let kb = arrivalKey(b) else { return true }
        if ka.to != kb.to { return ka.to < kb.to }
        return ka.from < kb.from
    }

    // MARK: Your parcels

    enum Mark: String, Hashable, Sendable {
        case first = "arrives first"
        case last = "arrives last"
    }

    struct Row: Hashable, Sendable, Identifiable {
        let brandId: String
        let name: String
        /// "from Lagos", or nil.
        let from: String?
        /// "9–12 Dec", "ready for pickup" or "arrival shown once priced".
        let words: String
        let mark: Mark?

        var id: String { brandId }
    }

    struct Summary: Hashable, Sendable {
        /// "Everything arrives between Tue 9 and Fri 12 Dec"; nil when no parcel has an estimate.
        let rangeLine: String?
        let rows: [Row]
    }

    /// The summary under the per-brand choices (nil for a single brand).
    static func summary(_ brands: [Brand]) -> Summary? {
        guard brands.count >= 2 else { return nil }
        var dated: [(brand: Brand, to: String, from: String)] = []
        var pickup: [Brand] = []
        var unknown: [Brand] = []
        for b in brands {
            if b.chosen?.service == "pickup" {
                pickup.append(b)
            } else if let k = arrivalKey(b.chosen) {
                dated.append((brand: b, to: k.to, from: k.from))
            } else {
                unknown.append(b)
            }
        }
        // Stable: equal arrivals keep the checkout's brand order.
        let order = dated.enumerated().sorted { l, r in
            if l.element.to != r.element.to { return l.element.to < r.element.to }
            if l.element.from != r.element.from { return l.element.from < r.element.from }
            return l.offset < r.offset
        }.map { $0.element }

        var rows: [Row] = []
        let marks = order.count >= 2 && (order[0].to != order[order.count - 1].to || order[0].from != order[order.count - 1].from)
        for (i, d) in order.enumerated() {
            var mark: Mark?
            if marks && i == 0 { mark = .first }
            if marks && i == order.count - 1 { mark = .last }
            let words = BagMarkets.arrivalRange(from: d.from, to: d.to) ?? "arrival shown once priced"
            rows.append(Row(brandId: d.brand.brandId, name: d.brand.name, from: fromText(d.brand.fromCity), words: words, mark: mark))
        }
        for b in pickup {
            rows.append(Row(brandId: b.brandId, name: b.name, from: fromText(b.fromCity), words: "ready for pickup", mark: nil))
        }
        for b in unknown {
            rows.append(Row(brandId: b.brandId, name: b.name, from: fromText(b.fromCity), words: "arrival shown once priced", mark: nil))
        }

        var line: String?
        if let start = order.map({ $0.from }).min(), let end = order.map({ $0.to }).max() {
            line = rangeLine(from: start, to: end)
        }
        return Summary(rangeLine: line, rows: rows)
    }

    private static func fromText(_ city: String?) -> String? {
        guard let c = city?.trimmingCharacters(in: .whitespacesAndNewlines), !c.isEmpty else { return nil }
        return "from \(c)"
    }

    private static func formatter(_ format: String) -> DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = format
        return f
    }

    private static let dayMonth = formatter("EEE d MMM")
    private static let day = formatter("EEE d")

    /// "Everything arrives between Tue 9 and Fri 12 Dec" / "… between Tue 30 Dec and Fri 2 Jan" /
    /// "Everything arrives on Fri 12 Dec".
    static func rangeLine(from: String, to: String) -> String? {
        guard let a = YardDate.parse(from), let b = YardDate.parse(to) else { return nil }
        if from == to { return "Everything arrives on \(dayMonth.string(from: b))" }
        let start = from.prefix(7) == to.prefix(7) ? day.string(from: a) : dayMonth.string(from: a)
        return "Everything arrives between \(start) and \(dayMonth.string(from: b))"
    }
}
