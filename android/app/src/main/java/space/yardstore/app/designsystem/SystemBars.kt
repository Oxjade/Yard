package space.yardstore.app.designsystem

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.view.View
import android.view.Window
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import java.util.WeakHashMap

/** Whether this part of the app is on screen: a hidden tab, or shopping under Studio, stays composed but isn't. */
val LocalScreenShown = compositionLocalOf { true }

/** The activity behind a view's context. */
internal tailrec fun Context.hostActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.hostActivity()
    else -> null
}

/** Dark (true) or light icons in the status bar and in the navigation bar. */
@Immutable
internal data class BarIcons(val darkStatus: Boolean, val darkNavigation: Boolean = darkStatus)

/**
 * Which pages ask for their own status and navigation bar icons, per window, the newest last. Two
 * coloured pages overlap while one slides over the other, so the last one still open decides and the
 * app's own icons come back only when none is left.
 */
internal class SystemBarClaims {
    private class Claim(val icons: BarIcons)
    private val claims = mutableListOf<Claim>()

    /** The icons wanted now, or null when no page asks. */
    val current: BarIcons? get() = claims.lastOrNull()?.icons

    /** Asks for [icons]; run the result to stop asking. */
    fun add(icons: BarIcons): () -> Unit {
        val claim = Claim(icons)
        claims += claim
        return { claims -= claim }
    }

    companion object {
        private val windows = WeakHashMap<Window, SystemBarClaims>()
        fun of(window: Window): SystemBarClaims = windows.getOrPut(window) { SystemBarClaims() }
    }
}

/** Shows [icons] while the page is on screen, and the app's own ([appDark]) again after it. Null: hands off. */
@Composable
internal fun ShopSystemBars(icons: BarIcons?, appDark: Boolean) {
    val view = LocalView.current
    val window = remember(view) { view.activityWindow() } ?: return
    val asked = icons.takeIf { LocalScreenShown.current }
    val appDarkNow by rememberUpdatedState(appDark)
    DisposableEffect(window, asked) {
        if (asked == null) return@DisposableEffect onDispose { }
        val claims = SystemBarClaims.of(window)
        val release = claims.add(asked)
        window.show(view, asked)
        onDispose {
            release()
            window.show(view, claims.current ?: BarIcons(!appDarkNow))
        }
    }
    // The activity sets the icons itself when the appearance changes: ask again after it.
    LaunchedEffect(window, asked, appDark) { if (asked != null) window.show(view, SystemBarClaims.of(window).current ?: asked) }
}

/** The activity's window; null inside a dialog or a sheet, which has bars of its own. */
private fun View.activityWindow(): Window? = if (parent is DialogWindowProvider) null else context.hostActivity()?.window

private fun Window.show(view: View, icons: BarIcons) {
    WindowCompat.getInsetsController(this, view).run {
        isAppearanceLightStatusBars = icons.darkStatus
        isAppearanceLightNavigationBars = icons.darkNavigation
    }
}
