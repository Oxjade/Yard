import Foundation

// Studio › Promo codes: the models and the rules (website: src/lib/api/contracts/promotions.ts and
// Studio › Promotions). Plain values, unit-tested in YardTests/StudioPromoCodeTests.swift.
//
//   GET    /api/studio/promotions        → { promotions: […], canEdit }
//   POST   /api/studio/promotions        → { promotion }
//   PATCH  /api/studio/promotions/{id}   only what changes → { promotion }
//   DELETE /api/studio/promotions/{id}
//
// The shop's owner and admins write; every other member reads.

// MARK: - Models

/// One of the shop's codes.
struct StudioPromoCode: Decodable, Hashable, Identifiable, Sendable {
    enum Discount: String, Codable, CaseIterable, Hashable, Sendable {
        case percentage
        case fixed
    }

    enum Scope: String, Codable, CaseIterable, Hashable, Sendable {
        case all
        case collection
        case products
    }

    enum Status: String, Decodable, Hashable, Sendable {
        case active
        case scheduled
        case paused
        case ended
        case usedUp = "used_up"
    }

    let id: String
    let code: String
    /// For the shop only.
    let note: String
    let discount: Discount
    /// Percentage (1–90), or minor units of `currency`.
    let value: Int
    let scope: Scope
    let collectionIds: [String]
    let productIds: [String]
    /// Days where the shop is ("2027-01-04"), both included.
    let startsOn: String
    let endsOn: String?
    let usageLimit: Int?
    let oncePerCustomer: Bool
    let paused: Bool
    let used: Int
    let savedMinor: Int
    /// What the orders that used it sold for, after the code.
    let salesMinor: Int
    let currency: String
    let status: Status

    init(id: String, code: String, note: String = "", discount: Discount = .percentage, value: Int, scope: Scope = .all, collectionIds: [String] = [], productIds: [String] = [], startsOn: String, endsOn: String? = nil, usageLimit: Int? = nil, oncePerCustomer: Bool = true, paused: Bool = false, used: Int = 0, savedMinor: Int = 0, salesMinor: Int = 0, currency: String = "NGN", status: Status = .active) {
        self.id = id
        self.code = code
        self.note = note
        self.discount = discount
        self.value = value
        self.scope = scope
        self.collectionIds = collectionIds
        self.productIds = productIds
        self.startsOn = startsOn
        self.endsOn = endsOn
        self.usageLimit = usageLimit
        self.oncePerCustomer = oncePerCustomer
        self.paused = paused
        self.used = used
        self.savedMinor = savedMinor
        self.salesMinor = salesMinor
        self.currency = currency
        self.status = status
    }

    enum CodingKeys: String, CodingKey {
        case id, code, note, value, scope, collectionIds, productIds, startsOn, endsOn, usageLimit, oncePerCustomer
        case paused, used, savedMinor, salesMinor, currency, status
        case discount = "discountType"
    }

    /// What makes it a code is needed (a row without it is left out of the list); the rest is lenient.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        code = try c.decode(String.self, forKey: .code)
        discount = try c.decode(Discount.self, forKey: .discount)
        value = try c.decode(Int.self, forKey: .value)
        scope = try c.decode(Scope.self, forKey: .scope)
        startsOn = try c.decode(String.self, forKey: .startsOn)
        note = c.lenient(.note, "")
        collectionIds = c.lenient(.collectionIds, LenientArray<String>()).items
        productIds = c.lenient(.productIds, LenientArray<String>()).items
        endsOn = c.lenientOptional(.endsOn, as: String.self)
        usageLimit = c.lenientOptional(.usageLimit, as: Int.self)
        oncePerCustomer = c.lenient(.oncePerCustomer, false)
        let isPaused: Bool = c.lenient(.paused, false)
        paused = isPaused
        used = max(0, c.lenient(.used, 0))
        savedMinor = c.lenient(.savedMinor, 0)
        salesMinor = c.lenient(.salesMinor, 0)
        currency = c.lenient(.currency, "")
        status = c.lenient(.status, isPaused ? Status.paused : Status.active)
    }
}

/// GET /api/studio/promotions.
struct StudioPromoCodesPage: Decodable, Sendable {
    let promotions: [StudioPromoCode]
    /// Whether this member may make and change codes; nil when the server doesn't say.
    let canEdit: Bool?

