import Foundation

// What keeps Home from feeling stuck: a fresh For you order per refresh (server `sort=fresh` with a
// seed, brand tiles shuffled with the same seed), seen pieces moved down, and when a feed counts as
// stale. Pure functions here; the model and views wire them (HomeFeedModel, HomeView). Mirrored by
// the Android `HomeFreshness.kt`, same algorithms and numbers.

/// Ordering rules for the Home feed.
enum HomeFeedOrder {
    /// How many pages in a row may bring nothing new before the feed says it couldn't load more.
    static let maxEmptyPages: Int = 5

    /// The offset of the page after the one asked for at `offset`: always the server's own
    /// `nextOffset`, never worked out from the pieces received (a page can be short). An answer
    /// that doesn't move on ends the feed instead of asking for the same page for ever.
    static func nextOffset(_ answered: Int?, after offset: Int) -> Int? {
        guard let answered, answered > offset else { return nil }
        return answered
    }

    /// The largest seed the server accepts (`seed` is an integer 0…2147483647).
    static let maxSeed: Int = 2_147_483_647
    /// A feed that last loaded this long ago is refreshed when the app comes back (15 minutes).
    static let staleAfter: TimeInterval = 15 * 60

    /// A new seed for the For you order (a new one on every refresh; paging keeps it).
    static func randomSeed() -> Int {
        Int.random(in: 0...maxSeed)
    }

    /// `items` shuffled the same way every time for the same `seed` (SplitMix64 drives a
    /// Fisher–Yates shuffle; Android computes the identical order). The For you brand tiles use the
    /// feed's seed, so they reshuffle with every refresh and stay put while paging.
    static func seededShuffle<T>(_ items: [T], seed: Int) -> [T] {
        var result: [T] = items
        guard result.count > 1 else { return result }
        var state: UInt64 = UInt64(truncatingIfNeeded: seed)
        var i: Int = result.count - 1
        while i > 0 {
            state = state &+ 0x9E37_79B9_7F4A_7C15
            var z: UInt64 = state
            z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
            z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
            z = z ^ (z >> 31)
            let j: Int = Int(z % UInt64(i + 1))
            if j != i {
                result.swapAt(i, j)
            }
            i -= 1
        }
        return result
    }

    /// Unseen items first, then the ones already seen; each group keeps its order. Applied to every
    /// page as it arrives (so pages already on screen never move).
    static func seenFirst<T>(_ items: [T], seen: Set<String>, id: (T) -> String) -> [T] {
        guard !seen.isEmpty else { return items }
        var unseen: [T] = []
        var already: [T] = []
        for item in items {
            if seen.contains(id(item)) {
                already.append(item)
            } else {
                unseen.append(item)
            }
        }
        return unseen + already
    }

    /// Whether a feed that last loaded at `loadedAt` should be refreshed when the app comes back to
    /// the foreground at `now`: 15 minutes or more. Never for a feed that hasn't loaded yet.
    static func isStale(loadedAt: Date?, now: Date) -> Bool {
        guard let loadedAt = loadedAt else { return false }
        return now.timeIntervalSince(loadedAt) >= staleAfter
    }

    /// Whether a failed For you request should be retried (`retryAfterBadRequest`): a 400. With
    /// picks, the same page is asked again without them; a `sort=fresh` page without picks falls back
    /// to `sort=new` (an older server rejects the unknown sort), and the session then stays on it.
    static func shouldFallBackToNew(_ error: Error) -> Bool {
        guard let apiError = error as? APIError else { return false }
        return apiError.status == 400
    }

