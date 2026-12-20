import Foundation
import Observation

// The offer strip at the top of Home: one line Yard's admins write in the admin panel ("Your first
// 3 months on us." + "Start selling now"). Same contract as the website and the Android app:
//
//   GET /api/announcement   (public, cached by the server for 60 s)
//   → { "announcement": null }
//   → { "announcement": { "id", "message", "linkLabel", "linkPath", "audience", "endsAt" } }
//
// The id changes on every publish or edit, so a strip dismissed on this device comes back once an
// admin changes it. Anything but a good 200 (an error, no network, bad JSON) shows no strip.
// The strip only shows words; it never changes prices, fees or commission.

/// One offer from GET /api/announcement. Unknown fields are ignored. A missing id or an empty
/// message makes the announcement unreadable (no strip); a half link (a label without a path, or
/// the reverse) or a path that isn't a plain site path drops the link and keeps the words.
struct HomeAnnouncement: Decodable, Equatable, Sendable, Identifiable {
    struct Link: Equatable, Sendable {
        /// "Start selling now" (the server allows up to 24 characters).
        let label: String
        /// A site path: starts with "/", never "//", no scheme ("/sell").
        let path: String
    }

    /// Opaque; changes on every edit.
    let id: String
    /// Plain text on one line, e.g. "Your first 3 months on us."
    let message: String
    /// Both the label and the path, or nil.
    let link: Link?
    let audience: HomeOfferAudience
    /// ISO 8601, or nil for no end date.
    let endsAt: String?

    /// `endsAt` as a date (nil when absent or unreadable).
    var endsAtDate: Date? { YardDate.parse(endsAt) }

    init(id: String, message: String, link: Link? = nil, audience: HomeOfferAudience = .everyone, endsAt: String? = nil) {
        self.id = id
        self.message = message
        self.link = link
        self.audience = audience
        self.endsAt = endsAt
    }

    enum CodingKeys: String, CodingKey { case id, message, linkLabel, linkPath, audience, endsAt }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let rawId: String = c.lenient(.id, "")
        guard !rawId.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "An announcement needs an id.")
        }
        let rawMessage: String = c.lenient(.message, "")
        let words: String = HomeOfferRules.oneLine(rawMessage)
        guard !words.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .message, in: c, debugDescription: "An announcement needs a message.")
        }
        id = rawId
        message = words
        let label: String? = c.lenientOptional(.linkLabel)
        let path: String? = c.lenientOptional(.linkPath)
        link = HomeOfferRules.link(label: label, path: path)
        let rawAudience: String? = c.lenientOptional(.audience)
        audience = HomeOfferAudience(raw: rawAudience)
        let ends: String? = c.lenientOptional(.endsAt)
        let trimmedEnds: String = (ends ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        endsAt = trimmedEnds.isEmpty ? nil : trimmedEnds
    }
}

/// Who the strip is for.
enum HomeOfferAudience: Equatable, Sendable {
    /// Everyone, signed in or out.
    case everyone
    /// Hidden for signed-in people who own or run a brand on Yard (they already sell).
    case nonSellers
    /// A value this app doesn't know: never shown (it may be meant for people the app can't tell apart).
    case unknown(String)

    /// "everyone" | "non_sellers"; missing or empty reads as `everyone`.
    init(raw: String?) {
        let value: String = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        switch value {
        case "", "everyone":
            self = .everyone
        case "non_sellers":
            self = .nonSellers
        default:
            self = .unknown(value)
        }
    }
}

/// GET /api/announcement. A body that isn't a JSON object fails to decode (no strip); an
/// unreadable `announcement` reads as nil.
struct HomeAnnouncementResponse: Decodable, Sendable {
    let announcement: HomeAnnouncement?

    init(announcement: HomeAnnouncement?) {
        self.announcement = announcement
    }

    enum CodingKeys: String, CodingKey { case announcement }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        announcement = c.lenientOptional(.announcement)
    }
}

/// What tapping the strip's link does.
enum HomeOfferLinkAction: Equatable, Sendable {
    /// The app's own seller application ("Slide to apply"), for a signed-in shopper.
    case sellerApplication
    /// A Yard page: the app's own screen when it has one (`Router.open`), else the website.
    case page(URL)
    /// The website, in the in-app browser.
    case web(URL)
}

/// Where the strip's link is presented from Home.
enum HomeOfferDestination: Identifiable, Equatable {
    case sellerApplication
    case web(URL)

    var id: String {
        switch self {
        case .sellerApplication: return "seller-application"
        case .web(let url): return url.absoluteString
        }
    }
}

/// The offer strip's rules, as pure functions (unit-tested; same cases as the Android app).
enum HomeOfferRules {
    /// The public endpoint.
    static let path: String = "/api/announcement"
    /// UserDefaults key: the id of the strip dismissed on this device ("" = none).
    static let dismissedIdKey: String = "yard.home.offerDismissedId"
    /// Home asks again on appear or on return to the foreground once the last answer is this old
    /// (the server's Cache-Control max-age). Pull to refresh always asks.
    static let reloadAfter: TimeInterval = 60

