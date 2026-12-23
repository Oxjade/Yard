package space.yardstore.app.screenshots

import android.app.Application
import android.content.Context
import android.view.View
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import com.github.takahirom.roborazzi.captureRoboImage
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import space.yardstore.app.core.ShopColoursFixtures
import space.yardstore.app.core.models.Drop
import space.yardstore.app.core.models.PublicStorefront
import space.yardstore.app.core.models.ShopPalette
import space.yardstore.app.core.models.StorefrontBrand
import space.yardstore.app.core.models.StorefrontCollection
import space.yardstore.app.core.models.StorefrontConfig
import space.yardstore.app.core.models.StorefrontVersion
import space.yardstore.app.designsystem.PreviewFixtures
import space.yardstore.app.designsystem.SystemBarClaims
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.hostActivity
import space.yardstore.app.features.brands.BrandProfileModel
import space.yardstore.app.features.shop.CollectionModel
import space.yardstore.app.features.shop.CollectionScreen
import space.yardstore.app.features.shop.ShopCollectionResponse
import space.yardstore.app.features.studio.LocalStudioNav
import space.yardstore.app.features.studio.ShopColourPart
import space.yardstore.app.features.studio.ShopColourTags
import space.yardstore.app.features.studio.StudioNav
import space.yardstore.app.features.studio.StudioRootView
import space.yardstore.app.features.studio.StudioRoute
import space.yardstore.app.features.studio.StudioShopColoursModel
import space.yardstore.app.features.studio.StudioShopColoursScreen
import space.yardstore.app.features.studio.StudioTab
import java.util.concurrent.CountDownLatch

/**
 * A shop in its own colours, and Studio › Me › Shop colours:
 * `build/outputs/roborazzi/shop-colours-<name>-<dark|light>.png`. The brand and collection pages are
 * shot whole on a tall phone; the palettes are the website's own ([ShopColoursFixtures]).
 */
