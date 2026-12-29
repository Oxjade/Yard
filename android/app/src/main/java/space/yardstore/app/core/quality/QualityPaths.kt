package space.yardstore.app.core.quality

import space.yardstore.app.app.AppTab
import space.yardstore.app.app.Route
import space.yardstore.app.features.admin.AdminRoute
import space.yardstore.app.features.admin.AdminTab
import space.yardstore.app.features.studio.StudioRoute
import space.yardstore.app.features.studio.StudioTab

// Every screen of the app as the website's page for the same thing: the server knows those, and a
// screen it doesn't know has no name in the Control Center. Several screens of the app can be one
// page there (the settings), and nothing about a person is in a path: conversations, accounts and
// payouts have no id here.

private const val SELLER_SETUP = "/studio/onboarding"
private const val WELCOME = "/welcome"

/** The two screens that come over everything once: what brings you here, and the seller application. */
object QualityPages {
    const val ROLE = WELCOME
    const val APPLICATION = SELLER_SETUP
    const val QUICK_ADD = "/studio/products/quick"
    const val PAYOUT_ACCOUNT = "/studio/payouts"
}

val AppTab.sitePath: String
    get() = when (this) {
        AppTab.Home -> "/"
        // The website searches on top of any page and shows what it found in the shop.
        AppTab.Search -> "/shop"
        AppTab.Bag -> "/bag"
        AppTab.You -> "/you"
    }

val Route.sitePath: String
    get() = when (this) {
        Route.BrandsDirectory -> "/brands"
        is Route.Brand -> "/brands/${part(handle)}"
        is Route.Collection -> "/brands/${part(brand, 45)}/collections/${part(handle, 45)}"
        is Route.Product -> "/products/${part(slug)}"
        Route.Categories -> "/categories"
        is Route.Category -> "/categories/${part(slug)}"
        Route.Shop, is Route.Search -> "/shop"
        Route.Bag -> "/bag"
        Route.Checkout -> "/checkout"
        is Route.OrderConfirmation -> "/checkout/confirmation"
        Route.Orders -> "/you/orders"
        is Route.Order -> "/you/orders/${part(id)}"
        Route.Drops -> "/drops"
        is Route.Drop -> "/drops/${part(id)}"
        Route.MyDrops -> "/you/drops"
        Route.SignIn -> "/sign-in"
        Route.Welcome -> WELCOME
        Route.You -> "/you"
        Route.Settings, Route.Appearance, Route.NotificationSettings, Route.Interests, Route.Addresses, Route.Account -> "/you/settings"
        is Route.Legal -> page.path
        Route.Inbox, is Route.Conversation, is Route.MessageBrand, is Route.YardSupport -> "/inbox"
        Route.Saved -> "/wishlist"
        Route.Following -> "/following"
        Route.Charts -> "/charts"
        Route.Around -> "/around"
        Route.Notifications -> "/notifications"
    }

val StudioTab.sitePath: String
    get() = when (this) {
        StudioTab.Home -> "/studio"
        StudioTab.Orders -> "/studio/orders"
        StudioTab.Add -> QualityPages.QUICK_ADD
        StudioTab.Products -> "/studio/products"
        StudioTab.Me -> "/studio/settings"
    }

val StudioRoute.sitePath: String
    get() = when (this) {
        is StudioRoute.Order -> "/studio/orders/${part(id)}"
        is StudioRoute.Product -> "/studio/products/${part(id)}"
        StudioRoute.WebsitePieces, is StudioRoute.Suggestions -> "/studio/products/suggestions"
        StudioRoute.Payouts -> "/studio/payouts"
        StudioRoute.Inbox, is StudioRoute.Thread -> "/studio/inbox"
        StudioRoute.Support -> "/studio/support"
        StudioRoute.Shipping, StudioRoute.CourierPickup -> "/studio/shipping"
        StudioRoute.ShopColours -> "/studio/storefront"
        StudioRoute.PromoCodes, is StudioRoute.PromoCode -> "/studio/promotions"
    }

val AdminTab.sitePath: String
    get() = when (this) {
        AdminTab.Home, AdminTab.Me -> "/admin"
        AdminTab.Payouts -> AdminRoute.Payouts.sitePath
        AdminTab.Review -> AdminRoute.BrandReview.sitePath
        AdminTab.Support -> AdminRoute.Support.sitePath
        AdminTab.Users -> AdminRoute.Users.sitePath
    }

val AdminRoute.sitePath: String
    get() = when (this) {
        AdminRoute.Onboard, AdminRoute.FromWebsite, AdminRoute.ByHand, AdminRoute.FoundingBrands,
        is AdminRoute.ClaimLink, AdminRoute.BrandReview -> "/admin/brands"
        AdminRoute.Payouts, is AdminRoute.Payout -> "/admin/finance"
        AdminRoute.Support, is AdminRoute.SupportThread -> "/admin/support"
        AdminRoute.Users, is AdminRoute.User -> "/admin/users"
    }

/** A name or id inside a path: only what the server takes there (120 characters in all), never a "/" or a query. */
private fun part(value: String, max: Int = 100): String {
    val plain = StringBuilder()
    for (byte in value.toByteArray()) {
        val c = (byte.toInt() and 0xFF).toChar()
        if (c in 'a'..'z' || c in 'A'..'Z' || c in '0'..'9' || c in "_-.~") plain.append(c) else plain.append("%%%02X".format(c.code))
    }
    return plain.take(max).toString()
}
