package space.yardstore.app.screenshots

import android.app.Application
import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import space.yardstore.app.app.LegalPage
import space.yardstore.app.designsystem.components.YardSheet
import space.yardstore.app.designsystem.components.BackAction
import space.yardstore.app.designsystem.components.LocalBackAction
import space.yardstore.app.features.studio.AmountPrivacy
import space.yardstore.app.features.studio.LocalAmountPrivacy
import space.yardstore.app.features.studio.LocalBlurSupported
import space.yardstore.app.features.you.LegalView
import space.yardstore.app.features.you.NotificationSettingsView
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import android.Manifest
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import space.yardstore.app.app.AppContainer
import space.yardstore.app.app.RootView
import space.yardstore.app.core.stores.CartStore
import space.yardstore.app.core.stores.LocalCartStore
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.YardTheme
import space.yardstore.app.features.around.AroundFixtures
import space.yardstore.app.features.around.AroundPlacesList
import space.yardstore.app.features.around.AroundScreen
import space.yardstore.app.features.around.AroundViewModel
import space.yardstore.app.features.around.PlaceDetailView
import space.yardstore.app.features.auth.AuthOnboarding
import space.yardstore.app.features.auth.AuthProviders
import space.yardstore.app.features.auth.InterestsScreen
import space.yardstore.app.features.auth.SignInModel
import space.yardstore.app.features.auth.SignInScreen
import space.yardstore.app.features.auth.WelcomeCategory
import space.yardstore.app.features.auth.WelcomeModel
import space.yardstore.app.features.auth.WelcomeScreen
import space.yardstore.app.features.bag.BagGroupQuote
import space.yardstore.app.features.bag.BagQuoteLoader
import space.yardstore.app.features.bag.BagView
import space.yardstore.app.features.bag.CheckoutModel
import space.yardstore.app.features.bag.CheckoutView
import space.yardstore.app.features.brands.BrandsDirectoryView
import space.yardstore.app.features.charts.ChartsView
import space.yardstore.app.features.drops.DropDetailViewModel
import space.yardstore.app.features.drops.DropsPreviewFixtures
import space.yardstore.app.features.drops.DropsViewModel
import space.yardstore.app.features.home.HomeSeenStore
import space.yardstore.app.features.home.HomeView
import space.yardstore.app.features.inbox.InboxThreadPreviewData
import space.yardstore.app.features.inbox.InboxThreadScreen
import space.yardstore.app.features.inbox.InboxView
import space.yardstore.app.features.notifications.NotificationsViewModel
import space.yardstore.app.features.notifications.ShopperNotification
import space.yardstore.app.features.notifications.YardPushCenter
import space.yardstore.app.features.notifications.YardPushNotifications
import space.yardstore.app.features.orders.OrderConfirmationModel
import space.yardstore.app.features.orders.OrderConfirmationScreen
import space.yardstore.app.features.orders.OrderDetailModel
import space.yardstore.app.features.orders.OrderDetailScreen
import space.yardstore.app.features.orders.OrderPreviewData
import space.yardstore.app.features.orders.OrdersListModel
import space.yardstore.app.features.orders.OrdersListScreen
import space.yardstore.app.features.product.ProductDetailModel
import space.yardstore.app.features.product.ProductDetailPreviewData
import space.yardstore.app.features.saved.SavedView
import space.yardstore.app.features.search.SearchHomeView
import space.yardstore.app.features.search.SearchLiveModel
import space.yardstore.app.features.search.SearchPreviewData
import space.yardstore.app.features.you.SettingsView
import space.yardstore.app.features.you.YouView
import space.yardstore.app.features.you.YouAccount
import space.yardstore.app.features.you.YouAccountModel
import space.yardstore.app.features.you.YouAccountView
import space.yardstore.app.features.you.YouPhotoModel
import space.yardstore.app.features.you.YouPhotoProblem
import space.yardstore.app.features.you.YouPickedPhoto
import space.yardstore.app.features.you.YouPhotoCropScreen
import space.yardstore.app.core.stores.LocalSessionStore
import space.yardstore.app.core.stores.SessionStore
import space.yardstore.app.designsystem.components.YardTopBar
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import java.time.Instant
import space.yardstore.app.features.sell.InterestsStep
import space.yardstore.app.features.sell.RoleSelectionScreen
import space.yardstore.app.features.sell.SellApplicationModel
import space.yardstore.app.features.sell.SellApplicationScreen
import space.yardstore.app.features.sell.SellStep
import space.yardstore.app.features.studio.LocalStudioNav
import space.yardstore.app.features.admin.AdminNav
import space.yardstore.app.features.admin.AdminRootView
import space.yardstore.app.features.admin.AdminRoute
import space.yardstore.app.features.admin.LocalAdminStore
import space.yardstore.app.features.admin.LocalAdminHomePreview
import space.yardstore.app.features.admin.AdminHomeModel
import space.yardstore.app.features.admin.AdminTab
import space.yardstore.app.features.studio.LocalStudioHomePreview
import space.yardstore.app.features.studio.StudioHomeModel
import space.yardstore.app.features.studio.QuickAddStep
import space.yardstore.app.features.studio.PayoutAccountStep
import space.yardstore.app.features.studio.PayoutLookupState
import space.yardstore.app.features.studio.StudioPayoutAccountModel
import space.yardstore.app.features.studio.StudioPayoutAccountPreviewData
import space.yardstore.app.features.studio.StudioPayoutAccountScreen
import space.yardstore.app.features.studio.StudioLink
import space.yardstore.app.features.studio.StudioNav
import space.yardstore.app.features.studio.StudioQuickAddModel
import space.yardstore.app.features.studio.StudioQuickAddScreen
import space.yardstore.app.features.studio.StudioRootView
import space.yardstore.app.features.studio.StudioTab
import space.yardstore.app.features.studio.StudioSuggestionsModel
import space.yardstore.app.features.studio.StudioSuggestionsScreen
import space.yardstore.app.features.studio.StudioWebsitePiecesModel
import space.yardstore.app.features.studio.StudioWebsitePiecesScreen

