import Foundation
import CoreImage
import CoreImage.CIFilterBuiltins
import UIKit

// Admin mode (Yard staff) inside Studio. Shapes mirror the website's admin API
// (src/app/api/admin/**, src/lib/api/contracts/{founding,from-website,imports,payouts,support,admin}.ts).
// Only the fields a screen uses; everything the server may omit is optional.

// MARK: - Session

/// GET /api/session › admin, and the `profile` of an admin sign-in.
struct AdminProfile: Decodable, Hashable, Sendable {
    let id: String
    let name: String
    let role: String
    let permissions: [String]
    let demo: Bool?
}

/// GET /api/session, reading only the admin part (the shopper part is SessionStore's).
struct AdminSessionSnapshot: Decodable, Sendable {
    let admin: AdminProfile?
}

/// POST /api/auth/admin/app-exchange { code, verifier }.
struct AdminExchangeBody: Encodable, Sendable {
    let code: String
    let verifier: String
}

/// → 200 `{ status: "signed_in", actor: "admin", profile }`.
struct AdminExchangeResult: Decodable, Sendable {
    let status: String?
    let actor: String?
    let profile: AdminProfile?
}

// MARK: - Pages and permissions

/// The Admin pages. Each shows only when the admin's role permits it (the server still enforces).
enum AdminPage: String, CaseIterable, Identifiable, Hashable, Sendable {
    case home
    case onboard
    case payouts
    case review
    case support
    case users

    var id: String { rawValue }

    var title: String {
        switch self {
        case .home: return "Home"
        case .onboard: return "Onboard brands"
        case .payouts: return "Payouts"
        case .review: return "Brand review"
        case .support: return "Support"
        case .users: return "Users"
        }
    }

    var systemImage: String {
        switch self {
        case .home: return "house"
        case .onboard: return "storefront"
        case .payouts: return "banknote"
        case .review: return "checkmark.seal"
        case .support: return "lifepreserver"
        case .users: return "person.2"
        }
    }

    /// Roles that see Admin › Finance (lib/permissions.ts ADMIN_FINANCE_ROLES).
    static let financeRoles: Set<String> = ["owner", "finance"]

    /// Whether `role` with `permissions` may open this page (lib/permissions.ts, the route guards).
    func isAllowed(role: String, permissions: [String]) -> Bool {
        let has = Set(permissions)
        switch self {
        case .home: return true
        case .onboard: return has.contains("brands.founding")
        case .payouts: return Self.financeRoles.contains(role)
        case .review: return has.contains("brands.restrict")
        case .support: return has.contains("support.manage")
        case .users: return has.contains("abuse.view")
        }
    }

    /// The pages this admin sees, in menu order.
    static func visible(role: String, permissions: [String]) -> [AdminPage] {
        allCases.filter { $0.isAllowed(role: role, permissions: permissions) }
    }

    static func visible(for profile: AdminProfile?) -> [AdminPage] {
        guard let profile else { return [] }
        return visible(role: profile.role, permissions: profile.permissions)
    }
}

/// The floating tab bar's tabs: Home, up to three of the role's queues, and Me. Never a Studio or
/// Shop item (Admin has no switch).
enum AdminTab: String, CaseIterable, Identifiable, Hashable, Sendable {
    case home
    case payouts
    case review
    case support
    case users
    case me

    var id: String { rawValue }

    /// The tab that holds `page`; nil for a page that is never a tab (Onboard brands).
    init?(page: AdminPage) {
        switch page {
        case .home: self = .home
        case .payouts: self = .payouts
        case .review: self = .review
        case .support: self = .support
        case .users: self = .users
        case .onboard: return nil
        }
    }

    /// The page a tab shows (Me is a page of its own).
    var page: AdminPage? {
        switch self {
        case .home: return .home
        case .payouts: return .payouts
        case .review: return .review
        case .support: return .support
        case .users: return .users
        case .me: return nil
        }
    }

    /// The page's own title (the tab's accessibility label).
    var title: String {
        switch self {
        case .home: return "Home"
        case .payouts: return "Payouts"
        case .review: return "Brand review"
        case .support: return "Support"
        case .users: return "Users"
        case .me: return "Me"
        }
    }

