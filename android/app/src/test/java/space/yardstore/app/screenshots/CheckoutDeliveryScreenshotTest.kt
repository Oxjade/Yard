package space.yardstore.app.screenshots

import android.app.Application
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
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
import space.yardstore.app.features.bag.CheckoutShippingSection
import space.yardstore.app.features.bag.DeliveryPlan
import space.yardstore.app.features.bag.checkoutThreeBrandsPreviewModel

/**
 * The checkout's Shipping step with three brands (phone width, tall enough for the whole step):
 * "Set all" (Cheapest / Fastest), each brand's options and "Your parcels".
 * `build/outputs/roborazzi/checkout-3-brands-<dark|light>.png` (today's default preselection) and
 * `checkout-3-brands-fastest-<dark|light>.png` (after "Set all › Fastest").
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h1500dp-port-xhdpi")
class CheckoutDeliveryScreenshotTest(private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun params(): List<Array<Any>> = listOf(arrayOf<Any>(true), arrayOf<Any>(false))
    }

    @get:Rule val compose = createComposeRule()
    private val mode get() = if (dark) "dark" else "light"

    private fun capture(name: String, fastest: Boolean) {
        val model = checkoutThreeBrandsPreviewModel()
        if (fastest) model.setAllDelivery(DeliveryPlan.Preference.Fastest)
        val cart = model.cart!!
        compose.setContent {
            YardPreview(darkTheme = dark) {
                Column(Modifier.fillMaxSize().background(Color.yard.bg).padding(Spacing.gutter)) {
                    CheckoutShippingSection(model, cart, onRemoveBrand = {})
                }
            }
        }
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/$name-$mode.png")
    }

    @Test fun threeBrands() = capture("checkout-3-brands", fastest = false)

    @Test fun threeBrandsFastest() = capture("checkout-3-brands-fastest", fastest = true)
}