/**
 * Screen screenshots without an emulator (Robolectric native graphics + Roborazzi) and the
 * permanent screen smoke test: every screen below must compose, lay out and draw without
 * crashing, in light and dark, at phone size (412×915dp) and — for a subset — tablet landscape
 * (1280×800dp, `LocalYardWindow` follows the configuration).
 *
 * Data: the feature agents' preview fixtures. Screens whose public composable loads from the API
 * run for real against [FakeYardBackend] (MockWebServer serving those fixtures as JSON); images
 * come from [FakeImages]. Nothing touches the real network.
 *
 *   ./gradlew :app:testDebugUnitTest --tests 'space.yardstore.app.screenshots.*'                              # smoke only
 *   ./gradlew :app:testDebugUnitTest --tests 'space.yardstore.app.screenshots.*' -Proborazzi.test.record=true # + PNGs
 *
 * PNGs land in `app/build/outputs/roborazzi/<screen>-<phone|tablet>-<dark|light>.png`.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h915dp-port-xhdpi")
class ScreenScreenshotTest(private val screen: String, private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}-phone-{1}")
        fun params(): List<Array<Any>> = YardScreens.phone.flatMap { listOf(arrayOf<Any>(it, true), arrayOf<Any>(it, false)) }
    }

    @get:Rule val compose = createComposeRule()

    @Test fun renders() = ScreenshotHarness.capture(compose, screen, "phone", dark)
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w1280dp-h800dp-land-hdpi")
class TabletScreenScreenshotTest(private val screen: String, private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}-tablet-{1}")
        fun params(): List<Array<Any>> = YardScreens.tablet.flatMap { listOf(arrayOf<Any>(it, true), arrayOf<Any>(it, false)) }
    }

    @get:Rule val compose = createComposeRule()

    @Test fun renders() = ScreenshotHarness.capture(compose, screen, "tablet", dark)
}

@OptIn(ExperimentalRoborazziApi::class)
object ScreenshotHarness {
    fun capture(compose: ComposeContentTestRule, screen: String, size: String, dark: Boolean) {
        val context: Context = RuntimeEnvironment.getApplication()
        FakeYardBackend.sessionBrands = YardScreens.brandsFor(screen)
        FakeYardBackend.dashboardMode = when (screen) {
            "studio-home-new" -> FakeYardBackend.StudioDashboardMode.NewShop
            else -> FakeYardBackend.StudioDashboardMode.Normal
        }
        AdminFixtures.variant = AdminFixtures.variantFor(screen)
        // Home's seen record lives as long as the test process: start every screen without one, so
        // Home's order doesn't depend on which screen ran before.
        HomeSeenStore.shared.clear()
        val server = FakeYardBackend.start(context)
        // The device's picks (Welcome, Your interests): Home without picks shows "Make For You yours".
        val (interests, looks) = YardScreens.picksFor(screen)
        AuthOnboarding.savePicks(interests, looks)
        FakeImages.install(context)
        try {
            compose.setContent { YardScreens.Render(screen, dark) }
            // Let API calls (MockWebServer threads → main looper), effects and animations settle.
            repeat(16) {
                compose.mainClock.advanceTimeBy(250)
                compose.waitForIdle()
                Thread.sleep(40)
            }
            val file = "build/outputs/roborazzi/$screen-$size-${if (dark) "dark" else "light"}.png"
            // Sheets live in their own dialog window: capture every window, not just the root view.
            if (screen in YardScreens.windowed) captureScreenRoboImage(file) else compose.onRoot().captureRoboImage(file)
        } finally {
            server.shutdown()
            FakeYardBackend.dashboardMode = FakeYardBackend.StudioDashboardMode.Normal
            AdminFixtures.variant = AdminFixtures.Variant.Owner
            // The push center is process-wide: never leave a soft prompt up for the next screen.
            YardPushCenter.acceptPriming()
        }
    }
}

@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
/** The screens, by file-name key. Each renders its real screen composable with preview fixtures. */
object YardScreens {
    val phone: List<String> by lazy { listOf(
        "home", "home-picked", "interests", "product", "brand", "brands", "shop", "categories", "drops", "drop-detail", "bag", "checkout",
        "order-confirmation", "order-confirmation-prompt", "order-detail", "orders", "inbox", "conversation", "you", "you-photo", "settings", "charts",
        "notification-settings", "offers-prompt",
        "settings-details", "settings-details-nophoto", "settings-photo-uploading", "settings-photo-failed",
        "settings-photo-failed-first", "photo-crop",
        "search", "search-typing", "saved", "sign-in", "welcome", "notifications", "around", "around-list",
        "place-detail", "root", "terms", "sign-in-sheet",
    ) + studio + suggestions + admin }

