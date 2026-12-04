import XCTest
@testable import Yard

final class AuthOAuthResultTests: XCTestCase {
    // MARK: Mapping

    func testNewResultsUseServerCopy() {
        XCTAssertEqual(AuthOAuthResult.message(for: "team_account"),
                       "This is a Yard team account. Sign in to Yard Admin instead.")
        XCTAssertEqual(AuthOAuthResult.message(for: "account_unavailable"),
                       "This Yard account is being deleted or is no longer available. Sign in with a different account.")
        XCTAssertEqual(AuthOAuthResult.message(for: "rate_limited"),
                       "Too many sign-in attempts. Wait a few minutes, then try again.")
    }

    /// Mirrors OAUTH_RESULT_MESSAGES in src/lib/auth/oauth-results.ts.
    func testTableMatchesServer() {
        let server: [String: String] = [
            "cancelled": "Sign-in was cancelled.",
            "invalid_state": "This sign-in link expired or could not be verified. Start again.",
            "error": "The provider couldn’t complete sign-in. Try again.",
            "not_configured": "This sign-in provider isn’t configured on Yard yet.",
            "rate_limited": "Too many sign-in attempts. Wait a few minutes, then try again.",
            "identity_in_use": "That provider account is connected to another Yard account.",
            "already_linked": "That provider is already connected to this account.",
            "link_required": "Sign in with your password before connecting this provider.",
            "email_required": "The provider didn’t share an email address. Try another sign-in method.",
            "email_unverified": "That account’s email address isn’t verified with the provider. Verify it there, or sign in another way.",
            "no_brand": "This account doesn’t have a brand workspace yet. Apply to sell on Yard to open one, or sign in with the account your brand uses.",
            "suspended": "This account is currently unavailable.",
            "team_account": "This is a Yard team account. Sign in to Yard Admin instead.",
            "account_unavailable": "This Yard account is being deleted or is no longer available. Sign in with a different account.",
            "reauth_mismatch": "The provider account didn’t match the account being confirmed.",
        ]
        XCTAssertEqual(AuthOAuthResult.messages, server)
    }

    // MARK: Team accounts ("Sign in to Yard Admin")

    func testTeamAccountRefusalDecision() {
        XCTAssertTrue(TeamAccountRefusal.fromOAuthResult("team_account"))
        for result in ["signed_in", "cancelled", "suspended", "account_unavailable", "error"] {
            XCTAssertFalse(TeamAccountRefusal.fromOAuthResult(result), result)
        }
        XCTAssertFalse(TeamAccountRefusal.fromOAuthResult(nil))
        let sentence = "This account can't shop on Yard. Use the Control Center instead."
        // A server that names team accounts.
        XCTAssertTrue(TeamAccountRefusal.fromPasswordSignIn(status: 403, code: "team_account", message: "Anything"))
        XCTAssertTrue(TeamAccountRefusal.fromPasswordSignIn(status: 403, code: "team_account", message: nil))
        // Older servers: 403 forbidden only with the team-account sentence (either apostrophe).
        XCTAssertTrue(TeamAccountRefusal.fromPasswordSignIn(status: 403, code: "forbidden", message: sentence))
        XCTAssertTrue(TeamAccountRefusal.fromPasswordSignIn(status: 403, code: "forbidden", message: "This account can\u{2019}t shop on Yard. Use the Control Center instead."))
        XCTAssertFalse(TeamAccountRefusal.fromPasswordSignIn(status: 403, code: "forbidden", message: nil))
        XCTAssertFalse(TeamAccountRefusal.fromPasswordSignIn(status: 403, code: "forbidden", message: "This account isn't a member of any brand on Yard. Ask the brand's owner for an invite."))
        XCTAssertFalse(TeamAccountRefusal.fromPasswordSignIn(status: 403, code: "forbidden", message: "This account is suspended."))
        XCTAssertFalse(TeamAccountRefusal.fromPasswordSignIn(status: 403, code: "suspended", message: sentence))
        XCTAssertFalse(TeamAccountRefusal.fromPasswordSignIn(status: 403, code: "csrf", message: sentence))
        XCTAssertFalse(TeamAccountRefusal.fromPasswordSignIn(status: 401, code: "forbidden", message: sentence))
        XCTAssertFalse(TeamAccountRefusal.fromPasswordSignIn(status: 401, code: "unauthorized", message: sentence))
        XCTAssertFalse(TeamAccountRefusal.fromPasswordSignIn(APIError(status: 403, code: "forbidden", message: "This account is suspended.")))
        XCTAssertTrue(TeamAccountRefusal.fromPasswordSignIn(APIError(status: 403, code: "team_account", message: "x")))
        XCTAssertTrue(TeamAccountRefusal.fromPasswordSignIn(APIError(status: 403, code: "forbidden", message: "This account can't shop on Yard. Use the Control Center instead.")))
        XCTAssertFalse(TeamAccountRefusal.fromPasswordSignIn(APIError(status: 429, code: "rate_limited", message: "Too many attempts.")))
        XCTAssertFalse(TeamAccountRefusal.fromPasswordSignIn(URLError(.timedOut)))
    }