    /// The strip to show now, or nil: none, dismissed here (same id), past its end, or not for
    /// this person. `isSeller` is nil while the session hasn't answered yet: a strip for
    /// non-sellers waits for it, so it never flashes up for someone who already sells.
    static func visible(_ announcement: HomeAnnouncement?, dismissedId: String, isSeller: Bool?, now: Date) -> HomeAnnouncement? {
        guard let announcement else { return nil }
        if !dismissedId.isEmpty && announcement.id == dismissedId { return nil }
        if let ends = announcement.endsAtDate, ends <= now { return nil }
        switch announcement.audience {
        case .everyone:
            return announcement
        case .nonSellers:
            return isSeller == false ? announcement : nil
        case .unknown:
            return nil
        }
    }

    /// Brand roles that count as running a brand (the website's `sellsOnYard`, src/lib/announcement.ts):
    /// owner and admin. A designer, fulfilment, finance or viewer member, or Yard staff setting up a
    /// founding brand, doesn't sell yet and still sees a non-sellers strip.
    static let sellerRoles: Set<String> = ["owner", "admin"]

    /// Whether the person already sells on Yard: a signed-in account that owns or runs a brand (a
    /// `shopper.brands` membership as owner or admin, any status). False when signed out; nil until
    /// the session has answered.
    static func isSeller(sessionLoaded: Bool, shopper: Shopper?) -> Bool? {
        if let shopper { return shopper.brands.contains { sellerRoles.contains($0.role) } }
        return sessionLoaded ? false : nil
    }

    /// A plain site path: starts with "/", not "//", no backslash, no spaces or control characters.
    static func isSitePath(_ path: String) -> Bool {
        guard path.hasPrefix("/"), !path.hasPrefix("//"), !path.contains("\\") else { return false }
        let unsafe: CharacterSet = CharacterSet.whitespacesAndNewlines.union(.controlCharacters)
        return !path.unicodeScalars.contains { unsafe.contains($0) }
    }

    /// "/sell", "/sell/…" or "/sell?…": the seller sign-up.
    static func isSellPath(_ path: String) -> Bool {
        path == "/sell" || path.hasPrefix("/sell/") || path.hasPrefix("/sell?")
    }

    /// The link when both halves are there and the path is a plain site path; else nil.
    static func link(label: String?, path: String?) -> HomeAnnouncement.Link? {
        let words: String = oneLine(label ?? "")
        let target: String = (path ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, !target.isEmpty, isSitePath(target) else { return nil }
        return HomeAnnouncement.Link(label: words, path: target)
    }

    /// What the link does: the seller sign-up opens the app's own application when signed in (the
    /// website's page when signed out, as You's "Sell on Yard" does); any other path is a Yard page.
    /// Nil for a path that isn't a plain site path.
    static func action(for path: String, signedIn: Bool, base: URL) -> HomeOfferLinkAction? {
        guard isSitePath(path), let url = URL(string: path, relativeTo: base)?.absoluteURL else { return nil }
        if isSellPath(path) {
            return signedIn ? .sellerApplication : .web(url)
        }
        return .page(url)
    }

    /// Text on one line: line breaks become single spaces, blank lines and outer spaces go.
    static func oneLine(_ text: String) -> String {
        text.components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
            .joined(separator: " ")
    }
}

/// Home's offer: loads GET /api/announcement when Home appears, on return to the foreground
/// (both at most once a minute) and on pull to refresh. Keeps the last good answer while a new
/// one loads; any failure drops it (no strip). Owned by `HomeView`.
@Observable
@MainActor
final class HomeOfferStore {
    /// The current offer, or nil (none, or the last read failed).
    private(set) var announcement: HomeAnnouncement?

    /// When the server last answered (a good answer or a failure; not a load cut short), so neither
    /// a live strip nor a failing route is asked more than once a minute on appear or foreground.
    @ObservationIgnored private var askedAt: Date?
    /// Bumped by every load: an older answer that lands late is dropped.
    @ObservationIgnored private var generation: Int = 0
    /// Clears the offer when its `endsAt` passes while Home is open.
    @ObservationIgnored private var expiry: Task<Void, Never>?

    private let api: APIClient

    init(api: APIClient = .shared) {
        self.api = api
    }

    /// Loads unless the server answered less than `HomeOfferRules.reloadAfter` ago (either way: a
    /// failing route isn't asked again on every return to Home).
    func loadIfStale(now: Date = Date()) async {
        if let askedAt, now.timeIntervalSince(askedAt) < HomeOfferRules.reloadAfter { return }
        await load()
    }

    /// Asks the server now.
    func load() async {
        generation += 1
        let started: Int = generation
        do {
            let response: HomeAnnouncementResponse = try await api.get(HomeOfferRules.path, as: HomeAnnouncementResponse.self)
            guard started == generation else { return }
            askedAt = Date()
            show(response.announcement)
        } catch {
            // A load cut short (Home went away) keeps what's showing; a real failure drops it.
            guard started == generation, !Task.isCancelled else { return }
            askedAt = Date()
            show(nil)
        }
    }

    private func show(_ next: HomeAnnouncement?) {
        expiry?.cancel()
        expiry = nil
        guard let next else {
            announcement = nil
            return
        }
        guard let ends = next.endsAtDate else {
            announcement = next
            return
        }
        let seconds: TimeInterval = ends.timeIntervalSinceNow
        guard seconds > 0 else {
            announcement = nil
            return
        }
        announcement = next
        // Wake at the end (at most a day at a time, then look again).
        let wait: UInt64 = UInt64(min(seconds, 86_400) * 1_000_000_000)
        expiry = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: wait)
            guard !Task.isCancelled, let self else { return }
            self.show(self.announcement)
        }
    }
}
