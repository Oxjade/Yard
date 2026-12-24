package space.yardstore.app.core.quality

import android.app.Application
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import kotlinx.coroutines.test.TestScope
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The screens of one stack: those in it are known, those that were closed aren't kept. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class QualityStackTest {
    @get:Rule val compose = createComposeRule()

    @Test fun aClosedScreenIsForgotten() {
        lateinit var controller: NavHostController
        lateinit var stack: QualityStack
        var top: QualityScreen? = null
        val quality = QualityCenter(TestScope()) { }
        compose.setContent {
            CompositionLocalProvider(LocalQualityCenter provides quality) {
                controller = rememberNavController()
                stack = rememberQualityStack()
                top = stack.top(controller)
                NavHost(controller, startDestination = "home") {
                    composable("home") { stack.name(it, "/") }
                    composable("piece") { stack.name(it, "/products/boxy-tee") }
                }
            }
        }
        val home = compose.runOnIdle { top!! }
        assertEquals("/", home.place.path)
        repeat(5) {
            compose.runOnIdle { controller.navigate("piece") }
            compose.runOnIdle {
                assertEquals("/products/boxy-tee", top!!.place.path)
                assertEquals(2, stack.screens.size)
                controller.popBackStack()
            }
            // Under it all the while: still the same one.
            compose.runOnIdle { assertEquals(home, top) }
        }
        assertEquals(setOf(home), stack.screens.values.toSet())
    }
}