    enum CodingKeys: String, CodingKey { case promotions, canEdit }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        promotions = c.lenient(.promotions, LenientArray<StudioPromoCode>()).items
        canEdit = c.lenientOptional(.canEdit, as: Bool.self)
    }
}

/// POST and PATCH answer.
struct StudioPromoCodeEnvelope: Decodable, Sendable {
    let promotion: StudioPromoCode
}

/// GET /api/studio/catalog/collections: only what choosing one needs.
struct StudioCollection: Decodable, Hashable, Identifiable, Sendable {
    let id: String
    let name: String
    let productCount: Int

    init(id: String, name: String, productCount: Int = 0) {
        self.id = id
        self.name = name
        self.productCount = productCount
    }

    enum CodingKeys: String, CodingKey { case id, name, productIds }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.lenient(.name, "")
        productCount = c.lenient(.productIds, LenientArray<String>()).items.count
    }
}

struct StudioCollectionsPage: Decodable, Sendable {
    let collections: [StudioCollection]

    enum CodingKeys: String, CodingKey { case collections }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        collections = c.lenient(.collections, LenientArray<StudioCollection>()).items
    }
}

/// The shop's currency and time zone (from its dashboard): what amounts and days are in.
struct StudioPromoShop: Equatable, Sendable {
    let currency: String
    let timeZone: String

    var zone: TimeZone { TimeZone(identifier: timeZone) ?? TimeZone.current }
}

/// POST body (everything), or PATCH body (only what is set here). The server refuses other keys.
struct StudioPromoCodeBody: Encodable, Equatable, Sendable {
    /// A field that can be emptied: left out, or sent with a value or `null`.
    enum Clearable<Value: Encodable & Equatable & Sendable>: Equatable, Sendable {
        case unchanged
        case set(Value?)
    }

    var code: String? = nil
    var note: String? = nil
    var discount: StudioPromoCode.Discount? = nil
    var value: Int? = nil
    var scope: StudioPromoCode.Scope? = nil
    var collectionIds: [String]? = nil
    var productIds: [String]? = nil
    var startsOn: String? = nil
    var endsOn: Clearable<String> = .unchanged
    var usageLimit: Clearable<Int> = .unchanged
    var oncePerCustomer: Bool? = nil
    var paused: Bool? = nil

    var isEmpty: Bool { self == StudioPromoCodeBody() }

    enum CodingKeys: String, CodingKey {
        case code, note, value, scope, collectionIds, productIds, startsOn, endsOn, usageLimit, oncePerCustomer, paused
        case discount = "discountType"
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(code, forKey: .code)
        try c.encodeIfPresent(note, forKey: .note)
        try c.encodeIfPresent(discount, forKey: .discount)
        try c.encodeIfPresent(value, forKey: .value)
        try c.encodeIfPresent(scope, forKey: .scope)
        try c.encodeIfPresent(collectionIds, forKey: .collectionIds)
        try c.encodeIfPresent(productIds, forKey: .productIds)
        try c.encodeIfPresent(startsOn, forKey: .startsOn)
        if case .set(let day) = endsOn {
            if let day { try c.encode(day, forKey: .endsOn) } else { try c.encodeNil(forKey: .endsOn) }
        }
        if case .set(let limit) = usageLimit {
            if let limit { try c.encode(limit, forKey: .usageLimit) } else { try c.encodeNil(forKey: .usageLimit) }
        }
        try c.encodeIfPresent(oncePerCustomer, forKey: .oncePerCustomer)
        try c.encodeIfPresent(paused, forKey: .paused)
    }
}

// MARK: - The form

/// The form's fields as typed.
struct StudioPromoCodeForm: Equatable, Sendable {
    var code: String = ""
    var note: String = ""
    var discount: StudioPromoCode.Discount = .percentage
    /// "10" (percentage) or "5000" (money).
    var value: String = "10"
    var scope: StudioPromoCode.Scope = .all
    var collectionId: String? = nil
    var productIds: [String] = []
    var startsOn: String
    var noEnd: Bool = true
    /// Kept while "No end date" is on.
    var endsOn: String
    var isLimited: Bool = false
    /// Kept while "Limit total uses" is off.
    var usageLimit: String = "100"
    var oncePerCustomer: Bool = true
    var paused: Bool = false
}

// MARK: - Days

/// "2027-01-04" ↔ a Date for the date picker (read and written in UTC, so no zone shifts it), and as
/// words.
enum StudioPromoDay {
    static let utc: TimeZone = StudioShippingTime.utc

