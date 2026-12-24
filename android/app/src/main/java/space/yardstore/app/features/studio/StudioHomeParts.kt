package space.yardstore.app.features.studio

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import space.yardstore.app.core.quality.countsAsPlaceholder
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardIcons
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.components.shimmering
import space.yardstore.app.designsystem.monospacedDigits
import space.yardstore.app.designsystem.or
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.yard

// The pieces under Studio Home's violet card (StudioHomeHero), with no Studio data in them, so Admin
// Home draws the same actions, cards and rows. Each takes plain words and numbers.

/** The corners of every card under the violet one. */
private val HomeCardRadius = 28.dp

/** The space between the groups under the violet card (actions, the action card, the two cards). */
internal val HomeGroupGap = 20.dp

// region Quick actions

/** One quick action: its label, icon, and whether its circle is the bright one (the main action). */
internal data class HomeAction(val title: String, val icon: ImageVector, val main: Boolean = false, val onClick: () -> Unit)

/** The quick actions' widths: [width] each, [gap] between, [perRow] on a row. */
internal data class HomeActionGrid(val perRow: Int, val width: Dp, val gap: Dp)

/**
 * Up to three actions sit together in the middle, 84dp wide and 26dp apart (closer on a narrow
 * phone); four are equal columns across the page, or two and two where a column would be too narrow
 * for its words at this [fontScale].
 */
internal fun homeActionGrid(count: Int, room: Dp, fontScale: Float): HomeActionGrid {
    if (count > 3) {
        val column = (room - Spacing.s * (count - 1)) / count
        return if (column < 56.dp * fontScale) HomeActionGrid(2, (room - Spacing.s) / 2, Spacing.s) else HomeActionGrid(count, column, Spacing.s)
    }
    if (count < 2) return HomeActionGrid(1, 84.dp, 0.dp)
    val gap = ((room - 84.dp * count) / (count - 1)).coerceIn(Spacing.xs, 26.dp)
    return HomeActionGrid(count, minOf(84.dp, (room - gap * (count - 1)) / count), gap)
}

/** The round quick actions under the violet card, centred, with nothing behind them. */
@Composable
internal fun HomeQuickActions(actions: List<HomeAction>, modifier: Modifier = Modifier) {
    if (actions.isEmpty()) return
    // The labels grow with the font size only so far: each stays under its own circle.
    val scale = LocalDensity.current.fontScale.coerceAtMost(1.5f)
    BoxWithConstraints(modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
        val grid = homeActionGrid(actions.size, maxWidth, scale)
        Column(verticalArrangement = Arrangement.spacedBy(Spacing.l)) {
            actions.chunked(grid.perRow).forEach { row ->
                Row(horizontalArrangement = Arrangement.spacedBy(grid.gap)) {
                    row.forEach { QuickAction(it, scale, Modifier.width(grid.width)) }
                }
            }
        }
    }
}

