import Foundation

// What the app tells Yard about looking around (POST /api/activity): the pieces opened, seen and
// shared and the searches made, used to choose what this person sees first. Saves, follows, the bag,
// checkouts and purchases are never sent here: the server records them from their own calls.
// Everything stays in memory: nothing here is written to disk or to a log.

/// Where the person was (`source` of an event).
enum ActivitySource: String, Encodable, Hashable, Sendable {
    case home
    case forYou = "for_you"
    case search
    case shop
    case category
    case brand
    case collection
    case drop
    case product
    case saved
    case link
}

enum ActivityKind: String, Encodable, Hashable, Sendable {
    case productView = "product_view"
    case seen
    case search
    case share
    case moreLikeThis = "more_like_this"
    case notForMe = "not_for_me"
    case undoNotForMe = "undo_not_for_me"
}

/// One event, as POST /api/activity takes it. What isn't set is left out of the JSON.
struct ActivityEvent: Encodable, Equatable, Sendable {
    let kind: ActivityKind
    var productId: String? = nil
    var brandId: String? = nil
    var seconds: Int? = nil
    var query: String? = nil
    var results: Int? = nil
    var categorySlug: String? = nil
    var source: ActivitySource? = nil
    /// When it happened (ISO 8601), not when it is sent.
    let at: String

    private init(kind: ActivityKind, at date: Date) {
        self.kind = kind
        self.at = ActivityEvent.stamp(date)
    }

    static func stamp(_ date: Date) -> String {
        date.formatted(.iso8601)
    }

    /// A piece's screen was in front for `seconds` so far.
    static func productView(_ productId: String, seconds: Int, source: ActivitySource?, at date: Date = Date()) -> ActivityEvent {
        var event = ActivityEvent(kind: .productView, at: date)
        event.productId = productId
        event.seconds = min(ViewClock.maxSeconds, max(0, seconds))
        event.source = source
        return event
    }

    /// Half of a piece's card was on screen for a second.
    static func seen(_ productId: String, source: ActivitySource, at date: Date = Date()) -> ActivityEvent {
        var event = ActivityEvent(kind: .seen, at: date)
        event.productId = productId
        event.source = source
        return event
    }

    /// A search that was made. `results` is left out when filters narrowed them.
    static func search(_ query: String, results: Int?, categorySlug: String?, at date: Date = Date()) -> ActivityEvent {
        var event = ActivityEvent(kind: .search, at: date)
        event.query = String(query.prefix(SearchMemory.maxLength))
        event.results = results.map { max(0, $0) }
        event.categorySlug = categorySlug
        event.source = .search
        return event
    }

    static func shareProduct(_ productId: String, source: ActivitySource, at date: Date = Date()) -> ActivityEvent {
        var event = ActivityEvent(kind: .share, at: date)
        event.productId = productId
        event.source = source
        return event
    }

    static func shareBrand(_ brandId: String, at date: Date = Date()) -> ActivityEvent {
        var event = ActivityEvent(kind: .share, at: date)
        event.brandId = brandId
        event.source = .brand
        return event
    }

    /// "More like this", "Not for me" or its Undo, from the piece's own screen.
    static func opinion(_ kind: ActivityKind, productId: String, at date: Date = Date()) -> ActivityEvent {
        var event = ActivityEvent(kind: kind, at: date)
        event.productId = productId
        event.source = .product
        return event
    }
}

/// The body of POST /api/activity.
struct ActivityBatch: Encodable, Sendable {
    let events: [ActivityEvent]
}

/// The events waiting to be sent. Pure, unit-tested.
struct ActivityQueue: Sendable {
    /// More than this isn't kept: something is wrong if a screen makes 300 in ten seconds.
    static let maxWaiting: Int = 300
    /// The server's limits for one request.
    static let maxEvents: Int = 50
    static let maxBytes: Int = 16 * 1024
    /// `{"events":[` and `]}`.
    private static let wrapperBytes: Int = 13

    private(set) var events: [ActivityEvent] = []

    init() {}

    var isEmpty: Bool { events.isEmpty }

    /// One longer look replaces the shorter one still waiting, and an opened piece wasn't just seen.
    mutating func add(_ event: ActivityEvent) {
        if event.kind == .productView {
            events.removeAll { $0.productId == event.productId && ($0.kind == .productView || $0.kind == .seen) }
        }
        guard events.count < ActivityQueue.maxWaiting else { return }
        events.append(event)
    }

    mutating func removeAll() {
        events = []
    }

    /// Takes everything out, in requests the server accepts.
    mutating func takeBatches() -> [[ActivityEvent]] {
        let waiting: [ActivityEvent] = events
        events = []
        return ActivityQueue.batches(waiting)
    }

    /// `events` in order, in groups of at most 50 events and 16 KB of JSON.
    static func batches(_ events: [ActivityEvent]) -> [[ActivityEvent]] {
        let encoder = JSONEncoder()
        var result: [[ActivityEvent]] = []
        var batch: [ActivityEvent] = []
        var bytes: Int = wrapperBytes
        for event in events {
            guard let size = (try? encoder.encode(event))?.count, size + wrapperBytes <= maxBytes else { continue }
            let isFull: Bool = batch.count >= maxEvents || bytes + size + 1 > maxBytes
            if isFull && !batch.isEmpty {
                result.append(batch)
                batch = []
                bytes = wrapperBytes
            }
            batch.append(event)
            // One more for the comma between events.
            bytes += size + 1
        }
        if !batch.isEmpty { result.append(batch) }
        return result
    }
}

/// The same words count as one search for ten minutes. In memory only.
struct SearchMemory: Sendable {
    static let sameSearch: TimeInterval = 10 * 60
    static let minLength: Int = 2
    static let maxLength: Int = 80

    private var made: [String: Date] = [:]

    init() {}

    /// The words to send, or nil when they are too short or were sent a moment ago.
    mutating func words(_ raw: String, at now: Date) -> String? {
        let words = String(raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().prefix(SearchMemory.maxLength))
        guard words.count >= SearchMemory.minLength else { return nil }
        if let last = made[words], now.timeIntervalSince(last) < SearchMemory.sameSearch { return nil }
        made = made.filter { now.timeIntervalSince($0.value) < SearchMemory.sameSearch }
        made[words] = now
        return words
    }

    mutating func removeAll() {
        made = [:]
    }
}
