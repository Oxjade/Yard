import Foundation
import Observation
import UIKit

/// What `SessionStore.refresh()` does after a read of GET /api/session that got no 2xx answer
/// (timeout, offline, 5xx, a proxy's 502, an unreadable body). Pure, unit-tested.
///
/// Only a 2xx answer says who is signed in. A failure keeps an earlier answer; with no answer yet
/// (a cold launch while the server restarts) the app stays "connecting", never "signed out", and
/// tries again after 1, 2, 4, 8 and 15 s. After the last try it shows what it has, as before.
enum SessionRetry {
    /// Seconds before each try while the first answer is missing.
    static let delays: [Double] = [1, 2, 4, 8, 15]

    enum Step: Equatable, Sendable {
        /// An earlier answer stands: keep showing it.
        case keepState
        /// A try is already waiting: nothing more to schedule.
        case waitForRetry
        /// Still no answer: stay "connecting" and try again after this many seconds.
        case retry(after: Double)
        /// Out of tries: stop waiting and show what there is (signed out, as before).
        case giveUp
    }

    /// - Parameters:
    ///   - hasAnswer: a 2xx answer (or a sign-out) came in before.
    ///   - retryPending: a try is already scheduled.
    ///   - triesSoFar: tries already scheduled since the last answer.
    static func afterFailure(hasAnswer: Bool, retryPending: Bool, triesSoFar: Int, delays: [Double] = SessionRetry.delays) -> Step {
        if hasAnswer { return .keepState }
        if retryPending { return .waitForRetry }
        guard triesSoFar >= 0, triesSoFar < delays.count else { return .giveUp }
        return .retry(after: delays[triesSoFar])
    }
}

/// Who is signed in. Injected at the root: `@Environment(SessionStore.self) private var session`.
///
/// - `refresh()` reads GET /api/session (call after sign-in; the root calls it on launch/foreground).
/// - `signOut()` posts /api/auth/sign-out?actor=shopper (and brand, admin) and clears local state.
/// - Gate shopper-only actions with `session.isSignedIn`, else `router.present(.signIn)`.
/// - Open sign-in by itself only on `isConfirmedSignedOut` (the server said so), never on a
///   failed read.
@Observable
@MainActor
final class SessionStore {
    /// The signed-in shopper, or nil.
    private(set) var shopper: Shopper?
    /// The last 2xx answer (brand membership etc.), nil until the server has answered.
    private(set) var session: Session?
    /// A read is in flight.
    private(set) var isLoading: Bool = false
    /// True once the server answered (2xx), or once the retries after a failed first read ran out.
    /// While false, show neutral "connecting" UI (skeletons), never "signed out".
    private(set) var hasLoaded: Bool = false
    /// Last error from `refresh()` (network); the previous session is kept.
    private(set) var lastError: APIError?

    /// The profile photo being uploaded (Settings › Your details): every avatar shows it at once,
    /// before the server answers. Cleared when the upload ends, either way.
    private(set) var pendingPhoto: UIImage?

    private let api: APIClient
    /// Told who is signed in: what they look at is theirs, and For you is in their order.
    private let picks: PersonalPicks
    private let retryDelays: [Double]
    /// The next try while the first answer is missing (see `SessionRetry`).
    private var retryTask: Task<Void, Never>?
    private var retriesSoFar: Int = 0
    /// Bumped by sign-in and sign-out: a read sent before them answers for the old cookie, and
    /// its late answer (or failure) is dropped instead of overwriting the newer state.
    private var generation: Int = 0

    init(api: APIClient = .shared, retryDelays: [Double] = SessionRetry.delays, picks: PersonalPicks? = nil) {
        self.api = api
        self.picks = picks ?? PersonalPicks.shared
        self.retryDelays = retryDelays
    }

    /// A shopper is signed in.
    var isSignedIn: Bool { shopper != nil }

    /// The server answered and nobody is signed in (not just "couldn't reach Yard").
    var isConfirmedSignedOut: Bool { session != nil && shopper == nil }

    /// A try is scheduled because the first read failed (the app shows "connecting").
    var isRetrying: Bool { retryTask != nil }

