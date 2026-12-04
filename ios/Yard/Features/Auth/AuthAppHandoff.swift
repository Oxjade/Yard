import Foundation
import UIKit
import AuthenticationServices
import CryptoKit
import Security

// Social sign-in (Google, Apple, Auth0 …) for shoppers and brands: the native-app hand-off
// (docs/APP.md › Google / Apple / Auth0 sign-in). Mirrors AuthAppHandoff.kt.
//
// Google refuses OAuth inside embedded web views (`disallowed_useragent`), and an in-app web view
// never sees the person's Google session in Safari, so the provider runs in an
// ASWebAuthenticationSession that shares Safari's cookies (`prefersEphemeralWebBrowserSession =
// false`): someone already signed in to Google in Safari just picks their account.
//
//   1. A PKCE verifier (32 random bytes, in memory only, used once) and its S256 challenge.
//   2. GET {base}/api/auth/oauth/{provider}/app-start?client=ios&challenge=…&mode=signin&actor=shopper|brand[&connection=…]
//      in the web session (callback scheme `yard`).
//   3. The provider signs the person in; the website's callback redirects to
//      yard://auth/complete?code=…&result=signed_in&provider=…  (or ?result=<refusal>&provider=…&message=…).
//      Only the web session's completion handler receives it; `onOpenURL` ignores that link.
//   4. POST /api/auth/oauth/app-exchange { code, verifier } sets the session cookie (`yard_s`, or
//      `yard_b` for a brand) in the app's own jar and answers { status, result, isNew, provider, actor, profile }.
//
// The Admin sign-in is a different flow (AdminHandoff.swift: ephemeral, https callback).

/// PKCE for the hand-off: verifier = base64url(32 bytes from the system CSPRNG), challenge =
/// base64url(SHA-256(verifier)); both 43 characters, no padding (RFC 7636, S256).
enum AuthPKCE {
    static func makeVerifier() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        if SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) != errSecSuccess {
            // SystemRandomNumberGenerator is also a CSPRNG on Apple platforms.
            var generator = SystemRandomNumberGenerator()
            bytes = (0..<32).map { _ in UInt8.random(in: 0...255, using: &generator) }
        }
        return base64url(Data(bytes))
    }

    static func challenge(for verifier: String) -> String {
        base64url(Data(SHA256.hash(data: Data(verifier.utf8))))
    }

    /// The shape the server accepts for a challenge: `^[A-Za-z0-9_-]{43}$`.
    static func isValidChallenge(_ challenge: String) -> Bool {
        challenge.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil
    }

    static func base64url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

/// The verifier of one sign-in attempt: kept in memory only and handed out once, and only for a
/// callback that carries a code (a refusal leaves it unspent; the attempt then simply ends).
@MainActor
final class AuthHandoffVerifier {
    private var verifier: String?
    let challenge: String

    init(verifier: String = AuthPKCE.makeVerifier()) {
        self.verifier = verifier
        self.challenge = AuthPKCE.challenge(for: verifier)
    }

    var isSpent: Bool { verifier == nil }

    /// The verifier for `callback`'s code; nil (and nothing spent) when the callback has no code,
    /// or when it was already handed out.
    func spend(for callback: AuthHandoffCallback) -> String? {
        guard callback.isSuccess, let verifier else { return nil }
        self.verifier = nil
        return verifier
    }
}

/// `yard://auth/complete?code=…&result=signed_in&provider=…`, or `?result=<refusal>&provider=…`
/// (no code). Only that exact scheme, host and path parse. A `message` parameter is never read:
/// the app shows its own words (AuthOAuthResult), as the Admin hand-off does.
struct AuthHandoffCallback: Equatable, Sendable {
    let code: String?
    /// "signed_in", or a refusal ("cancelled", "invalid_state", "team_account" …).
    let result: String
    let provider: String?

    /// True when the link carries a code to exchange.
    var isSuccess: Bool { result == "signed_in" && !(code ?? "").isEmpty }

    /// The app's words for a callback that isn't a success.
    var failureMessage: String { AuthAppHandoff.failureMessage(result: result) }

    /// True for `yard://auth/complete` (with or without a query or a trailing slash; no port or user info).
    static func matches(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == AuthAppHandoff.callbackScheme,
              url.host?.lowercased() == "auth",
              url.port == nil, url.user == nil, url.password == nil
        else { return false }
        var path = url.path
        while path.hasSuffix("/") { path.removeLast() }
        return path == "/complete"
    }

