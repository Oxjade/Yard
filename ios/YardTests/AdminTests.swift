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
        XCTAssertEqual(AdminHandoff.updateMessage, "Update to iOS 17.4 or later to use Yard Admin.")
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

    // MARK: Store

    @MainActor
    func testCallbackWithoutAVerifierExchangesNothing() async throws {
        let store = AdminStore(defaults: UserDefaults(suiteName: "admin-handoff-tests") ?? .standard)
        await store.finishWebSignIn(try u("https://yardstore.space/app/admin/complete?code=abc&result=signed_in"), verifier: nil)
        XCTAssertEqual(store.webSignIn, .failed(AdminHandoff.fallbackMessage))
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
        XCTAssertEqual(store.webSignIn, .failed(AdminHandoff.fallbackMessage))
        XCTAssertNil(store.profile)
    }

    @MainActor
    func testSessionEndingOnAnotherURLFails() async throws {
        let store = AdminStore(defaults: UserDefaults(suiteName: "admin-handoff-tests") ?? .standard)
        await store.finishWebSignIn(try u("yard://auth/complete?code=abc&result=signed_in"), verifier: "v")
        XCTAssertEqual(store.webSignIn, .failed(AdminHandoff.fallbackMessage))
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

    func testWebViewNeverGetsAdminOrBrandCookies() throws {
        let all = try ["yard_s", "__Host-yard_s", "yard_oauth", "yard_cart", "yard_a", "__Host-yard_a", "yard_b", "__Host-yard_b"].map { try cookie($0) }
        XCTAssertEqual(YardCookies.webViewShareable(all).map(\.name), ["yard_s", "__Host-yard_s", "yard_oauth", "yard_cart"])
        for name in ["yard_a", "__Host-yard_a", "yard_b", "__Host-yard_b"] {
            XCTAssertTrue(YardCookies.isWebViewExcluded(name), name)
        }
        for name in ["yard_s", "__Host-yard_s", "yard_oauth", "yard_ab", "xyard_a"] {
            XCTAssertFalse(YardCookies.isWebViewExcluded(name), name)
        }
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
        let items = AdminAttention.items(payoutsWaiting: 2, brandsWaiting: 0, supportOpen: nil, deliveryProblems: 1, claimedNotLive: nil)
        XCTAssertEqual(items.map(\.id), ["payouts", "delivery"])
        XCTAssertEqual(items.first?.target, .page(.payouts))
        XCTAssertEqual(items.last?.target, .web("/admin/delivery"))
    }

    func testNothingNeedsAttention() {
        XCTAssertTrue(AdminAttention.items(payoutsWaiting: nil, brandsWaiting: nil, supportOpen: 0, deliveryProblems: nil, claimedNotLive: 0).isEmpty)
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

    func testQuickTilesFollowTheRolesPages() {
        let owner = AdminPage.visible(role: "owner", permissions: ["brands.founding", "brands.restrict", "support.manage", "abuse.view", "catalog.propose"])
        XCTAssertEqual(AdminHomeFigures.tiles(owner), [.onboard, .payouts, .review, .support])
        XCTAssertEqual(AdminHomeFigures.tiles(AdminPage.visible(role: "finance", permissions: [])), [.payouts])
        XCTAssertEqual(AdminHomeFigures.tiles([.home, .onboard, .payouts, .review, .users]), [.onboard, .payouts, .review, .users])
        XCTAssertTrue(AdminHomeFigures.tiles([.home]).isEmpty)
        XCTAssertEqual(AdminHomeFigures.tileTitle(.onboard), "Onboard brand")
        XCTAssertEqual(AdminHomeFigures.tileTitle(.review), "Brand review")
    }

    func testHeroCardOnlyForRealPayoutsTheRoleCanOpen() {
        XCTAssertEqual(AdminHomeFigures.card(payoutsWaiting: 3, pages: [.payouts])?.lead, "3 payouts waiting for approval")
        XCTAssertEqual(AdminHomeFigures.card(payoutsWaiting: 1, pages: [.payouts])?.lead, "1 payout waiting for approval")
        XCTAssertEqual(AdminHomeFigures.card(payoutsWaiting: 3, pages: [.payouts])?.page, .payouts)
        XCTAssertNil(AdminHomeFigures.card(payoutsWaiting: 0, pages: [.payouts]))
        XCTAssertNil(AdminHomeFigures.card(payoutsWaiting: 3, pages: [.support]))
        XCTAssertNil(AdminHomeFigures.card(payoutsWaiting: nil, pages: [.payouts]))
    }

    func testInitials() {
        XCTAssertEqual(AdminHomeFigures.initials("Ada Obi"), "AO")
        XCTAssertEqual(AdminHomeFigures.initials("  tunde "), "T")
        XCTAssertEqual(AdminHomeFigures.initials("Ada Bisi Obi"), "AB")
        XCTAssertEqual(AdminHomeFigures.initials(""), "A")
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
