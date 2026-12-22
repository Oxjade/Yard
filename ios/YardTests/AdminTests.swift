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
            "not_signed_in": "You weren't signed in. Try again.",
            "reauth_required": "Enter a fresh authenticator code. Try again.",
            "not_allowed": "This account can't sign in here.",
            "rate_limited": "Too many sign-in attempts. Wait a few minutes, then try again.",
            "error": "Sign-in could not be completed. Try again.",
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
                       "Sign-in could not be completed. Try again.")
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

    func testNoticeWords() {
        func notice(_ error: Error) -> AdminNotice { AdminHandoff.notice(for: error, host: "yardstore.space") }
        let closed = notice(AdminWebAuthSession.Failure.cancelled)
        XCTAssertEqual(closed.message, "Sign-in wasn't finished.")
        XCTAssertEqual(closed.style, .info)
        let notLinked = notice(AdminWebAuthSession.Failure.notLinked)
        XCTAssertEqual(notLinked.message, "Your phone hasn't linked Yard to yardstore.space yet. Update or reinstall the app, then try again.")
        XCTAssertEqual(notLinked.style, .error)
        XCTAssertGreaterThan(notLinked.duration, closed.duration)
        XCTAssertEqual(notice(AdminWebAuthSession.Failure.unsupported).message, "Update to iOS 17.4 or later to sign in here.")
        XCTAssertEqual(notice(AdminWebAuthSession.Failure.couldNotStart).message, "Couldn't open the sign-in page. Try again.")
        XCTAssertEqual(notice(AdminWebAuthSession.Failure.failed).message, "Sign-in could not be completed. Try again.")
        XCTAssertEqual(notice(AdminSignInRefusal(message: "Too many sign-in attempts. Wait a few minutes, then try again.")).message,
                       "Too many sign-in attempts. Wait a few minutes, then try again.")
        XCTAssertEqual(notice(APIError(status: 503, code: "offline", message: "Yard is busy. Try again.")).message, "Yard is busy. Try again.")
        // Anyone can open the link: a server's words that name Admin don't show.
        XCTAssertEqual(notice(APIError(status: 403, code: "forbidden", message: "This admin account is closed.")).message, "Sign-in could not be completed. Try again.")
        for words in Array(AdminHandoff.messages.values) + [AdminHandoff.updateMessage, AdminHandoff.closedMessage, AdminHandoff.workingMessage, AdminHandoff.signedOutMessage] {
            XCTAssertFalse(words.localizedCaseInsensitiveContains("admin"), words)
        }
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

// MARK: - Opening Admin

/// The browser window of the tests: opens nothing, and ends when a test says so.
@MainActor
private final class TestWebSession: AdminWebSession {
    private(set) var url: URL?
    private(set) var isCancelled = false
    private var waiting: CheckedContinuation<URL, Error>?

    func run(_ url: URL, callbackHost host: String) async throws -> URL {
        self.url = url
        return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<URL, Error>) in
            waiting = continuation
        }
    }

    func cancel() {
        isCancelled = true
        end(.failure(AdminWebAuthSession.Failure.cancelled))
    }

    func end(_ result: Result<URL, Error>) {
        let continuation = waiting
        waiting = nil
        continuation?.resume(with: result)
    }
}

/// What the tests' gateway answers, and what it was asked.
@MainActor
private final class TestAdminServer {
    var isSupported = true
    var exchanged: Result<AdminProfile?, Error> = .success(nil)
    var current: Result<AdminProfile?, Error> = .success(nil)
    /// Runs while the code is being exchanged, before the answer.
    var duringExchange: (() async -> Void)?
    private(set) var windows: [TestWebSession] = []
    private(set) var exchanges: [(code: String, verifier: String)] = []
    private(set) var signOuts = 0

    func makeStore() -> AdminStore {
        let gateway = AdminGateway(
            isSupported: isSupported,
            makeWebSession: { self.openWindow() },
            exchange: { code, verifier in try await self.exchange(code, verifier) },
            currentAdmin: { try await self.currentAdmin() },
            signOut: { await self.signOut() }
        )
        return AdminStore(defaults: UserDefaults(suiteName: "admin-opening-tests") ?? .standard, gateway: gateway)
    }