    /// Parses the link (form-decoded: '+' is a space); nil when it isn't one. A missing result is "error".
    static func parse(_ url: URL) -> AuthHandoffCallback? {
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
        return AuthHandoffCallback(code: value("code"), result: value("result") ?? "error", provider: value("provider"))
    }
}

/// POST /api/auth/oauth/app-exchange (the server's schema is strict: exactly these two keys).
struct AuthAppExchangeBody: Encodable, Equatable, Sendable {
    let code: String
    let verifier: String
}

/// `{ status: "signed_in", result: "signed_in", isNew, provider, actor, profile }`.
struct AuthAppExchangeResponse: Decodable, Sendable {
    struct Profile: Decodable, Sendable {
        struct Brand: Decodable, Sendable { let id: String? }
        /// Only a brand profile has one (the brand session that was opened).
        let brand: Brand?
    }

    let status: String
    let result: String
    let isNew: Bool
    let provider: String?
    let actor: String?
    let profile: Profile?

    init(status: String, result: String, isNew: Bool = false, provider: String? = nil, actor: String? = nil, profile: Profile? = nil) {
        self.status = status
        self.result = result
        self.isNew = isNew
        self.provider = provider
        self.actor = actor
        self.profile = profile
    }

    enum CodingKeys: String, CodingKey { case status, result, isNew, provider, actor, profile }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        status = c.lenient(.status, "")
        result = c.lenient(.result, "")
        isNew = c.lenient(.isNew, false)
        provider = c.lenientOptional(.provider)
        actor = c.lenientOptional(.actor)
        profile = c.lenientOptional(.profile)
    }
}

/// How a social sign-in ended.
enum AuthHandoffOutcome: Equatable {
    /// The exchange set the session cookie. `isNew`: this sign-in created the account.
    /// `brandId`: the brand session opened (actor brand only).
    case signedIn(isNew: Bool, provider: String?, brandId: String?)
    /// The person closed the sign-in sheet: nothing to show.
    case cancelled
    /// Show `message`. `result`: the refusal it came from, when there was one ("team_account" …).
    case failed(message: String, result: String? = nil)
}

/// The pure parts of the hand-off (unit-tested).
enum AuthAppHandoff {
    static let callbackScheme = "yard"
    static let exchangePath = "/api/auth/oauth/app-exchange"
    /// The only mode app-start takes (a "confirm it's you" is a fresh sign-in; docs/APP.md).
    static let mode = "signin"

    enum Actor: String, Sendable {
        case shopper
        case brand
    }

    static func startPath(provider: String) -> String {
        "/api/auth/oauth/\(provider)/app-start"
    }

    /// GET {base}/api/auth/oauth/{provider}/app-start?client=ios&challenge=…&mode=signin&actor=…[&connection=…].
    static func startURL(provider: String, connection: String?, challenge: String, actor: Actor = .shopper, base: URL = Config.baseURL) -> URL? {
        guard !provider.isEmpty,
              provider.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil,
              var components = URLComponents(url: base, resolvingAgainstBaseURL: false)
        else { return nil }
        components.path = startPath(provider: provider)
        components.fragment = nil
        var items: [URLQueryItem] = [
            URLQueryItem(name: "client", value: "ios"),
            URLQueryItem(name: "challenge", value: challenge),
            URLQueryItem(name: "mode", value: mode),
            URLQueryItem(name: "actor", value: actor.rawValue),
        ]
        if let connection, !connection.isEmpty {
            items.append(URLQueryItem(name: "connection", value: connection))
        }
        components.queryItems = items
        return components.url
    }

    /// The app's own words for a refusal (known results as AuthOAuthResult maps them; anything else
    /// the generic sentence). The link's `message` is never shown.
    static func failureMessage(result: String) -> String {
        AuthOAuthResult.message(for: result, serverMessage: nil)
    }

    /// Admin accounts with two-step sign-in: the app has no MFA screens (app sign-ins never need it).
    static let mfaMessage = "This account needs a second sign-in step. Sign in on the Yard website to continue."

