package space.yardstore.app.core.quality

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.app.AppTab
import space.yardstore.app.app.LegalPage
import space.yardstore.app.app.Route
import space.yardstore.app.features.admin.AdminNav
import space.yardstore.app.features.admin.AdminRoute
import space.yardstore.app.features.admin.AdminTab
import space.yardstore.app.features.studio.StudioNav
import space.yardstore.app.features.studio.StudioRoute
import space.yardstore.app.features.studio.StudioTab

/** Every screen of the app has a page of the website for a name. */
class QualityPathsTest {
    private val routes = listOf(
        Route.BrandsDirectory, Route.Brand("ada"), Route.Collection("ada", "summer"), Route.Product("boxy-tee"), Route.Categories,
        Route.Category("tops"), Route.Shop, Route.Search("red dress"), Route.Bag, Route.Checkout, Route.OrderConfirmation("co_1"),
        Route.Orders, Route.Order("o_1"), Route.Drops, Route.Drop("d_1"), Route.MyDrops, Route.SignIn, Route.Welcome, Route.You,
        Route.Settings, Route.Appearance, Route.NotificationSettings, Route.Interests, Route.Addresses, Route.Account, Route.Inbox,
        Route.Conversation("SECRET"), Route.MessageBrand("SECRET"), Route.YardSupport("SECRET", "SECRET"), Route.Saved, Route.Following,
        Route.Charts, Route.Around, Route.Notifications,
    ) + LegalPage.entries.map { Route.Legal(it) }
    private val studio = listOf(
        StudioRoute.Order("mo_1"), StudioRoute.Product("p_1"), StudioRoute.WebsitePieces, StudioRoute.Suggestions(false), StudioRoute.Payouts,
        StudioRoute.Inbox, StudioRoute.Thread("SECRET"), StudioRoute.Support, StudioRoute.Shipping, StudioRoute.CourierPickup, StudioRoute.ShopColours,
    )
    private val admin = listOf(
        AdminRoute.Onboard, AdminRoute.FromWebsite, AdminRoute.ByHand, AdminRoute.FoundingBrands, AdminRoute.ClaimLink("SECRET", "SECRET", "SECRET"),
        AdminRoute.Payouts, AdminRoute.Payout("SECRET"), AdminRoute.BrandReview, AdminRoute.Support, AdminRoute.SupportThread("SECRET"),
        AdminRoute.Users, AdminRoute.User("SECRET"),
    )

    @Test fun everyScreenHasOneTheServerTakes() {
        // None is missing here: the compiler sees to it in QualityPaths.kt, this list to the test.
        for ((all, type) in listOf(routes to Route::class.java, studio to StudioRoute::class.java, admin to AdminRoute::class.java)) {
            assertEquals(type.declaredClasses.filter { type.isAssignableFrom(it) }.map { it.simpleName }.toSet(), all.map { it.javaClass.simpleName }.toSet())
        }
        val shopper = routes.map { it.sitePath } + AppTab.entries.map { it.sitePath }
        val inStudio = studio.map { it.sitePath } + StudioTab.entries.map { it.sitePath } + QualityPages.APPLICATION + QualityPages.PAYOUT_ACCOUNT
        val inAdmin = admin.map { it.sitePath } + AdminTab.entries.map { it.sitePath }
        for (path in shopper + inStudio + inAdmin) {
            assertTrue(path, Regex("/[A-Za-z0-9/_.~%-]*").matches(path) && path.length <= 120 && "SECRET" !in path)
        }
        assertTrue(shopper.none { it.startsWith("/studio") || it.startsWith("/admin") })
        assertTrue(inStudio.all { it.startsWith("/studio") })
        assertTrue(inAdmin.all { it.startsWith("/admin") })
    }

    @Test fun whatWasTypedOrOddStaysOut() {
        assertEquals("/shop", Route.Search("ada@example.com").sitePath)
        assertEquals("/products/a%2Fb%3Fc%23d%20%C3%A9", Route.Product("a/b?c#d é").sitePath)
        assertTrue(Route.Collection("a".repeat(300), "b".repeat(300)).sitePath.let { it.length <= 120 && it.startsWith("/brands/a") && "/collections/b" in it })
    }

    @Test fun studiosAndAdminsScreenInFront() {
        val nav = StudioNav()
        assertEquals("/studio", nav.screen.second)
        nav.push(StudioRoute.Product("p_1"), on = StudioTab.Products)
        val first = nav.screen
        assertEquals("/studio/products/p_1", first.second)
        nav.select(StudioTab.Add)
        assertEquals("/studio/products/quick", nav.screen.second)
        nav.showsAdd = false
        assertEquals(first, nav.screen)
        nav.push(StudioRoute.Product("p_1"))
        assertTrue(first.first != nav.screen.first)
        nav.openPayoutAccount(null)
        assertEquals("/studio/payouts", nav.screen.second)

        val control = AdminNav()
        assertEquals("/admin", control.screen.second)
        control.push(AdminRoute.User("u_1"), on = AdminTab.Users)
        assertEquals("/admin/users", control.screen.second)
    }
}
