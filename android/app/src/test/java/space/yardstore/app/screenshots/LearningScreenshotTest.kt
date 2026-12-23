package space.yardstore.app.screenshots

import android.app.Application
import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureRoboImage
import com.github.takahirom.roborazzi.captureScreenRoboImage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import space.yardstore.app.core.activity.ActivityCenter
import space.yardstore.app.core.activity.LocalActivityCenter
import space.yardstore.app.core.models.ShopperBrand
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.features.feedback.FeedbackAvailability
import space.yardstore.app.features.orders.OrderDetailModel
import space.yardstore.app.features.orders.OrderDetailScreen
import space.yardstore.app.features.orders.OrderFeedbackPreviewData
import space.yardstore.app.features.orders.OrderPreviewData
import space.yardstore.app.features.orders.OrderQuestion
import space.yardstore.app.features.product.PieceOpinionModel
import space.yardstore.app.features.product.ProductDetailModel
import space.yardstore.app.features.product.ProductDetailPreviewData
import space.yardstore.app.features.studio.StudioNav
import space.yardstore.app.features.studio.StudioRootView
import space.yardstore.app.features.studio.StudioTab
import space.yardstore.app.features.you.SettingsView
import space.yardstore.app.features.you.YouView

/**
 * What the app learns from and asks for (Docs/activity.md): "More like this" and "Not for me", the
 * Personal picks rows, "How is it?" and "Send feedback".
 * `build/outputs/roborazzi/taste-<name>-<dark|light>.png`.
 */
