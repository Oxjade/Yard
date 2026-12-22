import Foundation
import UIKit
import AuthenticationServices

/// Admin sign-in goes through the website (docs/APP.md › Admin sign-in): the Control Center's own
/// sign-in (password + authenticator) in an ASWebAuthenticationSession at
/// /api/auth/admin/app-start, back to the app on the site's own https callback
/// `https://<site host>/app/admin/complete` (never a custom scheme: any app can claim `yard://`),
/// then POST /api/auth/admin/app-exchange { code, verifier }. The session matches that callback
/// itself (`.https(host:path:)`, iOS 17.4+), and only for an app the site names in
/// /.well-known/apple-app-site-association (Associated Domains entitlement). The pure parts
/// (unit-tested); `AdminStore` runs the flow. Mirrors AdminHandoff.kt.
enum AdminHandoff {
    static let startPath = "/api/auth/admin/app-start"
    static let exchangePath = "/api/auth/admin/app-exchange"
    /// The callback's path on the site (src/lib/auth/admin-app.ts ADMIN_APP_CALLBACK_PATH).
    static let callbackPath = "/app/admin/complete"

    /// The callback's host: the site the app talks to (`Config.baseURL`), lowercased.
    static func callbackHost(base: URL = Config.baseURL) -> String? {
        guard let host = base.host?.lowercased(), !host.isEmpty else { return nil }
        return host
    }

    /// ASWebAuthenticationSession's https callback (`Callback.https(host:path:)`) needs iOS 17.4.
    static let minimumOS = OperatingSystemVersion(majorVersion: 17, minorVersion: 4, patchVersion: 0)

    // Anyone can open `yard://admin`: none of these words name Admin.
    static let updateMessage = "Update to iOS 17.4 or later to sign in here."
    static let couldNotOpenMessage = "Couldn't open the sign-in page. Try again."
    static let closedMessage = "Sign-in wasn't finished."
    static let workingMessage = "Signing you in…"
    /// Admin closed because its session ended, not because the person signed out.
    static let signedOutMessage = "You've been signed out."
    /// A failure with no better words.
    static let fallbackMessage = "Sign-in could not be completed. Try again."

    static func notLinkedMessage(host: String) -> String {
        "Your phone hasn't linked Yard to \(host) yet. Update or reinstall the app, then try again."
    }

    /// Whether Admin sign-in can run on `version` (there is no custom-scheme fallback below 17.4).
    static func isSupported(_ version: OperatingSystemVersion) -> Bool {
        (version.majorVersion, version.minorVersion, version.patchVersion)
            >= (minimumOS.majorVersion, minimumOS.minorVersion, minimumOS.patchVersion)
    }

    /// This device.
    static var isSupportedHere: Bool {
        if #available(iOS 17.4, *) { return true }
        return false
    }

    /// The challenge the server accepts: base64url SHA-256, 43 characters.
    static func isValidChallenge(_ challenge: String) -> Bool {
        challenge.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil
    }

