import Foundation
import UIKit
import AuthenticationServices

/// Admin sign-in goes through the website (docs/APP.md › Admin sign-in): the Control Center's own
/// sign-in (password + authenticator) in an ASWebAuthenticationSession at
/// /api/auth/admin/app-start, back to the app at `yard://admin/complete`, then
/// POST /api/auth/admin/app-exchange { code, verifier }. The pure parts (unit-tested);
/// `AdminStore` runs the flow. Mirrors AdminHandoff.kt.
enum AdminHandoff {
    static let startPath = "/api/auth/admin/app-start"
    static let exchangePath = "/api/auth/admin/app-exchange"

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

    static let fallbackMessage = "Admin sign-in could not be completed. Try again."

    /// The app's own words per refusal. The link's `message` is never shown: anyone can open a
    /// `yard://admin/complete` link, so its words can't be trusted.
    static let messages: [String: String] = [
        "expired": "This sign-in took too long or was already used. Try again.",
        "not_signed_in": "You weren't signed in to the Control Center. Try again.",
        "reauth_required": "Enter a fresh authenticator code. Try again.",
        "not_allowed": "This account can't use Yard Admin.",
        "rate_limited": "Too many sign-in attempts. Wait a few minutes, then try again.",
        "error": fallbackMessage,
    ]

    /// The words for a failed hand-off: the app's own for a known `result`, else the default.
    static func failureMessage(result: String) -> String {
        messages[result] ?? fallbackMessage
    }
}

/// `yard://admin/complete?code=…&result=signed_in`, or `?result=<refusal>` (no code). A `message`
/// parameter is ignored (the app shows its own words).
struct AdminHandoffCallback: Equatable, Sendable {
    /// The single-use code (only on success).
    let code: String?
    /// "signed_in", or expired | not_signed_in | reauth_required | not_allowed | rate_limited | error.
    let result: String

    /// True when the link carries a code to exchange.
    var isSuccess: Bool { result == "signed_in" && !(code ?? "").isEmpty }

    /// What to show when it isn't a success.
    var failureMessage: String { AdminHandoff.failureMessage(result: result) }

    /// True for `yard://admin/complete` (with or without a query or a trailing slash).
    static func matches(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "yard", url.host?.lowercased() == "admin" else { return false }
        var path = url.path
        while path.hasSuffix("/") { path.removeLast() }
        return path == "/complete"
    }

    /// Parses the link (form-decoded: '+' is a space); nil when it isn't one. A missing result is "error".
    static func parse(_ url: URL) -> AdminHandoffCallback? {
        guard matches(url) else { return nil }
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
}

/// Runs the website sign-in in an ephemeral ASWebAuthenticationSession (callback scheme `yard`)
/// and returns the URL it ended on. The only way a `yard://admin/complete` callback reaches the
/// app: the same link opened from outside (`onOpenURL`) is ignored.
final class AdminWebAuthSession: NSObject, ASWebAuthenticationPresentationContextProviding {
    enum Failure: Error {
        case cancelled
        case couldNotStart
        case failed
    }

    private var session: ASWebAuthenticationSession?

    @MainActor
    func run(_ url: URL) async throws -> URL {
        defer { session = nil }
        return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<URL, Error>) in
            let auth = ASWebAuthenticationSession(url: url, callbackURLScheme: "yard") { callbackURL, error in
                if let callbackURL {
                    continuation.resume(returning: callbackURL)
                } else if let authError = error as? ASWebAuthenticationSessionError, authError.code == .canceledLogin {
                    continuation.resume(throwing: Failure.cancelled)
                } else {
                    continuation.resume(throwing: Failure.failed)
                }
            }
            auth.presentationContextProvider = self
            // A private browser session: no Safari cookies come in (a shopper's website session,
            // another admin's Control Center sign-in) and the admin sign-in doesn't stay behind.
            auth.prefersEphemeralWebBrowserSession = true
            session = auth
            if !auth.start() {
                continuation.resume(throwing: Failure.couldNotStart)
            }
        }
    }

    func cancel() {
        session?.cancel()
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
