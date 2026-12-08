import Foundation

/// The checkout's multi-brand delivery logic, kept pure (no state, no network) so it is tested on
/// its own (`YardTests/DeliveryPlanTests.swift`, mirrored by Android's `DeliveryPlanTest`):
///
/// - One delivery choice for the whole order: **Standard** (each brand's cheapest parcel option, a
///   tie going to the faster) or **Express** (each brand's fastest, a tie going to the cheaper; only
///   when it differs), or **Custom** once the shopper chose per brand. Never store pickup, never an
///   unavailable option.
/// - "Your parcels": each brand's chosen option in arrival order, "arrives first" / "arrives last".
///
/// Arrival dates are the quote's calendar days ("2026-12-09"), which compare as strings.
enum DeliveryPlan {
    /// An order-level delivery choice.
    enum Preference: String, CaseIterable, Hashable, Sendable {
        /// Each brand's cheapest option.
        case cheapest
        /// Each brand's fastest option.
        case fastest

        var title: String {
            switch self {
            case .cheapest: return "Standard"
            case .fastest: return "Express"
            }
        }
    }

    /// What the order's delivery is now.
    enum Selection: Hashable, Sendable {
        case standard
        case express
        /// Chosen per brand: neither Standard nor Express.
        case custom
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
    }

    // MARK: Picking

    /// The option `preference` picks among one brand's options (nil: no parcel option to pick).
    static func pick(_ preference: Preference, from options: [BagQuoteOption]) -> BagQuoteOption? {
        let candidates = options.filter { $0.available && $0.service != "pickup" }
        guard var best = candidates.first else { return nil }
        for o in candidates.dropFirst() where isBetter(o, than: best, for: preference) {
            best = o
        }
        return best
    }

    /// brandId → option key for every brand `preference` can set.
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

    /// Express is offered when it changes at least one brand's option.
    static func offersExpress(_ brands: [Brand]) -> Bool {
        choices(.fastest, for: brands) != choices(.cheapest, for: brands)
    }

    /// Standard / Express / Custom for the current choices (Standard while nothing can be picked yet).
    static func selection(_ brands: [Brand]) -> Selection {
        let pickable = brands.contains { pick(.cheapest, from: $0.options) != nil }
        if !pickable || matches(.cheapest, brands: brands) { return .standard }
        if offersExpress(brands) && matches(.fastest, brands: brands) { return .express }
        return .custom
    }

    /// "Kente House ships Standard only" / "2 brands ship Standard only" under Express: the brands
    /// Express can't make faster. Nil when every brand gets faster (or Express isn't offered).
    static func standardOnlyNote(_ brands: [Brand]) -> String? {
        guard offersExpress(brands) else { return nil }
        var names: [String] = []
        for b in brands {
            guard let slow = pick(.cheapest, from: b.options), let fast = pick(.fastest, from: b.options) else { continue }
            if slow.optionKey == fast.optionKey { names.append(b.name) }
        }
        if names.isEmpty { return nil }
        if names.count == 1 { return "\(names[0]) ships Standard only" }
        return "\(names.count) brands ship Standard only"
    }

    /// Any brand offers store pickup ("Choose per brand (store pickup available)").
    static func offersPickup(_ brands: [Brand]) -> Bool {
        brands.contains { b in b.options.contains { $0.available && $0.service == "pickup" } }
    }

    // MARK: Order-level totals

    /// An order-level option: its delivery total (nil until every brand is priced) and arrival.
    struct Quote: Hashable, Sendable {
        let totalMinor: Int?
        /// "Everything arrives by Fri 18 Dec"; nil when no parcel has an estimate.
        let arrival: String?
    }

    /// The whole order with `preference` (a brand it can't pick for keeps its current option).
    static func quote(_ preference: Preference, brands: [Brand]) -> Quote {
        total(brands.map { b in pick(preference, from: b.options) ?? b.chosen })
    }