    private static func formatter(_ format: String, locale: String, zone: TimeZone = StudioPromoDay.utc) -> DateFormatter {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: locale)
        f.timeZone = zone
        f.dateFormat = format
        return f
    }

    private static let isoFormatter: DateFormatter = formatter("yyyy-MM-dd", locale: "en_US_POSIX")
    private static let yearFormatter: DateFormatter = formatter("d MMM yyyy", locale: "en_GB")
    private static let shortFormatter: DateFormatter = formatter("d MMM", locale: "en_GB")

    /// Midnight UTC of the day.
    static func date(_ iso: String) -> Date? {
        isoFormatter.date(from: iso)
    }

    static func iso(_ date: Date) -> String {
        isoFormatter.string(from: date)
    }

    /// The day it is where the shop is.
    static func today(in zone: TimeZone, now: Date = Date()) -> String {
        formatter("yyyy-MM-dd", locale: "en_US_POSIX", zone: zone).string(from: now)
    }

    /// "4 Jan 2027"; without the year "4 Jan".
    static func text(_ iso: String, year: Bool = true) -> String {
        guard let day = date(iso) else { return iso }
        return (year ? yearFormatter : shortFormatter).string(from: day)
    }
}

// MARK: - Rules

enum StudioPromoCodeRules {
    static let noteMax: Int = 80
    static let maxPercent: Int = 90
    static let maxUses: Int = 1_000_000

    /// The server's word; an answer without it goes by the role, as the server does.
    static func canEdit(server: Bool?, role: String?) -> Bool {
        server ?? (role == "owner" || role == "admin")
    }

    /// Once someone has used it, its code, discount and products stay as they are.
    static func isLocked(_ code: StudioPromoCode?) -> Bool {
        (code?.used ?? 0) > 0
    }

    static func canPause(_ code: StudioPromoCode) -> Bool {
        code.status == .active || code.status == .scheduled
    }

    // MARK: Form

    static func newForm(today: String) -> StudioPromoCodeForm {
        StudioPromoCodeForm(startsOn: today, endsOn: today)
    }

    static func form(from c: StudioPromoCode) -> StudioPromoCodeForm {
        StudioPromoCodeForm(
            code: c.code,
            note: c.note,
            discount: c.discount,
            value: c.discount == .percentage ? String(c.value) : StudioShippingRules.inputText(minor: c.value, currency: c.currency),
            scope: c.scope,
            collectionId: c.collectionIds.first,
            productIds: c.productIds,
            startsOn: c.startsOn,
            noEnd: c.endsOn == nil,
            endsOn: c.endsOn ?? c.startsOn,
            isLimited: c.usageLimit != nil,
            usageLimit: c.usageLimit.map { String($0) } ?? "100",
            oncePerCustomer: c.oncePerCustomer,
            paused: c.paused
        )
    }

    /// The form of a code that turned out to be used: what is fixed now is the code's own again, the
    /// rest stays as it was typed.
    static func fixed(_ f: StudioPromoCodeForm, to code: StudioPromoCode) -> StudioPromoCodeForm {
        let own = form(from: code)
        var next = f
        next.code = own.code
        next.discount = own.discount
        next.value = own.value
        next.scope = own.scope
        next.collectionId = own.collectionId
        next.productIds = own.productIds
        return next
    }

    /// The code as it is typed: capitals, no spaces, 20 letters at most.
    static func typedCode(_ raw: String) -> String {
        String(PromoCodes.clean(raw).prefix(PromoCodes.maxLength))
    }

    /// The last day never comes before the first: moving the first day past it takes it along.
    static func settled(_ f: StudioPromoCodeForm) -> StudioPromoCodeForm {
        guard f.endsOn < f.startsOn else { return f }
        var next = f
        next.endsOn = f.startsOn
        return next
    }

