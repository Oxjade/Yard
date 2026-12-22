import XCTest
@testable import Yard

// Admin mode inside Studio: which pages a role sees, the founding brand claim states, the claim
// link QR, handles, sign-in steps, Home's attention list, the payout rules and the website import picks.

private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}

// MARK: - Permissions → pages

final class AdminPagesTests: XCTestCase {
    func testOwnerWithEverySeesEveryPage() {
        let pages = AdminPage.visible(role: "owner", permissions: ["brands.founding", "brands.restrict", "support.manage", "abuse.view"])
        XCTAssertEqual(pages, [.home, .onboard, .payouts, .review, .support, .users])
    }

    func testSupportRoleSeesSupportOnly() {
        let pages = AdminPage.visible(role: "support", permissions: ["support.manage"])
        XCTAssertEqual(pages, [.home, .support])
    }

    func testFinanceSeesPayoutsByRoleNotPermission() {
        XCTAssertEqual(AdminPage.visible(role: "finance", permissions: []), [.home, .payouts])
        XCTAssertFalse(AdminPage.payouts.isAllowed(role: "trust_safety", permissions: ["brands.restrict", "abuse.view"]))
    }

    func testTrustAndSafety() {
        let pages = AdminPage.visible(role: "trust_safety", permissions: ["brands.restrict", "abuse.view"])
        XCTAssertEqual(pages, [.home, .review, .users])
    }

    func testNoProfileNoPages() {
        XCTAssertEqual(AdminPage.visible(for: nil), [])
    }

    func testDecodesSessionAdmin() throws {
        let json = """
        { "shopper": null, "brand": null, "admin": { "id": "a_1", "name": "Ife", "role": "finance", "permissions": ["abuse.view"], "demo": false } }
        """
        let snapshot = try decode(AdminSessionSnapshot.self, json)
        let profile = try XCTUnwrap(snapshot.admin)
        XCTAssertEqual(AdminPage.visible(for: profile), [.home, .payouts, .users])
    }
}

// MARK: - Claim link status

final class AdminClaimStateTests: XCTestCase {
    private func link(_ status: String) -> AdminClaimLink {
        AdminClaimLink(id: "cl_1", email: "owner@brand.com", status: status, createdAt: "2026-11-30T10:00:00Z", expiresAt: "2026-12-14T10:00:00Z")
    }

    func testSettingUpWithoutLink() {
        let state = AdminClaimState.of(status: "setting_up", claimStatus: "unclaimed", link: nil)
        XCTAssertEqual(state.label, "Setting up")
        XCTAssertEqual(state.style, .neutral)
        XCTAssertEqual(state.actionTitle, "Send claim link")
    }

    func testPendingLinkOffersResend() {
        let state = AdminClaimState.of(status: "link_sent", claimStatus: "unclaimed", link: link("pending"))
        XCTAssertEqual(state.label, "Link sent")
        XCTAssertEqual(state.style, .attention)
        XCTAssertEqual(state.actionTitle, "Resend")
        XCTAssertTrue(state.detail.contains("owner@brand.com"))
    }

    func testExpiredLinkOffersNewLink() {
        let state = AdminClaimState.of(status: "link_sent", claimStatus: "unclaimed", link: link("expired"))
        XCTAssertEqual(state.label, "Link expired")
        XCTAssertEqual(state.style, .danger)
        XCTAssertEqual(state.actionTitle, "New link")
    }

    func testClaimedAndLiveHaveNoAction() {
        let claimed = AdminClaimState.of(status: "claimed", claimStatus: "claimed", link: nil)
        XCTAssertEqual(claimed.label, "Claimed")
        XCTAssertNil(claimed.actionTitle)
        let live = AdminClaimState.of(status: "live", claimStatus: "claimed", link: link("pending"))
        XCTAssertEqual(live.label, "Live")
        XCTAssertEqual(live.style, .success)
        XCTAssertNil(live.actionTitle)
    }

    func testDecodesFoundingPage() throws {
        let json = """
        { "items": [ { "id": "b_1", "handle": "kachi", "name": "Kachi Studio", "city": "Lagos", "country": "NG", "currency": "NGN",
            "logo": null, "banner": { "mediaId": "med_2", "src": "/api/media/med_2" }, "claimStatus": "unclaimed", "status": "link_sent",
            "claimedAt": null, "claimedBy": null, "products": { "total": 4, "published": 0 },
            "claimLink": { "id": "cl_1", "email": "a@b.co", "status": "pending", "createdAt": "2026-11-30T10:00:00Z", "expiresAt": "2026-12-14T10:00:00Z" } } ],
          "nextCursor": null }
        """
        let page = try decode(AdminFoundingPage.self, json)
        let brand = try XCTUnwrap(page.items.first)
        XCTAssertEqual(brand.initials, "KS")
        XCTAssertEqual(AdminClaimState.of(status: brand.status, claimStatus: brand.claimStatus, link: brand.claimLink).actionTitle, "Resend")
    }
}

// MARK: - QR

final class AdminQRTests: XCTestCase {
    func testPayloadIsTheTrimmedLinkInUTF8() {
        let url = "https://yard.ng/claim/abc123"
        XCTAssertEqual(AdminQR.payload(for: "  \(url)\n"), Data(url.utf8))
    }

    func testImageIsDrawn() throws {
        let image = try XCTUnwrap(AdminQR.image(for: "https://yard.ng/claim/abc123", scale: 4))
        XCTAssertGreaterThanOrEqual(image.size.width, 21 * 4)
        XCTAssertEqual(image.size.width, image.size.height)
    }
}

// MARK: - Handles, codes, keys

final class AdminInputTests: XCTestCase {
    func testSlugFromName() {
        XCTAssertEqual(AdminHandle.slug(from: "Kachí Studio & Co."), "kachi-studio-co")
        XCTAssertEqual(AdminHandle.slug(from: "  --Lagos   Thread--  "), "lagos-thread")
        XCTAssertLessThanOrEqual(AdminHandle.slug(from: String(repeating: "abc ", count: 20)).count, 30)
    }

    func testHandleProblems() {
        XCTAssertNil(AdminHandle.problem("kachi-studio"))
        XCTAssertNotNil(AdminHandle.problem("ab"))
        XCTAssertNotNil(AdminHandle.problem("Kachi"))
        XCTAssertNotNil(AdminHandle.problem("kachi--studio"))
        XCTAssertNotNil(AdminHandle.problem("-kachi"))
    }

    func testNormalizedCode() {
        XCTAssertEqual(AdminReauth.normalizedCode("123 456"), "123456")
        XCTAssertNil(AdminReauth.normalizedCode("12345"))
        XCTAssertNil(AdminReauth.normalizedCode("1234567"))
    }

    func testReauthRequired() {
        XCTAssertTrue(AdminReauth.isRequired(APIError(status: 403, code: "forbidden", message: "x", fields: ["reauth": "required"])))
        XCTAssertFalse(AdminReauth.isRequired(APIError(status: 403, code: "forbidden", message: "x")))
    }

    func testIdempotencyKeyShape() {
        let key = AdminKey.make()
        XCTAssertTrue(key.hasPrefix("ios-"))
        XCTAssertTrue((8...80).contains(key.count))
        XCTAssertNotEqual(key, AdminKey.make())
    }
}

// MARK: - Sign-in steps

final class AdminSignInTests: XCTestCase {
    private func u(_ s: String) throws -> URL { try XCTUnwrap(URL(string: s)) }

    func testAdminLinks() throws {
        XCTAssertTrue(AdminEligibility.isAdminLink(try u("yard://admin")))
        XCTAssertTrue(AdminEligibility.isAdminLink(try u("yard://studio/admin")))
        XCTAssertFalse(AdminEligibility.isAdminLink(try u("yard://studio/orders")))
        XCTAssertFalse(AdminEligibility.isAdminLink(try u("https://yard.ng/admin")))
    }

    // MARK: Routing: the https callback is the hand-off; yard://admin/complete is retired

    private let site = URL(string: "https://yardstore.space")!
    private let cb = "https://yardstore.space/app/admin/complete"

