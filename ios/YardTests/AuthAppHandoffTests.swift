import XCTest
@testable import Yard

/// Social sign-in through the app hand-off (AuthAppHandoff.swift; docs/APP.md › Google / Apple /
/// Auth0 sign-in): start links, callback parsing, PKCE, the single-use verifier and the exchange.
final class AuthAppHandoffTests: XCTestCase {
    private func u(_ s: String) throws -> URL { try XCTUnwrap(URL(string: s)) }

    private let site = "https://yardstore.space"
    private let challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"

    // MARK: Start link

    func testStartURLPerProvider() throws {
        let base = try u(site)
        let google = try XCTUnwrap(AuthAppHandoff.startURL(provider: "google", connection: nil, challenge: challenge, base: base))
        XCTAssertEqual(google.absoluteString, "\(site)/api/auth/oauth/google/app-start?client=ios&challenge=\(challenge)&mode=signin&actor=shopper")

        let apple = try XCTUnwrap(AuthAppHandoff.startURL(provider: "apple", connection: nil, challenge: challenge, base: base))
        XCTAssertEqual(apple.absoluteString, "\(site)/api/auth/oauth/apple/app-start?client=ios&challenge=\(challenge)&mode=signin&actor=shopper")

        let auth0 = AuthSocialButton.auth0Google
        let viaAuth0 = try XCTUnwrap(AuthAppHandoff.startURL(provider: auth0.provider, connection: auth0.connection, challenge: challenge, base: base))
        XCTAssertEqual(viaAuth0.absoluteString, "\(site)/api/auth/oauth/auth0/app-start?client=ios&challenge=\(challenge)&mode=signin&actor=shopper&connection=google-oauth2")

        // An empty connection is left out.
        let empty = try XCTUnwrap(AuthAppHandoff.startURL(provider: "auth0", connection: "", challenge: challenge, base: base))
        XCTAssertFalse(empty.absoluteString.contains("connection"))
    }

    func testStartURLPerActor() throws {
        let base = try u(site)
        // Brand re-confirmation for money actions (Studio).
        let brand = try XCTUnwrap(AuthAppHandoff.startURL(provider: "google", connection: nil, challenge: challenge, actor: .brand, base: base))
        XCTAssertEqual(brand.absoluteString, "\(site)/api/auth/oauth/google/app-start?client=ios&challenge=\(challenge)&mode=signin&actor=brand")
        // Every caller (sign-in, sign-up, "confirm it's you") uses mode=signin: the only mode app-start takes.
        let items = URLComponents(url: brand, resolvingAgainstBaseURL: false)?.queryItems ?? []
        XCTAssertEqual(items.first { $0.name == "mode" }?.value, "signin")
        XCTAssertEqual(items.first { $0.name == "client" }?.value, "ios")
    }

    func testStartURLFollowsTheBaseAndDropsItsPathQueryAndFragment() throws {
        let url = try XCTUnwrap(AuthAppHandoff.startURL(provider: "google", connection: nil, challenge: challenge, base: try u("https://staging.yardstore.space/shop?x=1#top")))
        XCTAssertEqual(url.absoluteString, "https://staging.yardstore.space/api/auth/oauth/google/app-start?client=ios&challenge=\(challenge)&mode=signin&actor=shopper")
    }

    func testStartURLRefusesAnOddProvider() throws {
        let base = try u(site)
        XCTAssertNil(AuthAppHandoff.startURL(provider: "", connection: nil, challenge: challenge, base: base))
        XCTAssertNil(AuthAppHandoff.startURL(provider: "../admin", connection: nil, challenge: challenge, base: base))
        XCTAssertNil(AuthAppHandoff.startURL(provider: "google?x=1", connection: nil, challenge: challenge, base: base))
    }

    // MARK: PKCE