    var systemImage: String {
        switch self {
        case .home: return "house"
        case .payouts: return "banknote"
        case .review: return "checkmark.seal"
        case .support: return "lifepreserver"
        case .users: return "person.2"
        case .me: return "person"
        }
    }

    var selectedSystemImage: String {
        switch self {
        case .home: return "house.fill"
        case .payouts: return "banknote.fill"
        case .review: return "checkmark.seal.fill"
        case .support: return "lifepreserver.fill"
        case .users: return "person.2.fill"
        case .me: return "person.fill"
        }
    }

    /// The queue tabs, in bar order.
    static let queueTabs: [AdminTab] = [.payouts, .review, .support, .users]

    /// Home, the first three queue tabs the role's pages allow, then Me: at most five.
    static func tabs(for pages: [AdminPage]) -> [AdminTab] {
        let queues = queueTabs.filter { tab in tab.page.map { pages.contains($0) } ?? false }
        return [.home] + Array(queues.prefix(3)) + [.me]
    }

    /// The tab that opens `page` when it is one of `tabs`; nil means push the page instead.
    static func destination(for page: AdminPage, in tabs: [AdminTab]) -> AdminTab? {
        guard let tab = AdminTab(page: page), tabs.contains(tab) else { return nil }
        return tab
    }

    /// Me's Tools: the role's pages that are not tabs (Home aside).
    static func meTools(pages: [AdminPage], tabs: [AdminTab]) -> [AdminPage] {
        pages.filter { page in
            guard page != .home else { return false }
            return destination(for: page, in: tabs) == nil
        }
    }
}

/// Plain labels for the admin roles (lib/permissions.ts adminRoleLabels).
enum AdminRoleLabel {
    static func label(_ role: String) -> String {
        switch role {
        case "owner": return "Owner"
        case "finance": return "Finance"
        case "trust_safety": return "Trust & safety"
        case "support": return "Support"
        case "ads_ops": return "Ads operations"
        case "engineering": return "Engineering"
        default: return role.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }
}

// MARK: - Re-confirmation

/// A 403 asking for a fresh authenticator code (`fields.reauth = "required"`).
enum AdminReauth {
    static func isRequired(_ error: Error) -> Bool {
        guard let api = error as? APIError else { return false }
        return api.status == 403 && api.fields["reauth"] == "required"
    }

    /// "123 456" → "123456"; nil unless six digits.
    static func normalizedCode(_ text: String) -> String? {
        let digits = text.filter { $0.isNumber && $0.isASCII }
        return digits.count == 6 ? digits : nil
    }
}

// MARK: - Home

/// GET /api/admin/queues/counts: only the queues the role may see are present.
struct AdminQueueCounts: Decodable, Sendable {
    let messages: Int?
    let content: Int?
    let places: Int?
    let charts: Int?
    let delivery: Int?
    let abuse: Int?
    let support: Int?
    let golive: Int?
}

/// GET /api/admin/overview (abuse.view).
struct AdminOverview: Decodable, Sendable {
    struct Accounts: Decodable, Sendable { let total: Int; let today: Int }
    struct Brands: Decodable, Sendable { let listed: Int; let pendingReview: Int; let total: Int }
    struct Orders: Decodable, Sendable { let total: Int; let last30: Int; let paid30: Int }
    struct Sales: Decodable, Sendable, Equatable { let currency: String; let minor: Int }
    struct Day: Decodable, Sendable { let day: String; let signups: Int; let orders: Int }
    /// Paid sales of one UTC day in one currency (the same sales as `sales30`).
    struct SalesDay: Decodable, Sendable, Equatable { let day: String; let currency: String; let minor: Int }
    let accounts: Accounts
    let brands: Brands
    let orders: Orders
    let sales30: [Sales]
    let daily: [Day]
    /// Paid sales per UTC day and currency for the same 30 days; a day with no sales may be absent.
    /// nil from a server older than this field (Home then keeps the 30-day total only).
    let salesDaily: [SalesDay]?