@Composable
private fun QuickAction(action: HomeAction, scale: Float, modifier: Modifier) {
    val haptics = rememberYardHaptics()
    val capped = scale / LocalDensity.current.fontScale
    Column(
        modifier.pressableClick(pressedScale = 0.94f, onClickLabel = action.title) { haptics.click(); action.onClick() },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(
            Modifier.size(56.dp).background(if (action.main) Color.yard.studioContrast else Color.yard.studioTile2, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(action.icon, contentDescription = null, tint = if (action.main) Color.yard.onStudioContrast else Color.yard.ink, modifier = Modifier.size(22.dp))
        }
        Text(
            action.title,
            style = YardFonts.callout.copy(fontSize = 13.sp * capped, lineHeight = 16.sp * capped, fontWeight = FontWeight.Medium),
            color = Color.yard.ink,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
        )
    }
}

// endregion

// region Cards

/**
 * The slot under the quick actions for [HomeActionCard]: it opens with a spring and closes with a
 * fade, and keeps the last card's words while it leaves. An empty slot takes no room.
 */
@Composable
internal fun <T : Any> HomeCardSlot(card: T?, top: Dp = HomeGroupGap, content: @Composable (T) -> Unit) {
    val reduce = rememberReducedMotion()
    AnimatedVisibility(
        visible = card != null,
        enter = fadeIn(Motion.or(reduce) { Motion.spring() }) + expandVertically(Motion.or(reduce) { Motion.spring() }),
        exit = fadeOut(Motion.or(reduce) { Motion.fade() }) + shrinkVertically(Motion.or(reduce) { Motion.standard() }),
    ) {
        var shown by remember { mutableStateOf(card) }
        if (card != null) shown = card
        val c = shown ?: return@AnimatedVisibility
        Box(Modifier.padding(top = top)) { content(c) }
    }
}

/**
 * The one thing worth doing now, under the quick actions: a violet disc, the words, a close X, and a
 * full-width pill. [slide] keeps the bulk "Accept all" look (● ›  Label  »); it is still a plain
 * tap, never a drag.
 */
@Composable
internal fun HomeActionCard(
    lead: String,
    text: String,
    cta: String,
    icon: ImageVector,
    slide: Boolean = false,
    onOpen: () -> Unit,
    onClose: () -> Unit,
) {
    val haptics = rememberYardHaptics()
    Column(
        Modifier
            .fillMaxWidth()
            .background(Color.yard.studioTile, RoundedCornerShape(HomeCardRadius))
            .padding(Spacing.l),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
            Box(Modifier.size(40.dp).background(Color.yard.studioAccent, CircleShape), contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, tint = Color.yard.onStudioAccent, modifier = Modifier.size(20.dp))
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(lead, style = YardFonts.headline.copy(fontSize = 15.sp, lineHeight = 20.sp), color = Color.yard.ink)
                Text(text, style = YardFonts.callout.copy(fontSize = 13.sp, lineHeight = 18.sp), color = Color.yard.ink2)
            }
            // A 44dp hit area that takes only the disc's room.
            Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) {
                Box(
                    Modifier
                        .requiredSize(44.dp)
                        .semantics { contentDescription = "Close" }
                        .pressableClick(pressedScale = 0.9f, onClickLabel = "Close") { onClose() },
                    contentAlignment = Alignment.Center,
                ) {
                    Box(Modifier.size(28.dp).background(Color.yard.studioTile2, CircleShape), contentAlignment = Alignment.Center) {
                        Icon(YardIcons.XBold, contentDescription = null, tint = Color.yard.ink2, modifier = Modifier.size(14.dp))
                    }
                }
            }
        }
        Spacer(Modifier.height(Spacing.l))
        if (!slide) {
            YardButton(cta, style = YardButtonStyle.Inverted) { haptics.click(); onOpen() }
            return@Column
        }
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 52.dp)
                .clip(YardShapes.pill)
                .background(Color.yard.ink, YardShapes.pill)
                .pressableClick(onClickLabel = cta) { haptics.click(); onOpen() }
                .padding(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(40.dp).background(Color.yard.bg, CircleShape), contentAlignment = Alignment.Center) {
                Icon(YardIcons.CaretRightBold, contentDescription = null, tint = Color.yard.ink, modifier = Modifier.size(16.dp))
            }
            Text(
                cta,
                style = YardFonts.bodyEmphasis,
                color = Color.yard.bg,
                textAlign = TextAlign.Center,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(horizontal = Spacing.s),
            )
            Box(Modifier.size(40.dp), contentAlignment = Alignment.Center) {
                Icon(YardIcons.CaretDoubleRightBold, contentDescription = null, tint = Color.yard.bg.copy(alpha = 0.4f), modifier = Modifier.size(16.dp))
            }
        }
    }
}

/** The two equal cards side by side: both as tall as the taller one. */
@Composable
internal fun HomeCardPair(content: @Composable RowScope.() -> Unit) {
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(Spacing.s), content = content)
}

