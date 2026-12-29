import XCTest
@testable import Yard

// Studio in the app (docs/APP.md › Studio in the app): session brands, mode choice, the brand
// session switch and its 401 retry, the short application, the dashboard, deep links and the
// slide-to-confirm threshold.

private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}

// MARK: - Session brands

final class StudioSessionBrandsTests: XCTestCase {
    func testDecodesShopperBrands() throws {
        let json = """
        { "shopper": { "id": "u_1", "name": "Ada Nwosu", "email": "ada@example.com", "status": "active", "demo": false, "photoSrc": null,
            "brands": [
              { "id": "b_1", "handle": "kachi-studio", "name": "Kachi Studio", "logoSrc": "/api/media/med_1?as=brand", "initials": "KS",
                "role": "owner", "status": "pending_review", "canOpenStudio": true },
              { "id": "b_2", "handle": "lagos-thread", "name": "Lagos Thread", "logoSrc": null, "initials": "LT",
                "role": "finance", "status": "suspended", "canOpenStudio": false }
            ] },
          "brand": null, "admin": null, "sampleData": false }
        """
        let session = try decode(Session.self, json)
        let brands = try XCTUnwrap(session.shopper?.brands)
        XCTAssertEqual(brands.count, 2)
        XCTAssertEqual(brands[0].id, "b_1")
        XCTAssertEqual(brands[0].handle, "kachi-studio")
        XCTAssertEqual(brands[0].initials, "KS")
        XCTAssertEqual(brands[0].role, "owner")
        XCTAssertTrue(brands[0].isPending)
        XCTAssertTrue(brands[0].isPrivateLogo)
        XCTAssertTrue(brands[0].canOpenStudio)
        XCTAssertTrue(brands[0].canSeePayouts)
        XCTAssertNil(brands[1].logoSrc)
        XCTAssertFalse(brands[1].canOpenStudio)
        XCTAssertTrue(brands[1].canSeePayouts)
        XCTAssertEqual(session.shopper?.studioBrands.map(\.id), ["b_1"])
    }

    func testMissingBrandsIsEmptyAndBadRowsAreSkipped() throws {
        let none = try decode(Session.self, #"{ "shopper": { "id": "u_1", "name": "Ada", "email": "a@b.c" }, "sampleData": false }"#)
        XCTAssertEqual(none.shopper?.brands, [])

        let odd = try decode(Session.self, """
        { "shopper": { "id": "u_1", "name": "Ada", "email": "a@b.c",
          "brands": [ { "name": "no id" }, { "id": "b_3", "handle": "x", "name": "Xo", "status": "claimed" } ] } }
        """)
        let brands = try XCTUnwrap(odd.shopper?.brands)
        XCTAssertEqual(brands.map(\.id), ["b_3"])
        XCTAssertTrue(brands[0].isApproved, "claimed is treated as approved")
        XCTAssertTrue(brands[0].canOpenStudio, "a missing canOpenStudio follows the status")
        XCTAssertEqual(brands[0].initials, "X")
    }

    func testSwitchResultDecodesPermissions() throws {
        let result = try decode(StudioSwitchResult.self, """
        { "actor": "brand", "profile": { "userId": "u_1", "name": "Ada", "brand": { "id": "b_1", "handle": "k", "name": "K", "reviewStatus": "verified", "logoSrc": null },
          "role": "fulfilment", "permissions": ["orders.fulfil", "inbox.read"], "demo": false, "photoSrc": null } }
        """)
        let profile = try XCTUnwrap(result.profile)
        XCTAssertTrue(profile.can(StudioPermission.ordersFulfil))
        XCTAssertFalse(profile.can(StudioPermission.contentPublish))
        XCTAssertEqual(profile.brand.id, "b_1")
    }
}

// MARK: - Mode choice

@MainActor
final class StudioModeChoiceTests: XCTestCase {
    private let approved = ShopperBrand(id: "b_1", handle: "a", name: "A", status: "approved")
    private let second = ShopperBrand(id: "b_2", handle: "b", name: "B", status: "approved")
    private let suspended = ShopperBrand(id: "b_9", handle: "s", name: "S", status: "suspended", canOpenStudio: false)

    func testInitialMode() {
        XCTAssertEqual(StudioModeChoice.initialMode(brands: [], remembered: nil), .shopping)
        XCTAssertEqual(StudioModeChoice.initialMode(brands: [suspended], remembered: .studio), .shopping)
        XCTAssertEqual(StudioModeChoice.initialMode(brands: [approved], remembered: nil), .studio, "default into Studio after sign-in")
        XCTAssertEqual(StudioModeChoice.initialMode(brands: [approved], remembered: .shopping), .shopping, "remember the last mode")
        XCTAssertEqual(StudioModeChoice.initialMode(brands: [approved], remembered: .studio), .studio)
    }

    func testBrandPick() {
        XCTAssertEqual(StudioModeChoice.brand(in: [approved, second], remembered: "b_2")?.id, "b_2")
        XCTAssertEqual(StudioModeChoice.brand(in: [approved, second], remembered: "gone")?.id, "b_1")
        XCTAssertEqual(StudioModeChoice.brand(in: [suspended, second], remembered: "b_9")?.id, "b_2")
        XCTAssertNil(StudioModeChoice.brand(in: [suspended], remembered: nil))
    }

    func testRoleChoiceShowsOnlyForUndecidedAccountsWithoutBrands() {
        XCTAssertTrue(StudioModeChoice.needsRoleChoice(brands: [], recorded: nil, demo: false))
        XCTAssertFalse(StudioModeChoice.needsRoleChoice(brands: [], recorded: .shop, demo: false))
        XCTAssertFalse(StudioModeChoice.needsRoleChoice(brands: [approved], recorded: nil, demo: false))
        XCTAssertFalse(StudioModeChoice.needsRoleChoice(brands: [], recorded: nil, demo: true))
    }

    private func freshStore() -> (StudioStore, UserDefaults) {
        let name = "studio.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        let gate = StudioSessionGate(switcher: { _ in StudioSwitchResult(profile: nil) })
        return (StudioStore(gate: gate, preferences: StudioPreferences(defaults: defaults)), defaults)
    }

