import Foundation

/// The admin endpoints. Admin uses its own session cookie (`yard_a`, SameSite=Strict, set by
/// password + authenticator sign-in), separate from the shopper (`yard_s`) and brand (`yard_b`)
/// sessions. Requests are built by `APIClient.shared` (same `X-Yard-Client: 2`, Origin and JSON
/// headers) but sent through Admin's own `session`: an ephemeral URLSession whose cookie jar is in
/// memory only and which has no URL cache. So the admin cookie is never written to disk (it is not
/// in `HTTPCookieStorage.shared`) and no admin response is cached; Admin asks for sign-in again
/// after the app restarts. Each request is marked as a first-party request to the Yard site so
/// the strict cookie is sent.
enum AdminAPI {
    private static var api: APIClient { APIClient.shared }

    /// Admin's transport configuration: ephemeral (its cookie jar is in memory only, never
    /// `HTTPCookieStorage.shared`), no URLCache, always from the network.
    private static let configuration: URLSessionConfiguration = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieAcceptPolicy = .always
        config.httpShouldSetCookies = true
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 60
        config.waitsForConnectivity = false
        return config
    }()

    static let session = URLSession(configuration: configuration)

    /// Admin's cookie jar: the one the session itself uses (ephemeral, in memory only).
    static var cookies: HTTPCookieStorage? { session.configuration.httpCookieStorage }

    /// Deletes the admin session cookie (`yard_a` / `__Host-yard_a`) locally, from Admin's jar and
    /// from the shared jar (where builds before this one kept it). Every other cookie stays.
    static func forgetSessionCookie() {
        if let cookies { YardCookies.delete(named: YardCookies.adminNames, from: cookies) }
        YardCookies.delete(named: YardCookies.adminNames, from: HTTPCookieStorage.shared)
    }

    /// One path segment: percent-encodes everything outside the path characters, `/` included, so
    /// an id can never reach another endpoint.
    static func pathSegment(_ id: String) -> String {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "/?#%")
        return id.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
    }

    // MARK: Transport

    static func request<T: Decodable>(_ method: HTTPMethod, _ path: String, query: [URLQueryItem] = [], body: (any Encodable)? = nil, as type: T.Type = T.self) async throws -> T {
        let raw = try await data(method, path, query: query, body: body)
        let payload = raw.isEmpty ? Data("{}".utf8) : raw
        do {
            return try api.decoder.decode(T.self, from: payload)
        } catch {
            throw APIError.decoding(error)
        }
    }

    static func send(_ method: HTTPMethod, _ path: String, query: [URLQueryItem] = [], body: (any Encodable)? = nil) async throws {
        _ = try await data(method, path, query: query, body: body)
    }

    private static func data(_ method: HTTPMethod, _ path: String, query: [URLQueryItem], body: (any Encodable)?) async throws -> Data {
        var request = try api.makeRequest(method, path, query: query, body: body)
        request.mainDocumentURL = Config.baseURL
        request.cachePolicy = .reloadIgnoringLocalCacheData
        _ = await api.attest(&request)
        let watched = QualityRecorder.shared.watch(request)
        let result: (Data, URLResponse)
        do {
            result = try await session.data(for: request)
        } catch {
            watched?.failed(error)
            throw APIError.network(error)
        }
        watched?.answered(result.1)
        guard let http = result.1 as? HTTPURLResponse else {
            throw APIError(status: 0, code: "network", message: "We couldn't reach Yard. Try again.")
        }
        guard (200..<300).contains(http.statusCode) else {
            throw APIClient.error(status: http.statusCode, data: result.0)
        }
        return result.0
    }

    private static func escaped(_ id: String) -> String {
        pathSegment(id)
    }

    // MARK: Session

    /// GET /api/session › admin (nil when no admin session is open on this device).
    static func currentAdmin() async throws -> AdminProfile? {
        try await request(.get, "/api/session", as: AdminSessionSnapshot.self).admin
    }

    /// POST /api/auth/admin/app-exchange { code, verifier } → `{ status: "signed_in", actor: "admin", profile }`
    /// and the `yard_a` cookie (the website sign-in's hand-off, AdminHandoff). 400 `invalid_code` otherwise.
    static func exchange(code: String, verifier: String) async throws -> AdminExchangeResult {
        try await request(.post, AdminHandoff.exchangePath, body: AdminExchangeBody(code: code, verifier: verifier), as: AdminExchangeResult.self)
    }

    /// POST /api/auth/reauth?as=admin { code }: a fresh authenticator code for money and claim actions.
    static func reauth(code: String) async throws {
        try await send(.post, "/api/auth/reauth", query: [URLQueryItem(name: "as", value: "admin")], body: ["code": code])
    }

    /// POST /api/auth/sign-out?actor=admin (the shopper and brand sessions stay), then deletes the
    /// admin cookie locally whatever the server answered (offline, 5xx, …).
    static func signOut() async {
        try? await send(.post, "/api/auth/sign-out", query: [URLQueryItem(name: "actor", value: "admin")])
        forgetSessionCookie()
    }

    // MARK: Home

    static func queueCounts() async throws -> AdminQueueCounts {
        try await request(.get, "/api/admin/queues/counts", as: AdminQueueCounts.self)
    }

    static func overview() async throws -> AdminOverview {
        try await request(.get, "/api/admin/overview", as: AdminOverview.self)
    }

    /// GET /api/admin/finance/overview (owner and finance): Home reads its payout queue, the total
    /// of payouts waiting for an approval (not the length of one page).
    static func financeOverview() async throws -> AdminFinanceOverview {
        try await request(.get, "/api/admin/finance/overview", as: AdminFinanceOverview.self)
    }

    // MARK: Founding brands

    static func foundingBrands(cursor: String?) async throws -> AdminFoundingPage {
        var query = [URLQueryItem(name: "limit", value: "50")]
        if let cursor { query.append(URLQueryItem(name: "cursor", value: cursor)) }
        return try await request(.get, "/api/admin/founding-brands", query: query, as: AdminFoundingPage.self)
    }

    static func foundingBrand(_ id: String) async throws -> AdminFoundingBrand {
        try await request(.get, "/api/admin/founding-brands/\(escaped(id))", as: AdminFoundingEnvelope.self).brand
    }

    static func handleStatus(_ handle: String) async throws -> AdminHandleStatus {
        try await request(.get, "/api/admin/founding-brands/handle", query: [URLQueryItem(name: "handle", value: handle)], as: AdminHandleStatus.self)
    }

    static func createFounding(_ body: AdminFoundingCreateBody) async throws -> AdminFoundingBrand {
        try await request(.post, "/api/admin/founding-brands", body: body, as: AdminFoundingEnvelope.self).brand
    }

    static func updateFounding(_ id: String, _ body: AdminFoundingPatchBody) async throws {
        try await send(.patch, "/api/admin/founding-brands/\(escaped(id))", body: body)
    }

    /// POST /api/uploads?as=admin&purpose=storefront_cover&brandId= (multipart, one `file`): the logo or banner of a founding brand.
    static func uploadBrandImage(brandId: String, jpeg: Data) async throws -> String {
        let boundary = "YardBoundary-\(UUID().uuidString)"
        var request = try api.makeRequest(.post, "/api/uploads", query: [
            URLQueryItem(name: "as", value: "admin"),
            URLQueryItem(name: "purpose", value: "storefront_cover"),
            URLQueryItem(name: "brandId", value: brandId),
        ], body: nil)
        request.mainDocumentURL = Config.baseURL
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let body = ProfilePhotoAPI.multipartBody(jpeg: jpeg, boundary: boundary)
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.setValue(String(body.count), forHTTPHeaderField: "Content-Length")
        request.timeoutInterval = 90
        let watched = QualityRecorder.shared.watch(request)
        let result: (Data, URLResponse)
        do {
            result = try await session.upload(for: request, from: body)
        } catch {
            watched?.failed(error)
            throw APIError.network(error)
        }
        watched?.answered(result.1)
        guard let http = result.1 as? HTTPURLResponse else {
            throw APIError(status: 0, code: "network", message: "We couldn't reach Yard. Try again.")
        }
        guard (200..<300).contains(http.statusCode) else {
            throw APIClient.error(status: http.statusCode, data: result.0)
        }
        do {
            return try api.decoder.decode(StudioUploadResult.self, from: result.0).media.id
        } catch {
            throw APIError.decoding(error)
        }
    }

    static func issueClaimLink(brandId: String, email: String, key: String) async throws -> AdminClaimLinkResult {
        try await request(.post, "/api/admin/founding-brands/\(escaped(brandId))/claim-link", body: AdminClaimLinkBody(email: email, idempotencyKey: key), as: AdminClaimLinkResult.self)
    }

    static func revokeClaimLink(brandId: String) async throws {
        try await send(.delete, "/api/admin/founding-brands/\(escaped(brandId))/claim-link")
    }

    // MARK: From website

    static func startWebsiteScan(url: String) async throws -> AdminWebsiteScan {
        try await request(.post, "/api/admin/founding-brands/from-website", body: AdminWebsiteScanBody(url: url), as: AdminWebsiteScan.self)
    }

    static func websiteScan(_ importId: String) async throws -> AdminWebsiteScan {
        try await request(.get, "/api/admin/founding-brands/from-website/\(escaped(importId))", as: AdminWebsiteScan.self)
    }

    static func createFromWebsite(_ importId: String, _ body: AdminWebsiteCreateBody) async throws -> AdminWebsiteScan {
        try await request(.post, "/api/admin/founding-brands/from-website/\(escaped(importId))/create", body: body, as: AdminWebsiteScan.self)
    }

    // MARK: Payouts

    static func payouts(statuses: [String], before: String?) async throws -> AdminPayoutsPage {
        var query = statuses.map { URLQueryItem(name: "status", value: $0) }
        query.append(URLQueryItem(name: "limit", value: "100"))
        if let before { query.append(URLQueryItem(name: "before", value: before)) }
        return try await request(.get, "/api/admin/finance/payouts", query: query, as: AdminPayoutsPage.self)
    }

    static func payout(_ id: String) async throws -> AdminPayoutDetail {
        try await request(.get, "/api/admin/finance/payouts/\(escaped(id))", as: AdminPayoutDetail.self)
    }

    /// Records an approval (first or second). It does not send money: sending is a separate batch
    /// run on the website (Admin › Finance), which the app does not offer.
    static func approvePayout(_ id: String, note: String?) async throws -> AdminPayout {
        try await request(.post, "/api/admin/finance/payouts/\(escaped(id))/approve", body: AdminApproveBody(note: note), as: AdminPayoutEnvelope.self).payout
    }

    static func rejectPayout(_ id: String, reason: String) async throws -> AdminPayout {
        try await request(.post, "/api/admin/finance/payouts/\(escaped(id))/reject", body: AdminRejectBody(reason: reason), as: AdminPayoutEnvelope.self).payout
    }

    // MARK: Brand review

    static func onboardings() async throws -> [AdminOnboarding] {
        try await request(.get, "/api/admin/catalog/onboardings", query: [URLQueryItem(name: "limit", value: "100")], as: AdminOnboardingList.self).onboardings
    }

    static func reviewOnboarding(_ id: String, approve: Bool, note: String?) async throws {
        try await send(.post, "/api/admin/catalog/onboardings/\(escaped(id))/review", body: AdminReviewBody(decision: approve ? "approve" : "reject", note: note))
    }

    /// POST /api/admin/decisions/set-brand-status { id, status: "restricted", reason }.
    static func restrictBrand(_ brandId: String, reason: String) async throws {
        try await send(.post, "/api/admin/decisions/set-brand-status", body: AdminBrandStatusBody(id: brandId, reason: reason, status: "restricted"))
    }

    // MARK: Support

    static func supportCases(filter: String) async throws -> AdminSupportList {
        try await request(.get, "/api/admin/support", query: [URLQueryItem(name: "filter", value: filter)], as: AdminSupportList.self)
    }

    static func supportCase(_ id: String) async throws -> AdminSupportCase {
        try await request(.get, "/api/admin/support/\(escaped(id))", as: AdminSupportCaseEnvelope.self).supportCase
    }

    static func supportThread(_ id: String) async throws -> StudioThread {
        try await request(.get, "/api/admin/support/\(escaped(id))/messages", query: [URLQueryItem(name: "limit", value: "50")], as: StudioThread.self)
    }

    static func supportReply(_ id: String, text: String, clientId: String) async throws -> InboxMessage? {
        try await request(.post, "/api/admin/support/\(escaped(id))/messages", body: AdminSupportSendBody(clientId: clientId, body: text), as: StudioSendResult.self).message
    }

    static func supportRead(_ id: String, upToSeq: Int) async {
        try? await send(.post, "/api/admin/support/\(escaped(id))/read", body: StudioReadBody(upToSeq: upToSeq))
    }

    static func setSupportStatus(_ id: String, resolved: Bool) async throws -> AdminSupportCase {
        try await request(.patch, "/api/admin/support/\(escaped(id))", body: AdminSupportPatchBody(status: resolved ? "resolved" : "open"), as: AdminSupportCaseEnvelope.self).supportCase
    }

    // MARK: Users

    static func users(query q: String) async throws -> [AdminUser] {
        var query = [URLQueryItem(name: "limit", value: "50")]
        let trimmed = q.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { query.append(URLQueryItem(name: "q", value: trimmed)) }
        return try await request(.get, "/api/admin/users", query: query, as: AdminUsersPage.self).items
    }

    static func signInHelp(_ userId: String) async throws -> AdminSignInHelp {
        try await request(.get, "/api/admin/users/\(escaped(userId))/sign-in", as: AdminSignInHelp.self)
    }

    static func sendPasswordReset(_ userId: String, key: String) async throws -> AdminResetResult {
        try await request(.post, "/api/admin/users/\(escaped(userId))/password-reset", body: AdminKeyBody(idempotencyKey: key), as: AdminResetResult.self)
    }
}