    /// GET {base}/api/auth/admin/app-start?client=ios&challenge=… (no other parameter: the server refuses them).
    static func startURL(challenge: String, base: URL = Config.baseURL) -> URL? {
        guard var components = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return nil }
        components.path = startPath
        components.fragment = nil
        components.queryItems = [
            URLQueryItem(name: "client", value: "ios"),
            URLQueryItem(name: "challenge", value: challenge),
        ]
        return components.url
    }

    /// The app's own words per refusal (the callback carries only `result`; any other parameter,
    /// such as an old `message`, is never shown).
    static let messages: [String: String] = [
        "expired": "This sign-in took too long or was already used. Try again.",
        "not_signed_in": "You weren't signed in. Try again.",
        "reauth_required": "Enter a fresh authenticator code. Try again.",
        "not_allowed": "This account can't sign in here.",
        "rate_limited": "Too many sign-in attempts. Wait a few minutes, then try again.",
        "error": fallbackMessage,
    ]

    /// Whether the web sign-in ended because iOS doesn't link this app to the site (its
    /// apple-app-site-association doesn't name the app, or the phone hasn't read it yet). iOS closes
    /// the page at once then and still reports `canceledLogin`, so only the error's own texts tell it
    /// from a person closing the page: "Using HTTPS callbacks requires Associated Domains using the
    /// `webcredentials` service type for …", "Application with identifier … is not associated with
    /// domain …". Matched loosely, through the underlying errors; Apple may reword them.
    static func isNotLinked(_ error: NSError) -> Bool {
        var next: NSError? = error
        var depth = 0
        while let current = next, depth < 5 {
            let keys = [NSLocalizedDescriptionKey, NSLocalizedFailureReasonErrorKey, NSDebugDescriptionErrorKey]
            for key in keys {
                guard let text = (current.userInfo[key] as? String)?.lowercased() else { continue }
                if text.contains("associated") || text.contains("webcredentials") { return true }
            }
            next = current.userInfo[NSUnderlyingErrorKey] as? NSError
            depth += 1
        }
        return false
    }

    /// The words for a failed hand-off: the app's own for a known `result`, else the default.
    static func failureMessage(result: String) -> String {
        messages[result] ?? fallbackMessage
    }

    /// How a sign-in that didn't end in a session is told: the page closed is neutral, the rest are
    /// errors. A server's own words show unless they name Admin.
    static func notice(for error: Error, host: String) -> AdminNotice {
        if let failure = error as? AdminWebAuthSession.Failure {
            switch failure {
            case .cancelled: return AdminNotice(closedMessage, style: .info)
            case .notLinked: return AdminNotice(notLinkedMessage(host: host), style: .error)
            case .couldNotStart: return AdminNotice(couldNotOpenMessage, style: .error)
            case .failed: return AdminNotice(fallbackMessage, style: .error)
            case .unsupported: return AdminNotice(updateMessage, style: .error)
            }
        }
        let words = (error as? AdminSignInRefusal)?.message ?? APIError.message(for: error)
        return AdminNotice(words.localizedCaseInsensitiveContains("admin") ? fallbackMessage : words, style: .error)
    }
}

/// A sign-in the website or the exchange turned down, in the app's own words.
struct AdminSignInRefusal: Error, Equatable {
    let message: String
}

/// A short message about Admin opening or closing (`AdminStore.notice`), shown as a toast over
/// whatever is on screen.
struct AdminNotice: Equatable, Sendable {
    /// The same words twice are two notices.
    let id = UUID()
    let message: String
    let style: Toast.Style
    /// Long enough to read.
    let duration: TimeInterval

    init(_ message: String, style: Toast.Style, duration: TimeInterval? = nil) {
        self.message = message
        self.style = style
        self.duration = duration ?? max(2.6, Double(message.count) * 0.06)
    }
}

/// `https://<site host>/app/admin/complete?code=…&result=signed_in`, or `?result=<refusal>` (no
/// code). Only that exact scheme, host and path parse; the retired `yard://admin/complete` never
/// does. Other parameters (an old `message`) are ignored: the app shows its own words.
struct AdminHandoffCallback: Equatable, Sendable {
    /// The single-use code (only on success).
    let code: String?
    /// "signed_in", or expired | not_signed_in | reauth_required | not_allowed | rate_limited | error.
    let result: String

    /// True when the link carries a code to exchange.
    var isSuccess: Bool { result == "signed_in" && !(code ?? "").isEmpty }

    /// What to show when it isn't a success.
    var failureMessage: String { AdminHandoff.failureMessage(result: result) }

    /// True for `https://<host of base>/app/admin/complete` (with or without a query or a trailing
    /// slash; the default port only; no user info).
    static func matches(_ url: URL, base: URL = Config.baseURL) -> Bool {
        guard url.scheme?.lowercased() == "https",
              let expected = AdminHandoff.callbackHost(base: base),
              url.host?.lowercased() == expected,
              url.port == nil || url.port == 443,
              url.user == nil, url.password == nil
        else { return false }
        var path = url.path
        while path.hasSuffix("/") { path.removeLast() }
        return path == AdminHandoff.callbackPath
    }