    private func openWindow() -> any AdminWebSession {
        let window = TestWebSession()
        windows.append(window)
        return window
    }

    private func exchange(_ code: String, _ verifier: String) async throws -> AdminProfile? {
        exchanges.append((code: code, verifier: verifier))
        if let duringExchange { await duringExchange() }
        return try exchanged.get()
    }

    private func currentAdmin() async throws -> AdminProfile? { try current.get() }
    private func signOut() async { signOuts += 1 }
}

@MainActor
final class AdminOpeningTests: XCTestCase {
    private func admin(_ id: String = "a_1") throws -> AdminProfile {
        try decode(AdminProfile.self, #"{ "id": "\#(id)", "name": "Jade Okafor", "role": "owner", "permissions": ["abuse.view"], "demo": false }"#)
    }

    private func callback(_ query: String) throws -> URL {
        let host = try XCTUnwrap(AdminHandoff.callbackHost())
        return try XCTUnwrap(URL(string: "https://\(host)\(AdminHandoff.callbackPath)?\(query)"))
    }

    /// Opens Admin and waits until the sign-in page is up.
    private func openPage(_ store: AdminStore, _ server: TestAdminServer) async throws -> (opening: Task<Void, Never>, window: TestWebSession) {
        let before = server.windows.count
        let opening = Task { await store.openAdmin() }
        for _ in 0..<200 where server.windows.count == before || server.windows.last?.url == nil {
            await Task.yield()
        }
        XCTAssertEqual(server.windows.count, before + 1, "the sign-in page didn't open")
        return (opening, try XCTUnwrap(server.windows.last))
    }

    /// Opens Admin without a session, ends the page with `result`, and returns the store.
    private func signIn(_ server: TestAdminServer, _ result: Result<URL, Error>) async throws -> AdminStore {
        let store = server.makeStore()
        let page = try await openPage(store, server)
        XCTAssertFalse(store.isPresented, "nothing opens before the sign-in succeeds")
        page.window.end(result)
        await page.opening.value
        return store
    }

    func testWithASessionAdminHomeOpensAtOnce() async throws {
        let server = TestAdminServer()
        let store = server.makeStore()
        store.didSignIn(try admin())
        await store.openAdmin()
        XCTAssertTrue(store.isPresented)
        XCTAssertTrue(server.windows.isEmpty)
        XCTAssertNil(store.notice)
    }

    func testWithoutASessionTheSignInPageOpensAtOnce() async throws {
        let server = TestAdminServer()
        let store = server.makeStore()
        let page = try await openPage(store, server)
        let url = try XCTUnwrap(page.window.url)
        XCTAssertEqual(url.path, AdminHandoff.startPath)
        XCTAssertFalse(store.isPresented)
        XCTAssertNil(store.notice)
        page.window.end(.failure(AdminWebAuthSession.Failure.cancelled))
        await page.opening.value
    }

    func testASecondOpenIsIgnoredWhileThePageIsOpen() async throws {
        let server = TestAdminServer()
        let store = server.makeStore()
        let page = try await openPage(store, server)
        await store.openAdmin()
        XCTAssertEqual(server.windows.count, 1)
        XCTAssertFalse(page.window.isCancelled)
        page.window.end(.failure(AdminWebAuthSession.Failure.cancelled))
        await page.opening.value
        // Once it is over, opening starts a new one.
        let next = try await openPage(store, server)
        XCTAssertEqual(server.windows.count, 2)
        next.window.end(.failure(AdminWebAuthSession.Failure.cancelled))
        await next.opening.value
    }

    func testSuccessOpensAdminHome() async throws {
        let server = TestAdminServer()
        server.exchanged = .success(try admin())
        let store = server.makeStore()
        var working: String?
        server.duringExchange = { working = store.notice?.message }
        let page = try await openPage(store, server)
        page.window.end(.success(try callback("code=abc&result=signed_in")))
        await page.opening.value
        XCTAssertTrue(store.isPresented)
        XCTAssertEqual(store.profile?.id, "a_1")
        XCTAssertEqual(store.selectedTab, .home)
        XCTAssertEqual(working, "Signing you in…")
        XCTAssertNil(store.notice)
        // The code went with this sign-in's own verifier.
        XCTAssertEqual(server.exchanges.map { $0.code }, ["abc"])
        let verifier = try XCTUnwrap(server.exchanges.first?.verifier)
        let challenge = URLComponents(url: try XCTUnwrap(page.window.url), resolvingAgainstBaseURL: false)?
            .queryItems?.first(where: { $0.name == "challenge" })?.value
        XCTAssertEqual(challenge, StudioPKCE.challenge(for: verifier))
    }

    func testClosingThePageIsNeutral() async throws {
        let server = TestAdminServer()
        let store = try await signIn(server, .failure(AdminWebAuthSession.Failure.cancelled))
        XCTAssertFalse(store.isPresented)
        XCTAssertEqual(store.notice?.message, "Sign-in wasn't finished.")
        XCTAssertEqual(store.notice?.style, .info)
        XCTAssertTrue(server.exchanges.isEmpty)
    }

    func testAPhoneNotLinkedToTheSiteIsTold() async throws {
        let server = TestAdminServer()
        let store = try await signIn(server, .failure(AdminWebAuthSession.Failure.notLinked))
        XCTAssertFalse(store.isPresented)
        XCTAssertEqual(store.notice?.message, AdminHandoff.notLinkedMessage(host: try XCTUnwrap(AdminHandoff.callbackHost())))
        XCTAssertEqual(store.notice?.style, .error)
    }

    func testARefusalShowsTheAppsWordsNotTheLinks() async throws {
        let server = TestAdminServer()
        let store = try await signIn(server, .success(try callback("result=not_allowed&message=Forged%20words")))
        XCTAssertFalse(store.isPresented)
        XCTAssertNil(store.profile)
        XCTAssertEqual(store.notice?.message, "This account can't sign in here.")
        XCTAssertEqual(store.notice?.style, .error)
        XCTAssertTrue(server.exchanges.isEmpty)
    }

    func testARefusedExchangeOpensNothing() async throws {
        let server = TestAdminServer()
        server.exchanged = .failure(APIError(status: 400, code: "invalid_code", message: "This admin code is not valid."))
        let store = try await signIn(server, .success(try callback("code=abc&result=signed_in")))
        XCTAssertFalse(store.isPresented)
        XCTAssertNil(store.profile)
        XCTAssertEqual(store.notice?.message, "This sign-in took too long or was already used. Try again.")
        XCTAssertEqual(store.notice?.style, .error)
    }

    func testAnAnswerWithoutAProfileReadsTheSession() async throws {
        let server = TestAdminServer()
        server.current = .success(try admin("a_2"))
        let opened = try await signIn(server, .success(try callback("code=abc&result=signed_in")))
        XCTAssertTrue(opened.isPresented)
        XCTAssertEqual(opened.profile?.id, "a_2")
        // No session there either: nothing opens.
        let none = TestAdminServer()
        let store = try await signIn(none, .success(try callback("code=abc&result=signed_in")))
        XCTAssertFalse(store.isPresented)
        XCTAssertEqual(store.notice?.message, AdminHandoff.fallbackMessage)
    }

    func testOnlyTheSitesOwnCallbackIsExchanged() async throws {
        for link in ["yard://admin/complete?code=abc&result=signed_in", "yard://auth/complete?code=abc&result=signed_in",
                     "https://evil.example/app/admin/complete?code=abc&result=signed_in"] {
            let server = TestAdminServer()
            server.exchanged = .success(try admin())
            let store = try await signIn(server, .success(try XCTUnwrap(URL(string: link))))
            XCTAssertTrue(server.exchanges.isEmpty, link)
            XCTAssertFalse(store.isPresented, link)
            XCTAssertEqual(store.notice?.message, AdminHandoff.fallbackMessage, link)
        }
    }

    func testBelowTheMinimumOSNothingStarts() async {
        let server = TestAdminServer()
        server.isSupported = false
        let store = server.makeStore()
        await store.openAdmin()
        XCTAssertTrue(server.windows.isEmpty)
        XCTAssertFalse(store.isPresented)
        XCTAssertEqual(store.notice?.message, "Update to iOS 17.4 or later to sign in here.")
    }

    func testTheSessionEndingClosesAdminAndSaysSo() async throws {
        let server = TestAdminServer()
        let store = server.makeStore()
        store.didSignIn(try admin())
        await store.openAdmin()
        _ = try await store.call { true }
        do {
            _ = try await store.call { () async throws -> Bool in throw APIError(status: 401, code: "unauthorized", message: "Sign in") }
            XCTFail("a 401 must throw")
        } catch {
            XCTAssertEqual(APIError.message(for: error), "You've been signed out.")
        }
        XCTAssertFalse(store.isPresented)
        XCTAssertNil(store.profile)
        XCTAssertEqual(store.notice?.message, "You've been signed out.")
        XCTAssertEqual(store.notice?.style, .info)
        // Closed for good: no sign-in page by itself.
        store.didClose()
        await Task.yield()
        XCTAssertTrue(server.windows.isEmpty)
    }

    /// The phone still knew an admin, but the server had already ended the session: the same as opening
    /// without one.
    func testASessionThatHadAlreadyEndedGoesToTheSignInPage() async throws {
        let server = TestAdminServer()
        let store = server.makeStore()
        store.didSignIn(try admin())
        await store.openAdmin()
        await store.refresh()
        XCTAssertFalse(store.isPresented)
        XCTAssertNil(store.notice)
        store.didClose()
        for _ in 0..<200 where server.windows.last?.url == nil { await Task.yield() }
        let window = try XCTUnwrap(server.windows.last)
        window.end(.failure(AdminWebAuthSession.Failure.cancelled))
        for _ in 0..<200 where store.notice == nil { await Task.yield() }
        XCTAssertEqual(store.notice?.message, "Sign-in wasn't finished.")
        // Closed: it doesn't ask again.
        store.didClose()
        await Task.yield()
        XCTAssertEqual(server.windows.count, 1)
    }

    func testOfflineKeepsTheSession() async throws {
        let server = TestAdminServer()
        server.current = .failure(URLError(.notConnectedToInternet))
        let store = server.makeStore()
        store.didSignIn(try admin())
        await store.openAdmin()
        await store.refresh()
        XCTAssertTrue(store.isPresented)
        XCTAssertEqual(store.profile?.id, "a_1")
    }

    func testTheirOwnSignOutSaysNothing() async throws {
        let server = TestAdminServer()
        let store = server.makeStore()
        store.didSignIn(try admin())
        await store.openAdmin()
        await store.signOut()
        XCTAssertEqual(server.signOuts, 1)
        XCTAssertFalse(store.isPresented)
        XCTAssertNil(store.profile)
        XCTAssertNil(store.notice)
    }

    func testTheShopperSigningOutCallsOffTheSignIn() async throws {
        let server = TestAdminServer()
        server.exchanged = .success(try admin())
        let store = server.makeStore()
        let page = try await openPage(store, server)
        await store.shopperSignedOut()
        await page.opening.value
        XCTAssertTrue(page.window.isCancelled)
        XCTAssertFalse(store.isPresented)
        XCTAssertNil(store.notice)
        // Called off while the code was being exchanged: the session it opened is closed, not used.
        let signOuts = server.signOuts
        server.duringExchange = { await store.shopperSignedOut() }
        let late = try await openPage(store, server)
        late.window.end(.success(try callback("code=abc&result=signed_in")))
        await late.opening.value
        XCTAssertEqual(server.signOuts, signOuts + 2)
        XCTAssertFalse(store.isPresented)
        XCTAssertNil(store.profile)
        XCTAssertNil(store.notice)
        // The same when the answer had no profile and the session couldn't be read after it.
        server.exchanged = .success(nil)
        server.current = .failure(URLError(.notConnectedToInternet))
        let failed = try await openPage(store, server)
        failed.window.end(.success(try callback("code=abc&result=signed_in")))
        await failed.opening.value
        XCTAssertEqual(server.signOuts, signOuts + 4)
        XCTAssertNil(store.profile)
        XCTAssertNil(store.notice)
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

/// An overview fixture: `orders` per day (oldest first) and the 30-day sales per currency.
private func adminOverview(orders: [Int], sales30: [(String, Int)],
                           last30: Int = 661, paid30: Int = 604, pendingReview: Int = 3) throws -> AdminOverview {
    let days = Array(adminDays.suffix(orders.count))
    let daily = zip(days, orders).map { #"{ "day": "\#($0)", "signups": 2, "orders": \#($1) }"# }.joined(separator: ", ")
    let sales = sales30.map { #"{ "currency": "\#($0)", "minor": \#($1) }"# }.joined(separator: ", ")
    return try decode(AdminOverview.self, """
    { "accounts": { "total": 5120, "today": 14 },
      "brands": { "listed": 112, "pendingReview": \(pendingReview), "total": 140 },
      "orders": { "total": 4210, "last30": \(last30), "paid30": \(paid30) },
      "sales30": [\(sales)],
      "daily": [\(daily)],
      "salesDaily": [ { "day": "2026-11-30", "currency": "NGN", "minor": 10000 } ] }
    """)
}

/// The 30-day sales per currency as the server sends them, a zero total included.
private let adminSales30: [(String, Int)] = [("GBP", 125_000), ("EUR", 0), ("NGN", 18_810_000), ("USD", 30_000)]

/// 30 days of orders, 3 today.
private let adminOrders: [Int] = Array(repeating: 20, count: 23) + [9, 2, 0, 3, 1, 0, 3]

final class AdminHomeHeroTests: XCTestCase {
    private func money(_ minor: Int, _ currency: String = "NGN") -> String { Formatters.price(minor: minor, currency: currency) }

    func testPlatformSalesInTheLargestCurrency() throws {
        let hero = try XCTUnwrap(AdminHomeFigures.hero(try adminOverview(orders: adminOrders, sales30: adminSales30)))
        XCTAssertEqual(hero.label, "30-day platform sales")
        XCTAssertEqual(hero.value, 18_810_000)
        XCTAssertEqual(hero.currency, "NGN")
        XCTAssertEqual(hero.amount, StudioHomeAmount.money(minor: 18_810_000, currency: "NGN"))
        XCTAssertEqual(hero.also, [AdminOverview.Sales(currency: "GBP", minor: 125_000), AdminOverview.Sales(currency: "USD", minor: 30_000)])
        XCTAssertEqual(hero.note, "Also \(money(125_000, "GBP")) · \(money(30_000, "USD"))")
        // One small line: the two largest, then how many more.
        let many = try XCTUnwrap(AdminHomeFigures.hero(try adminOverview(orders: adminOrders, sales30: adminSales30 + [("KES", 20_000), ("GHS", 10_000)])))
        XCTAssertEqual(many.also.count, 4)
        XCTAssertEqual(many.note, "Also \(money(125_000, "GBP")) · \(money(30_000, "USD")) and 2 more")
        XCTAssertEqual(HiddenAmounts.spoken(many.note ?? "", hidden: true), "Also Amount hidden · Amount hidden and 2 more")
        // One currency: no "Also" line.
        XCTAssertNil(AdminHomeFigures.hero(try adminOverview(orders: adminOrders, sales30: [("NGN", 18_810_000), ("GBP", 0)]))?.note)
    }

    func testWithNoSalesOrdersAreTheFigure() throws {
        let hero = try XCTUnwrap(AdminHomeFigures.hero(try adminOverview(orders: adminOrders, sales30: [("NGN", 0)])))
        XCTAssertEqual(hero.label, "30-day orders")
        XCTAssertEqual(hero.value, 661)
        XCTAssertNil(hero.currency)
        XCTAssertNil(hero.note)
        XCTAssertEqual(hero.amount, StudioHomeAmount.count(661))
        XCTAssertEqual(hero.amount.symbol, "")
    }

    func testNoOverviewMeansNoFigure() {
        XCTAssertNil(AdminHomeFigures.hero(nil))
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
        let overview = try adminOverview(orders: adminOrders, sales30: adminSales30, pendingReview: 3)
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
    /// Nothing here reaches the server: `current` is what re-reading the session answers.
    private func signedIn(role: String = "owner", permissions: [String] = ["brands.founding", "brands.restrict", "support.manage", "abuse.view"],
                          current: AdminProfile? = nil) throws -> AdminStore {
        let gateway = AdminGateway(
            isSupported: false,
            makeWebSession: { AdminWebAuthSession() },
            exchange: { _, _ in nil },
            currentAdmin: { current },
            signOut: {}
        )
        let store = AdminStore(defaults: UserDefaults(suiteName: "admin-navigation-tests") ?? .standard, gateway: gateway)
        let quoted = permissions.map { "\"\($0)\"" }.joined(separator: ", ")
        store.didSignIn(try decode(AdminProfile.self, #"{ "id": "a_1", "name": "Jade Okafor", "role": "\#(role)", "permissions": [\#(quoted)], "demo": false }"#))
        return store
    }

    func testOpenSelectsTheTabOrPushesOnTheOpenTab() throws {
        let store = try signedIn()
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

    func testTappingTheOpenTabGoesBackToItsRoot() throws {
        let store = try signedIn()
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

    func testOpeningAgainKeepsHomesFiguresAndTheSessionsEndForgetsThem() async throws {
        let store = try signedIn()
        let home = store.home
        func dirty() {
            store.setQueues(AdminQueueSnapshot(payoutsWaiting: 4, supportUnread: 2))
            store.dismissCard("payouts")
            store.select(.support)
            store.push(.supportCase(id: "sc_1"))
        }
        dirty()
        XCTAssertEqual(store.badge(for: .payouts), 4)
        XCTAssertEqual(store.dismissedCards, ["payouts"])
        await store.openAdmin()
        XCTAssertEqual(store.selectedTab, .home)
        XCTAssertTrue(store.paths.isEmpty)
        XCTAssertTrue(store.dismissedCards.isEmpty)
        // Home shows what it had while it refreshes.
        XCTAssertEqual(store.badge(for: .payouts), 4)
        XCTAssertTrue(store.home === home)

        // Already open (a second yard://admin): Home reloads.
        dirty()
        let version = store.dataVersion
        await store.openAdmin()
        XCTAssertEqual(store.dataVersion, version + 1)
        XCTAssertEqual(store.selectedTab, .home)

        dirty()
        store.sessionEnded()
        XCTAssertNil(store.profile)
        XCTAssertFalse(store.isPresented)
        XCTAssertEqual(store.selectedTab, .home)
        XCTAssertTrue(store.paths.isEmpty)
        XCTAssertNil(store.queues)
        XCTAssertTrue(store.dismissedCards.isEmpty)
        XCTAssertFalse(store.home === home)
    }

    func testARoleWithoutTheOpenTabGoesBackHome() async throws {
        let support = try decode(AdminProfile.self, #"{ "id": "a_1", "name": "Jade Okafor", "role": "support", "permissions": ["support.manage", "abuse.view"], "demo": false }"#)
        let store = try signedIn(current: support)
        store.select(.payouts)
        await store.refresh()
        XCTAssertEqual(store.tabs, [.home, .support, .users, .me])
        XCTAssertEqual(store.selectedTab, .home)
    }

    func testReadsOverviewOnlyWithAbuseView() throws {
        let owner = try signedIn()
        XCTAssertTrue(owner.readsOverview)
        let finance = try signedIn(role: "finance", permissions: [])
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
