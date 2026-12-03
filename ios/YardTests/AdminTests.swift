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

// MARK: - Sign-in steps and the switch

final class AdminSignInTests: XCTestCase {
    private func u(_ s: String) throws -> URL { try XCTUnwrap(URL(string: s)) }

    func testAdminLinks() throws {
        XCTAssertTrue(AdminEligibility.isAdminLink(try u("yard://admin")))
        XCTAssertTrue(AdminEligibility.isAdminLink(try u("yard://studio/admin")))
        XCTAssertFalse(AdminEligibility.isAdminLink(try u("yard://studio/orders")))
        XCTAssertFalse(AdminEligibility.isAdminLink(try u("https://yard.ng/admin")))
    }

    // MARK: Routing: yard://admin/complete is the hand-off, never the generic admin link

    @MainActor
    func testHandoffRouting() throws {
        XCTAssertTrue(AdminEligibility.isAdminHandoff(try u("yard://admin/complete?code=abc&result=signed_in")))
        XCTAssertTrue(AdminEligibility.isAdminHandoff(try u("yard://admin/complete/?result=expired")))
        XCTAssertFalse(AdminEligibility.isAdminLink(try u("yard://admin/complete?code=abc&result=signed_in")))
        XCTAssertFalse(AdminEligibility.isAdminLink(try u("yard://admin/complete")))
        XCTAssertFalse(AdminEligibility.isAdminHandoff(try u("yard://admin")))
        XCTAssertFalse(AdminEligibility.isAdminHandoff(try u("yard://admin/completed")))
        XCTAssertTrue(AdminEligibility.isAdminLink(try u("yard://admin")))
        // The shopper hand-off is not the admin one, and the admin one is not the shopper's.
        XCTAssertFalse(AdminEligibility.isAdminHandoff(try u("yard://auth/complete?code=abc&result=signed_in")))
        XCTAssertFalse(AdminEligibility.isAdminHandoff(try u("https://yardstore.space/admin/complete")))
        XCTAssertFalse(AuthEmailLinks.canHandle(try u("yard://admin/complete?code=abc&result=signed_in")))
    }

    // MARK: Callback parsing

    func testParsesSuccess() throws {
        let cb = try XCTUnwrap(AdminHandoffCallback.parse(try u("yard://admin/complete?code=abc_DEF-123&result=signed_in")))
        XCTAssertEqual(cb.code, "abc_DEF-123")
        XCTAssertEqual(cb.result, "signed_in")
        XCTAssertNil(cb.message)
        XCTAssertTrue(cb.isSuccess)
        XCTAssertTrue(try XCTUnwrap(AdminHandoffCallback.parse(try u("yard://admin/complete/?code=c&result=signed_in"))).isSuccess)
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
            let bare = try XCTUnwrap(AdminHandoffCallback.parse(try u("yard://admin/complete?result=\(result)")))
            XCTAssertEqual(bare.result, result)
            XCTAssertNil(bare.code)
            XCTAssertFalse(bare.isSuccess, result)
            XCTAssertEqual(bare.failureMessage, words)
            // The server's words win when it sent some ('+' is a space).
            let worded = try XCTUnwrap(AdminHandoffCallback.parse(try u("yard://admin/complete?result=\(result)&message=Server%20words+here")))
            XCTAssertEqual(worded.failureMessage, "Server words here")
        }
        XCTAssertEqual(try XCTUnwrap(AdminHandoffCallback.parse(try u("yard://admin/complete?result=new_thing"))).failureMessage,
                       "Admin sign-in could not be completed. Try again.")
        XCTAssertEqual(try XCTUnwrap(AdminHandoffCallback.parse(try u("yard://admin/complete"))).result, "error")
        XCTAssertFalse(try XCTUnwrap(AdminHandoffCallback.parse(try u("yard://admin/complete?result=signed_in"))).isSuccess)
        XCTAssertFalse(try XCTUnwrap(AdminHandoffCallback.parse(try u("yard://admin/complete?result=expired&code=abc"))).isSuccess)
        XCTAssertNil(AdminHandoffCallback.parse(try u("yard://auth/complete?code=a&result=signed_in")))
        XCTAssertNil(AdminHandoffCallback.parse(try u("yard://admin")))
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
    func testCallbackWithoutASignInIsIgnored() async throws {
        let store = AdminStore(defaults: UserDefaults(suiteName: "admin-handoff-tests") ?? .standard)
        await store.completeWebSignIn(try u("yard://admin/complete?result=expired"))
        XCTAssertEqual(store.webSignIn, .idle)
        XCTAssertNil(store.profile)
    }

    @MainActor
    func testPresentAsksForTheWebsiteSignIn() {
        let store = AdminStore(defaults: UserDefaults(suiteName: "admin-handoff-tests") ?? .standard)
        store.present()
        XCTAssertTrue(store.isPresented)
        XCTAssertTrue(store.startRequested)
        store.dismiss()
        XCTAssertFalse(store.isPresented)
        XCTAssertFalse(store.startRequested)
        XCTAssertEqual(store.webSignIn, .idle)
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
