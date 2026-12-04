import Foundation
import CryptoKit
import Security

/// PKCE for the Admin sign-in hand-off (AdminStore; docs/APP.md › Admin sign-in):
/// verifier = base64url(32 random bytes), challenge = base64url(sha256(verifier)), 43 chars each.
/// Social sign-in uses AuthPKCE (AuthAppHandoff.swift), the same construction.
enum StudioPKCE {
    static func makeVerifier() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        if status != errSecSuccess {
            bytes = (0..<32).map { _ in UInt8.random(in: 0...255) }
        }
        return base64url(Data(bytes))
    }

    static func challenge(for verifier: String) -> String {
        base64url(Data(SHA256.hash(data: Data(verifier.utf8))))
    }

    static func base64url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

/// Re-confirms a brand session with the sign-in provider (Google / Apple / Auth0) for money
/// actions: the shared app hand-off (AuthAppHandoff.swift) with `actor=brand`, in a sheet that
/// shares Safari's session, then `POST /api/auth/oauth/app-exchange { code, verifier }`, whose new
/// `yard_b` counts as re-confirmed for 5 minutes. Returns the brand id of the new brand session.
/// Throws an `APIError` (code "cancelled" when the person closed the sheet: shown as nothing).
final class StudioProviderReauth {
    private let handoff = AuthHandoffSession()

    @MainActor
    func run(provider: String, connection: String?, label: String = "your sign-in provider") async throws -> String? {
        switch await handoff.run(provider: provider, connection: connection, label: label, actor: .brand) {
        case .signedIn(_, _, let brandId):
            return brandId
        case .cancelled:
            throw APIError(status: 0, code: "cancelled", message: "Confirmation was cancelled.")
        case .failed(let message, let result):
            throw APIError(status: 0, code: result ?? "error", message: message)
        }
    }
}
