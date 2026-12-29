package space.yardstore.app.screenshots

import android.app.Application
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureRoboImage
import com.github.takahirom.roborazzi.captureScreenRoboImage
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.stores.SessionStore
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.studio.LocalStudioNav
import space.yardstore.app.features.studio.LocalStudioStore
import space.yardstore.app.features.studio.PromoDayDialog
import space.yardstore.app.features.studio.StudioNav
import space.yardstore.app.features.studio.StudioPromoCode
import space.yardstore.app.features.studio.StudioPromoCodeEditor
import space.yardstore.app.features.studio.StudioPromoCodeEditorScreen
import space.yardstore.app.features.studio.StudioPromoCodesPage
import space.yardstore.app.features.studio.StudioPromoCodesScreen
import space.yardstore.app.features.studio.StudioPromoDeleteSheet
import space.yardstore.app.features.studio.StudioPromoPreview
import space.yardstore.app.features.studio.StudioPromoProductsContent
import space.yardstore.app.features.studio.StudioPromoProductsModel
import space.yardstore.app.features.studio.StudioPromoShop
import space.yardstore.app.features.studio.StudioRootView
import space.yardstore.app.features.studio.StudioRoute
import space.yardstore.app.features.studio.StudioStore
import space.yardstore.app.features.studio.StudioTab
import java.time.Instant

/**
 * Studio › Promo codes (phone, whole page): `build/outputs/roborazzi/studio-promos-<dark|light>.png`
 * (the list), `-readonly`, `-empty`, `-create`, `-create-errors`, `-edit` (all fields), `-fixed` (an amount), `-used` (locked),
 * `-products`, `-calendar` and `-delete`; `-me-dark` is the row on Me ([StudioPromoCodesUiTest]).
 */
@OptIn(ExperimentalRoborazziApi::class)
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h1250dp-port-xhdpi")
class StudioPromoCodesScreenshotTest(private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun params(): List<Array<Any>> = listOf(arrayOf<Any>(true), arrayOf<Any>(false))
    }

    @get:Rule val compose = createComposeRule()
    private val mode get() = if (dark) "dark" else "light"
    private val list = StudioPromoPreview.model()

    private fun shoot(name: String, screen: Boolean = false, content: @Composable () -> Unit) {
        val studio = StudioStore(APIClient.shared, SessionStore(APIClient.shared))
        compose.setContent {
            YardPreview(darkTheme = dark) {
                CompositionLocalProvider(LocalStudioNav provides StudioNav(), LocalStudioStore provides studio) { content() }
            }
        }
        repeat(6) {
            compose.mainClock.advanceTimeBy(250)
            compose.waitForIdle()
        }
        val path = "build/outputs/roborazzi/studio-promos$name-$mode.png"
        if (screen) captureScreenRoboImage(path) else compose.onRoot().captureRoboImage(path)
    }

    private fun editor(code: StudioPromoCode?) = StudioPromoCodeEditor(list, code, StudioPromoShop("NGN", "Africa/Lagos"), Instant.parse("2026-12-29T09:00:00Z"))

    @Test fun codes() = shoot("") { StudioPromoCodesScreen(list) }

    @Test fun readOnly() = shoot("-readonly") { StudioPromoCodesScreen(StudioPromoPreview.model(canEdit = false)) }

    @Test fun empty() = shoot("-empty") { StudioPromoCodesScreen(StudioPromoPreview.model(codes = emptyList())) }

    @Test fun create() = shoot("-create") { StudioPromoCodeEditorScreen(isNew = true, editor(null), list) }

    @Test fun createErrors() {
        val e = editor(null)
        e.edit { it.copy(code = "AB", discount = StudioPromoCode.Discount.Fixed, value = "", scope = StudioPromoCode.Scope.Products, noEnd = false, endsOn = "2027-01-31", isLimited = true, usageLimit = "0") }
        runBlocking { e.save() }
        shoot("-create-errors") { StudioPromoCodeEditorScreen(isNew = true, e, list) }
    }

    @Test fun edit() {
        val e = editor(StudioPromoPreview.codes[0].copy(used = 0, salesMinor = 0, usageLimit = 200, endsOn = "2027-01-31"))
        shoot("-edit") { StudioPromoCodeEditorScreen(isNew = false, e, list) }
    }

    @Test fun fixedAmount() {
        shoot("-fixed") { StudioPromoCodeEditorScreen(isNew = false, editor(StudioPromoPreview.codes[1]), list) }
        compose.onNodeWithText("Never more than 90% of the pieces it covers.").assertIsDisplayed()
    }

    @Test fun used() = shoot("-used") { StudioPromoCodeEditorScreen(isNew = false, editor(StudioPromoPreview.codes[0]), list) }

    @Test fun products() = shoot("-products") {
        Column(Modifier.fillMaxSize().background(Color.yard.bg)) {
            StudioPromoProductsContent(StudioPromoProductsModel(null, StudioFixtures.products), listOf(StudioFixtures.products[1].id), onClose = {}) {}
        }
    }

    @Test fun calendar() = shoot("-calendar", screen = true) { PromoDayDialog("2026-12-29", "2026-12-29", onDismiss = {}) {} }

    @Test fun delete() = shoot("-delete", screen = true) {
        StudioPromoCodesScreen(list)
        StudioPromoDeleteSheet(StudioPromoPreview.codes[0], onDismiss = {}) {}
    }
}