    /// Today (UTC) is the last point of the 30-day series.
    var today: Day? { daily.last }
}

/// GET /api/admin/finance/overview (owner and finance), reading only the payout queue: one row per
/// status and currency with how many payouts are in it.
struct AdminFinanceOverview: Decodable, Sendable {
    struct QueueRow: Decodable, Sendable, Equatable { let status: String; let currency: String; let n: Int }
    let payoutQueue: [QueueRow]
}

/// The queue counts behind Admin Home's card, rows and the tab bar's badges. nil means the role
/// can't read that queue (or it didn't load). Memory only; cleared on sign-out and session end.
struct AdminQueueSnapshot: Equatable, Sendable {
    var payoutsWaiting: Int? = nil
    var brandsWaiting: Int? = nil
    var supportUnread: Int? = nil
    var deliveryProblems: Int? = nil
    var claimedNotLive: Int? = nil

    /// True when the role reads at least one queue (so "All caught up" means something).
    var readsAnyQueue: Bool {
        [payoutsWaiting, brandsWaiting, supportUnread, deliveryProblems, claimedNotLive].contains { $0 != nil }
    }

    /// The count on a tab's badge (0 hides it): payouts waiting, brands waiting, unread support.
    func badge(for tab: AdminTab) -> Int {
        let count: Int?
        switch tab {
        case .payouts: count = payoutsWaiting
        case .review: count = brandsWaiting
        case .support: count = supportUnread
        case .home, .users, .me: count = nil
        }
        return max(0, count ?? 0)
    }
}

// MARK: - Founding brands

struct AdminMediaRef: Decodable, Hashable, Sendable {
    let mediaId: String
    let src: String
}

struct AdminClaimLink: Decodable, Hashable, Sendable {
    let id: String
    let email: String
    /// pending | expired
    let status: String
    let createdAt: String
    let expiresAt: String
}

/// One founding brand (FoundingBrandRow).
struct AdminFoundingBrand: Decodable, Hashable, Sendable, Identifiable {
    struct Products: Decodable, Hashable, Sendable { let total: Int; let published: Int }
    struct Person: Decodable, Hashable, Sendable { let id: String; let name: String }
    let id: String
    let handle: String
    let name: String
    let city: String
    let country: String
    let currency: String
    let logo: AdminMediaRef?
    let banner: AdminMediaRef?
    /// unclaimed | claimed
    let claimStatus: String
    /// setting_up | link_sent | claimed | live
    let status: String
    let claimedAt: String?
    let claimedBy: Person?
    let products: Products?
    let claimLink: AdminClaimLink?

    var initials: String {
        let letters = name.split(separator: " ").prefix(2).compactMap { $0.first }.map { String($0) }.joined()
        return letters.isEmpty ? "?" : letters.uppercased()
    }
}

struct AdminFoundingPage: Decodable, Sendable {
    let items: [AdminFoundingBrand]
    let nextCursor: String?
}

struct AdminFoundingEnvelope: Decodable, Sendable {
    let brand: AdminFoundingBrand
}

/// What a founding brand's row says about its claim, and the one claim action it offers.
struct AdminClaimState: Equatable, Sendable {
    enum Style: Equatable, Sendable { case neutral, attention, success, danger, violet }

    let label: String
    let style: Style
    let detail: String
    /// nil once claimed (nothing left to send).
    let actionTitle: String?