    /// Re-reads GET /api/session. Only a 2xx answer that carries `shopper` changes who is signed
    /// in (`shopper: null` = signed out). A failure keeps the previous answer; with none yet, the
    /// store stays "connecting" and tries again (`SessionRetry`).
    func refresh() async {
        let started = generation
        isLoading = true
        defer { isLoading = false }
        do {
            let s: Session = try await api.get("/api/session")
            // Sent before a sign-in or sign-out: a newer read answers for the current cookie.
            guard started == generation else { return }
            // An empty or foreign 2xx body isn't an answer about who is signed in.
            guard s.hasShopperKey else { throw APIError.decoding(SessionAnswerMissing()) }
            let wasSignedIn = shopper != nil
            session = s
            shopper = s.shopper
            lastError = nil
            hasLoaded = true
            stopRetrying()
            picks.sessionAnswered(shopperId: s.shopper?.id)
            // The session ended elsewhere (expired / signed out on the web): drop the local
            // drop alerts that belong to that account.
            if wasSignedIn && s.shopper == nil {
                await DropLocalReminder.cancelAll()
            }
        } catch let error as APIError {
            guard started == generation else { return }
            if !error.isCancelled { lastError = error }
            readFailed()
        } catch {
            guard started == generation else { return }
            lastError = APIError.network(error)
            readFailed()
        }
    }

    /// No answer from this read: keep what there is, or stay "connecting" and try again.
    private func readFailed() {
        switch SessionRetry.afterFailure(hasAnswer: session != nil, retryPending: retryTask != nil, triesSoFar: retriesSoFar, delays: retryDelays) {
        case .keepState:
            hasLoaded = true
        case .waitForRetry:
            break
        case .retry(let seconds):
            retriesSoFar += 1
            retryTask = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(max(0, seconds) * 1_000_000_000))
                guard !Task.isCancelled, let self else { return }
                self.retryTask = nil
                await self.refresh()
            }
        case .giveUp:
            hasLoaded = true
        }
    }

    /// Ends the "connecting" retries (an answer came, or the shopper signed in or out).
    private func stopRetrying() {
        retryTask?.cancel()
        retryTask = nil
        retriesSoFar = 0
    }

    /// Sets (or clears) the optimistic profile photo shown while an upload runs.
    func setPendingPhoto(_ image: UIImage?) {
        pendingPhoto = image
    }

    /// The account's photo changed (POST/DELETE /api/account/photo answered): show the new `src`
    /// (or the initials) straight away, then re-read the session, which carries `photoSrc`.
    func applyPhoto(src: String?) {
        if let s = shopper {
            shopper = Shopper(id: s.id, name: s.name, email: s.email, status: s.status, demo: s.demo, photoSrc: src, brands: s.brands)
        }
        pendingPhoto = nil
    }

    /// The signed-in shopper's photo URL (resolved against the base URL), or nil.
    var photoURL: URL? { Config.url(for: shopper?.photoSrc) }

    /// Call after a successful sign-in/sign-up response (the cookie is already stored): re-reads the
    /// session. Ends any "connecting" retries: if this read fails too, the app shows what it has.
    func didSignIn() async {
        generation += 1
        picks.signedIn()
        stopRetrying()
        retriesSoFar = retryDelays.count
        await refresh()
    }

    /// Signs the shopper out on the server and locally. Never throws: the user always ends signed out.
    func signOut() async {
        picks.signingOut()
        // docs/APP.md: DELETE /api/devices first (needs the session), then the brand session
        // (Studio), then the shopper session.
        await YardPushCenter.shared.unregisterDevice()
        // Live Activities too, while the session still exists: end them and remove their push tokens
        // (and the push-to-start token) from the server. A signed-out phone shouldn't keep showing
        // someone's order on the Lock Screen.
        await LiveActivityManager.shared.signOut()
        do {
            try await api.send(.post, "/api/auth/sign-out", query: [URLQueryItem(name: "actor", value: "brand")])
        } catch {
            // No brand session open, or offline: the shopper sign-out below still runs.
        }
        // Admin too: a phone handed over signed out must not stay signed in to Yard Admin. Always
        // clears the admin cookie locally, even when the server can't be reached.
        await AdminStore.shared.shopperSignedOut()
        do {
            try await api.send(.post, "/api/auth/sign-out", query: [URLQueryItem(name: "actor", value: "shopper")])
        } catch {
            // The server always succeeds; a network failure still signs out locally.
        }
        generation += 1
        stopRetrying()
        shopper = nil
        pendingPhoto = nil
        session = Session.signedOut
        hasLoaded = true
        // Also drops what was looked at while the calls above ran.
        picks.signedOut()
        // Local "opens in 10 minutes" drop alerts belong to the account that set them.
        await DropLocalReminder.cancelAll()
        await refresh()
    }

    /// Previews only: a store that looks signed in (or out) without the network.
    static func preview(signedIn: Bool = true) -> SessionStore {
        let store = SessionStore()
        if signedIn {
            store.shopper = Shopper(id: "preview", name: "Ada Obi", email: "ada@example.com")
        }
        store.hasLoaded = true
        return store
    }
}

/// A 2xx from GET /api/session without the `shopper` key (see `Session.hasShopperKey`).
private struct SessionAnswerMissing: Error {}