/** The whole way through Studio itself: the row on Me, the list, a code, a pause from the list. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h915dp-port-xhdpi")
class StudioPromoCodesUiTest {
    @get:Rule val compose = createComposeRule()
    private val nav = StudioNav().also { it.select(StudioTab.Me) }

    private fun settle(times: Int = 10) = repeat(times) {
        compose.mainClock.advanceTimeBy(250)
        compose.waitForIdle()
        Thread.sleep(20)
    }

    private fun withStudio(promoCodes: StudioPromoCodesPage?, block: () -> Unit) {
        val context: Context = RuntimeEnvironment.getApplication()
        FakeYardBackend.sessionBrands = listOf(StudioFixtures.liveBrand)
        FakeYardBackend.dashboardMode = FakeYardBackend.StudioDashboardMode.Normal
        FakeYardBackend.promoCodes = promoCodes
        val server = FakeYardBackend.start(context)
        FakeImages.install(context)
        try {
            compose.setContent { YardPreview(darkTheme = true) { StudioHarness(enter = true) { StudioRootView(remember { nav }) } } }
            settle(16)
            block()
        } finally {
            server.shutdown()
            FakeYardBackend.promoCodes = StudioFixtures.promoCodes
        }
    }

    @Test fun fromMeToACode() = withStudio(StudioFixtures.promoCodes) {
        compose.onNodeWithText("Send a test notification").performScrollTo()
        settle(4)
        compose.onNodeWithText("New orders by email").assertExists()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/studio-promos-me-dark.png")
        compose.onNodeWithText("Promo codes").performScrollTo().performClick()
        settle()
        assertEquals(StudioRoute.PromoCodes, nav.top)
        compose.onNodeWithText("WELCOME10").performClick()
        settle()
        compose.onNodeWithText("Edit promo code").assertIsDisplayed()
        compose.onNodeWithText("Save promo code").assertIsNotEnabled()
        compose.onNodeWithText("10").performTextReplacement("20")
        settle(2)
        compose.onNodeWithText("Save promo code").assertIsEnabled()
        // Leaving drops what wasn't saved.
        compose.runOnIdle { nav.pop() }
        settle()
        compose.onNodeWithText("WELCOME10").performClick()
        settle()
        compose.onNodeWithText("Save promo code").assertIsNotEnabled()
        compose.runOnIdle { nav.pop() }
        settle()
        compose.onNodeWithContentDescription("Create promo code").performClick()
        settle()
        assertEquals(StudioRoute.PromoCode(null), nav.top)
        compose.onNodeWithText("Not case-sensitive for shoppers.").assertIsDisplayed()
    }

    @Test fun aLongPressOffersTheRest() = withStudio(StudioFixtures.promoCodes) {
        compose.runOnIdle { nav.push(StudioRoute.PromoCodes) }
        settle()
        compose.onNodeWithText("NIGHTBUS15").performTouchInput { longClick() }
        settle(4)
        for (action in listOf("Copy code", "Pause", "Delete")) compose.onNodeWithText(action).assertExists()
    }

    @Test fun readersGetNoWayToChangeOne() = withStudio(StudioFixtures.promoCodes.copy(canEdit = false)) {
        compose.runOnIdle { nav.push(StudioRoute.PromoCodes) }
        settle()
        compose.onNodeWithText("NIGHTBUS15").performClick()
        settle(4)
        assertEquals(StudioRoute.PromoCodes, nav.top)
        compose.onNodeWithText("NIGHTBUS15").performTouchInput { longClick() }
        settle(4)
        compose.onNodeWithText("Copy code").assertExists()
        assertEquals(0, compose.onAllNodesWithText("Delete").fetchSemanticsNodes().size)
        assertEquals(0, compose.onAllNodesWithContentDescription("Create promo code").fetchSemanticsNodes().size)
    }

    @Test fun anOlderServerHasNoRow() = withStudio(null) {
        assertTrue(compose.onAllNodesWithText("Share shop").fetchSemanticsNodes().isNotEmpty())
        assertEquals(0, compose.onAllNodesWithText("Promo codes").fetchSemanticsNodes().size)
    }
}
