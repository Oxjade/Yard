package space.yardstore.app.screenshots

import android.app.Application
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.bag.BagPromoCheck
import space.yardstore.app.features.bag.CheckoutModel
import space.yardstore.app.features.bag.CheckoutSummarySection
import space.yardstore.app.features.bag.checkoutPreviewModel
import space.yardstore.app.features.bag.checkoutThreeBrandsPreviewModel

/**
 * The checkout's order summary with the promo code line in each state (phone width):
 * `build/outputs/roborazzi/checkout-promo-<closed|open|refused|applied|two|none>-<dark|light>.png`.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h900dp-port-xhdpi")
class CheckoutPromoScreenshotTest(private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun params(): List<Array<Any>> = listOf(arrayOf<Any>(true), arrayOf<Any>(false))
    }

    @get:Rule val compose = createComposeRule()
    private val mode get() = if (dark) "dark" else "light"
    private val welcome = BagPromoCheck.Applied("b1", "Acme Studio", "WELCOME10", "10% off", 684_000)

    private fun show(model: CheckoutModel) {
        compose.setContent {
            YardPreview(darkTheme = dark) {
                Column(Modifier.fillMaxSize().background(Color.yard.bg).padding(Spacing.gutter)) {
                    CheckoutSummarySection(model, model.cart!!)
                }
            }
        }
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
    }

    private fun capture(name: String) = compose.onRoot().captureRoboImage("build/outputs/roborazzi/checkout-promo-$name-$mode.png")

    @Test fun closedThenOpen() {
        show(checkoutPreviewModel().also { it.previewPromos() })
        capture("closed")
        compose.onNodeWithText("Add promo code").performClick()
        compose.mainClock.advanceTimeBy(1_000)
        compose.onNodeWithText("Apply").assertIsDisplayed()
        capture("open")
    }

    @Test fun refused() {
        show(checkoutPreviewModel().also { it.previewPromos(typed = "SAVE20", error = "This code has ended.") })
        compose.onNodeWithText("This code has ended.").assertIsDisplayed()
        capture("refused")
    }

    @Test fun appliedThenRemoved() {
        show(checkoutPreviewModel().also { it.previewPromos(applied = listOf(welcome)) })
        capture("applied")
        compose.onNodeWithText("Promo WELCOME10").assertIsDisplayed()
        compose.onNodeWithText("−₦6,840").assertIsDisplayed()
        compose.onAllNodesWithText("Add promo code").assertCountEquals(0)
        compose.onNodeWithContentDescription("Remove WELCOME10").performClick()
        compose.waitForIdle()
        compose.onAllNodesWithText("Promo WELCOME10").assertCountEquals(0)
        compose.onNodeWithText("Add promo code").assertIsDisplayed()
    }

    /** Three brands, two with a code: the third can still have one. The same word at two brands is one row, added up. */
    @Test fun severalBrands() {
        show(
            checkoutThreeBrandsPreviewModel().also {
                it.previewPromos(applied = listOf(welcome, BagPromoCheck.Applied("b2", "Lagos Static", "WELCOME10", "₦5,000 off", 500_000)))
            },
        )
        compose.onAllNodesWithText("Promo WELCOME10").assertCountEquals(1)
        compose.onNodeWithText("−₦11,840").assertIsDisplayed()
        compose.onNodeWithText("Add another promo code").assertIsDisplayed()
        capture("two")
    }

    /** The code couldn't be priced for this bag: its row has no amount, and why with Retry under it. */
    @Test fun unchecked() {
        show(checkoutPreviewModel().also { it.previewPromos(unchecked = listOf("WELCOME10")) })
        compose.onNodeWithText("Promo WELCOME10").assertIsDisplayed()
        compose.onNodeWithText("Your promo code couldn't be checked. Try again, or remove it.").assertIsDisplayed()
        compose.onNodeWithText("Retry").assertIsDisplayed()
        capture("unchecked")
        compose.onNodeWithContentDescription("Remove WELCOME10").performClick()
        compose.waitForIdle()
        compose.onAllNodesWithText("Retry").assertCountEquals(0)
        compose.onNodeWithText("Add promo code").assertIsDisplayed()
    }

    /** A server from before promo codes: the summary is as it was. */
    @Test fun olderServer() {
        show(checkoutPreviewModel())
        compose.onAllNodesWithText("Add promo code").assertCountEquals(0)
        capture("none")
    }
}
