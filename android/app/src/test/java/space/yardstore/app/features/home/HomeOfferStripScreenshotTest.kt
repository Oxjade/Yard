package space.yardstore.app.features.home

import android.app.Application
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.yard

/**
 * The offer strip on a 390dp phone under Home's tabs: `build/outputs/roborazzi/home-offer-strip-<dark|light>.png`
 * (the seed offer, a long message that truncates while the link stays whole, words alone) and
 * `home-offer-strip-large-*` (font scale 2: the words wrap, the link goes under them). Recorded
 * with -Proborazzi.test.record=true. Also checks what TalkBack gets: one link stop with the words and
 * the link's label, and × as "Dismiss offer".
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w390dp-h844dp-port-xhdpi")
class HomeOfferStripScreenshotTest(private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun params(): List<Array<Any>> = listOf(arrayOf<Any>(true), arrayOf<Any>(false))
    }

    @get:Rule val compose = createComposeRule()
    private val mode get() = if (dark) "dark" else "light"

    private fun settle() = repeat(4) {
        compose.mainClock.advanceTimeBy(250)
        compose.waitForIdle()
    }

    @Composable
    private fun Strips(onOpen: () -> Unit = {}, onDismiss: () -> Unit = {}) {
        Column(Modifier.fillMaxSize().background(Color.yard.bg), verticalArrangement = Arrangement.spacedBy(Spacing.l)) {
            Column {
                HomeTabStrip(
                    tabs = listOf(HomeTab.ForYou, HomeTab.Following, HomeTab.Category(HomeCategory("tops", "Tops", 12))),
                    selectedId = HomeTab.ForYou.id,
                    onSelect = {},
                )
                OfferStripView("Your first 3 months on us.", "Start selling now", onOpen = onOpen, onDismiss = onDismiss)
            }
            OfferStripView(
                "Free delivery on every order from independent Lagos brands this weekend only.",
                "Shop the brands",
                onOpen = {},
                onDismiss = {},
            )
            OfferStripView("Yard is closed for repairs on Sunday morning.", null, onOpen = {}, onDismiss = {})
        }
    }

    @Test fun strips() {
        compose.setContent { YardPreview(darkTheme = dark) { Strips() } }
        settle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/home-offer-strip-$mode.png")
    }

    @Test fun largeText() {
        compose.setContent {
            YardPreview(darkTheme = dark) {
                val density = LocalDensity.current
                CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale = 2f)) { Strips() }
            }
        }
        settle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/home-offer-strip-large-$mode.png")
    }

    @Test fun talkBackGetsTheLinkAndTheDismissButton() {
        var opened = 0
        compose.setContent { YardPreview(darkTheme = dark) { Strips(onOpen = { opened++ }) } }
        settle()

        // The words and the link are one stop that opens the link ("double tap to Start selling now").
        val link = compose.onNodeWithText("Your first 3 months on us.")
        link.assertHasClickAction()
        assertEquals("Start selling now", link.fetchSemanticsNode().config.getOrNull(SemanticsActions.OnClick)?.label)
        // The one-line strip is 32dp tall; the link still gets a 48dp touch area.
        val linkTouch = link.fetchSemanticsNode().touchBoundsInRoot
        assertTrue("link touch height ${linkTouch.height}px", linkTouch.height >= with(compose.density) { 48.dp.toPx() } - 0.5f)
        compose.onNodeWithText("Start selling now").assertHasClickAction()
        link.performClick()
        assertEquals(1, opened)

        // Words alone (no link): nothing to tap but ×.
        compose.onNodeWithText("Yard is closed for repairs on Sunday morning.").assertHasNoClickAction()
    }

    @Test fun dismissCallsBack() {
        var dismissed = 0
        compose.setContent {
            YardPreview(darkTheme = dark) {
                OfferStripView("Your first 3 months on us.", "Start selling now", onOpen = {}, onDismiss = { dismissed++ })
            }
        }
        settle()
        val close = compose.onNodeWithContentDescription("Dismiss offer").assertHasClickAction()
        // A 32dp ×, as YardSupport's: Compose still gives it a 48dp touch area.
        val touch = close.fetchSemanticsNode().touchBoundsInRoot
        val min = with(compose.density) { 48.dp.toPx() }
        assertTrue("× touch area ${touch.width}×${touch.height}px", touch.width >= min - 0.5f && touch.height >= min - 0.5f)
        close.performClick()
        assertEquals(1, dismissed)
    }
}