    func testStoreDefaultsIntoStudioAndRemembersTheLastMode() {
        let (store, defaults) = freshStore()
        let shopper = Shopper(id: "u_1", name: "Ada", email: "a@b.c", brands: [approved, second])
        store.sync(shopper: shopper)
        XCTAssertTrue(store.isInStudio)
        XCTAssertEqual(store.activeBrandId, "b_1")

        store.enterShopping()
        XCTAssertFalse(store.isInStudio)

        // A new launch with the same account: shopping is remembered.
        let again = StudioStore(gate: StudioSessionGate(switcher: { _ in StudioSwitchResult(profile: nil) }), preferences: StudioPreferences(defaults: defaults))
        again.sync(shopper: shopper)
        XCTAssertFalse(again.isInStudio)

        again.enterStudio(brandId: "b_2")
        let third = StudioStore(gate: StudioSessionGate(switcher: { _ in StudioSwitchResult(profile: nil) }), preferences: StudioPreferences(defaults: defaults))
        third.sync(shopper: shopper)
        XCTAssertTrue(third.isInStudio)
        XCTAssertEqual(third.activeBrandId, "b_2", "the last brand is remembered")
    }

    func testSignOutLeavesStudio() {
        let (store, _) = freshStore()
        store.sync(shopper: Shopper(id: "u_1", name: "Ada", email: "a@b.c", brands: [approved]))
        XCTAssertTrue(store.isInStudio)
        store.sync(shopper: nil)
        XCTAssertFalse(store.isInStudio)
        XCTAssertNil(store.activeBrandId)
    }

    func testRoleChoiceIsRecordedPerAccount() {
        let (store, _) = freshStore()
        store.sync(shopper: Shopper(id: "u_new", name: "New", email: "n@b.c"))
        XCTAssertTrue(store.needsRoleChoice)
        store.recordRole(.shop)
        XCTAssertFalse(store.needsRoleChoice)
        XCTAssertFalse(store.isInStudio)
    }
}

// MARK: - Switch and retry

@MainActor
final class StudioSessionGateTests: XCTestCase {
    private final class Counter {
        var switches: [String] = []
        var calls = 0
    }

    private let unauthorized = APIError(status: 401, code: "unauthenticated", message: "Sign in.")

    func testSwitchesOnceBeforeStudioCalls() async throws {
        let counter = Counter()
        let gate = StudioSessionGate(switcher: { id in counter.switches.append(id); return StudioSwitchResult(profile: nil) })
        let a = try await gate.run("b_1") { () async throws -> Int in counter.calls += 1; return 1 }
        let b = try await gate.run("b_1") { () async throws -> Int in counter.calls += 1; return 2 }
        XCTAssertEqual(a + b, 3)
        XCTAssertEqual(counter.switches, ["b_1"], "an open brand session isn't switched again")
        XCTAssertEqual(counter.calls, 2)

        _ = try await gate.run("b_2") { () async throws -> Int in 0 }
        XCTAssertEqual(counter.switches, ["b_1", "b_2"], "another brand switches")
    }

    func testReSwitchesOnceOn401ThenRetries() async throws {
        let counter = Counter()
        let gate = StudioSessionGate(switcher: { id in counter.switches.append(id); return StudioSwitchResult(profile: nil) })
        let unauthorized = self.unauthorized
        let value = try await gate.run("b_1") { () async throws -> String in
            counter.calls += 1
            if counter.calls == 1 { throw unauthorized }
            return "ok"
        }
        XCTAssertEqual(value, "ok")
        XCTAssertEqual(counter.calls, 2)
        XCTAssertEqual(counter.switches, ["b_1", "b_1"])
    }

    func testRetriesOnlyOnce() async {
        let counter = Counter()
        let gate = StudioSessionGate(switcher: { id in counter.switches.append(id); return StudioSwitchResult(profile: nil) })
        let unauthorized = self.unauthorized
        do {
            _ = try await gate.run("b_1") { () async throws -> Int in
                counter.calls += 1
                throw unauthorized
            }
            XCTFail("expected a 401")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 401)
        } catch {
            XCTFail("unexpected \(error)")
        }
        XCTAssertEqual(counter.calls, 2)
        XCTAssertEqual(counter.switches.count, 2)
    }

    func testSwitch401MeansSignedOut() async {
        let unauthorized = self.unauthorized
        let gate = StudioSessionGate(switcher: { _ in throw unauthorized })
        do {
            _ = try await gate.run("b_1") { () async throws -> Int in 1 }
            XCTFail("expected signed out")
        } catch let error as APIError {
            XCTAssertEqual(error.code, StudioSessionGate.signedOut.code)
        } catch {
            XCTFail("unexpected \(error)")
        }
        XCTAssertNil(gate.openedBrandId)
    }

    func testOtherErrorsAreNotRetried() async {
        let counter = Counter()
        let gate = StudioSessionGate(switcher: { id in counter.switches.append(id); return StudioSwitchResult(profile: nil) })
        let forbidden = APIError(status: 403, code: "forbidden", message: "No.")
        do {
            _ = try await gate.run("b_1") { () async throws -> Int in
                counter.calls += 1
                throw forbidden
            }
        } catch {}
        XCTAssertEqual(counter.calls, 1)
        XCTAssertEqual(counter.switches.count, 1)
    }

    func testStoreAsksForSignInWhenTheShopperSessionIsGone() async {
        let unauthorized = self.unauthorized
        let name = "studio.tests.\(UUID().uuidString)"
        let store = StudioStore(gate: StudioSessionGate(switcher: { _ in throw unauthorized }), preferences: StudioPreferences(defaults: UserDefaults(suiteName: name)!))
        store.sync(shopper: Shopper(id: "u_1", name: "Ada", email: "a@b.c", brands: [ShopperBrand(id: "b_1", handle: "a", name: "A")]))
        _ = try? await store.call { () async throws -> Int in 1 }
        XCTAssertTrue(store.needsSignIn)
    }

