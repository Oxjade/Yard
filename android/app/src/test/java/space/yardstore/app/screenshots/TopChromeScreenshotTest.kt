package space.yardstore.app.screenshots

import android.app.Application
import android.content.Context
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import space.yardstore.app.designsystem.components.YardTopChromeScope

/**
 * The top chrome while scrolling (TopChrome.kt): the Shop at rest, scrolled a little (the bar's
 * edge) and scrolled past the header (the filter strip pinned under the bar, carrying the edge).
 * Bar and strip must read as one solid surface, content disappearing cleanly under it.
 *
 *   ./gradlew :app:testDebugUnitTest --tests '*TopChromeScreenshotTest*' -Proborazzi.test.record=true
 *
 * PNGs: `app/build/outputs/roborazzi/chrome-shop-<dark|light>-<step>.png`.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h915dp-port-xhdpi")
class TopChromeScreenshotTest(private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "shop-{0}")
        fun params(): List<Array<Any>> = listOf(arrayOf<Any>(true), arrayOf<Any>(false))
    }

    @get:Rule val compose = createComposeRule()

    private fun settle() = repeat(12) {
        compose.mainClock.advanceTimeBy(250)
        compose.waitForIdle()
        Thread.sleep(30)
    }

    @Test fun shopScrolls() {
        val context: Context = RuntimeEnvironment.getApplication()
        val server = FakeYardBackend.start(context)
        FakeImages.install(context)
        try {
            compose.setContent { YardTopChromeScope { YardScreens.Render("shop", dark) } }
            settle()
            val mode = if (dark) "dark" else "light"
            compose.onRoot().captureRoboImage("build/outputs/roborazzi/chrome-shop-$mode-0-rest.png")
            compose.onRoot().performTouchInput { swipeUp(startY = centerY, endY = centerY - 120f, durationMillis = 400) }
            settle()
            compose.onRoot().captureRoboImage("build/outputs/roborazzi/chrome-shop-$mode-1-scrolled.png")
            compose.onRoot().performTouchInput { swipeUp(startY = bottom - 100f, endY = top + 200f, durationMillis = 600) }
            settle()
            compose.onRoot().captureRoboImage("build/outputs/roborazzi/chrome-shop-$mode-2-pinned.png")
        } finally {
            server.shutdown()
        }
    }
}
