package space.yardstore.app.designsystem

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.core.view.WindowCompat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import space.yardstore.app.core.ShopColoursFixtures
import space.yardstore.app.core.models.ShopPalette

/** A brand's colours on its own pages only: what they change, what they leave alone, and that the app comes back. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class ShopThemeTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val loud = ShopColoursFixtures.palette("loud")
    private val forest = ShopColoursFixtures.palette("forest")

    private val darkIcons: Boolean
        get() = compose.runOnIdle { compose.activity.window.let { WindowCompat.getInsetsController(it, it.decorView).isAppearanceLightStatusBars } }

    @Test fun withoutColoursNothingChanges() {
        lateinit var app: YardColors
        lateinit var page: YardColors
        lateinit var own: YardColors
        lateinit var appScheme: ColorScheme
        lateinit var pageScheme: ColorScheme
        compose.setContent {
            YardTheme(darkTheme = true) {
                app = Color.yard
                appScheme = MaterialTheme.colorScheme
                ShopTheme(null) {
                    page = Color.yard
                    pageScheme = MaterialTheme.colorScheme
                    YardOwnColours { own = Color.yard }
                    assertNull(LocalShopPalette.current)
                }
            }
        }
        val before = darkIcons
        assertSame(app, page)
        assertSame(app, own)
        assertSame(appScheme, pageScheme)
        assertEquals(before, darkIcons)
    }

    @Test fun thePageWearsTheColoursAndGlassKeepsYards() {
        lateinit var page: YardColors
        lateinit var own: YardColors
        lateinit var after: YardColors
        var appDark: Boolean? = null
        compose.setContent {
            YardTheme(darkTheme = true) {
                ShopTheme(loud) {
                    page = Color.yard
                    appDark = appIsDark()
                    YardOwnColours {
                        own = Color.yard
                        assertNull(LocalShopPalette.current)
                    }
                }
                after = Color.yard
            }
        }
        compose.waitForIdle()
        assertEquals(Color(0xFFF5FF00), page.bg)
        // Glass over photos: Yard's light set on a light page.
        assertSame(YardColors.Light, own)
        assertSame(YardColors.Dark, after)
        assertEquals(true, appDark)
    }

    @Test fun coloursArrivingLateKeepThePage() {
        var palette by mutableStateOf<ShopPalette?>(null)
        var made = 0
        compose.setContent {
            YardTheme(darkTheme = true) { ShopTheme(palette) { remember { made++ } } }
        }
        compose.waitForIdle()
        palette = loud
        compose.waitForIdle()
        assertEquals(1, made)
    }

    @Test fun statusBarIconsFollowThePageAndComeBack() {
        var first by mutableStateOf<ShopPalette?>(null)
        var second by mutableStateOf<ShopPalette?>(null)
        var shown by mutableStateOf(true)
        compose.runOnUiThread { compose.activity.window.let { WindowCompat.getInsetsController(it, it.decorView).isAppearanceLightStatusBars = false } }
        compose.setContent {
            YardTheme(darkTheme = true) {
                CompositionLocalProvider(LocalScreenShown provides shown) {
                    ShopTheme(first) {}
                    if (second != null) ShopTheme(second) {}
                }
            }
        }
        assertEquals(false, darkIcons)
        first = loud
        assertEquals("dark icons on a bright page", true, darkIcons)
        // A collection of a dark shop slides over it, then goes back.
        second = forest
        assertEquals(false, darkIcons)
        second = null
        assertEquals(true, darkIcons)
        // Another tab, or Studio, on top: the page stays composed but isn't on screen.
        shown = false
        assertEquals(false, darkIcons)
        shown = true
        assertEquals(true, darkIcons)
        first = null
        assertEquals("the app's own icons again", false, darkIcons)
    }

    /** A shop with no photo starts with a block of its main colour: the status bar reads on that, the navigation bar on the page. */
    @Test fun statusBarIconsReadOnTheBlockAtTheTop() {
        compose.setContent { YardTheme(darkTheme = true) { ShopTheme(loud, top = loud.main) {} } }
        assertEquals(false, darkIcons)
        assertEquals(true, compose.runOnIdle { compose.activity.window.let { WindowCompat.getInsetsController(it, it.decorView).isAppearanceLightNavigationBars } })
    }

    @Test fun theLastOpenPageDecides() {
        val claims = SystemBarClaims()
        val dark = BarIcons(true)
        val light = BarIcons(false)
        val a = claims.add(dark)
        val b = claims.add(light)
        assertEquals(light, claims.current)
        // The page underneath goes first (a pop keeps the leaving page for its animation).
        a()
        assertEquals(light, claims.current)
        val c = claims.add(dark)
        b()
        assertEquals(dark, claims.current)
        c()
        assertNull(claims.current)
    }
}