@OptIn(ExperimentalRoborazziApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h915dp-port-xhdpi")
class ShopColoursScreenshotTest {
    @get:Rule val compose = createComposeRule()

    private fun settle(rounds: Int = 8) = repeat(rounds) {
        compose.mainClock.advanceTimeBy(250)
        compose.waitForIdle()
        Thread.sleep(40)
    }

    private var view: View? = null

    /** A phone's status bar (dp), so what sits behind it shows. */
    private fun statusBar(height: Int = 48) = compose.runOnIdle { AdminHomeShots.injectInsets(checkNotNull(view), height) }

    private fun shoot(name: String, dark: Boolean = true, sheet: Boolean = false, act: () -> Unit = {}, content: @Composable () -> Unit) {
        FakeImages.install(RuntimeEnvironment.getApplication())
        compose.setContent {
            view = LocalView.current
            YardPreview(darkTheme = dark) { CompositionLocalProvider(LocalStudioNav provides remember { StudioNav() }) { content() } }
        }
        settle()
        act()
        settle(4)
        val file = "build/outputs/roborazzi/shop-colours-$name-${if (dark) "dark" else "light"}.png"
        if (sheet) captureScreenRoboImage(file) else compose.onRoot().captureRoboImage(file)
    }

    // region The brand's page

    private fun brand(palette: ShopPalette?, cover: Boolean = true, photos: Boolean = true): BrandProfileModel {
        val brand = StorefrontBrand(
            id = "brd_preview", handle = "acme", name = "Acme Studio", city = "Lagos", country = "NG",
            categories = listOf("streetwear"), verified = true, foundingBadge = true, forSale = true,
        )
        val config = StorefrontConfig(
            intro = "Heavyweight basics cut in Lagos.", announcement = StorefrontConfig.Announcement("Summer drop Friday", "/drops/summer"),
            coverPath = if (cover) "/media/covers/acme.jpg" else null, palette = palette,
        )
        val storefront = PublicStorefront(
            brand = brand,
            storefront = StorefrontVersion(version = 1, publishedAt = "2026-01-01T00:00:00Z", config = config),
            collections = listOf(StorefrontCollection(id = "c1", handle = "core", name = "Core", description = "The pieces we always make.", productIds = listOf("p1", "p2"))),
        )
        return BrandProfileModel.preview(
            storefront, story = "Heavyweight basics cut and sewn in Lagos, in small runs.",
            products = if (photos) PreviewFixtures.products else emptyList(), followers = 1240,
            drops = listOf(Drop(id = "d1", name = "Summer capsule", phase = "live", access = "draw")),
        )
    }

    private fun brandPage(name: String, palette: ShopPalette?, dark: Boolean = true, cover: Boolean = true, photos: Boolean = true, act: () -> Unit = {}) =
        shoot(name, dark, act = act) {
            Reflect.PrivateComposable("space.yardstore.app.features.brands.BrandProfileViewKt", "BrandProfileContent", remember { brand(palette, cover, photos) })
        }

    @Config(qualifiers = "w412dp-h1500dp-port-xhdpi")
    @Test fun brandWithoutColours() = brandPage("brand-none", null)

    @Config(qualifiers = "w412dp-h1500dp-port-xhdpi")
    @Test fun brandLoud() = brandPage("brand-acid", ShopColoursFixtures.palette("loud"))

    @Config(qualifiers = "w412dp-h1500dp-port-xhdpi")
    @Test fun brandGrape() = brandPage("brand-white-violet", ShopColoursFixtures.palette("grape"))

    @Config(qualifiers = "w412dp-h1500dp-port-xhdpi")
    @Test fun brandForest() = brandPage("brand-forest", ShopColoursFixtures.palette("forest"))

    /** The phone's own light mode changes nothing on a page with colours but Yard's bar. */
    @Config(qualifiers = "w412dp-h1500dp-port-xhdpi")
    @Test fun brandForestOnALightPhone() = brandPage("brand-forest", ShopColoursFixtures.palette("forest"), dark = false)

    @Config(qualifiers = "w412dp-h1500dp-port-xhdpi")
    @Test fun brandWithAnOutline() = brandPage("brand-outline", ShopColoursFixtures.preview(ShopColoursFixtures.close))

    /** Another tab: the picked one is filled with the main colour, and the list below it. */
    @Config(qualifiers = "w412dp-h1500dp-port-xhdpi")
    @Test fun brandDrops() = brandPage("brand-acid-drops", ShopColoursFixtures.palette("loud"), act = { compose.onNodeWithText("Drops").performClick() })

    /** No photo at all: a block of the main colour, as in the film. */
    @Test fun brandWithoutPhotos() = brandPage("brand-acid-no-photo", ShopColoursFixtures.palette("loud"), cover = false, photos = false, act = { statusBar() })

    /** The clock reads on that block, then on the page once it is scrolled away. */
    @Config(qualifiers = "w412dp-h500dp-port-xhdpi")
    @Test fun theClockFollowsTheBlock() =
        brandPage("brand-acid-no-photo-scrolled", ShopColoursFixtures.palette("loud"), cover = false, photos = false, act = {
            statusBar()
            val shown = SystemBarClaims.of(checkNotNull(checkNotNull(view).context.hostActivity()).window)
            settle(2)
            assertEquals("light icons on the violet block", false, shown.current?.darkStatus)
            compose.onRoot().performTouchInput { swipeUp() }
            settle(4)
            assertEquals("dark icons on the yellow page", true, shown.current?.darkStatus)
        })

    @Test fun brandFirstScreen() = brandPage("brand-acid-phone", ShopColoursFixtures.palette("loud"), act = { statusBar() })

    @Config(qualifiers = "w1280dp-h800dp-land-hdpi")
    @Test fun brandTablet() = brandPage("brand-white-violet-tablet", ShopColoursFixtures.palette("grape"))

    private fun collection(palette: ShopPalette?) = CollectionModel.preview(
        previewCollection = StorefrontCollection(id = "col_1", handle = "winter", name = "Winter uniform", description = "Heavyweight fleece and wool, cut in Lagos.", productIds = PreviewFixtures.products.map { it.id }),
        brand = ShopCollectionResponse.Brand(id = "brd_preview", handle = "acme", name = "Acme Studio"),
        products = PreviewFixtures.products,
        others = listOf(StorefrontCollection(id = "col_2", handle = "basics", name = "Basics", description = "Everyday pieces.", productIds = listOf("a", "b"))),
        palette = palette,
    )

    @Config(qualifiers = "w412dp-h1500dp-port-xhdpi")
    @Test fun collectionLoud() = shoot("collection-acid") { CollectionScreen(remember { collection(ShopColoursFixtures.palette("loud")) }) }

    @Config(qualifiers = "w412dp-h1500dp-port-xhdpi")
    @Test fun collectionForest() = shoot("collection-forest", dark = false) { CollectionScreen(remember { collection(ShopColoursFixtures.palette("forest")) }) }

    // endregion

    // region Studio › Me › Shop colours

    private fun model(cover: Boolean = true) = StudioShopColoursModel(
        null, preview = ShopColoursFixtures.data, previewCover = if (cover) "/media/covers/acme.jpg" else null, previewPieces = StudioFixtures.products,
    )

    private fun studio(name: String, dark: Boolean = true, cover: Boolean = true, sheet: Boolean = false, act: () -> Unit = {}, pick: (StudioShopColoursModel) -> Unit = {}) {
        val model = model(cover).also(pick)
        shoot("studio-$name", dark, sheet, act) { StudioShopColoursScreen(model) }
    }

    @Test fun studioClassic() = studio("classic")
    @Test fun studioLoud() = studio("acid") { it.pick(ShopColoursFixtures.look("loud")) }
    @Test fun studioLoudOnALightPhone() = studio("acid", dark = false) { it.pick(ShopColoursFixtures.look("loud")) }
    @Test fun studioWithoutPhotos() = studio("no-cover", cover = false) { it.pick(ShopColoursFixtures.look("forest")) }

    /** A mix whose buttons need an outline: the line that says so. */
    @Test fun studioOwn() = studio("own") {
        it.pick(ShopColoursFixtures.look("loud"))
        it.mix(ShopColourPart.Page, ShopColoursFixtures.close.page)
        it.mix(ShopColourPart.Buttons, ShopColoursFixtures.close.main)
    }

    private fun openPicker(well: String) {
        compose.onNodeWithContentDescription("$well colour").performScrollTo().performClick()
        settle(4)
    }

    @Test fun picker() = studio("picker", sheet = true, act = { openPicker("Page") }) { it.pick(ShopColoursFixtures.look("loud")) }
    @Test fun pickerOnALightPhone() = studio("picker", dark = false, sheet = true, act = { openPicker("Buttons") }) { it.pick(ShopColoursFixtures.look("sand")) }

    @Test fun thePickerMixesByHueShadeAndCode() {
        val m = model()
        studioWith(m)
        openPicker("Buttons")
        compose.onNodeWithTag(ShopColourTags.HUE).performTouchInput { down(centerLeft); moveTo(centerRight / 2f); up() }
        settle(1)
        val turned = m.choice!!.colours!!
        assertEquals("the page stays", "#080808", turned.page)
        assertTrue(turned.main != "#9452ff")
        compose.onNodeWithTag(ShopColourTags.SHADE).performTouchInput { down(topLeft) ; up() }
        settle(1)
        assertEquals("no strength, all light is white", "#ffffff", m.choice!!.colours!!.main)
        compose.onNodeWithContentDescription("Colour code").performTextReplacement("0A6847")
        settle(1)
        assertEquals("#0a6847", m.choice!!.colours!!.main)
        // Screen readers turn the bar like a slider.
        compose.onNodeWithTag(ShopColourTags.HUE).performSemanticsAction(SemanticsActions.SetProgress) { it(0f) }
        settle(1)
        assertEquals("#680a0a", m.choice!!.colours!!.main)
        compose.onNodeWithText("Done").performClick()
        settle(6)
        assertTrue(compose.onAllNodesWithText("Done").fetchSemanticsNodes().isEmpty())
        assertTrue(m.ownPicked)
        compose.onNodeWithContentDescription("Yours").assertIsSelected()
    }

    private fun studioWith(m: StudioShopColoursModel) {
        FakeImages.install(RuntimeEnvironment.getApplication())
        compose.setContent { YardPreview(darkTheme = true) { CompositionLocalProvider(LocalStudioNav provides remember { StudioNav() }) { StudioShopColoursScreen(m) } } }
        settle()
    }

    /** The whole way: Me, the row, a look, Save, and an unsaved look dropped on the way out. */
    @Test fun fromMeToSaved() = withStudio {
        compose.onNodeWithText("Shop colours").performScrollTo().performClick()
        settle(10)
        compose.onNodeWithText("Save").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Violet").assertIsSelected()
        compose.onNode(hasScrollToNodeAction().and(SemanticsMatcher.keyIsDefined(SemanticsActions.ScrollBy)).and(hasAnyDot())).performScrollToNode(hasContentDescription("Loud"))
        compose.onNodeWithContentDescription("Loud").performClick()
        settle(4)
        compose.onNodeWithContentDescription("Loud").assertIsSelected()
        compose.onNodeWithText("Save").assertIsEnabled().performClick()
        settle(10)
        assertEquals("""{"accent":"violet","colours":{"page":"#f5ff00","main":"#6d19d9"}}""", FakeYardBackend.savedColours)
        compose.onNodeWithText("Your shop has its new colours.").assertExists()
        compose.onNodeWithText("Save").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Paper").performClick()
        settle(2)
        compose.onNodeWithText("Save").assertIsEnabled()
        compose.runOnIdle { nav.pop() }
        settle(4)
        compose.runOnIdle { nav.push(StudioRoute.ShopColours) }
        settle(10)
        compose.onNodeWithText("Save").assertIsNotEnabled()
    }

    /** Back before the save is answered: it still goes through, and says so. */
    @Test fun aSaveOutlivesTheScreen() = withStudio {
        compose.onNodeWithText("Shop colours").performScrollTo().performClick()
        settle(10)
        compose.onNodeWithContentDescription("Acid").performClick()
        settle(2)
        val answer = CountDownLatch(1)
        FakeYardBackend.saveGate = answer
        compose.onNodeWithText("Save").performClick()
        settle(2)
        compose.runOnIdle { nav.pop() }
        settle(6)
        assertTrue("back on Me", compose.onAllNodesWithText("Save").fetchSemanticsNodes().isEmpty())
        assertTrue(compose.onAllNodesWithText("Your shop has its new colours.").fetchSemanticsNodes().isEmpty())
        answer.countDown()
        settle(6)
        assertEquals("""{"accent":"acid","colours":null}""", FakeYardBackend.savedColours)
        compose.onNodeWithText("Your shop has its new colours.").assertExists()
    }

    /** The row on Me, clear of the bar. */
    @Test fun theRowOnMe() = withStudio {
        compose.onNodeWithText("Send a test notification").performScrollTo()
        settle(4)
        compose.onNodeWithText("Shop colours").assertIsDisplayed()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/shop-colours-studio-me-dark.png")
    }

    @Test fun theRowIsOnlyForMembersWhoPublish() {
        FakeYardBackend.studioProfile = StudioFixtures.profile.copy(role = "fulfilment", permissions = listOf("orders.fulfil"))
        withStudio {
            assertTrue(compose.onAllNodesWithText("Share shop").fetchSemanticsNodes().isNotEmpty())
            assertEquals(0, compose.onAllNodesWithText("Shop colours").fetchSemanticsNodes().size)
        }
    }

    private val nav = StudioNav().also { it.select(StudioTab.Me) }

    private fun hasAnyDot() = SemanticsMatcher("holds the looks") { node -> node.children.any { hasContentDescription("Violet").matches(it) } }

    private fun withStudio(block: () -> Unit) {
        val context: Context = RuntimeEnvironment.getApplication()
        FakeYardBackend.sessionBrands = listOf(StudioFixtures.liveBrand)
        FakeYardBackend.dashboardMode = FakeYardBackend.StudioDashboardMode.Normal
        FakeYardBackend.savedColours = null
        FakeYardBackend.saveGate = null
        val server = FakeYardBackend.start(context)
        FakeImages.install(context)
        try {
            compose.setContent { YardPreview(darkTheme = true) { StudioHarness(enter = true) { StudioRootView(remember { nav }) } } }
            settle(16)
            block()
        } finally {
            FakeYardBackend.saveGate?.countDown()
            FakeYardBackend.saveGate = null
            server.shutdown()
            FakeYardBackend.studioProfile = StudioFixtures.profile
        }
    }

    // endregion
}
