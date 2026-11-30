package space.yardstore.app.screenshots

import android.app.Application
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
import space.yardstore.app.features.bag.CheckoutAddressSection
import space.yardstore.app.features.bag.CheckoutModel
import space.yardstore.app.features.bag.GeoAddress
import space.yardstore.app.features.bag.GeoFix
import space.yardstore.app.features.bag.LocateFill
import space.yardstore.app.features.bag.LocateState
import space.yardstore.app.features.shop.PriceFilterRange
import space.yardstore.app.features.shop.PriceFilterValue
import space.yardstore.app.features.shop.PriceSheetContent

/**
 * The Price sheet (a range set) and the checkout's delivery address right after "Use my current
 * location" filled it: `build/outputs/roborazzi/price-sheet-<dark|light>.png`,
 * `address-located-<dark|light>.png`.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h915dp-port-xhdpi")
class LocationPriceScreenshotTest(private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun params(): List<Array<Any>> = listOf(arrayOf<Any>(true), arrayOf<Any>(false))
    }

    @get:Rule val compose = createComposeRule()
    private val mode get() = if (dark) "dark" else "light"

    @Test fun priceSheet() {
        compose.setContent {
            YardPreview(darkTheme = dark) {
                Column(Modifier.fillMaxSize().background(Color.yard.bg).padding(top = Spacing.l)) {
                    PriceSheetContent(PriceFilterValue(PriceFilterRange(25_000.0, 50_000.0), "NGN"), "NGN", onClose = {}, onApply = {})
                }
            }
        }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/price-sheet-$mode.png")
    }

    @Test fun addressAfterLocate() {
        val model = CheckoutModel().also {
            it.changeCountry("NG")
            it.city = "Ikeja"
        }
        val fill = model.fillFromLocation(GeoFix(6.6018, 3.3515, GeoAddress("12 Allen Avenue, Allen", "Ikeja", "Lagos", "100271", "NG")))
        val message = (fill as LocateFill.Filled).message
        compose.setContent {
            YardPreview(darkTheme = dark) {
                Column(Modifier.fillMaxSize().background(Color.yard.bg).verticalScroll(rememberScrollState()).padding(Spacing.gutter)) {
                    CheckoutAddressSection(model, locateState = LocateState.Done(message))
                }
            }
        }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/address-located-$mode.png")
    }
}