    func testChallengeFormat() {
        for _ in 0..<20 {
            let verifier = AuthPKCE.makeVerifier()
            XCTAssertEqual(verifier.count, 43)
            XCTAssertNil(verifier.range(of: "[^A-Za-z0-9_-]", options: .regularExpression), verifier)
            let challenge = AuthPKCE.challenge(for: verifier)
            XCTAssertEqual(challenge.count, 43)
            XCTAssertTrue(AuthPKCE.isValidChallenge(challenge), challenge)
        }
        XCTAssertNotEqual(AuthPKCE.makeVerifier(), AuthPKCE.makeVerifier())
        // RFC 7636 appendix B.
        XCTAssertEqual(AuthPKCE.challenge(for: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
        XCTAssertFalse(AuthPKCE.isValidChallenge("too-short"))
        XCTAssertFalse(AuthPKCE.isValidChallenge("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw+cM"))
        XCTAssertFalse(AuthPKCE.isValidChallenge("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM="))
    }

    // MARK: Callback

    func testParsesASuccess() throws {
        let c = try XCTUnwrap(AuthHandoffCallback.parse(try u("yard://auth/complete?code=abc&result=signed_in&provider=google&mode=signin&actor=shopper")))
        XCTAssertEqual(c, AuthHandoffCallback(code: "abc", result: "signed_in", provider: "google"))
        XCTAssertTrue(c.isSuccess)
        // A trailing slash is the same link.
        XCTAssertNotNil(AuthHandoffCallback.parse(try u("yard://auth/complete/?code=abc&result=signed_in")))
    }

    func testEachKnownResultShowsTheAppsWords() throws {
        for (result, words) in AuthOAuthResult.messages {
            let c = try XCTUnwrap(AuthHandoffCallback.parse(try u("yard://auth/complete?result=\(result)&provider=auth0&message=Forged%20words")), result)
            XCTAssertNil(c.code)
            XCTAssertFalse(c.isSuccess, result)
            XCTAssertEqual(c.result, result)
            XCTAssertEqual(c.failureMessage, words, result)
        }
        XCTAssertEqual(AuthHandoffCallback.parse(try u("yard://auth/complete?result=team_account"))?.failureMessage,
                       "This is a Yard team account. Sign in to Yard Admin instead.")
    }

    func testUnknownOrMissingResultNeverShowsTheLinksMessage() throws {
        let unknown = try XCTUnwrap(AuthHandoffCallback.parse(try u("yard://auth/complete?result=brand_new&message=Click+evil.example")))
        XCTAssertEqual(unknown.failureMessage, "Sign-in could not be completed.")
        let missing = try XCTUnwrap(AuthHandoffCallback.parse(try u("yard://auth/complete")))
        XCTAssertEqual(missing.result, "error")
        XCTAssertEqual(missing.failureMessage, "The provider couldn’t complete sign-in. Try again.")
        // signed_in without a code isn't a success.
        let noCode = try XCTUnwrap(AuthHandoffCallback.parse(try u("yard://auth/complete?result=signed_in&code=")))
        XCTAssertFalse(noCode.isSuccess)
        XCTAssertEqual(noCode.failureMessage, "Sign-in could not be completed.")
    }

    func testOnlyTheExactLinkParses() throws {
        for bad in [
            "https://yardstore.space/auth/complete?code=abc&result=signed_in",
            "http://auth/complete?code=abc&result=signed_in",
            "yardx://auth/complete?code=abc&result=signed_in",
            "yard://admin/complete?code=abc&result=signed_in",
            "yard://authx/complete?code=abc&result=signed_in",
            "yard://auth/completed?code=abc&result=signed_in",
            "yard://auth/complete/extra?code=abc&result=signed_in",
            "yard://auth/magic?token=abc",
            "yard://auth?code=abc&result=signed_in",
            "yard://auth:8080/complete?code=abc&result=signed_in",
            "yard://user@auth/complete?code=abc&result=signed_in",
            "https://yardstore.space/app/admin/complete?code=abc&result=signed_in",
        ] {
            XCTAssertFalse(AuthHandoffCallback.matches(try u(bad)), bad)
            XCTAssertNil(AuthHandoffCallback.parse(try u(bad)), bad)
        }
        XCTAssertTrue(AuthHandoffCallback.matches(try u("YARD://AUTH/complete?code=abc")))
        // The admin hand-off is still its own (and never this one).
        XCTAssertFalse(AdminEligibility.isAdminHandoff(try u("yard://auth/complete?code=abc&result=signed_in"), base: try u(site)))
    }

    // MARK: Verifier and exchange

    @MainActor
    func testRefusalLeavesTheVerifierUnspentAndExchangesNothing() async throws {
        let verifier = AuthHandoffVerifier(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        XCTAssertEqual(verifier.challenge, challenge)
        var calls = 0
        let outcome = await AuthAppHandoff.finish(try u("yard://auth/complete?result=team_account&message=x"), verifier: verifier, label: "Google") { _ in
            calls += 1
            return AuthAppExchangeResponse(status: "signed_in", result: "signed_in")
        }
        XCTAssertEqual(outcome, .failed(message: "This is a Yard team account. Sign in to Yard Admin instead.", result: "team_account"))
        XCTAssertEqual(calls, 0)
        XCTAssertFalse(verifier.isSpent)

        // A link that isn't the callback at all.
        let other = await AuthAppHandoff.finish(try u("https://yardstore.space/auth/complete?code=abc&result=signed_in"), verifier: verifier, label: "Google") { _ in
            calls += 1
            return AuthAppExchangeResponse(status: "signed_in", result: "signed_in")
        }
        XCTAssertEqual(other, .failed(message: AuthOAuthResult.fallbackMessage))
        XCTAssertEqual(calls, 0)
        XCTAssertFalse(verifier.isSpent)
    }

    @MainActor
    func testCodeIsExchangedOnceWithTheVerifier() async throws {
        let verifier = AuthHandoffVerifier(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        var bodies: [AuthAppExchangeBody] = []
        let url = try u("yard://auth/complete?code=the-code&result=signed_in&provider=google&mode=signin&actor=shopper")
        let outcome = await AuthAppHandoff.finish(url, verifier: verifier, label: "Google") { body in
            bodies.append(body)
            return AuthAppExchangeResponse(status: "signed_in", result: "signed_in", isNew: true, provider: "google", actor: "shopper")
        }
        XCTAssertEqual(outcome, .signedIn(isNew: true, provider: "google", brandId: nil))
        XCTAssertEqual(bodies, [AuthAppExchangeBody(code: "the-code", verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")])
        XCTAssertTrue(verifier.isSpent)

        // The same attempt can't exchange again.
        let again = await AuthAppHandoff.finish(url, verifier: verifier, label: "Google") { body in
            bodies.append(body)
            return AuthAppExchangeResponse(status: "signed_in", result: "signed_in")
        }
        XCTAssertEqual(again, .failed(message: AuthOAuthResult.message(for: "invalid_state"), result: "invalid_state"))
        XCTAssertEqual(bodies.count, 1)
    }

    @MainActor
    func testExchangeRefusals() async throws {
        let url = try u("yard://auth/complete?code=c&result=signed_in&provider=apple")
        let invalid = await AuthAppHandoff.finish(url, verifier: AuthHandoffVerifier(), label: "Apple") { _ in
            throw APIError(status: 400, code: "invalid_code", message: "This sign-in has expired or was already used. Start again.")
        }
        XCTAssertEqual(invalid, .failed(message: "This sign-in link expired or could not be verified. Start again.", result: "invalid_state"))

        let limited = await AuthAppHandoff.finish(url, verifier: AuthHandoffVerifier(), label: "Apple") { _ in
            throw APIError(status: 429, code: "rate_limited", message: "Too many attempts. Try again later.")
        }
        XCTAssertEqual(limited, .failed(message: "Too many attempts. Try again later."))

        let cancelled = await AuthAppHandoff.finish(url, verifier: AuthHandoffVerifier(), label: "Apple") { _ in
            throw APIError(status: 0, code: "cancelled", message: "")
        }
        XCTAssertEqual(cancelled, .cancelled)
    }

    @MainActor
    func testBrandExchangeReturnsTheBrandSession() async throws {
        let json = #"{"status":"signed_in","result":"signed_in","isNew":false,"provider":"auth0","actor":"brand","profile":{"brand":{"id":"b_1"},"name":"Ada"}}"#
        let response = try JSONDecoder().decode(AuthAppExchangeResponse.self, from: Data(json.utf8))
        let outcome = await AuthAppHandoff.finish(try u("yard://auth/complete?code=c&result=signed_in&provider=auth0"), verifier: AuthHandoffVerifier(), label: "Google") { _ in response }
        XCTAssertEqual(outcome, .signedIn(isNew: false, provider: "auth0", brandId: "b_1"))
    }

    func testExchangeRequestBody() throws {
        let data = try APIClient.shared.encoder.encode(AuthAppExchangeBody(code: "c0de", verifier: "v3rifier"))
        let object = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["code", "verifier"])
        XCTAssertEqual(object["code"] as? String, "c0de")
        XCTAssertEqual(object["verifier"] as? String, "v3rifier")
        XCTAssertEqual(AuthAppHandoff.exchangePath, "/api/auth/oauth/app-exchange")
    }

    func testExchangeResponseDecodesLeniently() throws {
        let r = try JSONDecoder().decode(AuthAppExchangeResponse.self, from: Data(#"{"status":"signed_in"}"#.utf8))
        XCTAssertEqual(r.status, "signed_in")
        XCTAssertEqual(r.result, "")
        XCTAssertFalse(r.isNew)
        XCTAssertNil(r.profile?.brand?.id)
    }
}