    /// Parses the link (form-decoded: '+' is a space); nil when it isn't one. A missing result is "error".
    static func parse(_ url: URL, base: URL = Config.baseURL) -> AdminHandoffCallback? {
        guard matches(url, base: base) else { return nil }
        var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        if let query = components?.percentEncodedQuery {
            components?.percentEncodedQuery = query.replacingOccurrences(of: "+", with: "%20")
        }
        let items = components?.queryItems ?? []
        func value(_ name: String) -> String? {
            guard let v = items.first(where: { $0.name == name })?.value, !v.isEmpty else { return nil }
            return v
        }
        return AdminHandoffCallback(code: value("code"), result: value("result") ?? "error")
    }

    /// The retired custom-scheme callback `yard://admin/complete…`: never accepted any more, and
    /// not an "open Admin" link either (ignored).
    static func isRetired(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "yard", url.host?.lowercased() == "admin" else { return false }
        var path = url.path
        while path.hasSuffix("/") { path.removeLast() }
        return path == "/complete"
    }
}

/// The browser part of the sign-in (`AdminWebAuthSession`; the tests use their own).
protocol AdminWebSession: AnyObject {
    /// Opens `url` and returns the callback it ended on, or throws `AdminWebAuthSession.Failure`.
    @MainActor func run(_ url: URL, callbackHost host: String) async throws -> URL
    @MainActor func cancel()
}

/// Runs the website sign-in in an ephemeral ASWebAuthenticationSession whose callback is the https
/// address `https://<host>/app/admin/complete` (iOS 17.4+; the system hands it only to an app the
/// site associates) and returns the URL it ended on. The only way an admin callback reaches the
/// app: the same link arriving as a Universal Link (`onContinueUserActivity`) is ignored.
final class AdminWebAuthSession: NSObject, AdminWebSession, ASWebAuthenticationPresentationContextProviding {
    enum Failure: Error {
        /// The person closed the page.
        case cancelled
        /// iOS closed it: this app isn't linked to the site (`AdminHandoff.isNotLinked`).
        case notLinked
        case couldNotStart
        case failed
        /// Below iOS 17.4 (no https callback): never started.
        case unsupported
    }

    private var session: ASWebAuthenticationSession?
    private var continuation: CheckedContinuation<URL, Error>?
    private var isCancelled = false

    @MainActor
    func run(_ url: URL, callbackHost host: String) async throws -> URL {
        guard #available(iOS 17.4, *) else { throw Failure.unsupported }
        // A link can arrive while the app is still coming to the front: the page needs an active window.
        for _ in 0..<30 where UIApplication.shared.applicationState != .active {
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        guard !isCancelled else { throw Failure.cancelled }
        defer { session = nil }
        let callbackURL: URL = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<URL, Error>) in
            self.continuation = continuation
            let auth = ASWebAuthenticationSession(url: url, callback: .https(host: host, path: AdminHandoff.callbackPath)) { callbackURL, error in
                if let callbackURL {
                    self.finish(.success(callbackURL))
                } else if let error, AdminHandoff.isNotLinked(error as NSError) {
                    self.finish(.failure(Failure.notLinked))
                } else if let authError = error as? ASWebAuthenticationSessionError, authError.code == .canceledLogin {
                    self.finish(.failure(Failure.cancelled))
                } else {
                    self.finish(.failure(Failure.failed))
                }
            }
            auth.presentationContextProvider = self
            // A private browser session: no Safari cookies come in (a shopper's website session,
            // another admin's Control Center sign-in) and the admin sign-in doesn't stay behind.
            auth.prefersEphemeralWebBrowserSession = true
            session = auth
            if !auth.start() {
                self.finish(.failure(Failure.couldNotStart))
            }
        }
        // The page is still sliding away: Admin can't be presented until it has gone.
        try? await Task.sleep(nanoseconds: 500_000_000)
        return callbackURL
    }

    /// The first answer counts: a start that fails can also call the completion handler, and
    /// `cancel()` may or may not.
    private func finish(_ result: Result<URL, Error>) {
        guard let waiting = continuation else { return }
        continuation = nil
        waiting.resume(with: result)
    }

    @MainActor
    func cancel() {
        isCancelled = true
        session?.cancel()
        finish(.failure(Failure.cancelled))
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            if let window = scenes.flatMap({ $0.windows }).first(where: { $0.isKeyWindow }) {
                return window
            }
            if let scene = scenes.first {
                return UIWindow(windowScene: scene)
            }
            return ASPresentationAnchor()
        }
    }
}