    /// Maps the server's derived status and the pending link (src/components/admin/marketplace/founding-detail.tsx).
    static func of(status: String, claimStatus: String, link: AdminClaimLink?) -> AdminClaimState {
        if claimStatus == "claimed" || status == "claimed" || status == "live" {
            return AdminClaimState(
                label: status == "live" ? "Live" : "Claimed",
                style: status == "live" ? .success : .violet,
                detail: status == "live" ? "Claimed and published. It takes orders." : "Claimed. It takes orders once its storefront is published.",
                actionTitle: nil
            )
        }
        if let link {
            if link.status == "expired" {
                return AdminClaimState(label: "Link expired", style: .danger, detail: "The link to \(link.email) expired. Send a new one.", actionTitle: "New link")
            }
            return AdminClaimState(label: "Link sent", style: .attention, detail: "Waiting for \(link.email) to claim it.", actionTitle: "Resend")
        }
        return AdminClaimState(label: "Setting up", style: .neutral, detail: "No claim link is out yet.", actionTitle: "Send claim link")
    }
}

/// POST /api/admin/founding-brands/{id}/claim-link → { url, link, created }.
struct AdminClaimLinkResult: Decodable, Sendable {
    let url: String
    let link: AdminClaimLink
    let created: Bool
}

struct AdminClaimLinkBody: Encodable, Sendable {
    let email: String
    let idempotencyKey: String
}

/// GET /api/admin/founding-brands/handle → { handle, status, available, message }.
struct AdminHandleStatus: Decodable, Sendable {
    let handle: String
    let available: Bool
    let message: String?
}

/// POST /api/admin/founding-brands (and `brand` inside from-website create).
struct AdminFoundingCreateBody: Encodable, Sendable {
    let name: String
    let handle: String
    let category: String
    let city: String
    let country: String
    let currency: String
    let story: String?
    let instagram: String?
    let tiktok: String?
    let idempotencyKey: String
}

struct AdminFoundingPatchBody: Encodable, Sendable {
    var logoMediaId: String?
    var bannerMediaId: String?
}

/// Handles the way onboarding makes them: lowercase letters, numbers and single hyphens, 3–30.
enum AdminHandle {
    static func slug(from name: String) -> String {
        let folded = name.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "en_US_POSIX")).lowercased()
        var out = ""
        var dash = false
        for ch in folded {
            if ch.isASCII && (ch.isLetter || ch.isNumber) {
                out.append(ch)
                dash = false
            } else if !out.isEmpty && !dash {
                out.append("-")
                dash = true
            }
        }
        while out.hasSuffix("-") { out.removeLast() }
        var cut = String(out.prefix(30))
        while cut.hasSuffix("-") { cut.removeLast() }
        return cut
    }

    /// The server's own rule (contracts/founding.ts `handle`); nil when it passes.
    static func problem(_ handle: String) -> String? {
        if handle.count < 3 { return "Use at least 3 characters." }
        if handle.count > 30 { return "Use 30 characters or fewer." }
        let parts = handle.split(separator: "-", omittingEmptySubsequences: false)
        let ok = parts.allSatisfy { part in !part.isEmpty && part.allSatisfy { $0.isASCII && ($0.isLowercase || $0.isNumber) } }
        return ok ? nil : "Use lowercase letters, numbers and single hyphens."
    }
}

/// Yard's markets (src/config/markets.ts): the countries a founding brand can be in, with their currency.
enum AdminMarkets {
    struct Country: Hashable, Sendable, Identifiable {
        let code: String
        let name: String
        let currency: String
        var id: String { code }
    }

    static let countries: [Country] = [
        Country(code: "NG", name: "Nigeria", currency: "NGN"),
        Country(code: "GH", name: "Ghana", currency: "GHS"),
        Country(code: "KE", name: "Kenya", currency: "KES"),
        Country(code: "ZA", name: "South Africa", currency: "ZAR"),
        Country(code: "GB", name: "United Kingdom", currency: "GBP"),
        Country(code: "FR", name: "France", currency: "EUR"),
        Country(code: "DE", name: "Germany", currency: "EUR"),
        Country(code: "US", name: "United States", currency: "USD"),
        Country(code: "MX", name: "Mexico", currency: "MXN"),
        Country(code: "JP", name: "Japan", currency: "JPY"),
        Country(code: "KR", name: "South Korea", currency: "KRW"),
    ]

    static let currencies: [String] = ["NGN", "USD", "GBP", "EUR", "GHS", "KES", "ZAR", "JPY", "KRW", "MXN"]

    static func country(_ code: String?) -> Country? {
        countries.first { $0.code == code }
    }
}

// MARK: - Create from website

struct AdminWebsiteScanBody: Encodable, Sendable {
    let url: String
    let consent: Bool = true
}

/// GET/POST …/from-website → { import, suggestion, duplicates, created }.
struct AdminWebsiteScan: Decodable, Sendable {
    struct Progress: Decodable, Sendable {
        let phase: String?
        let pagesFetched: Int?
        let productsFound: Int?
        let note: String?
    }

