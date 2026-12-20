package space.yardstore.app.features.home

import android.app.Application
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import space.yardstore.app.designsystem.YardPreview

/**
 * Where the offer strip lands in Home's feed (`HomeFeedView` + `HomeOfferStore` against a fake
 * server, 390dp phone): an offer that arrives after the feed is already on screen (a slower answer,
 * or a resume a minute later) shows at the very top, above the first tile, not inserted out of sight
 * above the grid's scroll position; × takes it away and the tiles move up under the tabs.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w390dp-h844dp-port-xhdpi")
class HomeOfferPlacementTest {
    @get:Rule val compose = createComposeRule()

    private var fake: HomeFakeServer? = null

    @Before fun setUp() {
        HomeOfferDismissal.dismiss("")
    }

    @After fun tearDown() {
        fake?.shutdown()
        HomeOfferDismissal.dismiss("")
    }

    private fun settle() = repeat(4) {
        compose.mainClock.advanceTimeBy(250)
        compose.waitForIdle()
    }

    @Test fun anOfferThatArrivesAfterTheFeedShowsAtTheTop() {
        var offerOn = false
        val f = HomeFakeServer { path, _ ->
            when (path) {
                "/api/catalog/products" -> json(productsPage((1..12).map { productJson("prd_$it") }, nextOffset = null))
                "/api/catalog/brands" -> json(brandsPage(emptyList()))
                "/api/drops" -> json(dropsPage(emptyList()))
                HomeOfferRules.PATH -> json(if (offerOn) SEED_EVERYONE else """{"announcement":null}""")
                else -> errorJson(404, "Not found")
            }
        }.also { fake = it }
        val tab = HomeTab.Category(HomeCategory("tops", "Tops", 12))
        lateinit var model: HomeFeedModel
        lateinit var offer: HomeOfferStore
        compose.setContent {
            val scope = rememberCoroutineScope()
            model = remember { HomeFeedModel(tab, scope, f.api) }
            offer = remember { HomeOfferStore(scope, f.api) }
            YardPreview(darkTheme = true) {
                HomeFeedView(model = model, gridStates = remember { HomeGridStates() }, offer = offer)
            }
        }
        compose.waitUntil(10_000) { model.phase == HomeFeedPhase.Loaded }
        settle()
        val firstTileTop = compose.onNodeWithText("Piece prd_1").assertIsDisplayed().fetchSemanticsNode().boundsInRoot.top

        // The offer goes live once the feed is already on screen.
        offerOn = true
        offer.load()
        compose.waitUntil(10_000) { offer.announcement != null }
        settle()
        val dismiss = compose.onNodeWithContentDescription("Dismiss offer").assertIsDisplayed()
        val strip = dismiss.fetchSemanticsNode().boundsInRoot
        val tileTop = compose.onNodeWithText("Piece prd_1").assertIsDisplayed().fetchSemanticsNode().boundsInRoot.top
        assertEquals("the strip sits flush at the top of the feed", 0f, strip.top, 0.5f)
        assertTrue("the first tile moved down under the strip ($tileTop vs $firstTileTop)", tileTop > firstTileTop && tileTop >= strip.bottom)

        // × takes it away for this id; the first tile is back under the tabs.
        dismiss.performClick()
        settle()
        compose.onNodeWithContentDescription("Dismiss offer").assertDoesNotExist()
        assertEquals("ann_1", HomeOfferDismissal.dismissedId)
        assertEquals(firstTileTop, compose.onNodeWithText("Piece prd_1").fetchSemanticsNode().boundsInRoot.top, 0.5f)
    }

    private companion object {
        const val SEED_EVERYONE =
            """{"announcement":{"id":"ann_1","message":"Your first 3 months on us.","linkLabel":"Start selling now","linkPath":"/sell","audience":"everyone","endsAt":null}}"""
    }
}
