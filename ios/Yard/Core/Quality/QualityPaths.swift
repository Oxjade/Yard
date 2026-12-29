import Foundation

// Every screen of the app as the website's page for the same thing: the server knows those pages, and
// a screen it doesn't know has no name in the Control Center. Several screens can share one page there
// (the settings), and nothing in a path says who somebody is: accounts, conversations and what was
// searched for are left out.

/// The full-screen flows that belong to no tab, and the page of a fault whose screen isn't known.
enum QualityPath {
    static let welcome = "/welcome"
    static let sellerSetup = "/studio/onboarding"
    static let quickAdd = "/studio/products/quick"
    static let payoutAccount = "/studio/payouts"
    /// The server calls it "Another page".
    static let unknown = "/unknown"

    /// A name or an id as one part of a path.
    static func part(_ value: String) -> String {
        AdminAPI.pathSegment(String(value.prefix(80)))
    }
}

extension AppTab {
    var sitePath: String {
        switch self {
        case .home: return "/"
        // The website searches on top of any page and shows what it found in the shop.
        case .search: return "/shop"
        case .bag: return "/bag"
        case .you: return "/you"
        }
    }
}

extension Route {
    var sitePath: String {
        switch self {
        case .brandsDirectory: return "/brands"
        case .brand(let handle): return "/brands/\(QualityPath.part(handle))"
        case .collection(let brand, let handle): return "/brands/\(QualityPath.part(brand))/collections/\(QualityPath.part(handle))"
        case .product(let slug, _): return "/products/\(QualityPath.part(slug))"
        case .categories: return "/categories"
        case .category(let slug): return "/categories/\(QualityPath.part(slug))"
        case .shop, .search: return "/shop"
        case .bag: return "/bag"
        case .checkout: return "/checkout"
        case .orderConfirmation: return "/checkout/confirmation"
        case .orders: return "/you/orders"
        case .order(let id): return "/you/orders/\(QualityPath.part(id))"
        case .drops: return "/drops"
        case .drop(let id): return "/drops/\(QualityPath.part(id))"
        case .myDrops: return "/you/drops"
        case .signIn: return "/sign-in"
        case .welcome: return QualityPath.welcome
        case .you: return "/you"
        case .settings, .account, .appearance, .notificationSettings, .interests, .addresses: return "/you/settings"
        case .legal(let page): return page.path
        case .inbox, .conversation, .messageBrand, .support: return "/inbox"
        case .saved: return "/wishlist"
        case .following: return "/following"
        case .charts: return "/charts"
        case .around: return "/around"
        case .notifications: return "/notifications"
        }
    }
}

extension StudioTab {
    var sitePath: String {
        switch self {
        case .home: return "/studio"
        case .orders: return "/studio/orders"
        case .add: return QualityPath.quickAdd
        case .products: return "/studio/products"
        case .me: return "/studio/settings"
        }
    }
}

extension StudioRoute {
    var sitePath: String {
        switch self {
        case .order(let id): return "/studio/orders/\(QualityPath.part(id))"
        case .product(let id): return "/studio/products/\(QualityPath.part(id))"
        case .payouts: return "/studio/payouts"
        case .inbox, .thread(.conversation(_)): return "/studio/inbox"
        case .thread(.support): return "/studio/support"
        case .websitePieces, .suggestions: return "/studio/products/suggestions"
        case .notificationSettings: return "/studio/settings"
        case .shipping, .courierPickup: return "/studio/shipping"
        case .shopColours: return "/studio/storefront"
        case .promoCodes: return "/studio/promotions"
        }
    }
}

extension AdminTab {
    var sitePath: String {
        switch self {
        case .home, .me: return "/admin"
        case .payouts: return AdminPage.payouts.sitePath
        case .review: return AdminPage.review.sitePath
        case .support: return AdminPage.support.sitePath
        case .users: return AdminPage.users.sitePath
        }
    }
}

extension AdminPage {
    var sitePath: String {
        switch self {
        case .home: return "/admin"
        case .onboard, .review: return "/admin/brands"
        case .payouts: return "/admin/finance"
        case .support: return "/admin/support"
        case .users: return "/admin/users"
        }
    }
}

extension AdminRoute {
    var sitePath: String {
        switch self {
        case .page(let page): return page.sitePath
        case .onboardWebsite, .onboardByHand, .claim: return "/admin/brands"
        case .payout: return "/admin/finance"
        case .supportCase: return "/admin/support"
        // Never whose account it is.
        case .user: return "/admin/users"
        }
    }
}