    struct Category: Decodable, Hashable, Sendable {
        let slug: String
        let name: String
    }

    struct Option: Decodable, Hashable, Sendable {
        struct Value: Decodable, Hashable, Sendable { let value: String }
        let name: String
        let values: [Value]
    }

    struct Product: Decodable, Hashable, Sendable, Identifiable {
        let key: String
        let title: String
        let priceMinor: Int?
        let currency: String?
        let images: [String]?
        let options: [Option]?
        let categorySlug: String?
        let subcategory: String?
        let duplicate: Duplicate?
        var id: String { key }

        struct Duplicate: Decodable, Hashable, Sendable { let reason: String }

        /// The size values in order, when the product has a Size option.
        var sizes: [String] {
            guard let option = options?.first(where: { $0.name.lowercased().contains("size") }) else { return [] }
            return option.values.map(\.value).filter { !$0.isEmpty }
        }
    }

    struct Import: Decodable, Sendable {
        let id: String
        /// scanning | scanned | importing | done | failed
        let status: String
        let products: Int?
        let progress: Progress?
        let error: String?
        let warnings: [String]?
        let found: [Product]?
        let categories: [Category]?
    }

    struct Suggestion: Decodable, Sendable {
        let name: String
        let handle: String
        let handleAvailable: Bool?
        let category: String?
        let city: String
        let country: String?
        let currency: String?
        let why: [String]?
        let location: String?
        let story: String
        let instagram: String?
        let tiktok: String?
        let logo: String?
        let banner: String?
        let images: [String]?
    }

    struct Duplicate: Decodable, Hashable, Sendable, Identifiable {
        let id: String
        let name: String
        let handle: String
        let founding: Bool
        let claimed: Bool
    }

    struct Created: Decodable, Sendable {
        let brand: AdminFoundingBrand
    }

    let scanImport: Import
    let suggestion: Suggestion?
    let duplicates: [Duplicate]?
    let created: Created?

    enum CodingKeys: String, CodingKey {
        case scanImport = "import"
        case suggestion, duplicates, created
    }

    var isScanning: Bool { scanImport.status == "scanning" }
}

/// A ticked product as sent to …/create (contracts/imports.ts importChoiceBody).
struct AdminImportChoice: Encodable, Sendable {
    let key: String
    let title: String
    let priceMinor: Int
    let currency: String
    let categorySlug: String
    let subcategory: String?
    let sizes: [String]?
    let allowDuplicate: Bool
}

struct AdminWebsiteCreateBody: Encodable, Sendable {
    let brand: AdminFoundingCreateBody
    let logoUrl: String?
    let bannerUrl: String?
    let products: [AdminImportChoice]
    let goLiveOnClaim: Bool
    let watch: Bool
    let foundingBadge: Bool

    // Encode nil logo/banner as JSON null: the server wants the key (".nullable()", not optional).
    enum CodingKeys: String, CodingKey { case brand, logoUrl, bannerUrl, products, goLiveOnClaim, watch, foundingBadge }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(brand, forKey: .brand)
        try c.encode(logoUrl, forKey: .logoUrl)
        try c.encode(bannerUrl, forKey: .bannerUrl)
        try c.encode(products, forKey: .products)
        try c.encode(goLiveOnClaim, forKey: .goLiveOnClaim)
        try c.encode(watch, forKey: .watch)
        try c.encode(foundingBadge, forKey: .foundingBadge)
    }
}

/// A category the brand form offers.
struct AdminCategory: Hashable, Sendable, Identifiable {
    let slug: String
    let name: String
    var id: String { slug }
}

/// Which scanned products can be created as they are: priced, in the brand's currency.
enum AdminImportPick {
    static func canImport(_ p: AdminWebsiteScan.Product, brandCurrency: String) -> Bool {
        guard let price = p.priceMinor, price > 0 else { return false }
        if let c = p.currency, !c.isEmpty, c.uppercased() != brandCurrency.uppercased() { return false }
        return true
    }