/** One of the two: an icon disc with a grey title, then its content at the bottom. */
@Composable
private fun RowScope.HomeCard(title: String, icon: ImageVector, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(HomeCardRadius)
    Column(
        Modifier
            .weight(1f)
            .fillMaxHeight()
            .heightIn(min = 118.dp)
            .then(modifier)
            .clip(shape)
            .background(Color.yard.studioTile)
            .border(1.dp, Color.yard.line, shape)
            .padding(14.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(Modifier.size(36.dp).background(Color.yard.studioTile2, CircleShape), contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, tint = Color.yard.ink2, modifier = Modifier.size(18.dp))
            }
            Text(title, style = YardFonts.callout.copy(fontSize = 15.sp, lineHeight = 18.sp), color = Color.yard.ink2, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        Spacer(Modifier.weight(1f).heightIn(min = Spacing.xs))
        content()
    }
}

/** "Orders": a count and its window. [detail] ("₦4,500 refunded", "604 paid") is only read by TalkBack; its amount hides with the eye. */
@Composable
internal fun RowScope.HomeCountCard(title: String, icon: ImageVector, value: String, caption: String, detail: String? = null, onClick: (() -> Unit)? = null) {
    val haptics = rememberYardHaptics()
    val spoken = detail?.let { splitMoney(it).label(LocalAmountPrivacy.current.hidden) }
    HomeCard(
        title,
        icon,
        Modifier
            .semantics(mergeDescendants = true) { if (spoken != null) stateDescription = spoken }
            .then(if (onClick != null) Modifier.pressableClick(onClickLabel = title) { haptics.click(); onClick() } else Modifier),
    ) {
        Text(value, style = YardFonts.number(26.sp).copy(fontWeight = FontWeight.SemiBold, lineHeight = 30.sp, letterSpacing = (-0.4).sp), color = Color.yard.ink, maxLines = 1)
        Text(caption, style = YardFonts.caption, color = Color.yard.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** "This week": seven rounded bars, today last in violet. TalkBack reads [description], then the [count]. */
@Composable
internal fun RowScope.HomeWeekCard(values: List<Float>, description: String, count: String) {
    HomeCard(
        "This week",
        YardIcons.ChartLineUp,
        Modifier.clearAndSetSemantics {
            contentDescription = "This week. $description"
            stateDescription = count
        },
    ) {
        WeekBars(values, Modifier.fillMaxWidth().padding(horizontal = 2.dp).height(42.dp))
    }
}

/** "No orders yet this week", "12 orders this week". */
internal fun ordersThisWeek(n: Int): String = if (n == 0) "No orders yet this week" else "$n ${if (n == 1) "order" else "orders"} this week"

@Composable
private fun WeekBars(values: List<Float>, modifier: Modifier) {
    val reduce = rememberReducedMotion()
    val today = Color.yard.studioAccent
    val bar = Color.yard.ink
    val quiet = Color.yard.ink.copy(alpha = 0.16f)
    val grow = remember { Animatable(if (reduce) 1f else 0f) }
    LaunchedEffect(values) {
        if (reduce) grow.snapTo(1f) else { grow.snapTo(0f); grow.animateTo(1f, tween(700, easing = Motion.EmphasizedDecelerate)) }
    }
    Canvas(modifier) {
        val n = 7
        val w = 8.dp.toPx()
        val gap = (size.width - w * n) / (n - 1)
        val max = values.maxOrNull()?.takeIf { it > 0f } ?: 1f
        val corner = CornerRadius(w / 2, w / 2)
        for (i in 0 until n) {
            val v = values.getOrNull(i - (n - values.size)) ?: 0f
            // A day with nothing is a faint dot, so a quiet week still reads as seven days.
            val h = if (v > 0f) w + (size.height - w) * (v / max) * grow.value else w
            val color = if (v <= 0f) quiet else if (i == n - 1) today else bar
            drawRoundRect(color, Offset(i * (w + gap), size.height - h), Size(w, h), corner)
        }
    }
}

// endregion

// region Rows

/** A title over a group of rows ("To do", "Your shop"). */
@Composable
internal fun HomeSectionTitle(title: String) {
    Text(title, style = YardFonts.headline, color = Color.yard.ink, modifier = Modifier.padding(top = 18.dp, bottom = 2.dp).semantics { heading() })
}

/** A plain row: a round disc (an icon, or [image]), title and detail, a value at the right. The whole row is the button. */
@Composable
internal fun HomeRow(
    title: String,
    detail: String?,
    icon: ImageVector? = null,
    value: String? = null,
    valueCaption: String? = null,
    /** Set when [value] is an amount: it hides with the eye button. */
    valueCurrency: String? = null,
    image: (@Composable (Modifier) -> Unit)? = null,
    onClick: (() -> Unit)?,
) {
    val haptics = rememberYardHaptics()
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 58.dp)
            .then(
                if (onClick != null) Modifier.pressableClick(pressedAlpha = 0.6f, onClickLabel = title) { haptics.click(); onClick() }
                else Modifier.semantics(mergeDescendants = true) {},
            )
            .padding(vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Spacing.m),
    ) {
        val disc = Modifier.size(44.dp).clip(CircleShape).background(Color.yard.studioTile2)
        if (image != null) {
            image(disc)
        } else if (icon != null) {
            Box(disc, contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, tint = Color.yard.ink, modifier = Modifier.size(21.dp))
            }
        }
        Column(Modifier.weight(1f)) {
            Text(title, style = rowTitle, color = Color.yard.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (!detail.isNullOrBlank()) {
                Text(detail, style = YardFonts.callout.copy(fontSize = 13.sp, lineHeight = 18.sp), color = Color.yard.ink2, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
        if (value != null) {
            Column(horizontalAlignment = Alignment.End) {
                PrivateAmount(value, valueCurrency, rowTitle.monospacedDigits(), Color.yard.ink)
                if (valueCaption != null) Text(valueCaption, style = YardFonts.caption, color = Color.yard.ink2, maxLines = 1)
            }
        }
    }
}

private val rowTitle = YardFonts.callout.copy(fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium)

/** Loading: the two cards and [rows] rows as soft blocks in the same places. */
@Composable
internal fun HomeSkeleton(rows: Int = 3) {
    @Composable
    fun Line(width: Dp, height: Dp) = Box(Modifier.width(width).height(height).background(Color.yard.studioTile2, YardShapes.pill))

    @Composable
    fun Disc(size: Dp) = Box(Modifier.size(size).background(Color.yard.studioTile2, CircleShape))
    val shape = RoundedCornerShape(HomeCardRadius)
    Column(Modifier.countsAsPlaceholder().clearAndSetSemantics {}) {
        Row(horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
            repeat(2) {
                Column(
                    Modifier.weight(1f).height(118.dp).clip(shape).background(Color.yard.studioTile).border(1.dp, Color.yard.line, shape).shimmering().padding(14.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Disc(36.dp)
                        Line(56.dp, 12.dp)
                    }
                    Spacer(Modifier.weight(1f))
                    Line(48.dp, 22.dp)
                    Spacer(Modifier.height(Spacing.s))
                    Line(72.dp, 10.dp)
                }
            }
        }
        Spacer(Modifier.height(18.dp))
        Box(Modifier.height(24.dp).shimmering(), contentAlignment = Alignment.CenterStart) { Line(56.dp, 14.dp) }
        repeat(rows) {
            Row(
                Modifier.fillMaxWidth().height(58.dp).shimmering(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Spacing.m),
            ) {
                Disc(44.dp)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Line(140.dp, 13.dp)
                    Line(96.dp, 10.dp)
                }
            }
        }
    }
}

// endregion