    /** Suggestions from Yard (Accept all) and New from your website (Add all). */
    val suggestions = listOf(
        "suggestions-accept-all", "suggestions-accept-all-selecting", "suggestions-accept-all-decline",
        "suggestions-accept-all-home", "suggestions-accept-all-products", "suggestions-accept-all-pieces",
    )

    /** Shop or sell, the short application, the You status and Studio mode (docs/APP.md › Studio in the app). */
    val studio = listOf(
        "role-selection", "role-interests",
        "sell-name", "sell-presence", "sell-category", "sell-location", "sell-review", "sell-success",
        "sell-skip", "sell-review-missing",
        "you-pending", "you-studio",
        "studio-home", "studio-home-hidden", "studio-home-hidden-dots", "studio-home-loading", "studio-home-new", "studio-orders", "studio-order-detail",
        "studio-add-photos", "studio-add-name", "studio-add-price", "studio-add-options", "studio-add-review", "studio-add-success",
        "studio-products", "studio-product-detail", "studio-me", "studio-payouts", "studio-payouts-hidden", "studio-inbox", "studio-thread",
        "studio-payout-bank", "studio-payout-checking", "studio-payout-confirmed", "studio-payout-failed", "studio-payout-name",
    )

    /** Admin mode inside Studio (features/admin): Home, onboarding, payouts and the queues. */
    val admin = listOf(
        "studio-me-admin", "admin-home", "admin-me", "admin-onboard", "admin-founding", "admin-claim-link",
        "admin-payouts", "admin-payout-detail", "admin-brand-review", "admin-support", "admin-support-thread",
        "admin-user", "admin-home-hidden", "admin-home-orders",
    )