    @MainActor
    func testHandoffRouting() throws {
        XCTAssertTrue(AdminEligibility.isAdminHandoff(try u("\(cb)?code=abc&result=signed_in"), base: site))
        XCTAssertTrue(AdminEligibility.isAdminHandoff(try u("\(cb)/?result=expired"), base: site))
        XCTAssertFalse(AdminEligibility.isAdminLink(try u("\(cb)?code=abc&result=signed_in")))
        XCTAssertFalse(AdminEligibility.isAdminHandoff(try u("yard://admin"), base: site))
        XCTAssertFalse(AdminEligibility.isAdminHandoff(try u("https://yardstore.space/app/admin/completed"), base: site))
        XCTAssertFalse(AdminEligibility.isAdminHandoff(try u("https://yardstore.space/admin/complete"), base: site))
        XCTAssertTrue(AdminEligibility.isAdminLink(try u("yard://admin")))
        // The retired custom-scheme callback: caught (so it's ignored), never an "open Admin" link.
        XCTAssertTrue(AdminEligibility.isAdminHandoff(try u("yard://admin/complete?code=abc&result=signed_in"), base: site))
        XCTAssertFalse(AdminEligibility.isAdminLink(try u("yard://admin/complete?code=abc&result=signed_in")))
        XCTAssertFalse(AdminEligibility.isAdminLink(try u("yard://admin/complete")))
        // The shopper hand-off is not the admin one, and the admin one is not the shopper's.
        XCTAssertFalse(AdminEligibility.isAdminHandoff(try u("yard://auth/complete?code=abc&result=signed_in"), base: site))
        XCTAssertFalse(AuthEmailLinks.canHandle(try u("\(cb)?code=abc&result=signed_in")))
    }

    // MARK: Callback parsing

    func testParsesSuccess() throws {
        let parsed = try XCTUnwrap(AdminHandoffCallback.parse(try u("\(cb)?code=abc_DEF-123&result=signed_in"), base: site))
        XCTAssertEqual(parsed.code, "abc_DEF-123")
        XCTAssertEqual(parsed.result, "signed_in")
        XCTAssertTrue(parsed.isSuccess)
        XCTAssertTrue(try XCTUnwrap(AdminHandoffCallback.parse(try u("\(cb)/?code=c&result=signed_in"), base: site)).isSuccess)
        XCTAssertTrue(try XCTUnwrap(AdminHandoffCallback.parse(try u("HTTPS://YardStore.Space/app/admin/complete?code=c&result=signed_in"), base: site)).isSuccess)
        XCTAssertTrue(try XCTUnwrap(AdminHandoffCallback.parse(try u("https://yardstore.space:443/app/admin/complete?code=c&result=signed_in"), base: site)).isSuccess)
    }

    func testParsesEachRefusal() throws {
        let defaults: [String: String] = [
            "expired": "This sign-in took too long or was already used. Try again.",
            "not_signed_in": "You weren't signed in to the Control Center. Try again.",
            "reauth_required": "Enter a fresh authenticator code. Try again.",
            "not_allowed": "This account can't use Yard Admin.",
            "rate_limited": "Too many sign-in attempts. Wait a few minutes, then try again.",
            "error": "Admin sign-in could not be completed. Try again.",
        ]
        for (result, words) in defaults {
            let bare = try XCTUnwrap(AdminHandoffCallback.parse(try u("\(cb)?result=\(result)"), base: site))
            XCTAssertEqual(bare.result, result)
            XCTAssertNil(bare.code)
            XCTAssertFalse(bare.isSuccess, result)
            XCTAssertEqual(bare.failureMessage, words)
            // Any `message` on the link is never shown. The app's words stay.
            let worded = try XCTUnwrap(AdminHandoffCallback.parse(try u("\(cb)?result=\(result)&message=Call%20+1-555-0100%20to+verify"), base: site))
            XCTAssertEqual(worded.failureMessage, words)
            XCTAssertEqual(AdminHandoff.failureMessage(result: result), words)
        }
        XCTAssertEqual(try XCTUnwrap(AdminHandoffCallback.parse(try u("\(cb)?result=new_thing"), base: site)).failureMessage,
                       "Admin sign-in could not be completed. Try again.")
        XCTAssertEqual(try XCTUnwrap(AdminHandoffCallback.parse(try u(cb), base: site)).result, "error")
        XCTAssertFalse(try XCTUnwrap(AdminHandoffCallback.parse(try u("\(cb)?result=signed_in"), base: site)).isSuccess)
        XCTAssertFalse(try XCTUnwrap(AdminHandoffCallback.parse(try u("\(cb)?result=expired&code=abc"), base: site)).isSuccess)
    }

    func testRejectsWrongSchemeHostOrPath() throws {
        for bad in [
            // The retired custom scheme is no longer accepted.
            "yard://admin/complete?code=abc&result=signed_in",
            "yard://admin/complete/?result=expired",
            "yard://auth/complete?code=a&result=signed_in",
            "yard://admin",
            // Not https.
            "http://yardstore.space/app/admin/complete?code=abc&result=signed_in",
            // Another host, or a look-alike.
            "https://evil.example/app/admin/complete?code=abc&result=signed_in",
            "https://yardstore.space.evil.example/app/admin/complete?code=abc&result=signed_in",
            "https://www.yardstore.space/app/admin/complete?code=abc&result=signed_in",
            "https://yardstore.space@evil.example/app/admin/complete?code=abc&result=signed_in",
            "https://user@yardstore.space/app/admin/complete?code=abc&result=signed_in",
            "https://yardstore.space:8443/app/admin/complete?code=abc&result=signed_in",
            // Another path.
            "https://yardstore.space/app/admin/completed?code=abc&result=signed_in",
            "https://yardstore.space/admin/complete?code=abc&result=signed_in",
            "https://yardstore.space/app/admin/complete/x?code=abc&result=signed_in",
            "https://yardstore.space/?next=/app/admin/complete&code=abc&result=signed_in",
        ] {
            XCTAssertNil(AdminHandoffCallback.parse(try u(bad), base: site), bad)
            XCTAssertFalse(AdminHandoffCallback.matches(try u(bad), base: site), bad)
        }
        // The host follows the site the app talks to (a staging override), not a fixed name.
        let staging = try u("https://staging.yardstore.space")
        XCTAssertNotNil(AdminHandoffCallback.parse(try u("https://staging.yardstore.space/app/admin/complete?code=c&result=signed_in"), base: staging))
        XCTAssertNil(AdminHandoffCallback.parse(try u("\(cb)?code=c&result=signed_in"), base: staging))
        XCTAssertEqual(AdminHandoff.callbackHost(base: try u("https://YardStore.Space/x")), "yardstore.space")
        XCTAssertEqual(AdminHandoff.callbackPath, "/app/admin/complete")
    }

    func testNeedsIOS17_4() {
        XCTAssertFalse(AdminHandoff.isSupported(OperatingSystemVersion(majorVersion: 17, minorVersion: 0, patchVersion: 0)))
        XCTAssertFalse(AdminHandoff.isSupported(OperatingSystemVersion(majorVersion: 17, minorVersion: 3, patchVersion: 9)))
        XCTAssertTrue(AdminHandoff.isSupported(OperatingSystemVersion(majorVersion: 17, minorVersion: 4, patchVersion: 0)))
        XCTAssertTrue(AdminHandoff.isSupported(OperatingSystemVersion(majorVersion: 18, minorVersion: 0, patchVersion: 0)))
        XCTAssertEqual(AdminHandoff.updateMessage, "Update to iOS 17.4 or later to sign in here.")
        XCTAssertEqual(AdminHandoff.isSupportedHere, AdminHandoff.isSupported(ProcessInfo.processInfo.operatingSystemVersion))
    }

    // MARK: Challenge and start link