    /// Why a product can't be ticked, or nil.
    static func blocker(_ p: AdminWebsiteScan.Product, brandCurrency: String) -> String? {
        guard let price = p.priceMinor, price > 0 else { return "No price on the site" }
        if let c = p.currency, !c.isEmpty, c.uppercased() != brandCurrency.uppercased() { return "Priced in \(c.uppercased()), not \(brandCurrency)" }
        return nil
    }

    /// Ticked by default: importable and not flagged as a duplicate.
    static func defaultTicked(_ products: [AdminWebsiteScan.Product], brandCurrency: String) -> Set<String> {
        Set(products.filter { canImport($0, brandCurrency: brandCurrency) && $0.duplicate == nil }.map(\.key))
    }

    static func choice(_ p: AdminWebsiteScan.Product, brandCurrency: String, fallbackCategory: String) -> AdminImportChoice? {
        guard canImport(p, brandCurrency: brandCurrency), let price = p.priceMinor else { return nil }
        let title = String(p.title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
        let sizes = p.sizes
        return AdminImportChoice(
            key: p.key,
            title: title,
            priceMinor: price,
            currency: brandCurrency,
            categorySlug: (p.categorySlug?.isEmpty == false ? p.categorySlug : nil) ?? fallbackCategory,
            subcategory: p.subcategory,
            sizes: sizes.isEmpty ? nil : Array(sizes.prefix(40)),
            allowDuplicate: p.duplicate != nil
        )
    }
}

// MARK: - Payouts

struct AdminPayout: Decodable, Hashable, Sendable, Identifiable {
    struct Approval: Decodable, Hashable, Sendable {
        let adminId: String
        let adminName: String
        let step: Int
        let at: String
        let note: String?
    }
    let id: String
    let brandId: String
    let brandName: String?
    let currency: String
    let amountMinor: Int
    let status: String
    let requestedAt: String
    let paidAt: String?
    let lastError: String?
    let rejectReason: String?
    let approvals: [Approval]

    var brandLabel: String { brandName ?? brandId }
    var amount: String { Formatters.price(minor: amountMinor, currency: currency) }
}

struct AdminPayoutsPage: Decodable, Sendable {
    let payouts: [AdminPayout]
    let nextBefore: String?
}

struct AdminLedgerEntry: Decodable, Hashable, Sendable, Identifiable {
    let id: String
    let at: String
    let kind: String
    let memo: String?
    let direction: String
    let amountMinor: Int
    let signedMinor: Int
    let currency: String
    let orderId: String?
}

struct AdminPayoutDetail: Decodable, Sendable {
    let payout: AdminPayout
    let entries: [AdminLedgerEntry]?
}

struct AdminPayoutEnvelope: Decodable, Sendable {
    let payout: AdminPayout
}

/// The website's Admin › Finance › Payouts rules (components/admin/finance/payouts-live-tab.tsx).
enum AdminPayoutRules {
    static let waiting: [String] = ["requested", "awaiting_second_approval"]

