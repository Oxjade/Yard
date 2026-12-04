package space.yardstore.app.screenshots

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.ContextWrapper
import android.view.View
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsTopHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Admin Home v2 (and Me) at three phone widths, in both themes, plus frames with system insets
 * injected (Robolectric draws no system bars): a 24dp status bar drawn as a stand-in whose icon
 * colour is the window's real `isAppearanceLightStatusBars`, the same scrolled, and a landscape
 * window wider than the 640dp cap with a 48dp side cutout.
 *
 *   ./gradlew :app:testDebugUnitTest --tests 'space.yardstore.app.screenshots.AdminHome*' -Proborazzi.test.record=true
 *
 * PNGs land in `app/build/outputs/roborazzi/admin-home-v2/`.
 */
@OptIn(ExperimentalRoborazziApi::class)
object AdminHomeShots {
    /** The YardScreens keys: owner with salesDaily (admin-home), owner on an older server, the roles, loading, error, Me. */
    val variants = listOf(
        "admin-home", "admin-home-owner-b", "admin-home-finance", "admin-home-support",
        "admin-home-nopages", "admin-home-loading", "admin-home-error", "admin-me",
    )

    fun params(): List<Array<Any>> = variants.flatMap { listOf(arrayOf<Any>(it, true), arrayOf<Any>(it, false)) }

    private fun settle(compose: ComposeContentTestRule, rounds: Int) = repeat(rounds) {
        compose.mainClock.advanceTimeBy(250)
        compose.waitForIdle()
        Thread.sleep(40)
    }

    private tailrec fun Context.activity(): Activity? = when (this) {
        is Activity -> this
        is ContextWrapper -> baseContext.activity()
        else -> null
    }

    /**
     * Renders [screen] and saves `admin-home-v2/[name].png`. [statusBar] and [cutoutStart] (dp)
     * are injected as window insets; [scrolled] scrolls Home well past its hero first.
     */
    fun capture(compose: ComposeContentTestRule, screen: String, name: String, dark: Boolean, statusBar: Int = 0, cutoutStart: Int = 0, scrolled: Boolean = false, fontScale: Float = 1f) {
        val context: Context = RuntimeEnvironment.getApplication()
        FakeYardBackend.sessionBrands = YardScreens.brandsFor(screen)
        AdminFixtures.variant = AdminFixtures.variantFor(screen)
        val server = FakeYardBackend.start(context)
        FakeImages.install(context)
        var view: View? = null
        var lightIcons by mutableStateOf<Boolean?>(null)
        try {
            compose.setContent {
                view = LocalView.current
                val density = LocalDensity.current
                CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
                    Box(Modifier.fillMaxSize()) {
                        YardScreens.Render(screen, dark)
                        lightIcons?.let { FakeStatusBar(it) }
                    }
                }
            }
            settle(compose, 4)
            if (statusBar > 0 || cutoutStart > 0) {
                compose.runOnIdle {
                    val v = view!!
                    val d = v.resources.displayMetrics.density
                    val insets = WindowInsetsCompat.Builder()
                        .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, (statusBar * d).toInt(), 0, 0))
                        .setInsets(WindowInsetsCompat.Type.displayCutout(), Insets.of((cutoutStart * d).toInt(), 0, 0, 0))
                        .build()
                    // Robolectric re-dispatches its own (empty) insets when the status-bar icon colour
                    // changes, as a device re-dispatches the real ones: keep answering with these.
                    val host = v.parent as View
                    ViewCompat.setOnApplyWindowInsetsListener(host) { _, _ -> insets }
                    ViewCompat.dispatchApplyWindowInsets(host, insets)
                }
            }
            settle(compose, 12)
            if (scrolled) {
                compose.onAllNodes(hasScrollAction())[0].performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, 1400f) }
                settle(compose, 6)
            }
            if (statusBar > 0) {
                compose.runOnIdle {
                    val v = view!!
                    val window = v.context.activity()!!.window
                    lightIcons = !WindowCompat.getInsetsController(window, v).isAppearanceLightStatusBars
                }
                settle(compose, 2)
            }
            compose.onRoot().captureRoboImage("build/outputs/roborazzi/admin-home-v2/$name.png")
        } finally {
            server.shutdown()
            AdminFixtures.variant = AdminFixtures.Variant.OwnerDaily
        }
    }
}

