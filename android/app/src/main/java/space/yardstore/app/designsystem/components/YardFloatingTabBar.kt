package space.yardstore.app.designsystem.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.isSpecified
import space.yardstore.app.designsystem.GlassBackdrop
import space.yardstore.app.designsystem.LocalYardWindow
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.monospacedDigits
import space.yardstore.app.designsystem.or
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.yard
import space.yardstore.app.designsystem.yardGlass

/** The floating tab bar's measurements (the shopper `TabPill`, not collapsed) and its pure rules. */
object YardTabBar {
    /** Inset between the glass capsule and its buttons. */
    val inset: Dp = 5.dp
    /** A button's width on phones and up. */
    val buttonWidth: Dp = 58.dp
    /** The narrowest a button gets (a 48dp touch target). */
    val minButtonWidth: Dp = 48.dp
    val buttonHeight: Dp = 48.dp
    val gap: Dp = 6.dp
    val iconSize: Dp = 22.dp

    /**
     * A button's width for [count] tabs in a window [windowWidth] wide: 58dp, narrower only when
     * the bar (with [Spacing.s] each side) would not fit, never below 48dp. Five tabs at 320dp → 54dp.
     */
    fun buttonWidth(windowWidth: Dp, count: Int): Dp {
        if (count <= 0 || !windowWidth.isSpecified) return buttonWidth
        val fit = (windowWidth - Spacing.s * 2 - inset * 2 - gap * (count - 1)) / count
        return fit.coerceIn(minButtonWidth, buttonWidth)
    }

    /** What TalkBack reads for a tab: its title, then its count when it has one ("Payouts, 4"). */
    fun accessibilityLabel(title: String, count: Int): String = if (count > 0) "$title, $count" else title

    /** The largest font scale a tab's count badge follows (past it, it would cover the icon). */
    const val maxBadgeFontScale: Float = 1.3f

    /** What a count badge reads: "99+" past 99. (At 0 the badge is hidden.) */
    fun badgeText(count: Int): String = if (count > 99) "99+" else "$count"
}

/**
 * The floating glass tab bar: a glass capsule, 58×48dp icon buttons with 6dp gaps, no labels, and
 * the acid pill that slides to the selected tab. Studio's bar and Admin's bar are both this; only
 * their tabs differ. [badge] puts a count on a tab (hidden at 0, "99+" past 99), read with the
 * tab's title. Put it beside (not inside) the content that is the [backdrop]'s source.
 */
@Composable
fun <T> YardFloatingTabBar(
    tabs: List<T>,
    selected: T,
    onSelect: (T) -> Unit,
    icon: (T, Boolean) -> ImageVector,
    label: (T) -> String,
    badge: (T) -> Int = { 0 },
    backdrop: GlassBackdrop?,
    modifier: Modifier = Modifier,
) {
    val haptics = rememberYardHaptics()
    val reduce = rememberReducedMotion()
    val buttonWidth = YardTabBar.buttonWidth(LocalYardWindow.current.windowWidth, tabs.size)
    val gap = YardTabBar.gap
    val index = tabs.indexOf(selected).coerceAtLeast(0)
    val indicatorX by animateDpAsState((buttonWidth + gap) * index, Motion.or(reduce) { Motion.spring() }, label = "tab-bar-indicator")
    Box(modifier.yardGlass(YardShapes.pill, backdrop = backdrop).padding(YardTabBar.inset)) {
        Box(
            Modifier
                .offset(x = indicatorX)
                .size(width = buttonWidth, height = YardTabBar.buttonHeight)
                .background(Color.yard.acid, YardShapes.pill),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(gap)) {
            for (t in tabs) {
                val isSelected = t == selected
                val tint by animateColorAsState(if (isSelected) Color.yard.onAcid else Color.yard.ink, Motion.snappy(), label = "tab-bar-tint")
                val count = badge(t)
                val title = label(t)
                Box(
                    Modifier
                        .size(width = buttonWidth, height = YardTabBar.buttonHeight)
                        .semantics {
                            contentDescription = YardTabBar.accessibilityLabel(title, count)
                            this.selected = isSelected
                        }
                        .clickable(remember { MutableInteractionSource() }, indication = null, role = Role.Tab) {
                            if (!isSelected) haptics.tick()
                            onSelect(t)
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(icon(t, isSelected), contentDescription = null, tint = tint, modifier = Modifier.size(YardTabBar.iconSize))
                    // The count grows with the font size only so far, so it stays on the icon's corner
                    // instead of covering it (TalkBack reads the count with the tab's title).
                    val density = LocalDensity.current
                    CompositionLocalProvider(LocalDensity provides Density(density.density, minOf(density.fontScale, YardTabBar.maxBadgeFontScale))) {
                        YardCountBadge(count, Modifier.align(Alignment.TopEnd).offset(x = (-6).dp, y = 4.dp))
                    }
                }
            }
        }
    }
}

/**
 * The small count on a tab (the shopper Bag's): ink pill, "99+" past 99, scales in at the first
 * count and pops when it grows. Hidden at 0. Decorative: the tab's label carries the number.
 */
@Composable
fun YardCountBadge(count: Int, modifier: Modifier = Modifier) {
    val reduce = rememberReducedMotion()
    // The last non-zero count, so the badge keeps its number while it scales out.
    var shown by remember { mutableIntStateOf(count) }
    if (count > 0) shown = count
    // A small pop each time the count goes up (add to bag), settling back with the app spring.
    val pop = remember { Animatable(1f) }
    var last by remember { mutableIntStateOf(count) }
    LaunchedEffect(count) {
        if (count > last && last > 0 && !reduce) {
            pop.snapTo(1.25f)
            pop.animateTo(1f, Motion.emphasized())
        }
        last = count
    }
    AnimatedVisibility(
        visible = count > 0,
        modifier = modifier,
        enter = if (reduce) fadeIn(snap()) else scaleIn(Motion.emphasized()) + fadeIn(),
        exit = if (reduce) fadeOut(snap()) else scaleOut() + fadeOut(),
    ) {
        Box(
            Modifier
                .graphicsLayer {
                    scaleX = pop.value
                    scaleY = pop.value
                }
                .defaultMinSize(minWidth = 18.dp, minHeight = 18.dp)
                .background(Color.yard.ink, YardShapes.pill)
                .padding(horizontal = 5.dp),
            contentAlignment = Alignment.Center,
        ) {
            // The number rolls (up when it grows, down when it shrinks).
            RollingNumber(shown, style = YardFonts.micro.monospacedDigits(), color = Color.yard.bg, label = "bag-count") { n ->
                YardTabBar.badgeText(n)
            }
        }
    }
}