    /** `shopper.brands` the fake backend serves for [screen]. */
    fun brandsFor(screen: String) = when {
        screen == "you-pending" || screen == "studio-home-new" -> listOf(StudioFixtures.pendingBrand)
        screen.startsWith("studio-") || screen.startsWith("admin-") || screen.startsWith("suggestions-") || screen == "you-studio" -> listOf(StudioFixtures.liveBrand)
        else -> emptyList()
    }
    val tablet = listOf("root", "home", "interests", "product", "brand", "shop", "drops", "inbox", "orders", "order-detail", "checkout", "sign-in", "charts", "terms", "sign-in-sheet", "admin-home", "studio-home")

    /** The device's picks (categories, looks) for [screen]: none except where a screen shows them. */
    fun picksFor(screen: String): Pair<List<String>, List<String>> = when (screen) {
        "home-picked", "interests" -> listOf("tops", "outerwear") to listOf("vintage", "minimalist")
        else -> emptyList<String>() to emptyList()
    }

    /** Screens drawn in a dialog window (sheets). */
    val windowed get() = setOf("sign-in-sheet", "order-confirmation-prompt", "offers-prompt")

    private const val F = "space.yardstore.app.features"

    @Composable
    fun Render(screen: String, dark: Boolean) {
        if (screen == "root") {
            val context = LocalContext.current
            val container = remember { AppContainer(context.applicationContext) }
            YardTheme(darkTheme = dark) { RootView(container) }
            return
        }
        YardPreview(darkTheme = dark, signedIn = screen != "sign-in" && screen != "sign-in-sheet") {
            CompositionLocalProvider(
                // The same words whatever the hour, and amounts shown or hidden by the screen's name.
                LocalAmountPrivacy provides remember { AmountPrivacy { null }.also { if ("-hidden" in screen) it.toggle() } },
                LocalBlurSupported provides !screen.endsWith("-dots"),
            ) { Screen(screen) }
        }
    }

