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
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.findRootCoordinates
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.node.CompositionLocalConsumerModifierNode
import androidx.compose.ui.node.GlobalPositionAwareModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.currentValueOf
import androidx.compose.ui.platform.InspectorInfo
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavHostController
import androidx.navigation.compose.currentBackStackEntryAsState

// Which screen is in front, told by the roots of the app's parts (RootView, StudioRootView,
// AdminRootView) from their navigation. No screen says anything about itself; only its placeholders
// say that its content isn't there yet.

/** Null in previews and tests: nothing is noticed. */
val LocalQualityCenter = staticCompositionLocalOf<QualityCenter?> { null }

/** The screen this is on, for its placeholders; null for what isn't part of one. */
val LocalQualityPlace = staticCompositionLocalOf<QualityPlace?> { null }

/** A screen, and when it began to be built. */
data class QualityScreen(val place: QualityPlace, val openedAt: Long)

/** [place] as a screen; a new one each time it is another place. */
@Composable
fun rememberQualityScreen(place: QualityPlace): QualityScreen? {
    val quality = LocalQualityCenter.current ?: return null
    return remember(place) { QualityScreen(place, quality.now()) }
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

/** The screens of one NavHost: each is named by [name] where it is built, and [top] is the one in front. */
class QualityStack internal constructor(private val quality: QualityCenter?) {
    /** Those that are still in the stack. */
    internal val screens = mutableStateMapOf<String, QualityScreen>()
    private var last: QualityScreen? = null

    /** Names [entry], before its content: its [LocalQualityPlace]. */
    @Composable
    fun name(entry: NavBackStackEntry, path: String): QualityPlace? {
        if (quality == null) return null
        val screen = remember(entry) { QualityScreen(QualityPlace(entry.id, path), quality.now()) }
        DisposableEffect(entry) {
            if (entry.id !in screens) {
                screens[entry.id] = screen
                entry.lifecycle.addObserver(LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_DESTROY) screens.remove(entry.id) })
            }
            onDispose { }
        }
        return screen.place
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

/**
 * Something shown in place of content that is still loading: the screen isn't there yet. For loading
 * states that aren't drawn with `Skeleton`, which says so itself.
 */
fun Modifier.countsAsPlaceholder(): Modifier = this then PlaceholderElement

private data object PlaceholderElement : ModifierNodeElement<PlaceholderNode>() {
    override fun create() = PlaceholderNode()
    override fun update(node: PlaceholderNode) = Unit
    override fun InspectorInfo.inspectableProperties() {
        name = "countsAsPlaceholder"
    }
}

/** Counts from the moment it can be seen: one below the bottom edge (the rails under a piece) keeps nobody waiting. */
private class PlaceholderNode : Modifier.Node(), GlobalPositionAwareModifierNode, CompositionLocalConsumerModifierNode {
    private var gone: (() -> Unit)? = null

    override fun onGloballyPositioned(coordinates: LayoutCoordinates) {
        if (gone != null || coordinates.positionInRoot().y >= coordinates.findRootCoordinates().size.height) return
        val quality = currentValueOf(LocalQualityCenter) ?: return
        val place = currentValueOf(LocalQualityPlace) ?: return
        gone = { quality.placeholderGone(place) }
        quality.placeholderShown(place)
    }

    override fun onDetach() {
        gone?.invoke()
        gone = null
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
