package space.yardstore.app.designsystem.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.gestures.ScrollableState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.yard

/*
 * Top chrome. Mirrors ios/Yard/DesignSystem/Components/TopChrome.swift.
 *
 * The top bar ([YardTopBar]) and anything pinned under it (the Shop filter strip) are ONE solid
 * surface in the screen colour (`Color.yard.bg`), with no seam between them. Content disappears
 * under the bottom edge of that surface; a single hairline plus a short fade marks the edge, and
 * only once content has scrolled under it.
 *
 *   YardTopChromeScope {                         // RouteView does this for every destination
 *       Column(Modifier.fillMaxSize().yardScreenBackground()) {
 *           YardTopBar("Orders")                 // reads LocalTopChrome: edge once scrolled
 *           val list = rememberLazyListState()
 *           YardScrollEdgeReporter(list)         // MasonryGrid reports itself
 *           LazyColumn(state = list) { … }
 *       }
 *   }
 *
 *   PinnedStrip(Modifier.yardChromeEdge(visible = pinned))   // a strip pinned under the bar
 */

/** Whether content has scrolled under the current screen's top bar. One per screen. */
@Stable
class YardTopChromeState {
    private val scrolled = mutableStateMapOf<Any, Boolean>()

    /** Some vertical scrollable on the screen has content under the top bar. */
    val isScrolled: Boolean get() = scrolled.values.any { it }

    internal fun report(key: Any, value: Boolean) {
        if (scrolled[key] != value) scrolled[key] = value
    }

    internal fun remove(key: Any) {
        scrolled.remove(key)
    }
}

/** The current screen's chrome state; null outside a [YardTopChromeScope]. */
val LocalTopChrome = staticCompositionLocalOf<YardTopChromeState?> { null }

/** Gives [content] (one screen) its own [YardTopChromeState]. */
@Composable
fun YardTopChromeScope(content: @Composable () -> Unit) {
    val state = remember { YardTopChromeState() }
    CompositionLocalProvider(LocalTopChrome provides state, content = content)
}

/** Tells the screen's top bar when [state] (a vertical scrollable) has content scrolled under it. */
@Composable
fun YardScrollEdgeReporter(state: ScrollableState) {
    val chrome = LocalTopChrome.current ?: return
    val key = remember { Any() }
    LaunchedEffect(chrome, state) {
        snapshotFlow { state.canScrollBackward }.collect { chrome.report(key, it) }
    }
    DisposableEffect(chrome) { onDispose { chrome.remove(key) } }
}

/** Height of the fade under the chrome's bottom hairline. */
val YardChromeFadeHeight = 24.dp

/**
 * The bottom edge of the top chrome, drawn on the bar (or pinned strip) it is applied to: a
 * hairline on its bottom edge and a short fade from the screen colour BELOW it, over the content,
 * so a row half-way under the chrome dissolves instead of showing a sliver of text. Raises the
 * element above its siblings so the fade draws over the scrolling content.
 */
@Composable
fun Modifier.yardChromeEdge(visible: Boolean): Modifier {
    val alpha by animateFloatAsState(if (visible) 1f else 0f, Motion.fade(), label = "chrome-edge")
    val line = Color.yard.line
    val bg = Color.yard.bg
    return this
        .zIndex(1f)
        .drawWithContent {
            drawContent()
            if (alpha > 0f) {
                val stroke = 1.dp.toPx()
                val y = size.height - stroke / 2
                drawLine(line.copy(alpha = line.alpha * alpha), Offset(0f, y), Offset(size.width, y), stroke)
                val fade = YardChromeFadeHeight.toPx()
                drawRect(
                    // Solid for the first third (swallows the tail of a half-hidden text line), then fades.
                    Brush.verticalGradient(
                        0f to bg.copy(alpha = alpha),
                        0.35f to bg.copy(alpha = alpha),
                        1f to bg.copy(alpha = 0f),
                        startY = size.height,
                        endY = size.height + fade,
                    ),
                    topLeft = Offset(0f, size.height),
                    size = Size(size.width, fade),
                )
            }
        }
}
