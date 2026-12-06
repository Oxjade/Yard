import Foundation

// For you, made yours: what the shopper picked in Welcome or You › Settings › Your interests
// (category slugs and looks, kept on this device under the `AuthOnboarding` keys) goes with every
// For you request, and a "Make For You yours" card at the top of For you asks for picks while there
// are none. Pure rules here; HomeFeedModel and HomeView wire them. Mirrored by the Android
// `HomeInterests.kt`, same rules and numbers.

/// The picks saved on this device: category slugs (`yard.interests`) and looks (`yard.aesthetics`).
/// Blank and repeated values are dropped; the first occurrence keeps its place.
struct HomePicks: Equatable, Sendable {
    let interests: [String]
    let looks: [String]

    static let empty: HomePicks = HomePicks(interests: [], looks: [])

    init(interests: [String], looks: [String]) {
        self.interests = HomePicks.cleaned(interests)
        self.looks = HomePicks.cleaned(looks)
    }

    /// From the stored comma-separated strings (`AuthOnboarding.interestsKey` / `aestheticsKey`).
    init(storedInterests: String, storedLooks: String) {
        self.init(interests: AuthOnboarding.split(storedInterests), looks: AuthOnboarding.split(storedLooks))
    }

    var isEmpty: Bool { interests.isEmpty && looks.isEmpty }

    /// The picks saved on this device right now.
    static func stored(_ defaults: UserDefaults = UserDefaults.standard) -> HomePicks {
        HomePicks(
            storedInterests: defaults.string(forKey: AuthOnboarding.interestsKey) ?? "",
            storedLooks: defaults.string(forKey: AuthOnboarding.aestheticsKey) ?? ""
        )
    }

    private static func cleaned(_ values: [String]) -> [String] {
        var seen: Set<String> = []
        var out: [String] = []
        for raw in values {
            let value: String = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !value.isEmpty, !seen.contains(value) else { continue }
            seen.insert(value)
            out.append(value)
        }
        return out
    }
}

/// One try at a For you page: `sort=fresh` (with the picks, when there are any) or `sort=new`.
struct HomeForYouRequest: Equatable, Sendable {
    let fresh: Bool
    let picks: HomePicks
}

extension HomeFeedOrder {
    /// What to send after the server answered 400 to `request`: first the same `sort=fresh` page
    /// without `interests`/`looks` (a server that refuses them), then `sort=new` (an older server
    /// without `sort=fresh`). Nil when there is nothing left to try: the error stands.
    static func retryAfterBadRequest(_ request: HomeForYouRequest) -> HomeForYouRequest? {
        if request.fresh && !request.picks.isEmpty {
            return HomeForYouRequest(fresh: true, picks: HomePicks.empty)
        }
        if request.fresh {
            return HomeForYouRequest(fresh: false, picks: HomePicks.empty)
        }
        return nil
    }

    /// Whether For you should start over: it was asked for with other picks than the ones saved
    /// now (Your interests saved, Welcome finished). Never for a feed that hasn't been asked for.
    static func picksChanged(loadedWith: HomePicks?, now: HomePicks) -> Bool {
        guard let loadedWith = loadedWith else { return false }
        return loadedWith != now
    }
}

/// The "Make For You yours" card at the top of For you: shown while this device has no picks and
/// the card wasn't put off with "Not now" in the last 14 days. Signed in or out.
enum HomeInterestsPrompt {
    /// UserDefaults key: when "Not now" was tapped (seconds since 1970; 0 = never).
    static let dismissedAtKey: String = "yard.home.interestsCardDismissedAt"
    /// How long "Not now" keeps the card away (14 days).
    static let snooze: TimeInterval = 14 * 86_400

    static let title: String = "Make For You yours"
    static let message: String = "Pick what you're into and we'll show more of it."
    static let pickTitle: String = "Pick"
    static let notNowTitle: String = "Not now"

    /// `dismissedAt` and `now` are seconds since 1970; `dismissedAt` is 0 when never dismissed.
    static func shouldShow(picks: HomePicks, dismissedAt: TimeInterval, now: TimeInterval) -> Bool {
        guard picks.isEmpty else { return false }
        if dismissedAt > 0 && now - dismissedAt < snooze { return false }
        return true
    }
}