    func testReauthRequestParsing() {
        let error = APIError(status: 403, code: "forbidden", message: "Confirm.", fields: ["reauth": "required", "reauthWith": "auth0:google-oauth2"])
        let request = StudioReauthRequest(error)
        XCTAssertNotNil(request)
        XCTAssertFalse(request?.usesPassword ?? true)
        XCTAssertEqual(request?.provider?.name, "auth0")
        XCTAssertEqual(request?.provider?.connection, "google-oauth2")
        XCTAssertEqual(request?.providerLabel, "Google")

        let password = StudioReauthRequest(APIError(status: 403, code: "forbidden", message: "", fields: ["reauth": "required", "reauthWith": "password"]))
        XCTAssertTrue(password?.usesPassword ?? false)
        XCTAssertNil(password?.provider)

        XCTAssertNil(StudioReauthRequest(APIError(status: 403, code: "forbidden", message: "")))
    }

    func testPKCEShapes() {
        let verifier = StudioPKCE.makeVerifier()
        let challenge = StudioPKCE.challenge(for: verifier)
        XCTAssertEqual(verifier.count, 43)
        XCTAssertEqual(challenge.count, 43)
        XCTAssertNil(challenge.range(of: "[^A-Za-z0-9_-]", options: .regularExpression))
        // RFC 7636 appendix B.
        XCTAssertEqual(StudioPKCE.challenge(for: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }
}

// MARK: - Application

final class SellerApplicationFormTests: XCTestCase {
    func testInstagramHandles() {
        XCTAssertEqual(SellerApplicationForm.instagramHandle("@kachi.studio"), "kachi.studio")
        XCTAssertEqual(SellerApplicationForm.instagramHandle("kachi_studio"), "kachi_studio")
        XCTAssertEqual(SellerApplicationForm.instagramHandle("https://www.instagram.com/kachi/?hl=en"), "kachi")
        XCTAssertEqual(SellerApplicationForm.instagramHandle("instagram.com/kachi"), "kachi")
        XCTAssertNil(SellerApplicationForm.instagramHandle("kachi studio"))
        XCTAssertNil(SellerApplicationForm.instagramHandle("@"))
        XCTAssertNil(SellerApplicationForm.instagramHandle(String(repeating: "a", count: 31)))
    }

    func testWebsites() {
        XCTAssertTrue(SellerApplicationForm.isWebsite("yourshop.com"))
        XCTAssertTrue(SellerApplicationForm.isWebsite("https://kachi.studio/shop"))
        XCTAssertFalse(SellerApplicationForm.isWebsite("kachi"))
        XCTAssertFalse(SellerApplicationForm.isWebsite("kachi.c"))
        XCTAssertFalse(SellerApplicationForm.isWebsite("my shop.com"))
        XCTAssertFalse(SellerApplicationForm.isWebsite(".com"))
    }

    func testStepsAndBody() throws {
        var form = SellerApplicationForm(regionCode: "gh")
        XCTAssertEqual(form.country, "GH", "the phone's region when Yard sells there")
        XCTAssertEqual(SellerApplicationForm(regionCode: "BR").country, "NG")

        XCTAssertEqual(form.problem(at: .name), "Enter your shop's name.")
        form.brandName = "  Kachi Studio "
        XCTAssertNil(form.problem(at: .name))

        XCTAssertEqual(form.problem(at: .link), "Add your Instagram or your website, so Yard can see what you sell.")
        form.instagram = "kachi studio"
        XCTAssertEqual(form.problem(at: .link), "Enter an Instagram handle like @yourshop.")
        form.instagram = "@kachi"
        XCTAssertNil(form.problem(at: .link))

        XCTAssertEqual(form.problem(at: .category), "Choose one of Yard's categories.")
        form.category = "home"
        XCTAssertNil(form.problem(at: .category))

        XCTAssertEqual(form.problem(at: .location), "Enter your city.")
        form.city = "Accra"
        XCTAssertNil(form.problem(at: .location))
        XCTAssertNil(form.firstInvalidStep)

        let body = try XCTUnwrap(form.body())
        XCTAssertEqual(body.brandName, "Kachi Studio")
        XCTAssertNil(body.website)
        let json = try XCTUnwrap(try JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: Any])
        XCTAssertEqual(Set(json.keys), ["brandName", "instagram", "category", "city", "country"], "unset optionals are left out (the server is strict)")
    }

    func testFieldErrorsMapToSteps() {
        XCTAssertEqual(SellerApplicationForm.step(forField: "brandName"), .name)
        XCTAssertEqual(SellerApplicationForm.step(forField: "website"), .link)
        XCTAssertEqual(SellerApplicationForm.step(forField: "category"), .category)
        XCTAssertEqual(SellerApplicationForm.step(forField: "country"), .location)
    }

    func testHandlePreview() {
        XCTAssertEqual(SellerApplicationForm.handlePreview("Kachi Studio"), "kachi-studio")
        XCTAssertEqual(SellerApplicationForm.handlePreview("  Ọ̀ & Co. "), "co")
        XCTAssertEqual(SellerApplicationForm.handlePreview(""), "your-shop")
    }

    func testApplicationDecoding() throws {
        let result = try decode(StudioApplyResult.self, """
        { "application": { "id": "onb_1", "status": "submitted", "source": "app", "brand": { "id": "b_1", "handle": "kachi", "name": "Kachi" },
            "submittedAt": "2026-11-20T10:00:00.000Z", "reviewedAt": null, "reviewNote": null },
          "websiteScan": { "status": "started", "importId": "imp_1" } }
        """)
        XCTAssertTrue(result.application.isWaiting)
        XCTAssertEqual(result.application.brand?.name, "Kachi")
        XCTAssertEqual(result.websiteScan?.status, "started")

        let none = try decode(StudioApplicationEnvelope.self, #"{ "application": null }"#)
        XCTAssertNil(none.application)
    }

    // Skip now, finish later: the last step's rows and slider.

    func testStatusOfSkippedAndWrongAnswers() {
        var form = SellerApplicationForm(regionCode: "NG")
        XCTAssertEqual(form.status(of: .name), .missing)
        XCTAssertEqual(form.status(of: .link), .missing)
        XCTAssertEqual(form.status(of: .category), .missing)
        XCTAssertEqual(form.status(of: .location), .missing, "the country starts on the phone's region; the city is what's missing")
        XCTAssertFalse(form.isComplete)

        form.brandName = "K"
        XCTAssertEqual(form.status(of: .name), .invalid)
        form.brandName = "   "
        XCTAssertEqual(form.status(of: .name), .missing, "only spaces counts as nothing")
        form.instagram = "kachi studio"
        XCTAssertEqual(form.status(of: .link), .invalid)
        form.city = "A"
        XCTAssertEqual(form.status(of: .location), .invalid)
        XCTAssertFalse(form.isComplete)
    }

    func testStatusFollowsTheContinueRules() {
        var form = SellerApplicationForm(regionCode: "GH")
        form.brandName = "Kachi Studio"
        form.instagram = "@kachi"
        form.category = "home"
        form.city = "Accra"
        let questions: [SellerApplicationForm.Step] = [.name, .link, .category, .location]
        for step in questions {
            XCTAssertNil(form.problem(at: step))
            XCTAssertEqual(form.status(of: step), .complete)
        }
        XCTAssertTrue(form.isComplete)
        XCTAssertNotNil(form.body())

        form.website = "kachi"
        XCTAssertNotNil(form.problem(at: .link))
        XCTAssertEqual(form.status(of: .link), .invalid)
        XCTAssertFalse(form.isComplete)
        XCTAssertNil(form.body())
    }

    func testLinkRowsFlagOnlyTheWrongAnswer() {
        var form = SellerApplicationForm(regionCode: "NG")
        XCTAssertEqual(form.instagramRowStatus, .missing)
        XCTAssertEqual(form.websiteRowStatus, .missing)

        form.instagram = "kachi studio"
        XCTAssertEqual(form.instagramRowStatus, .invalid)
        XCTAssertEqual(form.websiteRowStatus, .complete, "an empty website is fine when Instagram is given")

        form.instagram = "@kachi"
        form.website = "kachi"
        XCTAssertEqual(form.instagramRowStatus, .complete)
        XCTAssertEqual(form.websiteRowStatus, .invalid)

        form.website = "kachi.com"
        XCTAssertEqual(form.instagramRowStatus, .complete)
        XCTAssertEqual(form.websiteRowStatus, .complete)
    }

    func testRowFlagsAndLinks() {
        XCTAssertNil(SellerApplicationForm.StepStatus.complete.flag)
        XCTAssertEqual(SellerApplicationForm.StepStatus.complete.actionTitle, "Edit")
        XCTAssertEqual(SellerApplicationForm.StepStatus.missing.flag, "Missing")
        XCTAssertEqual(SellerApplicationForm.StepStatus.missing.actionTitle, "Add")
        XCTAssertEqual(SellerApplicationForm.StepStatus.invalid.flag, "Check this")
        XCTAssertEqual(SellerApplicationForm.StepStatus.invalid.actionTitle, "Fix")
    }
}

@MainActor
final class SellerApplicationSkipTests: XCTestCase {
    func testSkipMovesOnWithoutCheckingOrClearing() {
        let model = SellerApplicationModel()
        model.form.brandName = "K"
        XCTAssertFalse(model.next(), "Continue still checks the step")
        XCTAssertNotNil(model.problem)

        model.skip()
        XCTAssertEqual(model.step, .link)
        XCTAssertNil(model.problem, "no error for a skipped step")
        XCTAssertEqual(model.form.brandName, "K", "nothing typed is cleared")

        model.skip()
        model.skip()
        model.skip()
        XCTAssertEqual(model.step, .submit)
        model.skip()
        XCTAssertEqual(model.step, .submit, "nothing after the last step")

        XCTAssertEqual(model.form.status(of: .name), .invalid)
        XCTAssertEqual(model.form.status(of: .link), .missing)
        XCTAssertFalse(model.form.isComplete)
    }
}

// MARK: - Dashboard

final class StudioDashboardTests: XCTestCase {
    func testDecodesTheDashboard() throws {
        let json = """
        { "brand": { "id": "b_1", "handle": "kachi", "name": "Kachi", "currency": "NGN", "timeZone": "Africa/Lagos" },
          "sales": { "today": { "orders": 1, "grossMinor": 300000, "refundedMinor": 0, "netMinor": 300000 },
                     "week": { "orders": 3, "grossMinor": 900000, "refundedMinor": 100000, "netMinor": 800000 },
                     "month": { "orders": 9, "grossMinor": 2700000, "refundedMinor": 100000, "netMinor": 2600000 } },
          "series": { "days": 7, "points": [
            { "date": "2026-11-15", "orders": 1, "grossMinor": 300000, "netMinor": 300000 },
            { "date": "2026-11-16", "orders": 0, "grossMinor": 0, "netMinor": 0 } ] },
          "toShip": { "total": 3, "paid": 2, "processing": 1 },
          "lowStock": { "variants": 2, "products": 1, "threshold": 3 },
          "unreadMessages": null,
          "websitePieces": 5,
          "topProducts": [ { "productId": "p_1", "title": "Candle", "currency": "NGN", "units": 4, "revenueMinor": 1200000, "image": { "src": "/api/media/med_1?as=brand", "alt": "" } },
                           { "productId": "p_2", "title": "Soap", "currency": "NGN", "units": 1, "revenueMinor": 5000, "image": null } ],
          "storeViews": { "today": 12, "week": 80, "month": 310 } }
        """
        let d = try decode(StudioDashboard.self, json)
        XCTAssertEqual(d.brand.currency, "NGN")
        XCTAssertEqual(d.sales.week.netMinor, 800000)
        XCTAssertEqual(d.sales.month.orders, 9)
        XCTAssertEqual(d.series.points.count, 2)
        XCTAssertNotNil(d.series.points[0].day)
        XCTAssertEqual(d.toShip.total, 3)
        XCTAssertEqual(d.lowStock.threshold, 3)
        XCTAssertNil(d.unreadMessages, "null when the role can't read the inbox")
        XCTAssertEqual(d.websitePieces, 5)
        XCTAssertEqual(d.topProducts.map(\.productId), ["p_1", "p_2"])
        XCTAssertEqual(d.topProducts[0].imageSrc, "/api/media/med_1?as=brand")
        XCTAssertNil(d.topProducts[1].imageSrc)
        XCTAssertEqual(d.storeViews.month, 310)
    }

    func testOrderDetailDecodesSummaryAndLines() throws {
        let json = """
        { "order": { "id": "mo_1", "reference": "YRD-ABC123-1", "groupReference": "YRD-ABC123", "checkoutId": null,
          "brand": { "id": "b_1", "name": "Kachi", "handle": "kachi" }, "customerName": "Ada",
          "shipToPreview": { "city": "Lagos", "country": "NG" }, "placedAt": "2026-11-20T10:00:00.000Z", "currency": "NGN",
          "subtotalMinor": 450000, "shippingMinor": 0, "totalMinor": 450000, "refundedMinor": 0, "itemCount": 2,
          "previewItems": [ { "productId": "p_1", "variantId": "v_1", "name": "Candle", "qty": 2, "unitMinor": 225000 } ],
          "states": { "merchant": "paid", "payment": "paid", "fulfilment": "unfulfilled", "return": "none", "dispute": "none" }, "service": "standard",
          "lines": [ { "id": "ol_1", "variantId": "v_1", "productId": "p_1", "title": "Candle", "qty": 2, "unitMinor": 225000, "returnedQty": 0, "restockedQty": 0,
                       "variantLabel": "Large", "image": { "src": "/api/media/med_1", "alt": "", "width": 100, "height": 100 } } ],
          "shipTo": { "name": "Ada N", "line1": "1 Marina", "city": "Lagos", "country": "NG", "phone": "+234 800" },
          "paidAt": "2026-11-20T10:00:00.000Z", "cancelledAt": null, "cancelReason": null, "deliveredAt": null, "completedAt": null,
          "refundableMinor": 450000, "returns": [], "refunds": [], "disputes": [], "timeline": [],
          "actions": { "canCancel": true, "canRequestReturn": false, "returnWindowEndsAt": null }, "delivery": null } }
        """
        let order = try decode(StudioOrderEnvelope.self, json).order
        XCTAssertEqual(order.summary.reference, "YRD-ABC123-1")
        XCTAssertEqual(order.summary.merchantState, "paid")
        XCTAssertEqual(order.summary.returnState, "none")
        XCTAssertEqual(order.lines.first?.variantLabel, "Large")
        XCTAssertEqual(order.shipTo?.lines, ["1 Marina", "Lagos", "NG"])
        XCTAssertTrue(order.canCancel)
        XCTAssertEqual(StudioOrderState.progressIndex(order.summary.merchantState), 0)
        XCTAssertNil(StudioOrderState.progressIndex("cancelled"))
    }
}

// MARK: - Deep links

@MainActor
final class StudioDeepLinkTests: XCTestCase {
    private func link(_ s: String) -> StudioLink? { StudioLink(url: URL(string: s)!) }

    func testParsesAppLinks() {
        XCTAssertEqual(link("yard://studio"), .home)
        XCTAssertEqual(link("yard://studio/orders"), .orders)
        XCTAssertEqual(link("yard://studio/orders/mo_1"), .order("mo_1"))
        XCTAssertEqual(link("yard://studio/inbox"), .inbox)
        XCTAssertEqual(link("yard://studio/inbox/cv_1"), .conversation("cv_1"))
        XCTAssertEqual(link("yard://studio/support"), .support)
        XCTAssertEqual(link("yard://studio/products"), .products)
        XCTAssertEqual(link("yard://studio/products/p_1"), .product("p_1"))
        XCTAssertEqual(link("yard://studio/payouts"), .payouts)
        XCTAssertNil(link("yard://brands/acme"))
    }

    func testParsesWebPaths() {
        XCTAssertEqual(StudioLink(path: "/studio/orders/mo_1"), .order("mo_1"))
        XCTAssertEqual(StudioLink(path: "/studio/inbox?thread=cv_9"), .conversation("cv_9"))
        XCTAssertEqual(link("https://yardstore.space/studio/payouts"), .payouts)
        XCTAssertNil(StudioLink(path: "/you/orders/mo_1"))
        XCTAssertEqual(StudioLink(path: "/studio/products/suggestions?focus=accept-all"), .suggestions(focusAcceptAll: true))
        XCTAssertEqual(StudioLink(path: "/studio/products/suggestions"), .suggestions(focusAcceptAll: false))
        XCTAssertEqual(link("yard://studio/products/suggestions?focus=accept-all"), .suggestions(focusAcceptAll: true))
    }

    func testSuggestionsLinkOpensProductsWithAcceptAllFocused() {
        XCTAssertEqual(StudioLink.suggestions(focusAcceptAll: true).tab, .products)
        XCTAssertEqual(StudioLink.suggestions(focusAcceptAll: true).routes, [.suggestions(focusAcceptAll: true)])
    }

    func testRoutesToTabsAndScreens() {
        XCTAssertEqual(StudioLink.order("mo_1").tab, .orders)
        XCTAssertEqual(StudioLink.order("mo_1").routes, [.order(id: "mo_1")])
        XCTAssertEqual(StudioLink.conversation("cv_1").tab, .me)
        XCTAssertEqual(StudioLink.conversation("cv_1").routes, [.inbox, .thread(.conversation("cv_1"))])
        XCTAssertEqual(StudioLink.support.routes, [.thread(.support)])
        XCTAssertEqual(StudioLink.product("p_1").tab, .products)
        XCTAssertEqual(StudioLink.payouts.routes, [.payouts])
        XCTAssertEqual(StudioLink.home.routes, [])
    }

    func testStoreOpensLinkSwitchingModeAndBrand() {
        let name = "studio.tests.\(UUID().uuidString)"
        let store = StudioStore(gate: StudioSessionGate(switcher: { _ in StudioSwitchResult(profile: nil) }), preferences: StudioPreferences(defaults: UserDefaults(suiteName: name)!))
        let brands = [ShopperBrand(id: "b_1", handle: "a", name: "A"), ShopperBrand(id: "b_2", handle: "b", name: "B")]
        store.sync(shopper: Shopper(id: "u_1", name: "Ada", email: "a@b.c", brands: brands))
        store.enterShopping()
        XCTAssertFalse(store.isInStudio)

        XCTAssertTrue(store.open(.order("mo_1"), brandId: "b_2"))
        XCTAssertTrue(store.isInStudio, "a Studio link switches into Studio")
        XCTAssertEqual(store.activeBrandId, "b_2", "push data.brandId switches brand first")
        XCTAssertEqual(store.selectedTab, .orders)
        XCTAssertEqual(store.ordersPath, [.order(id: "mo_1")])

        XCTAssertTrue(store.open(.conversation("cv_1")))
        XCTAssertEqual(store.selectedTab, .me)
        XCTAssertEqual(store.mePath, [.inbox, .thread(.conversation("cv_1"))])
    }

    func testNoStudioNoLink() {
        let name = "studio.tests.\(UUID().uuidString)"
        let store = StudioStore(gate: StudioSessionGate(switcher: { _ in StudioSwitchResult(profile: nil) }), preferences: StudioPreferences(defaults: UserDefaults(suiteName: name)!))
        store.sync(shopper: Shopper(id: "u_1", name: "Ada", email: "a@b.c"))
        XCTAssertFalse(store.open(.home))
        XCTAssertFalse(store.isInStudio)
    }
}

// MARK: - Slide to confirm

final class SlideToConfirmTests: XCTestCase {
    func testThreshold() {
        let travel = SlideToConfirmMath.travel(trackWidth: 340, knob: 56, padding: 4)
        XCTAssertEqual(travel, 276)
        XCTAssertFalse(SlideToConfirmMath.isComplete(SlideToConfirmMath.progress(offset: travel * 0.5, travel: travel)))
        XCTAssertFalse(SlideToConfirmMath.isComplete(SlideToConfirmMath.progress(offset: travel * 0.84, travel: travel)))
        XCTAssertTrue(SlideToConfirmMath.isComplete(SlideToConfirmMath.progress(offset: travel * 0.86, travel: travel)))
        XCTAssertTrue(SlideToConfirmMath.isComplete(SlideToConfirmMath.progress(offset: travel * 2, travel: travel)))
    }

    func testProgressClampsAndTicksRise() {
        XCTAssertEqual(SlideToConfirmMath.progress(offset: -20, travel: 100), 0)
        XCTAssertEqual(SlideToConfirmMath.progress(offset: 150, travel: 100), 1)
        XCTAssertEqual(SlideToConfirmMath.progress(offset: 10, travel: 0), 0)
        XCTAssertEqual(SlideToConfirmMath.tick(0), 0)
        XCTAssertEqual(SlideToConfirmMath.tick(0.55), 5)
        XCTAssertEqual(SlideToConfirmMath.tick(1), SlideToConfirmMath.tickCount)
        XCTAssertEqual(SlideToConfirmMath.travel(trackWidth: 40, knob: 56, padding: 4), 0)
    }

    /// Checkout's "Slide to pay" idle hint (opt-in `idleHint`): a 2.7 s loop where the knob's two
    /// chevrons light up in turn and the knob nudges ~4 pt right and back, then rests.
    func testIdleHintLoop() {
        XCTAssertEqual(SlideToConfirmMath.hintCycle, 2.7)
        XCTAssertEqual(SlideToConfirmMath.hintTime(0), 0)
        XCTAssertEqual(SlideToConfirmMath.hintTime(2.7 + 0.5), 0.5, accuracy: 1e-9)
        XCTAssertEqual(SlideToConfirmMath.hintTime(-0.5), 2.2, accuracy: 1e-9)
        XCTAssertEqual(SlideToConfirmMath.hintTime(.nan), 0)

        XCTAssertEqual(SlideToConfirmMath.hintNudge(at: 0), 0)
        XCTAssertEqual(SlideToConfirmMath.hintNudge(at: 0.7), SlideToConfirmMath.hintNudgeDistance, accuracy: 0.001)
        XCTAssertEqual(SlideToConfirmMath.hintNudgeDistance, 4)
        XCTAssertEqual(SlideToConfirmMath.hintNudge(at: 1.1), 0)
        XCTAssertEqual(SlideToConfirmMath.hintNudge(at: 2.0), 0, "rests until the loop starts again")
        for step in 0...270 {
            let nudge = SlideToConfirmMath.hintNudge(at: Double(step) / 100)
            XCTAssertGreaterThanOrEqual(nudge, 0)
            XCTAssertLessThanOrEqual(nudge, SlideToConfirmMath.hintNudgeDistance)
        }

        // Left chevron first, then the right one; both rest between glows.
        XCTAssertEqual(SlideToConfirmMath.hintChevron(0, at: 0.35), 1, accuracy: 1e-9)
        XCTAssertEqual(SlideToConfirmMath.hintChevron(1, at: 0.55), 1, accuracy: 1e-9)
        XCTAssertGreaterThan(SlideToConfirmMath.hintChevron(0, at: 0.35), SlideToConfirmMath.hintChevron(1, at: 0.35))
        XCTAssertGreaterThan(SlideToConfirmMath.hintChevron(1, at: 0.6), SlideToConfirmMath.hintChevron(0, at: 0.6))
        XCTAssertEqual(SlideToConfirmMath.hintChevron(0, at: 2.0), SlideToConfirmMath.hintChevronRest)
        XCTAssertEqual(SlideToConfirmMath.hintChevron(1, at: 2.0), SlideToConfirmMath.hintChevronRest)
    }

    /// The opt-in options don't move the defaults every other slider uses.
    func testDefaultsUnchanged() {
        XCTAssertEqual(SlideToConfirmMath.completionThreshold, 0.85)
        XCTAssertEqual(SlideToConfirmMath.tickCount, 10)
    }
}

// MARK: - Quick add and money

final class StudioQuickAddTests: XCTestCase {
    func testMinorUnits() {
        XCTAssertEqual(StudioMoney.minor(from: "45,000", currency: "NGN"), 4_500_000)
        XCTAssertEqual(StudioMoney.minor(from: "12.5", currency: "USD"), 1250)
        XCTAssertEqual(StudioMoney.minor(from: "12,50", currency: "EUR"), 1250)
        XCTAssertEqual(StudioMoney.minor(from: "3000", currency: "JPY"), 3000)
        XCTAssertNil(StudioMoney.minor(from: "", currency: "USD"))
    }

    func testVariantsAndBody() {
        let size = QuickAddOption(name: "Size", values: ["M", "L"])
        let scent = QuickAddOption(name: "Scent", values: ["Oud"])
        let combos = QuickAddBuilder.combinations([size, scent])
        XCTAssertEqual(combos.count, 2)
        let key = QuickAddBuilder.key(combos[0], order: [size, scent])
        XCTAssertEqual(key, "M / Oud")

        let body = QuickAddBuilder.body(title: "Kachi Candle", categorySlug: "home", priceMinor: 4_500_000, options: [size, scent], stock: [key: 3], singleStock: 0, mediaIds: ["med_1"], handle: "kachi")
        XCTAssertEqual(body.options.map(\.name), ["Size", "Scent"])
        XCTAssertEqual(body.variants.count, 2)
        XCTAssertEqual(body.variants[0].sku, "KACHI-KACHI-CANDLE-M-OUD")
        XCTAssertEqual(body.variants[0].initialStock, 3)
        XCTAssertEqual(body.variants[1].initialStock, 0)
        XCTAssertEqual(Set(body.variants.map(\.sku)).count, 2, "SKUs are unique")
        XCTAssertEqual(body.images.first?.mediaId, "med_1")

        let plain = QuickAddBuilder.body(title: "Print", categorySlug: "art", priceMinor: 1000, options: [], stock: [:], singleStock: 5, mediaIds: [], handle: "kachi")
        XCTAssertEqual(plain.options.count, 0)
        XCTAssertEqual(plain.variants.count, 1)
        XCTAssertEqual(plain.variants[0].options, [:])
        XCTAssertEqual(plain.variants[0].initialStock, 5)
    }

    @MainActor
    func testCategoriesThatCouldNotBeLoadedCanBeTriedAgain() async {
        let answer = APIError(status: 500, code: "internal", message: "Yard is having trouble right now. Try again in a moment.")
        let home = WelcomeCategory(slug: "home", name: "Home")
        var answers: [Result<[WelcomeCategory], Error>] = [.failure(answer), .failure(APIError.network(CancellationError())), .success([home])]
        let model = StudioQuickAddModel(fetchCategories: { try answers.removeFirst().get() })
        XCTAssertNil(model.categoriesError, "still loading")

        await model.loadCategories()
        XCTAssertEqual(model.categoriesError, answer.message)
        XCTAssertTrue(model.categories.isEmpty)

        // Closed while it was loading: nothing to tell anyone.
        await model.loadCategories()
        XCTAssertNil(model.categoriesError)

        await model.loadCategories()
        XCTAssertNil(model.categoriesError)
        XCTAssertEqual(model.categories, [home])

        // There already: not asked again.
        await model.loadCategories()
        XCTAssertEqual(model.categories, [home])
        XCTAssertTrue(answers.isEmpty)
    }
}

// MARK: - Batches (Accept all, Decline all, Add all)

final class StudioBatchTests: XCTestCase {
    private func json(_ body: StudioBatchBody) throws -> [String: Any] {
        try XCTUnwrap(try JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: Any])
    }

    func testBodiesLeaveOutIdsAndReasonWhenNotGiven() throws {
        let all = try json(StudioBatchBody(ids: nil, idempotencyKey: "k_12345678"))
        XCTAssertEqual(Set(all.keys), ["idempotencyKey"], "no ids = every waiting item; the server's body is strict")
        XCTAssertEqual(all["idempotencyKey"] as? String, "k_12345678")

        let picked = try json(StudioBatchBody(ids: ["pp_1", "pp_2"], idempotencyKey: "k_12345678"))
        XCTAssertEqual(picked["ids"] as? [String], ["pp_1", "pp_2"])
        XCTAssertNil(picked["reason"])

        let decline = try json(StudioBatchBody(ids: ["pp_1"], reason: "Not our style", idempotencyKey: "k_12345678"))
        XCTAssertEqual(decline["reason"] as? String, "Not our style")

        let empty = try json(StudioBatchBody(ids: [], reason: "", idempotencyKey: "k_12345678"))
        XCTAssertEqual(Set(empty.keys), ["idempotencyKey"], "an empty list or reason is never sent")
    }

    func testFreshKeysFitTheServerRule() {
        let key = StudioBatchKeys.fresh()
        XCTAssertTrue((8...80).contains(key.count))
        XCTAssertNil(key.range(of: "[^A-Za-z0-9_-]", options: .regularExpression))
        XCTAssertNotEqual(key, StudioBatchKeys.fresh())
    }

    func testRetryAfterAnUnseenAnswerReusesTheKey() {
        var keys = StudioBatchKeys()
        var n = 0
        let make: () -> String = { n += 1; return "key\(n)xxxxxxxx" }
        let sig = StudioBatchKeys.signature(action: "accept", ids: nil)

        let first = keys.key(for: sig, make: make)
        keys.settle(APIError(status: 0, code: "network", message: "offline"))
        XCTAssertEqual(keys.key(for: sig, make: make), first, "dropped connection: same key, the server replays")
        keys.settle(APIError(status: 502, code: "http_502", message: "bad gateway"))
        XCTAssertEqual(keys.key(for: sig, make: make), first, "5xx: the batch may have run, same key")

        keys.settle(nil)
        let second = keys.key(for: sig, make: make)
        XCTAssertNotEqual(second, first, "after a clear answer the next tap is a new batch")

        keys.settle(APIError(status: 429, code: "rate_limited", message: "slow down"))
        XCTAssertNotEqual(keys.key(for: sig, make: make), second, "a 4xx never ran: a new key")
    }

    func testAnotherSelectionGetsAnotherKey() {
        var keys = StudioBatchKeys()
        let a = keys.key(for: StudioBatchKeys.signature(action: "accept", ids: ["b", "a"]))
        keys.settle(APIError(status: 0, code: "network", message: "offline"))
        XCTAssertEqual(keys.key(for: StudioBatchKeys.signature(action: "accept", ids: ["a", "b"])), a, "order of the selection doesn't matter")
        XCTAssertNotEqual(keys.key(for: StudioBatchKeys.signature(action: "accept", ids: ["a"])), a)
        XCTAssertNotEqual(StudioBatchKeys.signature(action: "accept", ids: nil), StudioBatchKeys.signature(action: "decline", ids: nil))
    }

    func testDecodesAcceptedSkippedAndReplayed() throws {
        let r = try JSONDecoder().decode(StudioBatchResult.self, from: Data("""
        { "accepted": ["pp_1", "pp_2"],
          "skipped": [ { "id": "pp_3", "reason": "The product changed since Yard suggested this. Open it to review the changes first." },
                       { "id": "pp_4", "reason": "SKU KS-01 is already used." },
                       { "reason": "no id" } ],
          "replayed": true }
        """.utf8))
        XCTAssertEqual(r.accepted, ["pp_1", "pp_2"])
        XCTAssertEqual(r.skipped.map(\.id), ["pp_3", "pp_4"], "a row without an id is dropped, not the whole answer")
        XCTAssertEqual(r.reasons["pp_4"], "SKU KS-01 is already used.")
        XCTAssertTrue(r.replayed)

        let plain = try JSONDecoder().decode(StudioBatchResult.self, from: Data(#"{ "accepted": [], "skipped": [] }"#.utf8))
        XCTAssertFalse(plain.replayed)
        XCTAssertTrue(plain.skipped.isEmpty)
    }

    func testWebsiteAddAllDecodesTheRefreshedListAndTheBatch() throws {
        let r = try JSONDecoder().decode(StudioWebsiteBatchResult.self, from: Data("""
        { "items": [ { "id": "sp_2", "title": "Oud candle", "images": [], "currency": "NGN", "sizes": [], "status": "new", "taken": false, "error": "The photos couldn't be copied." } ],
          "count": 1, "mayAdd": true, "site": "kachi.com", "currency": "NGN",
          "accepted": ["sp_1"], "skipped": [ { "id": "sp_2", "reason": "The photos couldn't be copied." } ] }
        """.utf8))
        XCTAssertEqual(r.pieces.count, 1)
        XCTAssertEqual(r.pieces.items.first?.error, "The photos couldn't be copied.")
        XCTAssertEqual(r.batch.accepted, ["sp_1"])
        XCTAssertEqual(r.batch.skipped, [StudioBatchSkip(id: "sp_2", reason: "The photos couldn't be copied.")])
        XCTAssertFalse(r.batch.replayed)
    }

    func testDecodesPendingSuggestions() throws {
        let list = try JSONDecoder().decode(StudioProposalList.self, from: Data("""
        { "items": [ { "id": "pp_1", "kind": "new", "status": "pending", "title": "Oud candle", "cover": "/api/media/med_1?as=brand", "fields": ["title"], "createdAt": "2026-11-20T10:00:00.000Z" },
                     { "id": "pp_2", "kind": "edit", "status": "pending", "title": "Linen throw", "cover": null, "fields": [], "createdAt": "2026-11-20T10:00:00.000Z" } ],
          "total": 2, "counts": { "pending": 2, "accepted": 0, "declined": 0, "withdrawn": 0, "superseded": 0 }, "nextOffset": null }
        """.utf8))
        XCTAssertEqual(list.pending.map(\.id), ["pp_1", "pp_2"])
        XCTAssertEqual(list.pendingCount, 2)
        XCTAssertTrue(list.items[0].isNew)
        XCTAssertNotNil(list.items[0].coverURL)
        XCTAssertNil(list.items[1].coverURL)
    }

    func testCopy() {
        XCTAssertEqual(StudioBatchCopy.preparedLine(12, allNew: true), "Yard prepared 12 products for you. Accept all in one tap")
        XCTAssertEqual(StudioBatchCopy.preparedLine(1, allNew: true), "Yard prepared 1 product for you. Accept it in one tap")
        XCTAssertEqual(StudioBatchCopy.preparedLine(3, allNew: false), "Yard has 3 suggestions for you. Accept all in one tap")
        XCTAssertEqual(StudioBatchCopy.acceptAll(5), "Accept all (5)")
        XCTAssertEqual(StudioBatchCopy.addAll(8), "Add all (8)")
        let mixed = StudioBatchResult(accepted: ["a", "b"], skipped: [StudioBatchSkip(id: "c", reason: "x")])
        XCTAssertEqual(StudioBatchCopy.result("Accepted", mixed), "Accepted 2. 1 needs a look below.")
        XCTAssertEqual(StudioBatchCopy.result("Added", StudioBatchResult(accepted: [], skipped: [StudioBatchSkip(id: "c", reason: "x"), StudioBatchSkip(id: "d", reason: "y")])), "Nothing added. 2 need a look below.")
        XCTAssertEqual(StudioBatchCopy.result("Declined", StudioBatchResult(accepted: ["a"], skipped: [])), "Declined 1.")
    }
}

// MARK: - Notification switches

final class StudioNotificationPrefsTests: XCTestCase {
    private func sent(_ prefs: StudioPushPrefsEnvelope) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(prefs)) as? [String: Any])
    }