    /// Field (the server's name) → what's wrong, in the website's words.
    static func validate(_ f: StudioPromoCodeForm, changing code: StudioPromoCode?, others: [StudioPromoCode], today: String, currency: String) -> [String: String] {
        var e: [String: String] = [:]
        if !isLocked(code) {
            let word = PromoCodes.clean(f.code)
            if word.isEmpty {
                e["code"] = "Enter a code shoppers will type at checkout."
            } else if !PromoCodes.isCode(word) {
                e["code"] = "Use 3 to 20 letters or numbers, no spaces."
            } else if others.contains(where: { $0.id != code?.id && $0.code == word }) {
                e["code"] = "You already have a promotion with this code."
            }
            if value(f, currency: currency) == nil {
                e["value"] = f.discount == .percentage ? "Enter a whole percentage from 1 to \(maxPercent)." : "Enter an amount in \(currency), more than 0."
            }
            if f.scope == .collection && (f.collectionId ?? "").isEmpty {
                e["collectionIds"] = "Choose a collection."
            }
            if f.scope == .products && f.productIds.isEmpty {
                e["productIds"] = "Choose at least one product."
            }
        }
        if FeedbackText.length(FeedbackText.trimmed(f.note)) > noteMax {
            e["note"] = "Keep the note to \(noteMax) characters or fewer."
        }
        if code == nil && f.startsOn < today {
            e["startsOn"] = "Start today or later."
        }
        if !f.noEnd && f.endsOn < f.startsOn {
            e["endsOn"] = "The end date can't be before the start date."
        }
        if f.isLimited {
            let used = code?.used ?? 0
            let limit = whole(f.usageLimit) ?? 0
            if limit < 1 {
                e["usageLimit"] = "Allow at least 1 use."
            } else if limit > maxUses {
                e["usageLimit"] = "Allow at most 1,000,000 uses, or leave it with no limit."
            } else if limit < used {
                e["usageLimit"] = "It's been used \(times(used)) already, so the limit can't go below that."
            }
        }
        return e
    }

    /// The percentage, or the amount in minor units; nil when it can't be used.
    static func value(_ f: StudioPromoCodeForm, currency: String) -> Int? {
        switch f.discount {
        case .percentage:
            guard let percent = whole(f.value), percent >= 1, percent <= maxPercent else { return nil }
            return percent
        case .fixed:
            guard let minor = StudioMoney.minor(from: f.value, currency: currency), minor >= 1 else { return nil }
            return minor
        }
    }

    /// The whole form for a new code; for one that exists, only what changed (and never what is
    /// fixed once it has been used). Call it with a form that has no errors.
    static func body(_ f: StudioPromoCodeForm, changing code: StudioPromoCode?, currency: String) -> StudioPromoCodeBody {
        let next = fullBody(f, currency: currency)
        guard let code else { return next }
        let now = fullBody(form(from: code), currency: currency)
        var body = StudioPromoCodeBody()
        if !isLocked(code) {
            if next.code != now.code { body.code = next.code }
            if next.discount != now.discount || next.value != now.value {
                body.discount = next.discount
                body.value = next.value
            }
            if next.scope != now.scope || next.collectionIds != now.collectionIds || next.productIds != now.productIds {
                body.scope = next.scope
                body.collectionIds = next.collectionIds
                body.productIds = next.productIds
            }
        }
        if next.note != now.note { body.note = next.note }
        if next.startsOn != now.startsOn { body.startsOn = next.startsOn }
        if next.endsOn != now.endsOn { body.endsOn = next.endsOn }
        if next.usageLimit != now.usageLimit { body.usageLimit = next.usageLimit }
        if next.oncePerCustomer != now.oncePerCustomer { body.oncePerCustomer = next.oncePerCustomer }
        if next.paused != now.paused { body.paused = next.paused }
        return body
    }

    private static func fullBody(_ f: StudioPromoCodeForm, currency: String) -> StudioPromoCodeBody {
        StudioPromoCodeBody(
            code: PromoCodes.clean(f.code),
            note: FeedbackText.trimmed(f.note),
            discount: f.discount,
            value: value(f, currency: currency),
            scope: f.scope,
            collectionIds: f.scope == .collection ? [f.collectionId].compactMap { $0 } : [],
            productIds: f.scope == .products ? f.productIds : [],
            startsOn: f.startsOn,
            endsOn: .set(f.noEnd ? nil : f.endsOn),
            usageLimit: .set(f.isLimited ? whole(f.usageLimit) : nil),
            oncePerCustomer: f.oncePerCustomer,
            paused: f.paused
        )
    }

    private static let fields: Set<String> = ["code", "note", "value", "collectionIds", "productIds", "startsOn", "endsOn", "usageLimit"]

    /// What a used code keeps (the server's `FIXED_ONCE_USED`).
    private static let fixedOnceUsed: Set<String> = ["code", "discountType", "value", "scope", "collectionIds", "productIds"]