    static func label(_ status: String) -> String {
        switch status {
        case "requested": return "Awaiting first approval"
        case "awaiting_second_approval": return "Awaiting second approval"
        case "approved": return "Approved"
        case "sending": return "Sending"
        case "processing": return "Processing"
        case "paid": return "Paid"
        case "failed": return "Failed"
        case "rejected": return "Rejected"
        case "cancelled": return "Cancelled"
        default: return status.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    static func canApprove(_ status: String) -> Bool { waiting.contains(status) }
    static func canReject(_ status: String) -> Bool { ["requested", "awaiting_second_approval", "approved"].contains(status) }

    /// A different admin must give the second approval.
    static func approvedBy(_ adminId: String?, _ payout: AdminPayout) -> Bool {
        guard let adminId else { return false }
        return payout.approvals.contains { $0.adminId == adminId }
    }
}

struct AdminApproveBody: Encodable, Sendable { let note: String? }
struct AdminRejectBody: Encodable, Sendable { let reason: String }

// MARK: - Brand review

struct AdminOnboarding: Decodable, Hashable, Sendable, Identifiable {
    struct DataBlock: Decodable, Hashable, Sendable {
        struct Brand: Decodable, Hashable, Sendable { let name: String?; let handle: String?; let category: String?; let description: String? }
        struct Business: Decodable, Hashable, Sendable { let country: String?; let city: String? }
        struct Short: Decodable, Hashable, Sendable { let instagram: String?; let website: String? }
        let brand: Brand?
        let business: Business?
        let short: Short?
    }
    struct Risk: Decodable, Hashable, Sendable { let level: String; let reasons: [String] }
    let id: String
    let status: String
    let data: DataBlock?
    let brandId: String?
    let brandLogoSrc: String?
    let submittedAt: String?
    let risk: Risk?

    var name: String { data?.brand?.name ?? "Unnamed brand" }
}

struct AdminOnboardingList: Decodable, Sendable {
    let onboardings: [AdminOnboarding]
}

struct AdminReviewBody: Encodable, Sendable {
    let decision: String
    let note: String?
}

struct AdminBrandStatusBody: Encodable, Sendable {
    let id: String
    let reason: String
    let status: String
}

// MARK: - Support

struct AdminSupportCase: Decodable, Hashable, Sendable, Identifiable {
    struct Party: Decodable, Hashable, Sendable {
        let kind: String
        let id: String
        let name: String
        let email: String?
        let handle: String?
    }
    struct LastMessage: Decodable, Hashable, Sendable { let preview: String; let at: String; let side: String }
    struct Assignee: Decodable, Hashable, Sendable { let id: String; let name: String }
    let id: String
    let party: Party
    let status: String
    let unread: Int
    let lastMessage: LastMessage?
    let assignee: Assignee?
}

struct AdminSupportList: Decodable, Sendable {
    struct Counts: Decodable, Sendable { let open: Int; let resolved: Int; let unread: Int }
    let items: [AdminSupportCase]
    let nextCursor: String?
    let counts: Counts?
}

struct AdminSupportCaseEnvelope: Decodable, Sendable {
    let supportCase: AdminSupportCase
    enum CodingKeys: String, CodingKey { case supportCase = "case" }
}

struct AdminSupportSendBody: Encodable, Sendable {
    let clientId: String
    let kind: String = "text"
    let body: String
}

struct AdminSupportPatchBody: Encodable, Sendable {
    let status: String
}

// MARK: - Users

struct AdminUser: Decodable, Hashable, Sendable, Identifiable {
    let id: String
    let name: String
    let email: String
    let kind: String
    let status: String
}

struct AdminUsersPage: Decodable, Sendable {
    let items: [AdminUser]
}

/// GET /api/admin/users/{id}/sign-in (SignInHelpDto).
struct AdminSignInHelp: Decodable, Sendable {
    struct Password: Decodable, Sendable { let set: Bool }
    struct Provider: Decodable, Sendable { let provider: String; let label: String }
    struct CanSend: Decodable, Sendable { let ok: Bool; let reason: String? }
    struct Summary: Decodable, Sendable { let tone: String; let text: String }
    let name: String
    let email: String
    let status: String
    let password: Password
    let providers: [Provider]
    let emailVerified: Bool
    let lockedUntil: String?
    let lastSignInAt: String?
    let canSend: CanSend
    let summary: Summary
}

struct AdminResetResult: Decodable, Sendable {
    struct Sent: Decodable, Sendable { let to: String }
    let help: AdminSignInHelp
    let sent: Sent
}

struct AdminKeyBody: Encodable, Sendable { let idempotencyKey: String }

// MARK: - Keys and QR

enum AdminKey {
    /// An idempotency key (8–80 of A–Z a–z 0–9 - _).
    static func make() -> String {
        "ios-" + UUID().uuidString.lowercased()
    }
}

/// The claim link as a QR code, drawn on the device (CoreImage, no dependency).
enum AdminQR {
    /// What the code encodes: the link exactly, UTF-8.
    static func payload(for url: String) -> Data {
        Data(url.trimmingCharacters(in: .whitespacesAndNewlines).utf8)
    }

    /// A crisp code at `scale` points per module; nil if CoreImage can't make one.
    static func image(for url: String, scale: CGFloat = 10) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = payload(for: url)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage else { return nil }
        let scaled = output.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        let context = CIContext(options: [.useSoftwareRenderer: false])
        guard let cg = context.createCGImage(scaled, from: scaled.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}