    func testChallengeFormat() {
        for _ in 0..<20 {
            let verifier = StudioPKCE.makeVerifier()
            XCTAssertEqual(verifier.count, 43)
            let challenge = StudioPKCE.challenge(for: verifier)
            XCTAssertEqual(challenge.count, 43)
            XCTAssertTrue(AdminHandoff.isValidChallenge(challenge), challenge)
        }
        // RFC 7636 appendix B.
        XCTAssertEqual(StudioPKCE.challenge(for: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
        XCTAssertFalse(AdminHandoff.isValidChallenge("too-short"))
        XCTAssertFalse(AdminHandoff.isValidChallenge("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw+cM"))
        XCTAssertFalse(AdminHandoff.isValidChallenge("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM="))
    }

    func testStartURLCarriesOnlyClientAndChallenge() throws {
        let c = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        let url = try XCTUnwrap(AdminHandoff.startURL(challenge: c, base: try u("https://yardstore.space")))
        XCTAssertEqual(url.absoluteString, "https://yardstore.space/api/auth/admin/app-start?client=ios&challenge=\(c)")
    }

    // MARK: How the web page ended

    private func webError(_ info: [String: Any]) -> NSError {
        // ASWebAuthenticationSessionError.canceledLogin, the code iOS uses for both endings.
        NSError(domain: "com.apple.AuthenticationServices.WebAuthenticationSession", code: 1, userInfo: info)
    }

    func testErrorsThatSayTheAppIsNotLinked() {
        let associatedDomains = "Using HTTPS callbacks requires Associated Domains using the `webcredentials` service type for yardstore.space."
        let notAssociated = "Application with identifier space.yardstore.app is not associated with domain yardstore.space. Using HTTPS callbacks requires Associated Domains."
        XCTAssertTrue(AdminHandoff.isNotLinked(webError([NSLocalizedFailureReasonErrorKey: notAssociated])))
        XCTAssertTrue(AdminHandoff.isNotLinked(webError([NSDebugDescriptionErrorKey: associatedDomains])))
        XCTAssertTrue(AdminHandoff.isNotLinked(webError([NSLocalizedDescriptionKey: "The app isn't ASSOCIATED with this domain."])))
        XCTAssertTrue(AdminHandoff.isNotLinked(webError([NSDebugDescriptionErrorKey: "Missing webcredentials entry"])))
        // One level down, as an underlying error.
        XCTAssertTrue(AdminHandoff.isNotLinked(webError([NSUnderlyingErrorKey: webError([NSLocalizedFailureReasonErrorKey: notAssociated])])))
    }

    func testAPersonClosingThePageIsNotALinkProblem() {
        XCTAssertFalse(AdminHandoff.isNotLinked(webError([:])))
        XCTAssertFalse(AdminHandoff.isNotLinked(webError([NSLocalizedDescriptionKey: "The operation couldn't be completed."])))
        XCTAssertFalse(AdminHandoff.isNotLinked(webError([NSUnderlyingErrorKey: webError([:])])))
        XCTAssertFalse(AdminHandoff.isNotLinked(NSError(domain: NSURLErrorDomain, code: NSURLErrorNotConnectedToInternet)))
    }

    func testSignInScreenWords() throws {
        let host = "yardstore.space"
        let closed = AdminSignInStatus(.closed)
        XCTAssertFalse(closed.isError)
        XCTAssertEqual(closed.notice(host: host), AdminSignInStatus.Notice(title: "Sign-in wasn't finished", text: "The page closed before you signed in."))
        let notLinked = AdminSignInStatus(.notLinked)
        XCTAssertTrue(notLinked.isError)
        XCTAssertEqual(notLinked.notice(host: host), AdminSignInStatus.Notice(title: "Sign-in couldn't open", text: "Your phone hasn't linked Yard to yardstore.space yet. Update or reinstall the app, then try again."))
        // The server's refusals keep the app's own words.
        let expired = AdminHandoff.failureMessage(result: "expired")
        XCTAssertEqual(AdminSignInStatus(.failed(expired)).notice(host: host)?.text, expired)
        XCTAssertNil(AdminSignInStatus(.idle).notice(host: host))
        XCTAssertNil(AdminSignInStatus(.waiting).notice(host: host))
        XCTAssertEqual(AdminSignInStatus(.idle).buttonTitle, "Continue on the website")
        XCTAssertEqual(AdminSignInStatus(.waiting).buttonTitle, "Signing in…")
        XCTAssertEqual(AdminSignInStatus(.exchanging).buttonTitle, "Signing in…")
        for state in [AdminSignInStatus.closed, .notLinked, .failed("x")] {
            XCTAssertEqual(state.buttonTitle, "Try again")
        }
        XCTAssertNil(AdminSignInStatus.unsupported.buttonTitle)
        // Anyone can open the link: until something was refused, the screen never says "Admin".
        for state in [AdminSignInStatus.closed, .notLinked, .unsupported, .failed(AdminHandoff.unfinishedMessage)] {
            let notice = try XCTUnwrap(state.notice(host: host))
            XCTAssertFalse((notice.title + notice.text).contains("Admin"))
        }
    }

    // MARK: Store

    @MainActor
    func testCallbackWithoutAVerifierExchangesNothing() async throws {
        let store = AdminStore(defaults: UserDefaults(suiteName: "admin-handoff-tests") ?? .standard)
        await store.finishWebSignIn(try u("https://yardstore.space/app/admin/complete?code=abc&result=signed_in"), verifier: nil)
        XCTAssertEqual(store.webSignIn, .failed(AdminHandoff.unfinishedMessage))
        XCTAssertNil(store.profile)
    }

    @MainActor
    func testRefusalShowsTheAppsWordsNotTheLinks() async throws {
        let store = AdminStore(defaults: UserDefaults(suiteName: "admin-handoff-tests") ?? .standard)
        await store.finishWebSignIn(try u("https://yardstore.space/app/admin/complete?result=expired&message=Forged%20words"), verifier: "v")
        XCTAssertEqual(store.webSignIn, .failed("This sign-in took too long or was already used. Try again."))
        XCTAssertNil(store.profile)
    }

    @MainActor
    func testRetiredCustomSchemeCallbackFinishesNothing() async throws {
        let store = AdminStore(defaults: UserDefaults(suiteName: "admin-handoff-tests") ?? .standard)
        await store.finishWebSignIn(try u("yard://admin/complete?code=abc&result=signed_in"), verifier: "v")
        XCTAssertEqual(store.webSignIn, .failed(AdminHandoff.unfinishedMessage))
        XCTAssertNil(store.profile)
    }

    @MainActor
    func testSessionEndingOnAnotherURLFails() async throws {
        let store = AdminStore(defaults: UserDefaults(suiteName: "admin-handoff-tests") ?? .standard)
        await store.finishWebSignIn(try u("yard://auth/complete?code=abc&result=signed_in"), verifier: "v")
        XCTAssertEqual(store.webSignIn, .failed(AdminHandoff.unfinishedMessage))
        XCTAssertNil(store.profile)
    }

    @MainActor
    func testAdminLinkDoesNotStartTheWebsiteSignIn() {
        let store = AdminStore(defaults: UserDefaults(suiteName: "admin-handoff-tests") ?? .standard)
        store.present(startSignIn: false)
        XCTAssertTrue(store.isPresented)
        XCTAssertFalse(store.startRequested)
        XCTAssertEqual(store.webSignIn, .idle)
        store.dismiss()
        XCTAssertFalse(store.isPresented)
        // The default is the link's: no auto-launch.
        store.present()
        XCTAssertFalse(store.startRequested)
        store.dismiss()
    }

    @MainActor
    func testTeamAccountButtonStartsTheWebsiteSignIn() {
        let store = AdminStore(defaults: UserDefaults(suiteName: "admin-handoff-tests") ?? .standard)
        store.present(startSignIn: true)
        XCTAssertTrue(store.isPresented)
        XCTAssertTrue(store.startRequested)
        store.dismiss()
        XCTAssertFalse(store.isPresented)
        XCTAssertFalse(store.startRequested)
        XCTAssertEqual(store.webSignIn, .idle)
    }

    // MARK: Request paths

    func testIdsAreOnePathSegment() {
        XCTAssertEqual(AdminAPI.pathSegment("brand_123"), "brand_123")
        XCTAssertEqual(AdminAPI.pathSegment("a/b"), "a%2Fb")
        XCTAssertEqual(AdminAPI.pathSegment("../users/x"), "..%2Fusers%2Fx")
        XCTAssertEqual(AdminAPI.pathSegment("a?b#c"), "a%3Fb%23c")
        XCTAssertEqual(AdminAPI.pathSegment("50%"), "50%25")
        XCTAssertEqual(AdminAPI.pathSegment("a b"), "a%20b")
    }
}

// MARK: - Cookies

final class AdminCookieTests: XCTestCase {
    private func cookie(_ name: String, domain: String = "yardstore.space") throws -> HTTPCookie {
        try XCTUnwrap(HTTPCookie(properties: [.name: name, .value: "v", .domain: domain, .path: "/", .secure: "TRUE"]))
    }

    private func jar() throws -> HTTPCookieStorage {
        let storage = try XCTUnwrap(URLSessionConfiguration.ephemeral.httpCookieStorage)
        storage.cookieAcceptPolicy = .always
        return storage
    }

    func testDeleteByNameLeavesTheRestOfTheJar() throws {
        let storage = try jar()
        for name in ["yard_s", "yard_a", "__Host-yard_a", "yard_b", "yard_cart"] { storage.setCookie(try cookie(name)) }
        storage.setCookie(try cookie("yard_a", domain: "other.example"))
        XCTAssertEqual(YardCookies.delete(named: YardCookies.adminNames, from: storage), 3)
        XCTAssertEqual(Set((storage.cookies ?? []).map(\.name)), ["yard_s", "yard_b", "yard_cart"])
        XCTAssertEqual(YardCookies.delete(named: YardCookies.adminNames, from: storage), 0)
    }

    func testAdminJarIsNotTheSharedJar() {
        XCTAssertNotNil(AdminAPI.cookies)
        XCTAssertFalse(AdminAPI.cookies === HTTPCookieStorage.shared)
        XCTAssertNil(AdminAPI.session.configuration.urlCache)
        XCTAssertEqual(AdminAPI.session.configuration.requestCachePolicy, .reloadIgnoringLocalCacheData)
    }
}

// MARK: - Home

final class AdminAttentionTests: XCTestCase {
    func testOnlyNonZeroCountsTheRoleCanSee() {
        let items = AdminAttention.items(payoutsWaiting: 2, brandsWaiting: 0, supportUnread: nil, deliveryProblems: 1, claimedNotLive: nil)
        XCTAssertEqual(items.map(\.id), ["payouts", "delivery"])
        XCTAssertEqual(items.first?.target, .page(.payouts))
        XCTAssertEqual(items.last?.target, .web("/admin/delivery"))
    }

    func testNothingNeedsAttention() {
        XCTAssertTrue(AdminAttention.items(payoutsWaiting: nil, brandsWaiting: nil, supportUnread: 0, deliveryProblems: nil, claimedNotLive: 0).isEmpty)
        XCTAssertTrue(AdminAttention.items(nil).isEmpty)
    }

    func testRowsInOrderWithTheirWordsAndTargets() {
        let q = AdminQueueSnapshot(payoutsWaiting: 4, brandsWaiting: 3, supportUnread: 5, deliveryProblems: 2, claimedNotLive: 1)
        let items = AdminAttention.items(q)
        XCTAssertEqual(items.map(\.id), ["payouts", "review", "support", "delivery", "golive"])
        XCTAssertEqual(items.map(\.count), [4, 3, 5, 2, 1])
        XCTAssertEqual(items[2].title, "Unread support tickets")
        XCTAssertEqual(items[2].detail, "Shoppers and brands waiting on Yard")
        XCTAssertEqual(items[2].target, .page(.support))
        XCTAssertEqual(items[1].target, .page(.review))
        XCTAssertEqual(items[4].target, .web("/admin/brands"))
    }

    func testTheCardsQueueLeavesTheRowsWhileTheCardShows() {
        let q = AdminQueueSnapshot(payoutsWaiting: 4, brandsWaiting: 3, deliveryProblems: 2)
        let card = AdminHomeFigures.card(queues: q, pages: [.home, .payouts, .review], dismissed: [])
        XCTAssertEqual(card?.id, "payouts")
        XCTAssertEqual(AdminAttention.rows(q, card: card).map(\.id), ["review", "delivery"])
        // Closing the card brings its row back.
        let closed = AdminHomeFigures.card(queues: q, pages: [.home, .payouts, .review], dismissed: ["payouts"])
        XCTAssertNil(closed)
        XCTAssertEqual(AdminAttention.rows(q, card: closed).map(\.id), ["payouts", "review", "delivery"])
    }

    func testAllCaughtUpOnlyWhenARoleReadsAQueueAndNothingWaits() {
        XCTAssertTrue(AdminAttention.allCaughtUp(AdminQueueSnapshot(payoutsWaiting: 0, deliveryProblems: 0)))
        XCTAssertFalse(AdminAttention.allCaughtUp(nil))
        XCTAssertFalse(AdminAttention.allCaughtUp(AdminQueueSnapshot()))
        // The card shows the only queue with work: its row is hidden, but this isn't "all caught up".
        let q = AdminQueueSnapshot(payoutsWaiting: 2, deliveryProblems: 0)
        let card = AdminHomeFigures.card(queues: q, pages: [.home, .payouts], dismissed: [])
        XCTAssertTrue(AdminAttention.rows(q, card: card).isEmpty)
        XCTAssertFalse(AdminAttention.allCaughtUp(q))
    }
}

final class AdminHomeFiguresTests: XCTestCase {
    private let week = [2, 0, 3, 1, 0, 4, 5]
    private let ngn = AdminOverview.Sales(currency: "NGN", minor: 482_500_000)
    private let gbp = AdminOverview.Sales(currency: "GBP", minor: 1_250_000)

    func testSalesHeroIsTheThirtyDayTotalWithNoMadeUpWindows() throws {
        // Sales come as one 30-day total: no Today/Week to pick, and the pill counts orders.
        XCTAssertTrue(AdminHomeFigures.ranges(sales: [ngn], week: week).isEmpty)
        let h = try XCTUnwrap(AdminHomeFigures.hero(sales: [ngn, gbp], week: week, ordersToday: 5, orders30: 38, range: .today))
        XCTAssertEqual(h.label, "Platform sales, past 30 days")
        XCTAssertEqual(h.value, 482_500_000)
        XCTAssertEqual(h.currency, "NGN")
        XCTAssertEqual(h.delta, "+15 orders past week")
        XCTAssertEqual(h.also, [gbp])
    }

    func testWithNoSalesOrdersAreTheNumberAndCanBeWindowed() throws {
        XCTAssertEqual(AdminHomeFigures.ranges(sales: [], week: week), StudioSalesRange.allCases)
        let today = try XCTUnwrap(AdminHomeFigures.hero(sales: [], week: week, ordersToday: 5, orders30: 38, range: .today))
        XCTAssertEqual(today.value, 5)
        XCTAssertNil(today.currency)
        XCTAssertNil(today.delta)
        XCTAssertEqual(AdminHomeFigures.hero(sales: [], week: week, ordersToday: 5, orders30: 38, range: .week)?.value, 15)
        XCTAssertEqual(AdminHomeFigures.hero(sales: [], week: week, ordersToday: 5, orders30: 38, range: .week)?.delta, "+5 orders today")
        XCTAssertEqual(AdminHomeFigures.hero(sales: [], week: week, ordersToday: 0, orders30: 38, range: .week)?.delta, "No orders today")
        XCTAssertEqual(AdminHomeFigures.hero(sales: [], week: week, ordersToday: 5, orders30: 38, range: .month)?.value, 38)
        XCTAssertEqual(AdminHomeFigures.hero(sales: [], week: week, ordersToday: 5, orders30: 38, range: .month)?.delta, "+15 orders past week")
    }

    func testNoOverviewMeansNoHeroNumber() throws {
        XCTAssertNil(AdminHomeFigures.hero(sales: [], week: [], ordersToday: nil, orders30: nil, range: .month))
        XCTAssertNil(AdminHomeFigures.weekDelta([1, 2]))
        XCTAssertEqual(AdminHomeFigures.weekDelta(Array(repeating: 0, count: 7)), "No orders past week")
        XCTAssertEqual(AdminHomeFigures.weekDelta([0, 0, 0, 0, 0, 0, 1]), "+1 order past week")
        XCTAssertEqual(AdminHomeFigures.weekCaption(Array(repeating: 0, count: 7)), "No orders yet this week")
        XCTAssertEqual(AdminHomeFigures.weekCaption(week), "15 orders this week")
    }

    func testSalesAndWeekFromTheOverview() throws {
        let json = """
        { "accounts": { "total": 10, "today": 1 }, "brands": { "listed": 1, "pendingReview": 0, "total": 2 },
          "orders": { "total": 9, "last30": 7, "paid30": 6 },
          "sales30": [ { "currency": "GBP", "minor": 1250000 }, { "currency": "USD", "minor": 0 }, { "currency": "NGN", "minor": 482500000 } ],
          "daily": [ {"day":"a","signups":0,"orders":9}, {"day":"b","signups":0,"orders":2}, {"day":"c","signups":0,"orders":0},
                     {"day":"d","signups":0,"orders":3}, {"day":"e","signups":0,"orders":1}, {"day":"f","signups":0,"orders":0},
                     {"day":"g","signups":0,"orders":4}, {"day":"h","signups":0,"orders":5} ] }
        """
        let o = try JSONDecoder().decode(AdminOverview.self, from: Data(json.utf8))
        XCTAssertEqual(AdminHomeFigures.sales(o).map(\.currency), ["NGN", "GBP"])
        XCTAssertEqual(AdminHomeFigures.week(o), [2, 0, 3, 1, 0, 4, 5])
        XCTAssertTrue(AdminHomeFigures.week(nil).isEmpty)
    }

    func testQuickTilesPutPagesThatAreNotTabsFirst() {
        let owner = AdminPage.visible(role: "owner", permissions: ["brands.founding", "brands.restrict", "support.manage", "abuse.view", "catalog.propose"])
        let ownerTabs = AdminTab.tabs(for: owner)
        // Onboard and Users are not in the owner's bar: they lead, then the queues, four at most.
        XCTAssertEqual(AdminHomeFigures.tiles(owner, tabs: ownerTabs), [.onboard, .users, .payouts, .review])
        XCTAssertEqual(AdminHomeFigures.tileRow(owner, tabs: ownerTabs), [.onboard, .users, .payouts, .review])
        // Finance has one page: a single tile is hidden.
        let finance = AdminPage.visible(role: "finance", permissions: [])
        XCTAssertEqual(AdminHomeFigures.tiles(finance, tabs: AdminTab.tabs(for: finance)), [.payouts])
        XCTAssertTrue(AdminHomeFigures.tileRow(finance, tabs: AdminTab.tabs(for: finance)).isEmpty)
        // Trust & safety and support: every page is a tab, in tile order.
        let trust: [AdminPage] = [.home, .review, .support, .users]
        XCTAssertEqual(AdminHomeFigures.tileRow(trust, tabs: AdminTab.tabs(for: trust)), [.review, .support, .users])
        let support: [AdminPage] = [.home, .support, .users]
        XCTAssertEqual(AdminHomeFigures.tileRow(support, tabs: AdminTab.tabs(for: support)), [.support, .users])
        XCTAssertTrue(AdminHomeFigures.tileRow([.home], tabs: AdminTab.tabs(for: [.home])).isEmpty)
        XCTAssertEqual(AdminHomeFigures.tileTitle(.onboard), "Onboard brand")
        XCTAssertEqual(AdminHomeFigures.tileTitle(.review), "Brand review")
        XCTAssertEqual(AdminHomeFigures.tileTitle(.users), "Users")
    }

    func testHeroCardPriorityAndWords() throws {
        let all: [AdminPage] = [.home, .payouts, .review, .support]
        let q = AdminQueueSnapshot(payoutsWaiting: 4, brandsWaiting: 3, supportUnread: 5)
        let payouts = try XCTUnwrap(AdminHomeFigures.card(queues: q, pages: all, dismissed: []))
        XCTAssertEqual(payouts.id, "payouts")
        XCTAssertEqual(payouts.lead, "4 payouts waiting for approval")
        XCTAssertEqual(payouts.text, "Check each one on Payouts before you approve it.")
        XCTAssertEqual(payouts.cta, "Open payouts")
        XCTAssertEqual(payouts.page, .payouts)
        XCTAssertEqual(AdminHomeFigures.card(queues: AdminQueueSnapshot(payoutsWaiting: 1), pages: all, dismissed: [])?.lead, "1 payout waiting for approval")

        let review = try XCTUnwrap(AdminHomeFigures.card(queues: AdminQueueSnapshot(payoutsWaiting: 0, brandsWaiting: 3, supportUnread: 5), pages: all, dismissed: []))
        XCTAssertEqual(review.id, "review")
        XCTAssertEqual(review.lead, "3 brands waiting for review")
        XCTAssertEqual(review.text, "Read each application, then approve it or send it back.")
        XCTAssertEqual(review.cta, "Open brand review")
        XCTAssertEqual(review.page, .review)
        XCTAssertEqual(AdminHomeFigures.card(queues: AdminQueueSnapshot(brandsWaiting: 1), pages: all, dismissed: [])?.lead, "1 brand waiting for review")

        let support = try XCTUnwrap(AdminHomeFigures.card(queues: AdminQueueSnapshot(supportUnread: 5), pages: all, dismissed: []))
        XCTAssertEqual(support.id, "support")
        XCTAssertEqual(support.lead, "5 unread support tickets")
        XCTAssertEqual(support.text, "Shoppers and brands are waiting on Yard.")
        XCTAssertEqual(support.cta, "Open support")
        XCTAssertEqual(support.page, .support)
        XCTAssertEqual(AdminHomeFigures.card(queues: AdminQueueSnapshot(supportUnread: 1), pages: all, dismissed: [])?.lead, "1 unread support ticket")
    }

    func testHeroCardOnlyForRealWorkTheRoleCanOpenAndNoFallThrough() {
        let q = AdminQueueSnapshot(payoutsWaiting: 4, brandsWaiting: 3, supportUnread: 5)
        // Payouts the role can't open: the next queue it can.
        XCTAssertEqual(AdminHomeFigures.card(queues: q, pages: [.home, .review, .support], dismissed: [])?.id, "review")
        XCTAssertEqual(AdminHomeFigures.card(queues: q, pages: [.home, .support, .users], dismissed: [])?.id, "support")
        XCTAssertNil(AdminHomeFigures.card(queues: q, pages: [.home, .users], dismissed: []))
        // Closed: no card until Admin opens again, and the next queue doesn't take its place.
        XCTAssertNil(AdminHomeFigures.card(queues: q, pages: [.home, .payouts, .review, .support], dismissed: ["payouts"]))
        XCTAssertNil(AdminHomeFigures.card(queues: q, pages: [.home, .review, .support], dismissed: ["review"]))
        // Nothing waiting, nothing loaded, or a count the role can't read: no card.
        XCTAssertNil(AdminHomeFigures.card(queues: AdminQueueSnapshot(payoutsWaiting: 0, brandsWaiting: 0, supportUnread: 0), pages: [.home, .payouts, .review, .support], dismissed: []))
        XCTAssertNil(AdminHomeFigures.card(queues: nil, pages: [.home, .payouts], dismissed: []))
        XCTAssertNil(AdminHomeFigures.card(queues: AdminQueueSnapshot(), pages: [.home, .payouts], dismissed: []))
    }

    func testInitials() {
        XCTAssertEqual(AdminHomeFigures.initials("Ada Obi"), "AO")
        XCTAssertEqual(AdminHomeFigures.initials("  tunde "), "T")
        XCTAssertEqual(AdminHomeFigures.initials("Ada Bisi Obi"), "AB")
        XCTAssertEqual(AdminHomeFigures.initials(""), "A")
    }
}

/// 30 UTC days, "2026-11-01" … "2026-11-30" (today last).
private let adminDays: [String] = (1...30).map { String(format: "2026-11-%02d", $0) }

/// An overview fixture: `orders` per day (oldest first), the 30-day sales per currency, and
/// `salesDaily` as (day, currency, minor); nil leaves the key out (a server older than it).
private func adminOverview(orders: [Int], sales30: [(String, Int)], salesDaily: [(String, String, Int)]?,
                           last30: Int = 661, paid30: Int = 604, pendingReview: Int = 3) throws -> AdminOverview {
    let days = Array(adminDays.suffix(orders.count))
    let daily = zip(days, orders).map { #"{ "day": "\#($0)", "signups": 2, "orders": \#($1) }"# }.joined(separator: ", ")
    let sales = sales30.map { #"{ "currency": "\#($0)", "minor": \#($1) }"# }.joined(separator: ", ")
    var json = """
    { "accounts": { "total": 5120, "today": 14 },
      "brands": { "listed": 112, "pendingReview": \(pendingReview), "total": 140 },
      "orders": { "total": 4210, "last30": \(last30), "paid30": \(paid30) },
      "sales30": [\(sales)],
      "daily": [\(daily)]
    """
    if let salesDaily {
        let rows = salesDaily.map { #"{ "day": "\#($0)", "currency": "\#($1)", "minor": \#($2) }"# }.joined(separator: ", ")
        json += #", "salesDaily": [\#(rows)]"#
    }
    json += " }"
    return try decode(AdminOverview.self, json)
}

/// Mode A: platform sales by day. Today (11-30) NGN 10,000 and GBP 20,000; 11-28 has no entry
/// (counts as 0); 11-23 and 11-01 are outside the week.
private let adminSalesDaily: [(String, String, Int)] = [
    ("2026-11-30", "NGN", 10_000), ("2026-11-30", "GBP", 20_000),
    ("2026-11-29", "NGN", 2_000_000),
    ("2026-11-27", "NGN", 500_000),
    ("2026-11-26", "USD", 30_000),
    ("2026-11-25", "GBP", 100_000),
    ("2026-11-24", "NGN", 300_000),
    ("2026-11-23", "NGN", 9_000_000),
    ("2026-11-10", "GBP", 5_000),
    ("2026-11-01", "NGN", 7_000_000),
]

/// The same sales as one total per currency (as the server sends `sales30`), plus a zero total.
private let adminSales30: [(String, Int)] = [("GBP", 125_000), ("EUR", 0), ("NGN", 18_810_000), ("USD", 30_000)]

/// 30 days of orders, 3 today; the last 7 sum to 9 + 2 + 0 + 3 + 1 + 0 + 3 = 18.
private let adminOrders: [Int] = Array(repeating: 20, count: 23) + [9, 2, 0, 3, 1, 0, 3]

final class AdminSalesWindowsTests: XCTestCase {
    private func money(_ minor: Int, _ currency: String = "NGN") -> String { Formatters.price(minor: minor, currency: currency) }

    func testDecodesSalesDailyAndToleratesItsAbsence() throws {
        let withDays = try adminOverview(orders: adminOrders, sales30: adminSales30, salesDaily: adminSalesDaily)
        XCTAssertEqual(withDays.salesDaily?.count, adminSalesDaily.count)
        XCTAssertEqual(withDays.salesDaily?.first, AdminOverview.SalesDay(day: "2026-11-30", currency: "NGN", minor: 10_000))
        let old = try adminOverview(orders: adminOrders, sales30: adminSales30, salesDaily: nil)
        XCTAssertNil(old.salesDaily)
        XCTAssertTrue(AdminHomeFigures.salesDaily(old).isEmpty)
    }

    func testModeAOnlyWithSalesSalesByDayAndAWeekOfDays() throws {
        XCTAssertTrue(AdminHomeFigures.hasSalesWindows(try adminOverview(orders: adminOrders, sales30: adminSales30, salesDaily: adminSalesDaily)))
        // Missing or empty salesDaily: the older behaviour.
        XCTAssertFalse(AdminHomeFigures.hasSalesWindows(try adminOverview(orders: adminOrders, sales30: adminSales30, salesDaily: nil)))
        XCTAssertFalse(AdminHomeFigures.hasSalesWindows(try adminOverview(orders: adminOrders, sales30: adminSales30, salesDaily: [])))
        // No sales at all, or fewer than 7 days: no money windows.
        XCTAssertFalse(AdminHomeFigures.hasSalesWindows(try adminOverview(orders: adminOrders, sales30: [("NGN", 0)], salesDaily: adminSalesDaily)))
        XCTAssertFalse(AdminHomeFigures.hasSalesWindows(try adminOverview(orders: [1, 2, 3, 4, 5, 6], sales30: adminSales30, salesDaily: adminSalesDaily)))
        XCTAssertFalse(AdminHomeFigures.hasSalesWindows(nil))
    }

    func testPeriodSumsPerCurrencyWithMissingDaysAsZero() {
        let today: Set<String> = ["2026-11-30"]
        let week = Set(adminDays.suffix(7))
        XCTAssertEqual(AdminHomeFigures.sum(adminSalesDaily.map { AdminOverview.SalesDay(day: $0.0, currency: $0.1, minor: $0.2) }, currency: "NGN", days: today), 10_000)
        let rows = adminSalesDaily.map { AdminOverview.SalesDay(day: $0.0, currency: $0.1, minor: $0.2) }
        XCTAssertEqual(AdminHomeFigures.sum(rows, currency: "NGN", days: week), 2_810_000)
        XCTAssertEqual(AdminHomeFigures.sum(rows, currency: "GBP", days: week), 120_000)
        XCTAssertEqual(AdminHomeFigures.sum(rows, currency: "NGN", days: ["2026-11-28"]), 0)
        XCTAssertEqual(AdminHomeFigures.sum(rows, currency: "EUR", days: week), 0)
        XCTAssertEqual(AdminHomeFigures.others(rows, primary: "NGN", days: week),
                       [AdminOverview.Sales(currency: "GBP", minor: 120_000), AdminOverview.Sales(currency: "USD", minor: 30_000)])
        XCTAssertTrue(AdminHomeFigures.others(rows, primary: "NGN", days: ["2026-11-28"]).isEmpty)
    }

    func testTodayWeekAndMonthInTheLargestCurrency() throws {
        let o = try adminOverview(orders: adminOrders, sales30: adminSales30, salesDaily: adminSalesDaily)
        XCTAssertEqual(AdminHomeFigures.ranges(o), StudioSalesRange.allCases)
        XCTAssertEqual(AdminHomeFigures.defaultRange, .month)

        let today = try XCTUnwrap(AdminHomeFigures.hero(o, range: .today))
        XCTAssertEqual(today.label, "Platform sales")
        XCTAssertEqual(today.spoken, "Platform sales today")
        XCTAssertEqual(today.currency, "NGN")
        // GBP sold more minor units today, but the currency stays the 30-day largest.
        XCTAssertEqual(today.value, 10_000)
        XCTAssertEqual(today.delta, "3 orders")
        XCTAssertEqual(today.also, [AdminOverview.Sales(currency: "GBP", minor: 20_000)])
        XCTAssertEqual(AdminHomeFigures.note(today), "Also \(money(20_000, "GBP"))")

        let week = try XCTUnwrap(AdminHomeFigures.hero(o, range: .week))
        XCTAssertEqual(week.label, "Platform sales")
        XCTAssertEqual(week.spoken, "Platform sales, past 7 days")
        XCTAssertEqual(week.currency, "NGN")
        XCTAssertEqual(week.value, 2_810_000)
        XCTAssertEqual(week.delta, "+\(money(10_000)) today")
        XCTAssertEqual(AdminHomeFigures.note(week), "Also \(money(120_000, "GBP")) · \(money(30_000, "USD"))")

        let month = try XCTUnwrap(AdminHomeFigures.hero(o, range: .month))
        XCTAssertEqual(month.spoken, "Platform sales, past 30 days")
        XCTAssertEqual(month.currency, "NGN")
        // The month is the server's 30-day total for the primary currency.
        XCTAssertEqual(month.value, 18_810_000)
        XCTAssertEqual(month.value, AdminHomeFigures.sales(o).first?.minor)
        XCTAssertEqual(month.delta, "+\(money(2_810_000)) past week")
        XCTAssertEqual(month.also, [AdminOverview.Sales(currency: "GBP", minor: 125_000), AdminOverview.Sales(currency: "USD", minor: 30_000)])
        XCTAssertEqual(AdminHomeFigures.amount(month), money(18_810_000))
    }

    func testTodayChipCountsOrders() throws {
        func chip(_ ordersToday: Int) throws -> String? {
            let o = try adminOverview(orders: Array(repeating: 2, count: 29) + [ordersToday], sales30: adminSales30, salesDaily: adminSalesDaily)
            return AdminHomeFigures.hero(o, range: .today)?.delta
        }
        XCTAssertEqual(try chip(0), "No orders yet")
        XCTAssertEqual(try chip(1), "1 order")
        XCTAssertEqual(try chip(12), "12 orders")
    }

    func testQuietDaysSayNoSales() throws {
        // Nothing in NGN today, nor in the last 7 days.
        let quiet = adminSalesDaily.filter { $0.0 <= "2026-11-23" || $0.1 != "NGN" }
        let o = try adminOverview(orders: adminOrders, sales30: adminSales30, salesDaily: quiet)
        XCTAssertEqual(AdminHomeFigures.hero(o, range: .today)?.value, 0)
        XCTAssertEqual(AdminHomeFigures.hero(o, range: .week)?.value, 0)
        XCTAssertEqual(AdminHomeFigures.hero(o, range: .week)?.delta, "No sales today")
        XCTAssertEqual(AdminHomeFigures.hero(o, range: .month)?.delta, "No sales past week")
        XCTAssertEqual(AdminHomeFigures.hero(o, range: .month)?.currency, "NGN")
        // No other currency sold today: no "Also" line.
        let ngnOnly = try adminOverview(orders: adminOrders, sales30: [("NGN", 18_810_000)], salesDaily: adminSalesDaily.filter { $0.1 == "NGN" })
        XCTAssertNil(AdminHomeFigures.note(try XCTUnwrap(AdminHomeFigures.hero(ngnOnly, range: .today))))
        XCTAssertNil(AdminHomeFigures.note(try XCTUnwrap(AdminHomeFigures.hero(ngnOnly, range: .month))))
    }

    func testWithoutSalesDailyHomeKeepsTheOlderFigures() throws {
        // Mode B: exactly the 30-day total, an orders chip and no picker, whatever the window.
        let o = try adminOverview(orders: adminOrders, sales30: adminSales30, salesDaily: nil)
        XCTAssertTrue(AdminHomeFigures.ranges(o).isEmpty)
        for range in StudioSalesRange.allCases {
            let h = try XCTUnwrap(AdminHomeFigures.hero(o, range: range))
            XCTAssertEqual(h, AdminHomeFigures.hero(sales: AdminHomeFigures.sales(o), week: AdminHomeFigures.week(o), ordersToday: 3, orders30: 661, range: range))
            XCTAssertEqual(h.label, "Platform sales, past 30 days")
            XCTAssertEqual(h.spoken, "Platform sales, past 30 days")
            XCTAssertEqual(h.value, 18_810_000)
            XCTAssertEqual(h.delta, "+18 orders past week")
        }
        // Mode C: no sales, orders windowed.
        let none = try adminOverview(orders: adminOrders, sales30: [], salesDaily: [])
        XCTAssertEqual(AdminHomeFigures.ranges(none), StudioSalesRange.allCases)
        XCTAssertEqual(AdminHomeFigures.hero(none, range: .today)?.label, "Orders")
        XCTAssertEqual(AdminHomeFigures.hero(none, range: .week)?.value, 18)
        XCTAssertEqual(AdminHomeFigures.hero(none, range: .month)?.value, 661)
        XCTAssertNil(AdminHomeFigures.hero(none, range: .month)?.currency)
        XCTAssertEqual(AdminHomeFigures.amount(try XCTUnwrap(AdminHomeFigures.hero(none, range: .week))), "18")
        // Mode D: no overview, no figure and no picker.
        XCTAssertNil(AdminHomeFigures.hero(nil, range: .month))
        XCTAssertTrue(AdminHomeFigures.ranges(nil).isEmpty)
    }

    func testOrdersTileFollowsTheWindowOnlyWithSalesByDay() throws {
        let o = try adminOverview(orders: adminOrders, sales30: adminSales30, salesDaily: adminSalesDaily)
        XCTAssertEqual(AdminHomeFigures.ordersTile(o, range: .today), .init(value: 3, caption: "Today", paid: nil))
        XCTAssertEqual(AdminHomeFigures.ordersTile(o, range: .week), .init(value: 18, caption: "Past 7 days", paid: nil))
        XCTAssertEqual(AdminHomeFigures.ordersTile(o, range: .month), .init(value: 661, caption: "Past 30 days", paid: 604))
        let old = try adminOverview(orders: adminOrders, sales30: adminSales30, salesDaily: nil)
        for range in StudioSalesRange.allCases {
            XCTAssertEqual(AdminHomeFigures.ordersTile(old, range: range), .init(value: 661, caption: "Past 30 days", paid: 604))
        }
    }
}

final class AdminHomeQueuesTests: XCTestCase {
    func testPayoutsWaitingIsTheFinanceQueueTotal() throws {
        let finance = try decode(AdminFinanceOverview.self, """
        { "payoutQueue": [ { "status": "requested", "currency": "NGN", "n": 3 },
                           { "status": "awaiting_second_approval", "currency": "GBP", "n": 1 },
                           { "status": "approved", "currency": "NGN", "n": 7 },
                           { "status": "failed", "currency": "NGN", "n": 2 } ],
          "balances": [] }
        """)
        XCTAssertEqual(AdminHomeFigures.payoutsWaiting(finance), 4)
        XCTAssertEqual(AdminHomeFigures.payoutsWaiting(try decode(AdminFinanceOverview.self, #"{ "payoutQueue": [] }"#)), 0)
    }

    func testOneSourcePerCountAndNilWhereTheRoleCantRead() throws {
        let counts = try decode(AdminQueueCounts.self, #"{ "support": 5, "delivery": 2, "golive": 1 }"#)
        let overview = try adminOverview(orders: adminOrders, sales30: adminSales30, salesDaily: nil, pendingReview: 3)
        let finance = try decode(AdminFinanceOverview.self, #"{ "payoutQueue": [ { "status": "requested", "currency": "NGN", "n": 4 } ] }"#)
        let owner = AdminHomeFigures.queues(counts: counts, overview: overview, finance: finance, submittedBrands: 2, canReview: true, canSupport: true)
        XCTAssertEqual(owner, AdminQueueSnapshot(payoutsWaiting: 4, brandsWaiting: 2, supportUnread: 5, deliveryProblems: 2, claimedNotLive: 1))
        // No Brand review page: no brands count (no row, card or badge, as no tile); no Support page:
        // no unread count.
        let other = AdminHomeFigures.queues(counts: counts, overview: overview, finance: nil, submittedBrands: nil, canReview: false, canSupport: false)
        XCTAssertEqual(other, AdminQueueSnapshot(payoutsWaiting: nil, brandsWaiting: nil, supportUnread: nil, deliveryProblems: 2, claimedNotLive: 1))
        XCTAssertEqual(AdminAttention.rows(other, card: nil, pages: [.home, .users]).map(\.id), ["delivery", "golive"])
        // Brand review whose list didn't load: the overview's count.
        let reviewer = AdminHomeFigures.queues(counts: counts, overview: overview, finance: nil, submittedBrands: nil, canReview: true, canSupport: false)
        XCTAssertEqual(reviewer.brandsWaiting, 3)
        // A count for a page the role can't open (a stale snapshot) still never makes a row.
        let stale = AdminQueueSnapshot(brandsWaiting: 3, supportUnread: 2, deliveryProblems: 1)
        XCTAssertEqual(AdminAttention.rows(stale, card: nil, pages: [.home, .support]).map(\.id), ["support", "delivery"])
        // Nothing loaded: nothing read.
        XCTAssertFalse(AdminHomeFigures.queues(counts: nil, overview: nil, finance: nil, submittedBrands: nil, canReview: false, canSupport: true).readsAnyQueue)
    }

    func testBadgesArePayoutsBrandsAndUnreadSupportOnly() {
        let q = AdminQueueSnapshot(payoutsWaiting: 4, brandsWaiting: 3, supportUnread: 120, deliveryProblems: 2, claimedNotLive: 1)
        XCTAssertEqual(q.badge(for: .payouts), 4)
        XCTAssertEqual(q.badge(for: .review), 3)
        XCTAssertEqual(q.badge(for: .support), 120)
        XCTAssertEqual(q.badge(for: .home), 0)
        XCTAssertEqual(q.badge(for: .users), 0)
        XCTAssertEqual(q.badge(for: .me), 0)
        XCTAssertEqual(AdminQueueSnapshot().badge(for: .payouts), 0)
    }
}

final class AdminTabTests: XCTestCase {
    private let owner: [AdminPage] = [.home, .onboard, .payouts, .review, .support, .users]

    func testTabsPerRole() {
        XCTAssertEqual(AdminTab.tabs(for: owner), [.home, .payouts, .review, .support, .me])
        XCTAssertEqual(AdminTab.tabs(for: [.home, .payouts]), [.home, .payouts, .me])
        XCTAssertEqual(AdminTab.tabs(for: [.home, .review, .support, .users]), [.home, .review, .support, .users, .me])
        XCTAssertEqual(AdminTab.tabs(for: [.home, .support, .users]), [.home, .support, .users, .me])
        XCTAssertEqual(AdminTab.tabs(for: [.home]), [.home, .me])
        XCTAssertEqual(AdminTab.tabs(for: []), [.home, .me])
        XCTAssertEqual(AdminTab.tabs(for: AdminPage.visible(role: "finance", permissions: [])), [.home, .payouts, .me])
    }

    func testNoSwitchInTheBar() {
        // Admin has no Studio, Shop or Shopping item anywhere in its bar.
        XCTAssertEqual(AdminTab.allCases.map(\.rawValue), ["home", "payouts", "review", "support", "users", "me"])
        XCTAssertEqual(AdminTab.allCases.map(\.title), ["Home", "Payouts", "Brand review", "Support", "Users", "Me"])
        XCTAssertLessThanOrEqual(AdminTab.tabs(for: owner).count, 5)
    }

    func testAPageOpensItsTabElseIsPushed() {
        let tabs = AdminTab.tabs(for: owner)
        XCTAssertEqual(AdminTab.destination(for: .payouts, in: tabs), .payouts)
        XCTAssertEqual(AdminTab.destination(for: .support, in: tabs), .support)
        XCTAssertNil(AdminTab.destination(for: .users, in: tabs))
        XCTAssertNil(AdminTab.destination(for: .onboard, in: tabs))
        XCTAssertNil(AdminTab(page: .onboard))
        XCTAssertNil(AdminTab.me.page)
        XCTAssertEqual(AdminTab.users.page, .users)
    }

    func testMeToolsAreThePagesNotInTheBar() {
        XCTAssertEqual(AdminTab.meTools(pages: owner, tabs: AdminTab.tabs(for: owner)), [.onboard, .users])
        XCTAssertTrue(AdminTab.meTools(pages: [.home, .payouts], tabs: AdminTab.tabs(for: [.home, .payouts])).isEmpty)
        let trust: [AdminPage] = [.home, .review, .support, .users]
        XCTAssertTrue(AdminTab.meTools(pages: trust, tabs: AdminTab.tabs(for: trust)).isEmpty)
        XCTAssertTrue(AdminTab.meTools(pages: [.home], tabs: AdminTab.tabs(for: [.home])).isEmpty)
    }
}

@MainActor
final class AdminNavigationTests: XCTestCase {
    private func signedIn(role: String = "owner", permissions: [String] = ["brands.founding", "brands.restrict", "support.manage", "abuse.view"]) async throws -> AdminStore {
        let store = AdminStore(defaults: UserDefaults(suiteName: "admin-navigation-tests") ?? .standard)
        let quoted = permissions.map { "\"\($0)\"" }.joined(separator: ", ")
        let profile = try decode(AdminProfile.self, #"{ "id": "a_1", "name": "Jade Okafor", "role": "\#(role)", "permissions": [\#(quoted)], "demo": false }"#)
        await store.didSignIn(profile)
        return store
    }

    func testOpenSelectsTheTabOrPushesOnTheOpenTab() async throws {
        let store = try await signedIn()
        XCTAssertEqual(store.tabs, [.home, .payouts, .review, .support, .me])
        XCTAssertEqual(store.selectedTab, .home)
        store.open(.payouts)
        XCTAssertEqual(store.selectedTab, .payouts)
        XCTAssertEqual(store.depth, 0)
        store.select(.home)
        store.open(.onboard)
        XCTAssertEqual(store.selectedTab, .home)
        XCTAssertEqual(store.paths[.home], [.page(.onboard)])
        XCTAssertEqual(store.depth, 1)
        store.pop()
        XCTAssertEqual(store.depth, 0)
        store.pop()
        XCTAssertEqual(store.depth, 0)
        // Users is not one of the owner's tabs: pushed.
        store.open(.users)
        XCTAssertEqual(store.paths[.home], [.page(.users)])
    }

    func testTappingTheOpenTabGoesBackToItsRoot() async throws {
        let store = try await signedIn()
        store.select(.payouts)
        store.push(.payout(id: "po_1"))
        XCTAssertEqual(store.depth, 1)
        store.select(.support)
        XCTAssertEqual(store.depth, 0)
        store.select(.payouts)
        XCTAssertEqual(store.depth, 1, "another tab keeps its stack")
        store.select(.payouts)
        XCTAssertEqual(store.selectedTab, .payouts)
        XCTAssertEqual(store.depth, 0)
        store.show(.supportCase(id: "sc_1"), in: .support)
        XCTAssertEqual(store.selectedTab, .support)
        XCTAssertEqual(store.paths[.support], [.supportCase(id: "sc_1")])
    }

    func testOpeningAgainSignOutAndSessionEndForgetEverything() async throws {
        let store = try await signedIn()
        func dirty() {
            store.setQueues(AdminQueueSnapshot(payoutsWaiting: 4, supportUnread: 2))
            store.dismissCard("payouts")
            store.select(.support)
            store.push(.supportCase(id: "sc_1"))
        }
        dirty()
        XCTAssertEqual(store.badge(for: .payouts), 4)
        XCTAssertEqual(store.dismissedCards, ["payouts"])
        store.present()
        XCTAssertEqual(store.selectedTab, .home)
        XCTAssertTrue(store.paths.isEmpty)
        XCTAssertNil(store.queues)
        XCTAssertTrue(store.dismissedCards.isEmpty)
        XCTAssertEqual(store.badge(for: .payouts), 0)

        // Already open (a second yard://admin): Home reloads what it forgot.
        dirty()
        let version = store.dataVersion
        store.present()
        XCTAssertEqual(store.dataVersion, version + 1)
        XCTAssertNil(store.queues)

        dirty()
        store.sessionEnded()
        XCTAssertNil(store.profile)
        XCTAssertEqual(store.selectedTab, .home)
        XCTAssertTrue(store.paths.isEmpty)
        XCTAssertNil(store.queues)
        XCTAssertTrue(store.dismissedCards.isEmpty)
        store.dismiss()
    }

    func testARoleWithoutTheOpenTabGoesBackHome() async throws {
        let store = try await signedIn()
        store.select(.payouts)
        let profile = try decode(AdminProfile.self, #"{ "id": "a_1", "name": "Jade Okafor", "role": "support", "permissions": ["support.manage", "abuse.view"], "demo": false }"#)
        await store.didSignIn(profile)
        XCTAssertEqual(store.tabs, [.home, .support, .users, .me])
        XCTAssertEqual(store.selectedTab, .home)
    }

    func testReadsOverviewOnlyWithAbuseView() async throws {
        let owner = try await signedIn()
        XCTAssertTrue(owner.readsOverview)
        let finance = try await signedIn(role: "finance", permissions: [])
        XCTAssertFalse(finance.readsOverview)
        XCTAssertEqual(finance.tabs, [.home, .payouts, .me])
    }
}


// MARK: - Payouts

final class AdminPayoutRulesTests: XCTestCase {
    func testActionsPerStatus() {
        XCTAssertTrue(AdminPayoutRules.canApprove("requested"))
        XCTAssertTrue(AdminPayoutRules.canApprove("awaiting_second_approval"))
        XCTAssertFalse(AdminPayoutRules.canApprove("approved"))
        XCTAssertTrue(AdminPayoutRules.canReject("approved"))
        XCTAssertFalse(AdminPayoutRules.canReject("paid"))
        XCTAssertFalse(AdminPayoutRules.canApprove("paid"))
    }

    func testDecodesDetailAndSecondApprover() throws {
        let json = """
        { "payout": { "id": "po_1", "brandId": "b_1", "brandName": "Kachi Studio", "currency": "NGN", "amountMinor": 2500000,
            "status": "awaiting_second_approval", "requestedAt": "2026-12-01T09:00:00Z", "paidAt": null, "lastError": null, "rejectReason": null,
            "approvals": [ { "adminId": "a_1", "adminName": "Ife", "step": 1, "at": "2026-12-01T10:00:00Z", "note": null } ] },
          "entries": [ { "id": "le_1", "at": "2026-11-28T09:00:00Z", "kind": "sale", "memo": null, "direction": "credit",
            "amountMinor": 2500000, "signedMinor": 2500000, "currency": "NGN", "orderId": "o_1" } ] }
        """
        let detail = try decode(AdminPayoutDetail.self, json)
        XCTAssertEqual(detail.payout.brandLabel, "Kachi Studio")
        XCTAssertEqual(detail.entries?.count, 1)
        XCTAssertTrue(AdminPayoutRules.approvedBy("a_1", detail.payout))
        XCTAssertFalse(AdminPayoutRules.approvedBy("a_2", detail.payout))
        XCTAssertFalse(AdminPayoutRules.approvedBy(nil, detail.payout))
    }
}

// MARK: - From website

final class AdminImportPickTests: XCTestCase {
    private func product(_ key: String, price: Int?, currency: String?, duplicate: Bool = false) -> AdminWebsiteScan.Product {
        AdminWebsiteScan.Product(key: key, title: "Tee \(key)", priceMinor: price, currency: currency, images: nil,
                                 options: [.init(name: "Size", values: [.init(value: "S"), .init(value: "M")])],
                                 categorySlug: nil, subcategory: nil, duplicate: duplicate ? .init(reason: "same title") : nil)
    }

    func testOnlyPricedInBrandCurrency() {
        XCTAssertTrue(AdminImportPick.canImport(product("a", price: 1000, currency: "NGN"), brandCurrency: "NGN"))
        XCTAssertTrue(AdminImportPick.canImport(product("b", price: 1000, currency: nil), brandCurrency: "NGN"))
        XCTAssertFalse(AdminImportPick.canImport(product("c", price: 1000, currency: "USD"), brandCurrency: "NGN"))
        XCTAssertFalse(AdminImportPick.canImport(product("d", price: nil, currency: "NGN"), brandCurrency: "NGN"))
        XCTAssertEqual(AdminImportPick.blocker(product("c", price: 1000, currency: "usd"), brandCurrency: "NGN"), "Priced in USD, not NGN")
    }

    func testDefaultTickSkipsDuplicates() {
        let products = [product("a", price: 1000, currency: "NGN"), product("b", price: 1000, currency: "NGN", duplicate: true), product("c", price: 0, currency: "NGN")]
        XCTAssertEqual(AdminImportPick.defaultTicked(products, brandCurrency: "NGN"), ["a"])
    }

    func testChoiceCarriesSizesAndFallbackCategory() throws {
        let choice = try XCTUnwrap(AdminImportPick.choice(product("a", price: 1000, currency: "NGN"), brandCurrency: "NGN", fallbackCategory: "clothing"))
        XCTAssertEqual(choice.sizes, ["S", "M"])
        XCTAssertEqual(choice.categorySlug, "clothing")
        XCTAssertFalse(choice.allowDuplicate)
    }

    func testDecodesScanWithImportKey() throws {
        let json = """
        { "import": { "id": "imp_1", "status": "scanning", "products": 0, "progress": { "phase": "pages", "pagesFetched": 3, "productsFound": 0, "note": null } },
          "suggestion": null, "duplicates": [], "created": null }
        """
        let scan = try decode(AdminWebsiteScan.self, json)
        XCTAssertTrue(scan.isScanning)
        XCTAssertEqual(scan.scanImport.progress?.pagesFetched, 3)
    }

    func testCreateBodySendsNullImages() throws {
        let brand = AdminFoundingCreateBody(name: "Kachi", handle: "kachi", category: "clothing", city: "Lagos", country: "NG", currency: "NGN",
                                            story: nil, instagram: nil, tiktok: nil, idempotencyKey: "ios-1")
        let body = AdminWebsiteCreateBody(brand: brand, logoUrl: nil, bannerUrl: nil, products: [], goLiveOnClaim: true, watch: false, foundingBadge: true)
        let text = String(decoding: try JSONEncoder().encode(body), as: UTF8.self)
        XCTAssertTrue(text.contains("\"logoUrl\":null"))
        XCTAssertTrue(text.contains("\"bannerUrl\":null"))
    }
}