    @MainActor
    func testSocialTeamAccountOffersAdminSignIn() {
        let model = SignInModel(previewProviders: AuthProviders())
        XCTAssertFalse(model.offersAdminSignIn)
        let teamWords = AuthAppHandoff.failureMessage(result: "team_account")
        XCTAssertFalse(model.finishSocial(.failed(message: teamWords, result: "team_account")))
        XCTAssertEqual(model.failure, "This is a Yard team account. Sign in to Yard Admin instead.")
        XCTAssertTrue(model.offersAdminSignIn)
        // Any other failure hides it again.
        XCTAssertFalse(model.finishSocial(.failed(message: AuthAppHandoff.failureMessage(result: "cancelled"), result: "cancelled")))
        XCTAssertFalse(model.offersAdminSignIn)
        XCTAssertFalse(model.finishSocial(.failed(message: AuthAppHandoff.failureMessage(result: "suspended"), result: "suspended")))
        XCTAssertFalse(model.offersAdminSignIn)
        // Closing the sign-in sheet shows nothing.
        XCTAssertFalse(model.finishSocial(.cancelled))
        XCTAssertTrue(model.finishSocial(.signedIn(isNew: true, provider: "google", brandId: nil)))
    }

    func testKnownResultIgnoresServerMessage() {
        XCTAssertEqual(AuthOAuthResult.message(for: "cancelled", serverMessage: "Something else"), "Sign-in was cancelled.")
    }

    func testUnknownResultShowsTrimmedServerMessage() {
        XCTAssertEqual(AuthOAuthResult.message(for: "brand_new", serverMessage: "  Try again later.\n"), "Try again later.")
    }

    func testUnknownResultWithoutMessageUsesFallback() {
        XCTAssertEqual(AuthOAuthResult.message(for: "brand_new"), "Sign-in could not be completed.")
        XCTAssertEqual(AuthOAuthResult.message(for: "brand_new", serverMessage: "   "), "Sign-in could not be completed.")
    }

    func testServerMessageIsCappedAndFlattened() {
        let long = String(repeating: "a", count: 1000)
        let shown = AuthOAuthResult.message(for: "brand_new", serverMessage: long)
        XCTAssertEqual(shown.count, AuthOAuthResult.maxServerMessageLength)
        XCTAssertTrue(shown.hasSuffix("…"))
        XCTAssertEqual(AuthOAuthResult.message(for: "brand_new", serverMessage: "Line one\nline\ttwo"), "Line one line two")
    }

    func testSuccessNeverShowsServerMessage() {
        XCTAssertEqual(AuthOAuthResult.message(for: "signed_in", serverMessage: "Injected"), "Sign-in could not be completed.")
    }
}