@OptIn(ExperimentalRoborazziApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h915dp-port-xhdpi")
class LearningScreenshotTest {
    @get:Rule val compose = createComposeRule()

    private val background = CoroutineScope(Job())

    @Before fun setUp() {
        FeedbackAvailability.isAvailable = true
    }

    @After fun tearDown() = background.coroutineContext[Job]!!.cancel()

    private fun settle(rounds: Int = 8) = repeat(rounds) {
        compose.mainClock.advanceTimeBy(250)
        compose.waitForIdle()
        Thread.sleep(40)
    }

    private fun file(name: String, dark: Boolean) = "build/outputs/roborazzi/taste-$name-${if (dark) "dark" else "light"}.png"

    private fun shoot(name: String, dark: Boolean, sheet: Boolean = false) {
        settle(4)
        if (sheet) captureScreenRoboImage(file(name, dark)) else compose.onRoot().captureRoboImage(file(name, dark))
    }

    private fun show(dark: Boolean, signedIn: Boolean = true, content: @Composable () -> Unit) {
        FakeImages.install(RuntimeEnvironment.getApplication())
        compose.setContent { YardPreview(darkTheme = dark, signedIn = signedIn) { content() } }
        settle()
    }

    /** With the fake backend and an [ActivityCenter] that talks to it. */
    private fun withBackend(dark: Boolean, signedIn: Boolean = true, content: @Composable () -> Unit, act: () -> Unit) {
        val context: Context = RuntimeEnvironment.getApplication()
        FakeYardBackend.sessionBrands = emptyList()
        val server = FakeYardBackend.start(context)
        val activity = ActivityCenter(APIClient.shared, background, CoroutineScope(Dispatchers.Main.immediate + background.coroutineContext[Job]!!))
        try {
            show(dark, signedIn) { CompositionLocalProvider(LocalActivityCenter provides activity, content = content) }
            act()
        } finally {
            server.shutdown()
        }
    }

    // region More like this, Not for me

    private fun product(name: String, dark: Boolean, opinion: PieceOpinionModel?, line: String) {
        show(dark) {
            Reflect.PrivateComposable(
                "space.yardstore.app.features.product.ProductDetailViewKt", "ProductDetailScreen",
                remember { ProductDetailModel(ProductDetailPreviewData.product) }, opinion,
            )
        }
        compose.onAllNodes(hasScrollToNodeAction()).onFirst().performScrollToNode(hasText(line))
        settle(2)
        compose.onNodeWithText(line).assertIsDisplayed()
        shoot(name, dark)
    }

    @Config(qualifiers = "w412dp-h1700dp-port-xhdpi")
    @Test fun opinionDark() = product("product", true, PieceOpinionModel.preview(), "Not for me")

    @Config(qualifiers = "w412dp-h1700dp-port-xhdpi")
    @Test fun opinionLight() = product("product", false, PieceOpinionModel.preview(), "Not for me")

    @Config(qualifiers = "w412dp-h1700dp-port-xhdpi")
    @Test fun notForMeDark() = product("product-not-for-me", true, PieceOpinionModel.preview(PieceOpinionModel.Said.Less), "Undo")

    private fun opinions(dark: Boolean) {
        show(dark) { Reflect.PrivateComposable("space.yardstore.app.features.product.PieceOpinionKt", "OpinionPreviews") }
        shoot("opinion-states", dark)
    }

    @Config(qualifiers = "w412dp-h420dp-port-xhdpi")
    @Test fun opinionStatesDark() = opinions(true)

    @Config(qualifiers = "w412dp-h420dp-port-xhdpi")
    @Test fun opinionStatesLight() = opinions(false)

    /** The brand's own team sees no such line. */
    @Config(qualifiers = "w412dp-h1700dp-port-xhdpi")
    @Test fun noOpinionOnTheirOwnPiece() {
        val product = ProductDetailPreviewData.product
        FakeYardBackend.sessionBrands = listOf(ShopperBrand(id = product.brandId, handle = "acme", name = "Acme Studio", role = "viewer"))
        val server = FakeYardBackend.start(RuntimeEnvironment.getApplication())
        try {
            show(dark = true) {
                StudioHarness(enter = false) {
                    Reflect.PrivateComposable(
                        "space.yardstore.app.features.product.ProductDetailViewKt", "ProductDetailScreen",
                        remember { ProductDetailModel(product) }, remember { PieceOpinionModel.preview() },
                    )
                }
            }
            compose.onAllNodes(hasScrollToNodeAction()).onFirst().performScrollToNode(hasText("Details"))
            settle(2)
        } finally {
            server.shutdown()
            FakeYardBackend.sessionBrands = emptyList()
        }
        assertTrue(compose.onAllNodesWithText("Not for me").fetchSemanticsNodes().isEmpty())
    }

    // endregion

    // region Personal picks

    private fun settings(dark: Boolean) = withBackend(dark, content = { SettingsView() }) {
        compose.onNodeWithText("Clear my activity").assertExists()
        compose.onNodeWithText("Personal picks").assertExists()
        shoot("settings", dark)
        compose.onNodeWithText("Clear my activity").performScrollTo().performClick()
        settle(4)
        compose.onNodeWithText("This can't be undone.", substring = true).assertIsDisplayed()
        shoot("settings-clear", dark, sheet = true)
    }

    @Config(qualifiers = "w412dp-h1100dp-port-xhdpi")
    @Test fun settingsDark() = settings(true)

    @Config(qualifiers = "w412dp-h1100dp-port-xhdpi")
    @Test fun settingsLight() = settings(false)

    /** Signed out there is nothing to switch, only this device's activity to clear. */
    @Config(qualifiers = "w412dp-h1100dp-port-xhdpi")
    @Test fun settingsSignedOut() = withBackend(true, signedIn = false, content = { SettingsView() }) {
        assertTrue(compose.onAllNodesWithText("Personal picks").fetchSemanticsNodes().isEmpty())
        shoot("settings-signed-out", true)
    }

    // endregion

    // region How is it?

    private val data = OrderFeedbackPreviewData
    private val delivered = OrderPreviewData.detail.copy(
        summary = OrderPreviewData.detail.summary.let { it.copy(states = it.states.copy(merchant = "delivered", fulfilment = "delivered")) },
    )

    private fun order(name: String, dark: Boolean, questions: List<OrderQuestion>, act: () -> Unit = {}) {
        show(dark) {
            OrderDetailScreen("or_1", remember { OrderDetailModel(delivered, brandCity = "Lagos") }, isPreview = true, previewQuestions = questions)
        }
        compose.onAllNodes(hasScrollToNodeAction()).onFirst().performScrollToNode(hasText("Each brand ships its own order", substring = true))
        settle(2)
        act()
        shoot(name, dark)
    }

    @Test fun howIsItDark() = order("order-asked", true, listOf(data.question(data.asked)))

    @Test fun howIsItLight() = order("order-asked", false, listOf(data.question(data.asked)))

    private fun several() = listOf(data.question(data.answered, open = true), data.question(data.saidMore), data.question(data.closed))

    @Config(qualifiers = "w412dp-h1300dp-port-xhdpi")
    @Test fun severalPiecesDark() = order("order-answered", true, several()) { reads() }

    @Config(qualifiers = "w412dp-h1300dp-port-xhdpi")
    @Test fun severalPiecesLight() = order("order-answered", false, several()) { reads() }

    private fun reads() {
        compose.onNodeWithText("Saved. Thank you.").assertExists()
        compose.onAllNodesWithText("Love it").onFirst().assertIsSelected()
        compose.onNodeWithText("Quality, Looks like the photos\nThe waist runs a little big.").assertExists()
        compose.onNodeWithText("You said: Love it").assertExists()
        // The one that can no longer be answered offers nothing.
        assertTrue(compose.onAllNodesWithText("Edit").fetchSemanticsNodes().size == 1)
    }

    // endregion

    // region Send feedback

    private fun me(dark: Boolean) = withBackend(dark, content = { YouView() }) {
        compose.onNodeWithText("Send feedback").performScrollTo()
        shoot("me", dark)
        compose.onNodeWithText("Send feedback").performClick()
        settle(6)
        shoot("feedback", dark, sheet = true)
        compose.onNodeWithText("Problem").performClick()
        settle(2)
        words().performTextInput("The map stays grey when I open Around me.")
        settle(2)
        compose.onNodeWithText("What happened, and where?").assertExists()
        shoot("feedback-problem", dark, sheet = true)
    }

    private val isReadOut = SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)

    private fun words(): SemanticsNodeInteraction = compose.onAllNodes(hasSetTextAction()).onFirst()

    @Test fun meDark() = me(true)

    @Test fun meLight() = me(false)

    @Test fun feedbackSignedOut() = withBackend(true, signedIn = false, content = { YouView() }) {
        compose.onNodeWithText("Send feedback").performScrollTo().performClick()
        settle(6)
        compose.onNodeWithText("Send").performClick()
        settle(2)
        // TalkBack reads both out, and says what the three kinds are for.
        compose.onNodeWithText("Choose one.").assert(isReadOut)
        compose.onNodeWithText("Write a few words first.").assert(isReadOut)
        compose.onNodeWithContentDescription("Kind of feedback").assertExists()
        compose.onNodeWithText("Only if we may write back about this.").assertExists()
        shoot("feedback-signed-out", true, sheet = true)
    }

    private fun studio(dark: Boolean) {
        val context: Context = RuntimeEnvironment.getApplication()
        FakeYardBackend.sessionBrands = listOf(StudioFixtures.liveBrand)
        val server = FakeYardBackend.start(context)
        try {
            show(dark) { StudioHarness(enter = true) { StudioRootView(remember { StudioNav().also { it.select(StudioTab.Me) } }) } }
            settle()
            compose.onNodeWithText("Send feedback").performScrollTo()
            settle(4)
            compose.onNodeWithText("Send feedback").assertIsDisplayed()
            shoot("studio-me", dark)
        } finally {
            server.shutdown()
            FakeYardBackend.sessionBrands = emptyList()
        }
    }

    @Test fun studioDark() = studio(true)

    @Test fun studioLight() = studio(false)

    // endregion
}
