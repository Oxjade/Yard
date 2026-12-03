package space.yardstore.app.features.studio

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardDoubleArrowRight
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import space.yardstore.app.core.Config
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.components.RemoteImage
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.components.shimmering
import space.yardstore.app.designsystem.monospacedDigits
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.yard

// The pieces of Studio Home's wallet look (StudioHomeView), with no Studio data in them, so Admin
// Home draws the same hero, tiles and rows. Each takes plain words and numbers.

/** Studio Home's radii: the hero's bottom corners, cards, tiles. */
internal object HomeRadius {
    val hero = 32.dp
    val card = 24.dp
    val tile = 20.dp
    val small = 16.dp
}

// region Hero

/** The violet hero: rounded bottom corners, under the status bar, the gutter inside. */
@Composable
internal fun HomeHeroSurface(content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(bottomStart = HomeRadius.hero, bottomEnd = HomeRadius.hero))
            .background(Color.yard.studioAccent)
            .statusBarsPadding()
            // The gutter, so the hero's words and inset card line up with the tiles below.
            .padding(horizontal = Spacing.gutter)
            .padding(top = Spacing.m, bottom = Spacing.l),
        content = content,
    )
}

/** Avatar, "Hello 👋 / Name" (and an optional small line under it), one round button on the right. */
@Composable
internal fun HomeGreeting(
    initials: String,
    imageSrc: String?,
    name: String,
    detail: String? = null,
    avatarLabel: String? = null,
    onAvatar: (() -> Unit)? = null,
    trailing: @Composable () -> Unit,
) {
    val on = Color.yard.onStudioAccent
    Row(verticalAlignment = Alignment.CenterVertically) {
        HomeAvatar(
            initials,
            imageSrc,
            if (onAvatar != null) Modifier.pressableClick(pressedScale = 0.94f, onClickLabel = avatarLabel, onClick = onAvatar) else Modifier,
        )
        Column(Modifier.weight(1f).padding(start = Spacing.m)) {
            Text("Hello 👋", style = YardFonts.caption.copy(fontSize = 13.sp), color = on.copy(alpha = 0.8f), maxLines = 1)
            Text(name, style = YardFonts.headline.copy(fontSize = 17.sp), color = on, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (!detail.isNullOrBlank()) {
                Text(detail, style = YardFonts.caption, color = on.copy(alpha = 0.8f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        trailing()
    }
}

/** Initials on a translucent disc, or the picture over them. */
@Composable
internal fun HomeAvatar(initials: String, imageSrc: String?, modifier: Modifier = Modifier) {
    val on = Color.yard.onStudioAccent
    Box(
        modifier.size(44.dp).clip(CircleShape).background(on.copy(alpha = 0.22f), CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Text(initials.take(2), style = YardFonts.captionEmphasis.copy(fontSize = 15.sp), color = on)
        if (!imageSrc.isNullOrBlank()) {
            RemoteImage(Config.url(imageSrc), Modifier.fillMaxSize(), maxPixelSize = 200, placeholder = {})
        }
    }
}

/** The hero's round button (Studio: the inbox), with an acid dot when something is new. */
@Composable
internal fun HomeHeroButton(icon: ImageVector, label: String, description: String = label, dot: Boolean = false, onClick: () -> Unit) {
    val on = Color.yard.onStudioAccent
    val haptics = rememberYardHaptics()
    Box(
        Modifier
            .size(44.dp)
            .background(on.copy(alpha = 0.18f), CircleShape)
            .semantics { contentDescription = description }
            .pressableClick(pressedScale = 0.92f, onClickLabel = label) { haptics.click(); onClick() },
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = null, tint = on, modifier = Modifier.size(20.dp))
        if (dot) {
            Box(Modifier.align(Alignment.TopEnd).padding(top = 11.dp, end = 11.dp).size(8.dp).background(Color.yard.acid, CircleShape))
        }
    }
}

/**
 * The hero's figure: its label (and the window picker beside it), then the big amount and the pill.
 * [amount] null is loading: soft blocks in their place (the hero itself never flashes).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun HomeHeroFigure(
    label: String,
    amount: String?,
    amountDescription: String,
    delta: String?,
    note: String? = null,
    picker: (@Composable () -> Unit)? = null,
) {
    val on = Color.yard.onStudioAccent
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(label, style = YardFonts.caption.copy(fontSize = 13.sp), color = on.copy(alpha = 0.8f), modifier = Modifier.weight(1f))
        picker?.invoke()
    }
    Spacer(Modifier.height(Spacing.xs))
    if (amount == null) {
        Row(Modifier.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(Modifier.width(170.dp).height(38.dp).background(on.copy(alpha = 0.18f), RoundedCornerShape(10.dp)).shimmering())
            Box(Modifier.width(96.dp).height(26.dp).background(on.copy(alpha = 0.14f), YardShapes.pill))
        }
        return
    }
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        AnimatedContent(
            targetState = amount,
            transitionSpec = { fadeIn(Motion.crossfade()) togetherWith fadeOut(Motion.crossfade()) },
            label = "hero-amount",
        ) { value ->
            Text(
                value,
                style = YardFonts.number(40.sp).copy(letterSpacing = (-0.5).sp, lineHeight = 46.sp),
                color = on,
                maxLines = 1,
                modifier = Modifier.semantics { contentDescription = amountDescription },
            )
        }
        if (delta != null) HomeDeltaPill(delta)
    }
    if (!note.isNullOrBlank()) {
        Text(note, style = YardFonts.caption.monospacedDigits(), color = on.copy(alpha = 0.8f), modifier = Modifier.padding(top = Spacing.xs))
    }
}

/** The pill beside the amount ("+₦300,000 past week"); an acid arrow when it starts with "+". */
@Composable
internal fun HomeDeltaPill(delta: String) {
    val on = Color.yard.onStudioAccent
    val up = delta.startsWith("+")
    Row(
        Modifier.background(on.copy(alpha = 0.2f), YardShapes.pill).padding(start = if (up) 7.dp else 10.dp, end = 10.dp, top = 5.dp, bottom = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        // A small acid arrow when the latest days added something (one of the acid traces).
        if (up) Icon(Icons.Filled.ArrowUpward, contentDescription = null, tint = Color.yard.acid, modifier = Modifier.size(13.dp))
        Text(delta, style = YardFonts.captionEmphasis.monospacedDigits(), color = on, maxLines = 1)
    }
}

/** Translucent segments on the violet (Today · Week · Month); the picked one is a white pill. */
@Composable
internal fun <T> HomeRangePicker(options: List<T>, selected: T, title: (T) -> String, onPick: (T) -> Unit) {
    val haptics = rememberYardHaptics()
    val on = Color.yard.onStudioAccent
    Row(Modifier.background(on.copy(alpha = 0.16f), YardShapes.pill).padding(3.dp)) {
        options.forEach { r ->
            val picked = r == selected
            val ink by animateColorAsState(if (picked) Color.yard.studioAccentDeep else on.copy(alpha = 0.85f), Motion.snappy(), label = "range-ink")
            Text(
                title(r),
                style = YardFonts.captionEmphasis,
                color = ink,
                modifier = Modifier
                    .clip(YardShapes.pill)
                    .background(if (picked) on else Color.Transparent, YardShapes.pill)
                    .pressableClick(pressedScale = 0.95f, onClickLabel = title(r)) {
                        if (!picked) haptics.tick()
                        onPick(r)
                    }
                    .semantics { contentDescription = "${title(r)}${if (picked) ", selected" else ""}" }
                    .padding(horizontal = 12.dp, vertical = 7.dp),
            )
        }
    }
}

/**
 * The darker inset card: the words, a close X, and the white pill CTA. [slide] keeps the bulk
 * "Accept all" look (● ›  Label  »); it is still a plain tap, never a drag.
 */
@Composable
internal fun HomeHeroCard(lead: String, text: String, cta: String, slide: Boolean = false, onOpen: () -> Unit, onClose: () -> Unit) {
    val on = Color.yard.onStudioAccent
    val haptics = rememberYardHaptics()
    Column(
        Modifier
            .padding(top = 20.dp)
            .fillMaxWidth()
            .background(Color.yard.studioAccentDeep, RoundedCornerShape(HomeRadius.tile))
            .padding(Spacing.l),
    ) {
        Row(verticalAlignment = Alignment.Top) {
            Column(Modifier.weight(1f).padding(end = Spacing.m), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(lead, style = YardFonts.headline.copy(fontSize = 15.sp, lineHeight = 20.sp), color = on)
                Text(text, style = YardFonts.callout.copy(fontSize = 13.sp, lineHeight = 18.sp), color = on.copy(alpha = 0.85f))
            }
            Box(
                Modifier
                    .size(26.dp)
                    .background(on.copy(alpha = 0.9f), CircleShape)
                    .pressableClick(pressedScale = 0.9f, onClickLabel = "Close") { onClose() }
                    .semantics { contentDescription = "Close" },
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Filled.Close, contentDescription = null, tint = Color.yard.studioAccentDeep, modifier = Modifier.size(15.dp))
            }
        }
        Spacer(Modifier.height(14.dp))
        if (!slide) {
            YardButton(cta, style = YardButtonStyle.OnPhoto) { haptics.click(); onOpen() }
            return@Column
        }
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 52.dp)
                .clip(YardShapes.pill)
                .background(on, YardShapes.pill)
                .pressableClick(onClickLabel = cta) { haptics.click(); onOpen() }
                .padding(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(40.dp).background(Color.yard.onPhotoInk, CircleShape), contentAlignment = Alignment.Center) {
                Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = Color.yard.acid, modifier = Modifier.size(22.dp))
            }
            Text(
                cta,
                style = YardFonts.bodyEmphasis.copy(fontSize = 15.sp),
                color = Color.yard.onPhotoInk,
                textAlign = TextAlign.Center,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(horizontal = Spacing.s),
            )
            Icon(
                Icons.Filled.KeyboardDoubleArrowRight,
                contentDescription = null,
                tint = Color.yard.onPhotoInk.copy(alpha = 0.35f),
                modifier = Modifier.padding(end = 10.dp).size(22.dp),
            )
        }
    }
}

// endregion

// region Tiles

/** One quick-action tile: its label, icon, and whether it wears the violet disc. */
internal data class HomeTile(val title: String, val icon: ImageVector, val accent: Boolean = false, val onClick: () -> Unit)

/** The row of square quick-action tiles, equal widths and heights. */
@Composable
internal fun HomeQuickActions(tiles: List<HomeTile>) {
    if (tiles.isEmpty()) return
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
        tiles.forEach { t -> QuickAction(t.title, t.icon, Modifier.weight(1f).fillMaxHeight(), accent = t.accent, onClick = t.onClick) }
    }
}

/** A square-ish dark tile: icon disc over the label (the inspo's Deposit / Withdraw). */
@Composable
internal fun QuickAction(title: String, icon: ImageVector, modifier: Modifier, accent: Boolean = false, onClick: () -> Unit) {
    val haptics = rememberYardHaptics()
    Column(
        modifier
            .heightIn(min = 88.dp)
            .clip(RoundedCornerShape(HomeRadius.small))
            .background(Color.yard.studioTile)
            .pressableClick(pressedScale = 0.95f, onClickLabel = title) { haptics.click(); onClick() }
            .padding(horizontal = Spacing.xs, vertical = Spacing.m),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Spacing.s, Alignment.CenterVertically),
    ) {
        Box(
            Modifier.size(38.dp).background(if (accent) Color.yard.studioAccent else Color.yard.studioTile2, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = null, tint = if (accent) Color.yard.onStudioAccent else Color.yard.ink, modifier = Modifier.size(20.dp))
        }
        // Two lines at large font scales ("Add / product") rather than an ellipsis.
        Text(title, style = YardFonts.captionEmphasis.copy(fontWeight = FontWeight.Medium), color = Color.yard.ink, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
    }
}

/** The white contrast tile (black in light): a title, a big count, its window, an optional line. */
@Composable
internal fun HomeContrastTile(
    title: String,
    icon: ImageVector,
    value: String,
    caption: String,
    modifier: Modifier,
    extra: String? = null,
    onClick: (() -> Unit)? = null,
) {
    val haptics = rememberYardHaptics()
    val ink = Color.yard.onStudioContrast
    Column(
        modifier
            .heightIn(min = 156.dp)
            .clip(RoundedCornerShape(HomeRadius.tile))
            .background(Color.yard.studioContrast)
            .then(if (onClick != null) Modifier.pressableClick(onClickLabel = title) { haptics.click(); onClick() } else Modifier)
            .padding(Spacing.l),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
            Icon(icon, contentDescription = null, tint = ink, modifier = Modifier.size(20.dp))
            Text(title, style = YardFonts.headline.copy(fontSize = 15.sp), color = ink, maxLines = 1)
        }
        Spacer(Modifier.weight(1f).heightIn(min = Spacing.l))
        Text(value, style = YardFonts.number(32.sp).copy(letterSpacing = (-0.5).sp), color = ink, maxLines = 1)
        Text(caption, style = YardFonts.caption, color = ink.copy(alpha = 0.6f), maxLines = 1)
        if (extra != null) {
            Text(extra, style = YardFonts.caption.monospacedDigits(), color = ink.copy(alpha = 0.6f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** "Weekly activity": a title, one line, and seven thin rounded bars, today in violet. */
@Composable
internal fun HomeActivityTile(title: String, caption: String, values: List<Float>, description: String, modifier: Modifier) {
    Column(
        modifier
            .heightIn(min = 156.dp)
            .background(Color.yard.studioTile, RoundedCornerShape(HomeRadius.tile))
            .padding(Spacing.l),
    ) {
        Text(title, style = YardFonts.headline.copy(fontSize = 15.sp), color = Color.yard.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { heading() })
        Text(caption, style = YardFonts.caption.monospacedDigits(), color = Color.yard.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Spacer(Modifier.weight(1f).heightIn(min = Spacing.m))
        WeekBars(values, Modifier.fillMaxWidth().height(64.dp), description = description)
    }
}

@Composable
internal fun WeekBars(values: List<Float>, modifier: Modifier, description: String) {
    val reduce = rememberReducedMotion()
    val accent = Color.yard.studioAccent
    val bar = Color.yard.ink
    val track = Color.yard.ink.copy(alpha = 0.07f)
    val grow = remember { Animatable(if (reduce) 1f else 0f) }
    LaunchedEffect(values) {
        if (reduce) grow.snapTo(1f) else { grow.snapTo(0f); grow.animateTo(1f, tween(700, easing = Motion.EmphasizedDecelerate)) }
    }
    Canvas(modifier.semantics { contentDescription = description }) {
        if (values.isEmpty()) return@Canvas
        val n = 7
        val w = 8.dp.toPx()
        val gap = (size.width - w * n) / (n - 1)
        val max = values.maxOrNull()?.takeIf { it > 0f } ?: 1f
        val minH = w
        val pad = n - values.size
        val corner = CornerRadius(w / 2, w / 2)
        for (i in 0 until n) {
            val v = values.getOrNull(i - pad)
            val isToday = i == n - 1
            val x = i * (w + gap)
            // A faint full-height track for every day, so a quiet week still reads as a chart.
            drawRoundRect(color = if (isToday) accent.copy(alpha = 0.22f) else track, topLeft = Offset(x, 0f), size = Size(w, size.height), cornerRadius = corner)
            if (v == null || v <= 0f) continue
            val h = minH + (size.height - minH) * (v / max) * grow.value
            drawRoundRect(color = if (isToday) accent else bar, topLeft = Offset(x, size.height - h), size = Size(w, h), cornerRadius = corner)
        }
    }
}

// endregion

// region Rows

/** A section title over the rows ("Your shop"). */
@Composable
internal fun HomeSectionTitle(title: String) {
    Text(
        title,
        style = YardFonts.headline,
        color = Color.yard.ink,
        modifier = Modifier.padding(top = Spacing.m, bottom = Spacing.xs, start = Spacing.xs).semantics { heading() },
    )
}

/**
 * A full-width tile row: violet-tinted icon disc, title + detail, a value, a chevron. [tint] colours
 * the icon and title (Sign out in red); [busy] swaps the chevron for a spinner.
 */
@Composable
internal fun HomeRow(
    title: String,
    detail: String?,
    icon: ImageVector? = null,
    value: String? = null,
    valueCaption: String? = null,
    leading: (@Composable () -> Unit)? = null,
    tint: Color? = null,
    busy: Boolean = false,
    onClick: (() -> Unit)?,
) {
    val haptics = rememberYardHaptics()
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 72.dp)
            .clip(RoundedCornerShape(HomeRadius.tile))
            .background(Color.yard.studioTile)
            .then(if (onClick != null) Modifier.pressableClick(onClickLabel = title) { haptics.click(); onClick() } else Modifier)
            .padding(horizontal = Spacing.l, vertical = Spacing.m),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Spacing.m),
    ) {
        if (leading != null) {
            leading()
        } else if (icon != null) {
            Box(Modifier.size(40.dp).background(tint?.copy(alpha = 0.14f) ?: Color.yard.studioAccentTint, CircleShape), contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, tint = tint ?: Color.yard.studioAccentInk, modifier = Modifier.size(20.dp))
            }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = YardFonts.headline.copy(fontSize = 15.sp, lineHeight = 20.sp), color = tint ?: Color.yard.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (!detail.isNullOrBlank()) Text(detail, style = YardFonts.caption, color = Color.yard.ink2, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        if (value != null) {
            Column(horizontalAlignment = Alignment.End) {
                Text(value, style = YardFonts.number(17.sp), color = Color.yard.ink, maxLines = 1)
                if (valueCaption != null) Text(valueCaption, style = YardFonts.caption, color = Color.yard.ink2, maxLines = 1)
            }
        }
        if (busy) {
            CircularProgressIndicator(color = tint ?: Color.yard.ink3, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
        } else if (onClick != null) {
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = Color.yard.ink3, modifier = Modifier.size(20.dp))
        }
    }
}

/** Loading: the two tiles and [rows] rows as soft blocks in the same places. */
@Composable
internal fun HomeSkeleton(rows: Int = 3) {
    @Composable
    fun Line(width: Dp, height: Dp = 12.dp, shape: androidx.compose.ui.graphics.Shape = YardShapes.pill) =
        Box(Modifier.width(width).height(height).background(Color.yard.studioTile2, shape))
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
        Row(horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
            repeat(2) {
                Column(
                    Modifier.weight(1f).height(156.dp).clip(RoundedCornerShape(HomeRadius.tile)).background(Color.yard.studioTile).shimmering().padding(Spacing.l),
                ) {
                    Line(84.dp, 14.dp)
                    Spacer(Modifier.weight(1f))
                    Line(64.dp, 28.dp, RoundedCornerShape(8.dp))
                    Spacer(Modifier.height(Spacing.s))
                    Line(72.dp, 10.dp)
                }
            }
        }
        repeat(rows) {
            Row(
                Modifier.fillMaxWidth().height(72.dp).clip(RoundedCornerShape(HomeRadius.tile)).background(Color.yard.studioTile).shimmering().padding(horizontal = Spacing.l),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Spacing.m),
            ) {
                Box(Modifier.size(40.dp).background(Color.yard.studioTile2, CircleShape))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Line(140.dp, 13.dp)
                    Line(96.dp, 10.dp)
                }
            }
        }
    }
}

// endregion