/** A stand-in for the system status bar (time and battery), in the icon colour the window asks for. */
@androidx.compose.runtime.Composable
private fun FakeStatusBar(lightIcons: Boolean) {
    val ink = if (lightIcons) Color.White else Color.Black
    Row(
        Modifier.fillMaxWidth().windowInsetsTopHeight(WindowInsets.statusBars).padding(horizontal = 20.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("9:41", color = ink, fontSize = 13.sp)
        Box(Modifier.size(width = 22.dp, height = 11.dp).border(1.dp, ink, RoundedCornerShape(3.dp)).padding(2.dp)) {
            Box(Modifier.fillMaxSize().background(ink, RoundedCornerShape(1.dp)))
        }
    }
}

abstract class AdminHomeWidthShots(private val screen: String, private val dark: Boolean, private val width: String) {
    @get:Rule val compose = createComposeRule()

    @Test fun renders() = AdminHomeShots.capture(compose, screen, "$screen-$width-${if (dark) "dark" else "light"}", dark)
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w320dp-h640dp-port-xhdpi")
class AdminHome320ScreenshotTest(screen: String, dark: Boolean) : AdminHomeWidthShots(screen, dark, "w320") {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}-w320-{1}")
        fun params(): List<Array<Any>> = AdminHomeShots.params()
    }
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w390dp-h844dp-port-xhdpi")
class AdminHome390ScreenshotTest(screen: String, dark: Boolean) : AdminHomeWidthShots(screen, dark, "w390") {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}-w390-{1}")
        fun params(): List<Array<Any>> = AdminHomeShots.params()
    }
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w430dp-h932dp-port-xhdpi")
class AdminHome430ScreenshotTest(screen: String, dark: Boolean) : AdminHomeWidthShots(screen, dark, "w430") {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}-w430-{1}")
        fun params(): List<Array<Any>> = AdminHomeShots.params()
    }
}

/** A 24dp status bar injected: at rest (violet behind it), scrolled (the canvas strip), and a short page (finance). */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w390dp-h844dp-port-xhdpi")
class AdminHomeInsetScreenshotTest(private val frame: String, private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}-{1}")
        fun params(): List<Array<Any>> = listOf("admin-home-inset", "admin-home-inset-scrolled", "admin-home-finance-inset", "admin-me-inset")
            .flatMap { listOf(arrayOf<Any>(it, true), arrayOf<Any>(it, false)) }
    }

    @get:Rule val compose = createComposeRule()

    @Test fun renders() = AdminHomeShots.capture(
        compose,
        screen = frame.substringBefore("-inset"),
        name = "$frame-w390-${if (dark) "dark" else "light"}",
        dark = dark,
        statusBar = 24,
        scrolled = frame.endsWith("-scrolled"),
    )
}

/**
 * Landscape, wider than the 640dp cap, with a 48dp side cutout: violet full width, content capped and clear of the cutout.
 * Scrolled, the hero has left the status bar: the canvas strip fills it and the icons turn dark in the light theme.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w844dp-h390dp-land-xhdpi")
class AdminHomeWideScreenshotTest(private val dark: Boolean, private val scrolled: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "admin-home-cutout-{0}-{1}")
        fun params(): List<Array<Any>> = listOf(true, false).flatMap { s -> listOf(arrayOf<Any>(true, s), arrayOf<Any>(false, s)) }
    }

    @get:Rule val compose = createComposeRule()

    @Test fun renders() = AdminHomeShots.capture(
        compose,
        screen = "admin-home",
        name = "admin-home-cutout${if (scrolled) "-scrolled" else ""}-w844-${if (dark) "dark" else "light"}",
        dark = dark,
        statusBar = 24,
        cutoutStart = 48,
        scrolled = scrolled,
    )
}

/** Font scale 2.0: no overlap, and the amount and its chip are not clipped. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w390dp-h844dp-port-xhdpi")
class AdminHomeFontScaleScreenshotTest(private val screen: String, private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}-font2-{1}")
        fun params(): List<Array<Any>> = listOf("admin-home", "admin-home-support", "admin-me")
            .flatMap { listOf(arrayOf<Any>(it, true), arrayOf<Any>(it, false)) }
    }

    @get:Rule val compose = createComposeRule()

    @Test fun renders() = AdminHomeShots.capture(
        compose,
        screen = screen,
        name = "$screen-font2-w390-${if (dark) "dark" else "light"}",
        dark = dark,
        fontScale = 2f,
    )
}
