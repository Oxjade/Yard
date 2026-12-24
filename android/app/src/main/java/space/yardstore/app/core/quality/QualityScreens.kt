package space.yardstore.app.core.quality

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavHostController
import androidx.navigation.compose.currentBackStackEntryAsState
import space.yardstore.app.app.Route

// Which screen is in front, told by the roots of the app's parts (RootView, StudioRootView,
// AdminRootView) from their navigation. No screen says anything about itself.

/** Null in previews and tests: nothing is noticed. */
val LocalQualityCenter = staticCompositionLocalOf<QualityCenter?> { null }

/** A screen, and when it began to be built. */
data class QualityScreen(val place: QualityPlace, val openedAt: Long)

/** [path] in one spot of the app ([key]); a new one each time either changes. */
@Composable
fun rememberQualityScreen(key: String, path: String): QualityScreen? {
    val quality = LocalQualityCenter.current ?: return null
    return remember(key, path) { QualityScreen(QualityPlace(key, path), quality.now()) }
}

/** What [layer] shows now; null: nothing, what lies under it is in front. */
@Composable
fun QualityFront(layer: QualityLayer, screen: QualityScreen?) {
    val quality = LocalQualityCenter.current ?: return
    DisposableEffect(quality, layer, screen != null) {
        onDispose { quality.hide(layer) }
    }
    DisposableEffect(quality, layer, screen) {
        if (screen != null) quality.show(layer, screen)
        onDispose { }
    }
}

/** The screens of one NavHost: each is named by [Name] where it is built, and [top] is the one in front. */
class QualityStack internal constructor(private val quality: QualityCenter?) {
    private val screens = mutableStateMapOf<String, QualityScreen>()
    private var last: QualityScreen? = null

    /** Names [entry], before its content. [route]: null for a tab's root. */
    @Composable
    fun Name(entry: NavBackStackEntry, path: String, route: Route? = null) {
        if (quality == null) return
        // How long a page of the website takes isn't known here.
        val screen = remember(entry) { QualityScreen(QualityPlace(entry.id, path, timed = route !is Route.Legal), quality.now()) }
        DisposableEffect(entry) {
            screens.getOrPut(entry.id) { screen }
            onDispose { }
        }
    }

    /** A new screen names itself a moment after it is on top: until then it is still the one before. */
    @Composable
    fun top(controller: NavHostController): QualityScreen? {
        val entry by controller.currentBackStackEntryAsState()
        entry?.let { screens[it.id] }?.let { last = it }
        return last
    }
}

@Composable
fun rememberQualityStack(): QualityStack {
    val quality = LocalQualityCenter.current
    return remember(quality) { QualityStack(quality) }
}

/** Shopping's side of [QualityFront]: another tab, or a new screen in one, takes the place of the one before and never leaves nothing. */
@Composable
fun QualityTab(screen: QualityScreen?) {
    val quality = LocalQualityCenter.current ?: return
    DisposableEffect(quality, screen) {
        if (screen != null) quality.show(QualityLayer.Shopper, screen)
        onDispose { }
    }
}

/** Steppers, sliders, galleries, maps: many fast taps are normal there and never a sign of trouble. */
fun Modifier.fastTapsAreFine(): Modifier = composed {
    val quality = LocalQualityCenter.current ?: return@composed this
    pointerInput(quality) {
        awaitPointerEventScope {
            while (true) {
                awaitPointerEvent(PointerEventPass.Initial)
                quality.taps.lost()
            }
        }
    }
}