    /// Finishes an attempt from the URL its web session ended on: a refusal maps to the app's words
    /// (the verifier stays unspent); a code is exchanged once with the verifier.
    @MainActor
    static func finish(
        _ url: URL,
        verifier: AuthHandoffVerifier,
        label: String,
        exchange: (AuthAppExchangeBody) async throws -> AuthAppExchangeResponse
    ) async -> AuthHandoffOutcome {
        guard let callback = AuthHandoffCallback.parse(url) else {
            return .failed(message: AuthOAuthResult.fallbackMessage)
        }
        guard callback.isSuccess else {
            return .failed(message: callback.failureMessage, result: callback.result)
        }
        guard let secret = verifier.spend(for: callback), let code = callback.code else {
            // Already used: this attempt has nothing left to exchange.
            return .failed(message: failureMessage(result: "invalid_state"), result: "invalid_state")
        }
        let response: AuthAppExchangeResponse
        do {
            response = try await exchange(AuthAppExchangeBody(code: code, verifier: secret))
        } catch let api as APIError {
            if api.isCancelled { return .cancelled }
            if api.status == 400 || api.code == "invalid_code" {
                return .failed(message: failureMessage(result: "invalid_state"), result: "invalid_state")
            }
            return .failed(message: api.message.isEmpty ? "Couldn't finish \(label) sign-in. Try again." : api.message)
        } catch {
            return .failed(message: "Couldn't finish \(label) sign-in. \(APIError.network(error).message)")
        }
        if response.status == "mfa_required" { return .failed(message: mfaMessage) }
        let result = response.result.isEmpty ? (response.status == "signed_in" ? "signed_in" : callback.result) : response.result
        guard result == "signed_in" else {
            return .failed(message: failureMessage(result: result), result: result)
        }
        return .signedIn(isNew: response.isNew, provider: response.provider ?? callback.provider, brandId: response.profile?.brand?.id)
    }
}

/// Runs one social sign-in: the app-start page in an ASWebAuthenticationSession that shares
/// Safari's cookies, then the exchange. Keep one per screen (it holds the running web session).
final class AuthHandoffSession: NSObject, ASWebAuthenticationPresentationContextProviding {
    private enum Failure: Error {
        case cancelled
        case couldNotStart
        case failed
    }

    private var session: ASWebAuthenticationSession?

    /// Signs in with `provider` (and its Auth0 `connection`) as `actor`. `label` ("Google") is for messages.
    @MainActor
    func run(provider: String, connection: String?, label: String, actor: AuthAppHandoff.Actor = .shopper) async -> AuthHandoffOutcome {
        let verifier = AuthHandoffVerifier()
        guard let startURL = AuthAppHandoff.startURL(provider: provider, connection: connection, challenge: verifier.challenge, actor: actor) else {
            return .failed(message: "Couldn't start \(label) sign-in. Try again.")
        }
        let callbackURL: URL
        do {
            callbackURL = try await authenticate(startURL)
        } catch Failure.cancelled {
            return .cancelled
        } catch Failure.couldNotStart {
            return .failed(message: "Couldn't open \(label) sign-in. Try again.")
        } catch {
            return .failed(message: "Couldn't finish \(label) sign-in. Try again.")
        }
        return await AuthAppHandoff.finish(callbackURL, verifier: verifier, label: label, exchange: AuthAPI.exchangeAppCode)
    }

    func cancel() {
        session?.cancel()
    }

    @MainActor
    private func authenticate(_ url: URL) async throws -> URL {
        defer { session = nil }
        return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<URL, Error>) in
            let once = ResumeOnce(continuation)
            let auth = ASWebAuthenticationSession(url: url, callbackURLScheme: AuthAppHandoff.callbackScheme) { callbackURL, error in
                if let callbackURL {
                    once.resume(.success(callbackURL))
                } else if let authError = error as? ASWebAuthenticationSessionError, authError.code == .canceledLogin {
                    once.resume(.failure(Failure.cancelled))
                } else {
                    once.resume(.failure(Failure.failed))
                }
            }
            auth.presentationContextProvider = self
            // Share Safari's cookies: a person already signed in to Google (or Apple, Auth0) there
            // only picks their account. The Yard session itself lands in the app's jar via the exchange.
            auth.prefersEphemeralWebBrowserSession = false
            session?.cancel()
            session = auth
            if !auth.start() {
                once.resume(.failure(Failure.couldNotStart))
            }
        }
    }

    /// Resumes the continuation at most once (a failed start and a late completion can't both).
    private final class ResumeOnce: @unchecked Sendable {
        private let lock = NSLock()
        private var continuation: CheckedContinuation<URL, Error>?

        init(_ continuation: CheckedContinuation<URL, Error>) {
            self.continuation = continuation
        }

        func resume(_ result: Result<URL, Error>) {
            lock.lock()
            let pending = continuation
            continuation = nil
            lock.unlock()
            pending?.resume(with: result)
        }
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
