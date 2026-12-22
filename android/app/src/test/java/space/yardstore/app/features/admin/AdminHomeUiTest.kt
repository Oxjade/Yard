package space.yardstore.app.features.admin

import android.app.Application
import android.graphics.Color as AndroidColor
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.click
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import space.yardstore.app.designsystem.YardTheme
import space.yardstore.app.designsystem.YardIcons
import space.yardstore.app.features.studio.HomeActionCard
import space.yardstore.app.features.studio.HomeStatusBarIcons

/** Admin Home's touch targets (Compose's 48dp expansion) and the status-bar icon rule across a theme change. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, qualifiers = "w390dp-h844dp-port-xhdpi")
class AdminHomeUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun cardCloseAnswersA48dpTarget() {
        var closed = 0
        var opened = 0
        compose.setContent {
            YardTheme(darkTheme = false) {
                Column(Modifier.padding(16.dp)) {
                    HomeActionCard("4 payouts waiting for approval", "Check each one on Payouts before you approve it.", "Open payouts", YardIcons.Wallet, onOpen = { opened++ }, onClose = { closed++ })
                }
            }
        }
        val close = compose.onNode(hasContentDescription("Close") and hasClickAction())
        // The X is drawn 28dp; 23dp right of its centre and 23dp above it still close the card.
        close.performTouchInput { click(Offset(center.x + 23.dp.toPx(), center.y)) }
        compose.waitForIdle()
        assertEquals(1, closed)
        close.performTouchInput { click(Offset(center.x, center.y - 23.dp.toPx())) }
        compose.waitForIdle()
        assertEquals(2, closed)
        assertEquals(0, opened)
    }

    @Test fun themeChangeWithAdminOpenKeepsTheIconRule() {
        var dark by mutableStateOf(false)
        var homeVisible by mutableStateOf(true)
        var heroUnder by mutableStateOf(true)
        compose.setContent {
            // MainActivity's own LaunchedEffect(dark), ahead of Admin in the composition.
            LaunchedEffect(dark) {
                val style = if (dark) SystemBarStyle.dark(AndroidColor.TRANSPARENT) else SystemBarStyle.light(AndroidColor.TRANSPARENT, AndroidColor.TRANSPARENT)
                compose.activity.enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
            }
            YardTheme(darkTheme = dark) { HomeStatusBarIcons(homeVisible = homeVisible, onViolet = heroUnder) }
        }
        fun lightIcons(): Boolean {
            compose.waitForIdle()
            val window = compose.activity.window
            return !WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars
        }
        // Light theme: light icons over the violet, dark once it scrolls away or another tab shows.
        assertTrue(lightIcons())
        heroUnder = false
        assertFalse(lightIcons())
        heroUnder = true
        homeVisible = false
        assertFalse(lightIcons())
        homeVisible = true
        assertTrue(lightIcons())
        // Dark theme: always light.
        dark = true
        assertTrue(lightIcons())
        heroUnder = false
        assertTrue(lightIcons())
        // Back to light with the hero behind the status bar: the theme's dark icons are overridden again.
        heroUnder = true
        dark = false
        assertTrue(lightIcons())
        heroUnder = false
        assertFalse(lightIcons())
    }
}