    /// The whole order as chosen now.
    static func current(_ brands: [Brand]) -> Quote {
        total(brands.map { $0.chosen })
    }

    private static func total(_ options: [BagQuoteOption?]) -> Quote {
        var sum: Int? = 0
        var latest: String?
        for o in options {
            if let o, let s = sum { sum = s + o.chargedMinor } else { sum = nil }
            if let o, o.service != "pickup", let k = arrivalKey(o) {
                if latest == nil || k.to > latest! { latest = k.to }
            }
        }
        return Quote(totalMinor: sum, arrival: latest.flatMap { arrivesBy($0) })
    }

    /// The Express row's subtitle: "Everything arrives by …" when Express brings the whole order
    /// forward; otherwise what it does speed up ("2 parcels arrive sooner, by Fri 11 Dec"). Nil
    /// without estimates.
    static func expressDetail(_ brands: [Brand]) -> String? {
        let standardEnd = latestEnd(brands.map { b in pick(.cheapest, from: b.options) ?? b.chosen })
        let expressEnd = latestEnd(brands.map { b in pick(.fastest, from: b.options) ?? b.chosen })
        if let e = expressEnd, let s = standardEnd, e < s { return arrivesBy(e) }
        var sooner = 0
        var soonerEnd: String?
        for b in brands {
            guard let slow = pick(.cheapest, from: b.options), let fast = pick(.fastest, from: b.options),
                  fast.optionKey != slow.optionKey, arrivesSooner(fast, than: slow) else { continue }
            sooner += 1
            if let k = arrivalKey(fast), soonerEnd == nil || k.to > soonerEnd! { soonerEnd = k.to }
        }
        guard sooner > 0 else { return expressEnd.flatMap { arrivesBy($0) } }
        let count = sooner == 1 ? "1 parcel arrives sooner" : "\(sooner) parcels arrive sooner"
        guard let end = soonerEnd, let d = YardDate.parse(end) else { return count }
        return "\(count), by \(dayMonth.string(from: d))"
    }

    /// The latest last day among parcel options with an estimate (pickup left out).
    private static func latestEnd(_ options: [BagQuoteOption?]) -> String? {
        var latest: String?
        for o in options {
            guard let o, o.service != "pickup", let k = arrivalKey(o) else { continue }
            if latest == nil || k.to > latest! { latest = k.to }
        }
        return latest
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
        /// The chosen option (its price, "Free", "via GIG Logistics"); nil until priced.
        let option: BagQuoteOption?
        let mark: Mark?

        var id: String { brandId }
        var isPending: Bool { words == notPriced }
    }

    static let notPriced = "arrival shown once priced"
    static let pickupWords = "ready for pickup"

    /// The brands' parcels in arrival order (dated, then pickup, then not yet priced).
    static func parcels(_ brands: [Brand]) -> [Row] {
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
            let words = BagMarkets.arrivalRange(from: d.from, to: d.to) ?? notPriced
            rows.append(Row(brandId: d.brand.brandId, name: d.brand.name, from: fromText(d.brand.fromCity), words: words, option: d.brand.chosen, mark: mark))
        }
        for b in pickup {
            rows.append(Row(brandId: b.brandId, name: b.name, from: fromText(b.fromCity), words: pickupWords, option: b.chosen, mark: nil))
        }
        for b in unknown {
            rows.append(Row(brandId: b.brandId, name: b.name, from: fromText(b.fromCity), words: notPriced, option: b.chosen, mark: nil))
        }
        return rows
    }

    private static func fromText(_ city: String?) -> String? {
        guard let c = city?.trimmingCharacters(in: .whitespacesAndNewlines), !c.isEmpty else { return nil }
        return "from \(c)"
    }

    private static let dayMonth: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "EEE d MMM"
        return f
    }()

    /// "Everything arrives by Fri 18 Dec".
    static func arrivesBy(_ day: String) -> String? {
        guard let d = YardDate.parse(day) else { return nil }
        return "Everything arrives by \(dayMonth.string(from: d))"
    }
}