    @Suppress("UNCHECKED_CAST")
    @Composable
    private fun Screen(screen: String) {
        when (screen) {
            "home" -> HomeView()
            // For you with picks saved: no "Make For You yours" card; the request carries them.
            "home-picked" -> HomeView()
            "interests" -> InterestsScreen(remember {
                WelcomeModel(previewCategories = listOf(WelcomeCategory("tops", "Tops"), WelcomeCategory("outerwear", "Outerwear"), WelcomeCategory("bottoms", "Bottoms"), WelcomeCategory("accessories", "Accessories")))
            })
            "product" -> Reflect.PrivateComposable("$F.product.ProductDetailViewKt", "ProductDetailScreen",
                remember { ProductDetailModel(ProductDetailPreviewData.product) })
            "brand" -> Reflect.PrivateComposable("$F.brands.BrandProfileViewKt", "BrandProfileContent",
                remember { Reflect.call("$F.brands.BrandProfileViewKt", "brandProfilePreviewModel") })
            "brands" -> BrandsDirectoryView()
            "shop" -> Reflect.PrivateComposable("$F.shop.ShopViewKt", "ShopPreviewScreen", null, FakeYardBackend.products)
            "categories" -> Reflect.PrivateComposable("$F.shop.CategoriesViewKt", "CategoriesPreviewScreen")
            "drops" -> Reflect.PrivateComposable("$F.drops.DropsViewKt", "DropsScreen", remember {
                DropsViewModel(previewDrops = listOf(DropsPreviewFixtures.live, DropsPreviewFixtures.draw, DropsPreviewFixtures.upcoming, DropsPreviewFixtures.tomorrow, DropsPreviewFixtures.past))
            })
            "drop-detail" -> Reflect.PrivateComposable("$F.drops.DropDetailViewKt", "DropDetailScreen", remember {
                DropDetailViewModel(previewDrop = DropsPreviewFixtures.live, products = FakeYardBackend.products.take(4))
            })
            "bag" -> {
                val cart = remember { FakeYardBackend.cart }
                val quotes = remember { Reflect.objectProperty("$F.bag.BagPreviewData", "quotes") as List<BagGroupQuote> }
                CompositionLocalProvider(LocalCartStore provides remember { CartStore.preview(cart) }) {
                    BagView(quotes = remember { BagQuoteLoader.preview(cart, quotes) })
                }
            }
            "checkout" -> CheckoutView(remember { Reflect.call("$F.bag.CheckoutViewKt", "checkoutPreviewModel") as CheckoutModel })
            "order-confirmation" -> OrderConfirmationScreen("co_1", remember { OrderConfirmationModel(OrderPreviewData.checkout, OrderPreviewData.summaries) }, isPreview = true)
            // A confirmed order with "Get delivery updates?" up: the root's soft-prompt host showing the
            // order moment (the screen itself offers it 1.5 s after "Order confirmed", outside previews).
            "order-confirmation-prompt" -> {
                OrderConfirmationScreen("co_1", remember { OrderConfirmationModel(OrderPreviewData.checkout, OrderPreviewData.summaries) }, isPreview = true)
                val context = LocalContext.current
                LaunchedEffect(Unit) { YardPushCenter.offerPermission(context, YardPushCenter.PrimingReason.Order) }
                YardPushNotifications()
            }
            // You › Settings › Notifications against the fake backend: the "From Yard" group with the
            // Offers & picks switch, off by default.
            "notification-settings" -> NotificationSettingsView()
            // The one-time "Want offers & picks?" ask, as the root's soft-prompt host shows it after a
            // second follow once notifications are allowed (the server says offers are still off).
            "offers-prompt" -> {
                NotificationSettingsView()
                val context = LocalContext.current
                LaunchedEffect(Unit) {
                    shadowOf(context.applicationContext as Application).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
                    YardPushCenter.offerOffers(context, followedCount = 2, isSignedIn = true) { false }
                }
                YardPushNotifications()
            }
            "order-detail" -> OrderDetailScreen("or_1", remember { OrderDetailModel(OrderPreviewData.detail, brandCity = "Lagos") }, isPreview = true)
            "orders" -> OrdersListScreen(remember { OrdersListModel(OrderPreviewData.summaries) }, isPreview = true)
            "inbox" -> InboxView()
            "conversation" -> InboxThreadScreen(remember { InboxThreadPreviewData.model() }, autoLoad = false)
            "you" -> YouView()
            "settings" -> SettingsView()
            "you-photo" -> CompositionLocalProvider(LocalSessionStore provides remember { SessionStore.preview(true, photoSrc = FakeYardBackend.accountPhoto.src) }) {
                YouView()
            }
            "settings-details" -> YouAccountView()
            "settings-details-nophoto" -> YouDetails(FakeYardBackend.account.copy(photo = null), remember { YouPhotoModel() })
            "settings-photo-uploading" -> YouDetails(FakeYardBackend.account, remember {
                YouPhotoModel().also { it.previewState(FakeImages.photo("crop-preview", 600, 600).asImageBitmap(), uploading = 0.62f) }
            })
            "settings-photo-failed" -> YouDetails(FakeYardBackend.account, remember {
                YouPhotoModel().also {
                    it.previewState(
                        FakeImages.photo("crop-preview", 600, 600).asImageBitmap(),
                        failed = YouPhotoProblem("You're offline. Check your connection and try again.", retry = true),
                    )
                }
            })
            // A first photo whose upload failed: the initials show (dimmed), never the unsaved crop.
            "settings-photo-failed-first" -> YouDetails(FakeYardBackend.account.copy(photo = null), remember {
                YouPhotoModel().also {
                    it.previewState(
                        FakeImages.photo("crop-preview", 600, 600).asImageBitmap(),
                        failed = YouPhotoProblem("You're offline. Check your connection and try again.", retry = true),
                    )
                }
            })
            "photo-crop" -> YardTheme(darkTheme = true) {
                YouPhotoCropScreen(remember { YouPickedPhoto(FakeImages.photo("crop-source", 1600, 1200)) }, onCancel = {}, onSave = { _, _ -> })
            }
            "charts" -> ChartsView()
            "search" -> SearchHomeView(
                model = remember { SearchLiveModel.preview("", emptyList(), emptyList(), SearchPreviewData.categories) },
                initialRecents = listOf("hoodie", "lagos"),
            )
            "search-typing" -> SearchHomeView(model = remember { SearchPreviewData.typingModel }, initialText = "hood", initialRecents = emptyList())
            "saved" -> SavedView()
            "sign-in" -> SignInScreen(remember { SignInModel(previewProviders = AuthProviders.preview()) })
            // Sign-in as presented by router.present(Route.SignIn): a form sheet (dialog on wide windows).
            "sign-in-sheet" -> YardSheet(onDismissRequest = {}, skipPartiallyExpanded = true, presentAsDialogOnWide = true, dismissOnScrimTap = false) {
                // RouteSheetHost provides the close action in the app: the X is the sheet's only on-screen way out.
                CompositionLocalProvider(LocalBackAction provides BackAction(isClose = true) {}) {
                    SignInScreen(remember { SignInModel(previewProviders = AuthProviders.preview()) })
                }
            }
            // In Robolectric the WebView draws nothing, so this shows the loading state over the app surface.
            "terms" -> LegalView(LegalPage.Terms)
            "welcome" -> WelcomeScreen(remember {
                WelcomeModel(previewCategories = listOf(WelcomeCategory("tops", "Tops"), WelcomeCategory("outerwear", "Outerwear"), WelcomeCategory("bottoms", "Bottoms"), WelcomeCategory("accessories", "Accessories")))
            })
            "notifications" -> Reflect.PrivateComposable("$F.notifications.NotificationsViewKt", "NotificationsScreen", remember {
                NotificationsViewModel(items = Reflect.objectProperty("$F.notifications.NotificationsPreviewData", "items") as List<ShopperNotification>)
            })
            "around" -> AroundScreen(remember { AroundViewModel(AroundFixtures.places) })
            "around-list" -> AroundPlacesList(
                places = AroundFixtures.places, totalCount = AroundFixtures.places.size, isLoading = false, error = null, isLocated = true, selectedId = null, now = Instant.now(),
                logo = { null }, distanceText = { "1.2 km" }, onSelect = {}, onRetry = {}, onShowAll = {}, onBrowseBrands = {},
            )
            "place-detail" -> PlaceDetailView(
                placeId = AroundFixtures.store.id, summary = AroundFixtures.store, distanceMeters = 1200.0, logoUrl = null,
                onBack = {}, onExit = {}, previewDetail = AroundFixtures.detail,
            )
            "role-selection" -> RoleSelectionScreen(firstName = "Ada", onShop = {}, onSell = {})
            "role-interests" -> InterestsStep(
                categories = StudioFixtures.categories.map { WelcomeCategory(it.slug, it.name) },
                loading = false,
                onDone = {},
            )
            "sell-name" -> SellApplicationScreen(remember { SellApplicationModel.preview(SellStep.Name, StudioFixtures.categories) }, {}, {})
            "sell-presence" -> SellApplicationScreen(remember { SellApplicationModel.preview(SellStep.Presence, StudioFixtures.categories) }, {}, {})
            "sell-category" -> SellApplicationScreen(remember { SellApplicationModel.preview(SellStep.Category, StudioFixtures.categories) }, {}, {})
            "sell-location" -> SellApplicationScreen(remember { SellApplicationModel.preview(SellStep.Location, StudioFixtures.categories) }, {}, {})
            "sell-review" -> SellApplicationScreen(remember { SellApplicationModel.preview(SellStep.Review, StudioFixtures.categories) }, {}, {})
            "sell-success" -> SellApplicationScreen(remember { SellApplicationModel.previewDone(StudioFixtures.categories) }, {}, {})
            // Skip now, finish later: Skip from the name lands on an empty Instagram / website step (Skip beside Continue).
            "sell-skip" -> SellApplicationScreen(remember { SellApplicationModel.preview(SellStep.Name, StudioFixtures.categories).also { it.skip() } }, {}, {})
            // The review with a wrong handle (Check this / Fix), skipped category and city (Missing / Add), the slider locked.
            "sell-review-missing" -> SellApplicationScreen(
                remember {
                    SellApplicationModel.preview(SellStep.Review, StudioFixtures.categories).also { m ->
                        m.instagram = "kachi studio"
                        m.selected.clear()
                        m.city = ""
                    }
                },
                {}, {},
            )
            "you-pending", "you-studio" -> StudioHarness(enter = false) { YouView() }
            "studio-home", "studio-home-hidden", "studio-home-hidden-dots", "studio-home-new" -> StudioHarness(enter = true) { StudioRootView() }
            // Home before its dashboard arrives: the hero stays, tiles and rows as skeletons.
            "studio-home-loading" -> StudioHarness(enter = true) {
                CompositionLocalProvider(LocalStudioHomePreview provides remember { StudioHomeModel(null) }) { StudioRootView() }
            }
            "studio-orders" -> StudioHarness(enter = true) { StudioRootView(remember { StudioNav().also { it.select(StudioTab.Orders) } }) }
            "studio-order-detail" -> StudioHarness(enter = true) { StudioRootView(remember { StudioNav().also { it.show(StudioLink.Order("mo_3")) } }) }
            "studio-products" -> StudioHarness(enter = true) { StudioRootView(remember { StudioNav().also { it.select(StudioTab.Products) } }) }
            "studio-product-detail" -> StudioHarness(enter = true) { StudioRootView(remember { StudioNav().also { it.show(StudioLink.Product("p_1")) } }) }
            "studio-me" -> StudioHarness(enter = true) { StudioRootView(remember { StudioNav().also { it.select(StudioTab.Me) } }) }
            "studio-payouts", "studio-payouts-hidden" -> StudioHarness(enter = true) { StudioRootView(remember { StudioNav().also { it.show(StudioLink.Payouts) } }) }
            "studio-inbox" -> StudioHarness(enter = true) { StudioRootView(remember { StudioNav().also { it.show(StudioLink.Inbox) } }) }
            "studio-thread" -> StudioHarness(enter = true) { StudioRootView(remember { StudioNav().also { it.show(StudioLink.Conversation("cv_1")) } }) }
            "studio-add-photos", "studio-add-name", "studio-add-price", "studio-add-options", "studio-add-review", "studio-add-success" -> StudioHarness(enter = true) {
                val photo = remember { FakeImages.photo("product-photo", 800, 800).asImageBitmap() }
                val step = when (screen) {
                    "studio-add-photos" -> QuickAddStep.Photos
                    "studio-add-name" -> QuickAddStep.Name
                    "studio-add-price" -> QuickAddStep.Price
                    "studio-add-options" -> QuickAddStep.Options
                    else -> QuickAddStep.Review
                }
                val model = remember {
                    if (screen == "studio-add-success") StudioQuickAddModel.previewDone(StudioFixtures.categories, photo)
                    else StudioQuickAddModel.preview(step, StudioFixtures.categories, photo)
                }
                CompositionLocalProvider(LocalStudioNav provides remember { StudioNav() }) {
                    StudioQuickAddScreen(model, onClose = {})
                }
            }
            "studio-payout-bank", "studio-payout-checking", "studio-payout-confirmed", "studio-payout-failed", "studio-payout-name" -> StudioHarness(enter = true) {
                val data = StudioPayoutAccountPreviewData
                val model = remember {
                    when (screen) {
                        "studio-payout-bank" -> StudioPayoutAccountModel.preview(PayoutAccountStep.Bank, data.banks, current = StudioFixtures.payouts.account)
                        "studio-payout-checking" -> StudioPayoutAccountModel.preview(
                            PayoutAccountStep.Number, data.banks, bank = data.gtbank, number = "0123456789", lookup = PayoutLookupState.Checking("GTBank"),
                        )
                        "studio-payout-failed" -> StudioPayoutAccountModel.preview(
                            PayoutAccountStep.Number, data.banks, bank = data.gtbank, number = "0123456780",
                            lookup = PayoutLookupState.Failed("We couldn't find this account at GTBank. Check the number.", canRetry = false),
                        )
                        "studio-payout-name" -> StudioPayoutAccountModel.preview(
                            PayoutAccountStep.Number, data.banks, bank = data.gtbank, number = "0123456789", lookupEnabled = false, typedName = "Ada Obi",
                        )
                        else -> data.confirmedModel()
                    }
                }
                CompositionLocalProvider(LocalStudioNav provides remember { StudioNav() }) {
                    StudioPayoutAccountScreen(model, onClose = {}, onSaved = {})
                }
            }
            "suggestions-accept-all" -> StudioHarness(enter = true) { StudioRootView(remember { StudioNav().also { it.show(StudioLink.Suggestions(focusAcceptAll = true)) } }) }
            "suggestions-accept-all-home" -> StudioHarness(enter = true) { StudioRootView() }
            "suggestions-accept-all-products" -> StudioHarness(enter = true) { StudioRootView(remember { StudioNav().also { it.select(StudioTab.Products) } }) }
            "suggestions-accept-all-selecting", "suggestions-accept-all-decline" -> StudioHarness(enter = true) {
                val model = remember {
                    if (screen == "suggestions-accept-all-decline") {
                        StudioSuggestionsModel.preview(StudioFixtures.proposals, confirmDecline = true)
                    } else {
                        // After an Accept selected: one suggestion was skipped and shows why.
                        StudioSuggestionsModel.preview(
                            StudioFixtures.proposals,
                            selecting = true,
                            selected = setOf("pr_2", "pr_4"),
                            reasons = mapOf("pr_1" to "A product with the SKU KACHI-AMBER-SPRAY already exists."),
                        )
                    }
                }
                CompositionLocalProvider(LocalStudioNav provides remember { StudioNav() }) {
                    StudioSuggestionsScreen(model, focusAcceptAll = false, canPublish = true)
                }
            }
            "suggestions-accept-all-pieces" -> StudioHarness(enter = true) {
                val model = remember {
                    StudioWebsitePiecesModel.preview(
                        StudioFixtures.pieces,
                        selected = setOf("sp_1", "sp_3"),
                        reasons = mapOf("sp_2" to "The photos on your website couldn't be copied. Try again."),
                    )
                }
                CompositionLocalProvider(LocalStudioNav provides remember { StudioNav() }) {
                    StudioWebsitePiecesScreen(model)
                }
            }
            "studio-me-admin" -> StudioHarness(enter = true) {
                val admin = LocalAdminStore.current
                remember { admin.didSignIn(AdminFixtures.profile); admin.close() }
                StudioRootView(remember { StudioNav().also { it.select(StudioTab.Me) } })
            }
            "admin-home-loading" -> StudioHarness(enter = true) {
                val admin = LocalAdminStore.current
                remember { admin.didSignIn(AdminFixtures.profile) }
                CompositionLocalProvider(LocalAdminHomePreview provides remember { AdminHomeModel(null) }) { AdminRootView(remember { AdminNav() }) }
            }
            "admin-home", "admin-home-hidden", "admin-home-orders", "admin-home-finance", "admin-home-support", "admin-home-nopages", "admin-home-error", "admin-me",
            "admin-onboard", "admin-founding", "admin-claim-link", "admin-payouts", "admin-payout-detail",
            "admin-brand-review", "admin-support", "admin-support-thread", "admin-user" -> StudioHarness(enter = true) {
                val admin = LocalAdminStore.current
                remember { admin.didSignIn(AdminFixtures.profileFor(AdminFixtures.variant)) }
                val nav = remember {
                    AdminNav().also { n ->
                        when (screen) {
                            "admin-me" -> n.select(AdminTab.Me)
                            "admin-onboard" -> n.push(AdminRoute.Onboard)
                            "admin-founding" -> n.push(AdminRoute.FoundingBrands)
                            "admin-claim-link" -> n.push(AdminRoute.ClaimLink("fb_1", "https://yard.space/claim/k7Qx2mPa9", "hello@kachistudio.com"))
                            // The owner's queues are tabs: their roots, and details pushed on those tabs.
                            "admin-payouts" -> n.select(AdminTab.Payouts)
                            "admin-payout-detail" -> { n.select(AdminTab.Payouts); n.push(AdminRoute.Payout("po_2")) }
                            "admin-brand-review" -> n.select(AdminTab.Review)
                            "admin-support" -> n.select(AdminTab.Support)
                            "admin-support-thread" -> { n.select(AdminTab.Support); n.push(AdminRoute.SupportThread("sc_1")) }
                            // Users has no tab for the owner: it opens from Me's Tools.
                            "admin-user" -> { n.select(AdminTab.Me); n.push(AdminRoute.User("u1")) }
                        }
                    }
                }
                AdminRootView(nav)
            }
            else -> error("Unknown screen $screen")
        }
    }

    /** Settings › Your details, loaded, with a given account and photo state (no network). */
    @Composable
    private fun YouDetails(account: YouAccount, photo: YouPhotoModel) {
        val model = remember { YouAccountModel().also { it.apply(account) } }
        Column(Modifier.fillMaxSize()) {
            YardTopBar("Your details")
            Reflect.PrivateComposable("$F.you.YouAccountViewKt", "YouAccountContent", model, account, Modifier.weight(1f), photo)
        }
    }
}