    /// The server's field errors without the ones about what a used code keeps: the form no longer has
    /// those fields.
    static func withoutFixed(_ errors: [String: String]) -> [String: String] {
        errors.filter { !fixedOnceUsed.contains(String($0.key.prefix(while: { $0 != "." }))) }
    }

    /// The server's field errors: on their fields, and the ones the form has no field for.
    static func fieldErrors(_ errors: [String: String]) -> (fields: [String: String], other: [String]) {
        var mapped: [String: String] = [:]
        var other: [String] = []
        for key in errors.keys.sorted() {
            guard let message = errors[key] else { continue }
            // "productIds.3" is about the products.
            let field = String(key.prefix(while: { $0 != "." }))
            if fields.contains(field) {
                if mapped[field] == nil { mapped[field] = message }
            } else if !other.contains(message) {
                other.append(message)
            }
        }
        return (mapped, other)
    }

    private static func whole(_ s: String) -> Int? {
        let t = s.trimmingCharacters(in: .whitespaces)
        guard !t.isEmpty, t.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
        return Int(t)
    }

    // MARK: Words

    /// Active first, then scheduled, paused, and the ones that are over; the newest start first.
    static func sorted(_ codes: [StudioPromoCode]) -> [StudioPromoCode] {
        func rank(_ status: StudioPromoCode.Status) -> Int {
            switch status {
            case .active: return 0
            case .scheduled: return 1
            case .paused: return 2
            case .usedUp, .ended: return 3
            }
        }
        return codes.enumerated().sorted { a, b in
            let ra = rank(a.element.status)
            let rb = rank(b.element.status)
            if ra != rb { return ra < rb }
            if a.element.startsOn != b.element.startsOn { return a.element.startsOn > b.element.startsOn }
            return a.offset < b.offset
        }.map { $0.element }
    }

    static func statusLabel(_ status: StudioPromoCode.Status) -> String {
        switch status {
        case .active: return "Active"
        case .scheduled: return "Scheduled"
        case .paused: return "Paused"
        case .ended: return "Ended"
        case .usedUp: return "Limit reached"
        }
    }

    /// "10% off", "₦5,000 off".
    static func discountText(_ c: StudioPromoCode) -> String {
        c.discount == .percentage ? "\(c.value)% off" : "\(Formatters.price(minor: c.value, currency: c.currency)) off"
    }

    /// "All products", the collection's name, "1 product", "12 products".
    static func scopeText(_ c: StudioPromoCode, collections: [StudioCollection]) -> String {
        switch c.scope {
        case .all: return "All products"
        case .collection: return collectionName(c.collectionIds.first, in: collections) ?? "A collection"
        case .products: return productsText(c.productIds.count)
        }
    }

    static func collectionName(_ id: String?, in collections: [StudioCollection]) -> String? {
        guard let id, let found = collections.first(where: { $0.id == id }), !found.name.isEmpty else { return nil }
        return found.name
    }

    static func productsText(_ count: Int) -> String {
        count == 1 ? "1 product" : "\(count) products"
    }

    /// "From 4 Jan 2027", "20 Oct to 31 Dec 2026", "20 Dec 2026 to 4 Jan 2027".
    static func datesText(_ c: StudioPromoCode) -> String {
        guard let end = c.endsOn else { return "From \(StudioPromoDay.text(c.startsOn))" }
        let sameYear = c.startsOn.prefix(4) == end.prefix(4)
        return "\(StudioPromoDay.text(c.startsOn, year: !sameYear)) to \(StudioPromoDay.text(end))"
    }

    /// "Not used yet", "Used 12 times", "Used 12 of 100", with what it sold: "Used 12 times · ₦120,000 in sales".
    static func usesText(_ c: StudioPromoCode) -> String {
        let uses: String
        if let limit = c.usageLimit {
            uses = "Used \(Formatters.grouped(c.used)) of \(Formatters.grouped(limit))"
        } else {
            uses = c.used == 0 ? "Not used yet" : "Used \(times(c.used))"
        }
        guard c.salesMinor > 0 else { return uses }
        return "\(uses) · \(Formatters.price(minor: c.salesMinor, currency: c.currency)) in sales"
    }

    private static func times(_ count: Int) -> String {
        count == 1 ? "1 time" : "\(Formatters.grouped(count)) times"
    }
}