    func testAnOlderServerHasNoEmailSwitch() throws {
        var prefs = try decode(StudioPushPrefsEnvelope.self, #"{"push":{"orders":true,"messages":false,"lowStock":true,"payouts":true}}"#)
        XCTAssertNil(prefs.push.ordersEmail)
        prefs.push.orders = false
        let json = try sent(prefs)
        XCTAssertEqual(Set(json.keys), ["push"])
        let push = try XCTUnwrap(json["push"] as? [String: Bool])
        XCTAssertEqual(push, ["orders": false, "messages": false, "lowStock": true, "payouts": true], "its body is strict: nothing it doesn't know")
    }

    func testTheEmailSwitchInsidePush() throws {
        var prefs = try decode(StudioPushPrefsEnvelope.self, #"{"push":{"orders":true,"messages":true,"lowStock":true,"payouts":true,"ordersEmail":false}}"#)
        XCTAssertEqual(prefs.push.ordersEmail, false)
        XCTAssertFalse(prefs.push.emailsOrders)
        prefs.push.emailsOrders = true
        let json = try sent(prefs)
        XCTAssertEqual(Set(json.keys), ["push"])
        XCTAssertEqual((json["push"] as? [String: Bool])?["ordersEmail"], true)
    }

    func testTheEmailSwitchNextToPush() throws {
        var prefs = try decode(StudioPushPrefsEnvelope.self, #"{"push":{"orders":true,"messages":true,"lowStock":true,"payouts":true},"ordersEmail":true}"#)
        XCTAssertEqual(prefs.push.ordersEmail, true)
        prefs.push.emailsOrders = false
        let json = try sent(prefs)
        XCTAssertEqual(json["ordersEmail"] as? Bool, false, "it goes back to where it came from")
        XCTAssertNil((json["push"] as? [String: Bool])?["ordersEmail"])
    }
}