    /// The query of one For you page: `sort=fresh&seed=` while the server takes it, else `sort=new`.
    /// A `sort=fresh` page also carries the device's picks (HomeInterests.swift):
    /// `interests=<slugs>` and `looks=<slugs>`, comma-separated, each left out when empty.
    static func forYouQuery(seed: Int, offset: Int, limit: Int, fresh: Bool, picks: HomePicks = HomePicks.empty) -> [URLQueryItem] {
        var query: [URLQueryItem] = []
        if fresh {
            query.append(URLQueryItem(name: "sort", value: "fresh"))
            query.append(URLQueryItem(name: "seed", value: String(seed)))
        } else {
            query.append(URLQueryItem(name: "sort", value: "new"))
        }
        query.append(URLQueryItem(name: "limit", value: String(limit)))
        query.append(URLQueryItem(name: "offset", value: String(offset)))
        if fresh {
            if !picks.interests.isEmpty {
                query.append(URLQueryItem(name: "interests", value: picks.interests.joined(separator: ",")))
            }
            if !picks.looks.isEmpty {
                query.append(URLQueryItem(name: "looks", value: picks.looks.joined(separator: ",")))
            }
        }
        return query
    }
}

/// The seen record's rules: product id → when its tile last appeared (seconds since 1970).
enum HomeSeenLog {
    /// Keep at most this many ids (the most recently seen).
    static let limit: Int = 500
    /// Forget ids not seen for this long (3 days).
    static let maxAge: TimeInterval = 3 * 24 * 60 * 60

    /// `entries` without ids older than 3 days, then only the 500 most recently seen.
    static func trimmed(_ entries: [String: Double], now: Date) -> [String: Double] {
        let oldest: Double = now.timeIntervalSince1970 - maxAge
        let recent: [String: Double] = entries.filter { pair in pair.value >= oldest }
        guard recent.count > limit else { return recent }
        let newestFirst: [(key: String, value: Double)] = recent.sorted { a, b in
            if a.value != b.value { return a.value > b.value }
            return a.key < b.key
        }
        var kept: [String: Double] = [:]
        for pair in newestFirst.prefix(limit) {
            kept[pair.key] = pair.value
        }
        return kept
    }
}

/// Product ids whose tiles appeared in the Home feed, kept on this device only (UserDefaults
/// `yard.home.seen`, id → seconds since 1970): the last 500, none older than 3 days. New pages put
/// unseen pieces first. Writes are batched (at most every few seconds, plus `flush()` when the app
/// leaves the foreground).
@MainActor
final class HomeSeenStore {
    static let shared: HomeSeenStore = HomeSeenStore(defaults: UserDefaults.standard)
    static let storageKey: String = "yard.home.seen"
    /// Seconds between two writes while tiles keep appearing.
    static let saveInterval: TimeInterval = 3

    private let defaults: UserDefaults
    private var entries: [String: Double]
    private var lastSave: Date = .distantPast
    private var hasUnsaved: Bool = false

    init(defaults: UserDefaults) {
        self.defaults = defaults
        let stored: [String: Double] = (defaults.dictionary(forKey: HomeSeenStore.storageKey) as? [String: Double]) ?? [:]
        self.entries = HomeSeenLog.trimmed(stored, now: Date())
    }

    /// Ids seen in the last 3 days (at most 500).
    func seenIds(now: Date = Date()) -> Set<String> {
        Set(HomeSeenLog.trimmed(entries, now: now).keys)
    }

    /// A product tile appeared on screen.
    func markSeen(_ productId: String, at date: Date = Date()) {
        entries[productId] = date.timeIntervalSince1970
        if entries.count > HomeSeenLog.limit + 100 {
            entries = HomeSeenLog.trimmed(entries, now: date)
        }
        hasUnsaved = true
        if date.timeIntervalSince(lastSave) >= HomeSeenStore.saveInterval {
            save(now: date)
        }
    }

    /// Writes marks not saved yet (the app is leaving the foreground, a feed refreshes).
    func flush() {
        guard hasUnsaved else { return }
        save(now: Date())
    }

    /// Forgets everything ("Clear my activity"; tests, previews).
    func clear() {
        entries = [:]
        hasUnsaved = false
        defaults.removeObject(forKey: HomeSeenStore.storageKey)
    }

    private func save(now: Date) {
        entries = HomeSeenLog.trimmed(entries, now: now)
        defaults.set(entries, forKey: HomeSeenStore.storageKey)
        lastSave = now
        hasUnsaved = false
    }
}
