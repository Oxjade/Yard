package space.yardstore.app.features.studio

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.Crossfade
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsTopHeight
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshState
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import space.yardstore.app.core.Config
import space.yardstore.app.core.Formatters
import space.yardstore.app.core.models.MoneyFormatter
import space.yardstore.app.designsystem.LocalYardWindow
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.components.BrandLogo
import space.yardstore.app.designsystem.components.RemoteImage
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.components.rememberShimmerPhase
import space.yardstore.app.designsystem.components.shimmerSweep
import space.yardstore.app.designsystem.components.yardChromeEdge
import space.yardstore.app.designsystem.monospacedDigits
import space.yardstore.app.designsystem.or
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.yard

// The top of Studio Home and Admin Home: the page they share (pull to refresh, the canvas behind the
// status bar and the tab bar) and the violet card with the balance.

/** The violet card's test tag (tests measure where it ends). */
internal const val HOME_HERO_TAG = "home-hero"

/** How far the hero's text grows with the font size: its level stays close to the design's. */
private const val HERO_MAX_FONT_SCALE = 1.3f

// region Page

/**
 * The page both Homes sit on: the [hero], then the [body], scrolling on the canvas and refreshed by
 * pulling. [column] caps and insets the two together on wide windows. [onHeroUnderStatusBar] says
 * whether the status bar's icons sit on the violet.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun HomePage(
    refreshing: Boolean,
    onRefresh: () -> Unit,
    onHeroUnderStatusBar: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    column: Modifier = Modifier,
    hero: @Composable (PullToRefreshState) -> Unit,
    body: @Composable ColumnScope.() -> Unit,
) {
    val state = rememberPullToRefreshState()
    val scroll = rememberScrollState()
    val density = LocalDensity.current
    var heroPx by remember { mutableIntStateOf(0) }
    val statusPx = WindowInsets.statusBars.getTop(density)
    val heroBehind by remember(statusPx) { derivedStateOf { heroPx == 0 || scroll.value < heroPx - statusPx } }
    val iconsOnViolet = heroBehind && homeIconsSitOnHero(with(density) { statusPx.toDp() }, LocalYardWindow.current.isWide)
    LaunchedEffect(iconsOnViolet) { onHeroUnderStatusBar(iconsOnViolet) }
    PullToRefreshBox(
        isRefreshing = refreshing,
        onRefresh = onRefresh,
        modifier = modifier.fillMaxSize().background(Color.yard.studioCanvas),
        state = state,
        // The spinner is in the violet card itself (HomeHeroSurface).
        indicator = {},
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(scroll)
                .then(column)
                .padding(bottom = StudioPillClearance + Spacing.l),
        ) {
            Box(Modifier.onSizeChanged { heroPx = it.height }) { hero(state) }
            Column(Modifier.padding(horizontal = Spacing.gutter).padding(top = 20.dp), content = body)
        }
        HomeStatusBarScrim(visible = !heroBehind)
        HomeBottomFade(Modifier.align(Alignment.BottomCenter))
    }
}

/**
 * The canvas strip over the status bar once the violet has scrolled away from under it, with the
 * shared chrome edge. Decorative: never hit-tested, hidden from TalkBack.
 */
@Composable
private fun HomeStatusBarScrim(visible: Boolean) {
    val reduce = rememberReducedMotion()
    val alpha by animateFloatAsState(if (visible) 1f else 0f, Motion.or(reduce) { Motion.fade() }, label = "home-status-scrim")
    Box(
        Modifier
            .fillMaxWidth()
            .windowInsetsTopHeight(WindowInsets.statusBars)
            .yardChromeEdge(visible)
            .background(Color.yard.studioCanvas.copy(alpha = alpha))
            .clearAndSetSemantics {},
    )
}

/**
 * The canvas behind the floating tab bar, with a short fade on its top edge, so rows never show
 * around or under the bar. Decorative: it takes no taps and is hidden from TalkBack.
 */
@Composable
private fun HomeBottomFade(modifier: Modifier) {
    val canvas = Color.yard.studioCanvas
    val nav = with(LocalDensity.current) { WindowInsets.navigationBars.getBottom(this).toDp() }
    Box(
        modifier
            .fillMaxWidth()
            // The bar's top edge is 68dp above the navigation inset (60 tall, 8 off the bottom).
            .height(nav + 84.dp)
            .drawBehind {
                drawRect(Brush.verticalGradient(listOf(canvas.copy(alpha = 0f), canvas), startY = 0f, endY = 26.dp.toPx()))
            }
            .clearAndSetSemantics {},
    )
}

/**
 * Whether white status-bar icons can sit on the violet: only when it runs the full width of the
 * window, and only under a status bar tall enough to push them clear of the card's round corners
 * (under a short one the clock would be white on the light canvas).
 */
internal fun homeIconsSitOnHero(statusBar: Dp, isWide: Boolean): Boolean = !isWide && statusBar >= 40.dp

/**
 * Light status-bar icons: always in the dark theme; in the light theme only while Home shows and
 * its violet is behind them.
 */
internal fun homeLightStatusIcons(dark: Boolean, homeVisible: Boolean, onViolet: Boolean): Boolean = dark || (homeVisible && onViolet)

/**
 * The status-bar icons while Studio or Admin shows ([homeLightStatusIcons]). A LaunchedEffect, so it
 * runs after MainActivity's own `LaunchedEffect(dark)` (enableEdgeToEdge) when the theme changes.
 * What was there before comes back when it leaves (Admin closing over Studio).
 */
@Composable
internal fun HomeStatusBarIcons(homeVisible: Boolean, onViolet: Boolean) {
    val view = LocalView.current
    val dark = Color.yard.isDark
    val controller = remember(view) { view.context.hostActivity()?.window?.let { WindowCompat.getInsetsController(it, view) } }
    val light = homeLightStatusIcons(dark, homeVisible, onViolet)
    val darkNow by rememberUpdatedState(dark)
    DisposableEffect(controller) {
        val darkThen = darkNow
        val before = controller?.isAppearanceLightStatusBars
        onDispose { controller?.isAppearanceLightStatusBars = if (before != null && darkThen == darkNow) before else !darkNow }
    }
    LaunchedEffect(controller, light, dark) { controller?.isAppearanceLightStatusBars = !light }
}

private tailrec fun Context.hostActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.hostActivity()
    else -> null
}

// endregion

// region Card

/**
 * Where the violet card ends, measured from the very top of the screen: just under half of it (404dp
 * on a 393 × 852dp phone). The same with and without sales, while loading and while amounts are hidden.
 */
internal fun homeHeroLevel(windowHeight: Dp): Dp = (windowHeight * 0.474f).coerceIn(300.dp, 440.dp)

/** The card's gap to the screen's sides and top. */
private val HeroInset = 8.dp

/** The card's top row: the icon and the button, both 44dp. */
private val HeroRowHeight = 44.dp

/** The card's corners: a phone's own round ones, or smaller on a screen with square corners (a short status bar). */
internal fun homeHeroRadius(statusBar: Dp): Dp = if (statusBar > 24.dp) 47.dp else 28.dp

/**
 * The violet card, inset from the screen's edges and running under the status bar. It holds three
 * things and nothing else: the shop's or person's icon ([leading]), one round button ([trailing])
 * and the balance ([figure]), centred in the room left under them. It ends at [homeHeroLevel], and
 * grows past it only when large text needs the room. Without a figure (Admin, for a role with none;
 * a page that failed to load) it is only as tall as its top row.
 *
 * Pulling to refresh shows a white ring in the top row, between the two.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun HomeHeroSurface(
    refresh: PullToRefreshState,
    refreshing: Boolean,
    leading: @Composable () -> Unit,
    trailing: @Composable () -> Unit,
    figure: (@Composable () -> Unit)?,
) {
    val statusBar = with(LocalDensity.current) { WindowInsets.statusBars.getTop(this).toDp() }
    val rowTop = maxOf(statusBar + 4.dp - HeroInset, Spacing.l)
    val room = homeHeroLevel(LocalYardWindow.current.height) - HeroInset - rowTop - HeroRowHeight
    Column(
        Modifier
            .fillMaxWidth()
            .padding(start = HeroInset, top = HeroInset, end = HeroInset)
            .testTag(HOME_HERO_TAG)
            .background(Color.yard.studioAccent, RoundedCornerShape(homeHeroRadius(statusBar)))
            .padding(start = Spacing.l, top = rowTop, end = Spacing.l),
    ) {
        Box(Modifier.fillMaxWidth().height(HeroRowHeight)) {
            Box(Modifier.align(Alignment.CenterStart)) { leading() }
            HomeRefreshRing(refresh, refreshing, Modifier.align(Alignment.Center))
            Box(Modifier.align(Alignment.CenterEnd)) { trailing() }
        }
        if (figure != null) {
            // A least height, never a fixed one: very large text pushes the edge down, it is never cut.
            // The room at the bottom sets the balance a little above the middle.
            Box(Modifier.fillMaxWidth().heightIn(min = room).padding(bottom = 22.dp), contentAlignment = Alignment.Center) { figure() }
        } else {
            Spacer(Modifier.height(Spacing.l))
        }
    }
}

/** The pull indicator: a white ring that fills as the page is pulled, then turns until it has refreshed. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HomeRefreshRing(state: PullToRefreshState, refreshing: Boolean, modifier: Modifier) {
    val pulled by remember(state) { derivedStateOf { state.distanceFraction > 0.01f } }
    if (!pulled && !refreshing) return
    val on = Color.yard.onStudioAccent
    val turn: State<Float>? = if (refreshing && !rememberReducedMotion()) {
        rememberInfiniteTransition(label = "home-refresh").animateFloat(
            0f, 360f, infiniteRepeatable(tween(900, easing = LinearEasing), RepeatMode.Restart), label = "home-refresh-turn",
        )
    } else {
        null
    }
    Canvas(
        modifier.size(24.dp).semantics {
            if (refreshing) {
                contentDescription = "Refreshing"
                progressBarRangeInfo = ProgressBarRangeInfo.Indeterminate
            }
        },
    ) {
        val pull = if (refreshing) 1f else state.distanceFraction.coerceIn(0f, 1f)
        val width = 2.5.dp.toPx()
        val stroke = Stroke(width, cap = StrokeCap.Round)
        val box = Size(size.width - width, size.height - width)
        val at = Offset(width / 2, width / 2)
        drawArc(on.copy(alpha = 0.25f * pull), 0f, 360f, false, at, box, style = stroke)
        rotate(turn?.value ?: 0f) { drawArc(on.copy(alpha = pull), -90f, 270f * pull, false, at, box, style = stroke) }
    }
}

/** The shop's own logo (Studio) as the card's round icon. TalkBack reads the shop's [name]. */
@Composable
internal fun HomeShopIcon(name: String, initials: String, imageSrc: String?, clickLabel: String, onClick: () -> Unit) {
    BrandLogo(
        name,
        imageSrc,
        Modifier.semantics { contentDescription = name }.pressableClick(pressedScale = 0.94f, onClickLabel = clickLabel, onClick = onClick),
        size = 44.dp,
        initials = initials,
        contentDescription = null,
        round = true,
    )
}

/** The person's round icon (Admin): their initials on a translucent disc, or their picture over them. */
@Composable
internal fun HomePersonIcon(name: String, initials: String, imageSrc: String?, clickLabel: String, onClick: () -> Unit) {
    val on = Color.yard.onStudioAccent
    Box(
        Modifier
            .size(44.dp)
            .clip(CircleShape)
            .background(on.copy(alpha = 0.22f), CircleShape)
            .semantics { contentDescription = name }
            .pressableClick(pressedScale = 0.94f, onClickLabel = clickLabel, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        // The initials grow with the font size only so far: they stay inside the circle.
        val fontScale = LocalDensity.current.fontScale
        Text(
            initials.take(2),
            style = YardFonts.captionEmphasis.copy(fontSize = 15.sp * (minOf(fontScale, HERO_MAX_FONT_SCALE) / fontScale)),
            color = on,
            maxLines = 1,
            softWrap = false,
            modifier = Modifier.clearAndSetSemantics {},
        )
        if (!imageSrc.isNullOrBlank()) {
            RemoteImage(Config.url(imageSrc), Modifier.fillMaxSize(), maxPixelSize = 200, placeholder = {})
        }
    }
}

/** The card's round button (Studio: messages; Admin: close), with an acid dot when something is new. */
@Composable
internal fun HomeHeroButton(icon: ImageVector, label: String, description: String = label, dot: Boolean = false, onClick: () -> Unit) {
    val on = Color.yard.onStudioAccent
    val haptics = rememberYardHaptics()
    Box(
        Modifier
            .size(44.dp)
            .background(on.copy(alpha = 0.14f), CircleShape)
            .border(1.dp, on.copy(alpha = 0.16f), CircleShape)
            .semantics { contentDescription = description }
            .pressableClick(pressedScale = 0.92f, onClickLabel = label) { haptics.click(); onClick() },
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = null, tint = on, modifier = Modifier.size(22.dp))
        if (dot) {
            Box(Modifier.align(Alignment.TopEnd).padding(top = 10.dp, end = 10.dp).size(8.dp).background(Color.yard.acid, CircleShape))
        }
    }
}

// endregion

// region Balance

/**
 * The balance on the card: money ([currency] set, it hides with the eye button) or a count (Admin's
 * orders: no eye). [also] is the same figure in other currencies.
 */
internal data class HomeFigure(val value: Long, val currency: String?, val also: List<HomeFigure> = emptyList()) {
    /** What TalkBack reads: one normal amount, or the count. */
    val spoken: String get() = if (currency != null) studioMoney(value, currency) else Formatters.count(value.toInt())
    val parts: AmountParts get() = if (currency != null) AmountParts.of(value, currency) else AmountParts(spoken)
}

/** An amount cut where its minor units start: "₦1,150,000" + ".00" (and " €" after, for the euro). */
internal data class AmountParts(val whole: String, val fraction: String = "", val suffix: String = "") {
    companion object {
        /** The real minor units, always written out; no [fraction] for a currency without them. */
        fun of(minor: Long, currency: String): AmountParts {
            val text = MoneyFormatter.format(minor, currency, showCents = true)
            val digits = MoneyFormatter.info(currency).minor
            val end = text.indexOfLast(Char::isDigit) + 1
            if (digits == 0 || end <= digits + 1) return AmountParts(text.take(end), suffix = text.drop(end))
            val cut = end - digits - 1
            return AmountParts(text.take(cut), text.substring(cut, end), text.drop(end))
        }
    }
}

/** The size one line of the amount is drawn at, and whether its minor units still fit. */
internal data class AmountFit(val size: Float, val showsFraction: Boolean)

/**
 * Fits the amount on one line as one piece. [full] and [short] are its widths at the largest size
 * [max], with and without the minor units. They go first, when keeping them would take the whole
 * under [keepFractionFrom]; then the rest shrinks, down to [min].
 */
internal fun fitAmount(full: Float, short: Float, room: Float, max: Float, keepFractionFrom: Float, min: Float): AmountFit {
    fun sized(width: Float) = if (width <= room) max else max * room / width
    val whole = sized(full)
    if (whole >= minOf(max, keepFractionFrom)) return AmountFit(whole, true)
    return AmountFit(sized(short).coerceAtLeast(min), false)
}

/**
 * The card's balance, centred: its [label] with the eye right after it, the amount on one line, and
 * "Also …" under it. [figure] null is loading: a soft bar where the label will be and one where the
 * amount will be, so nothing moves when it lands. TalkBack reads that as [loadingLabel].
 */
@Composable
internal fun HomeBalance(label: String, figure: HomeFigure?, loadingLabel: String = "Loading sales") {
    val on = Color.yard.onStudioAccent
    val reduce = rememberReducedMotion()
    val fontScale = LocalDensity.current.fontScale
    val scale = minOf(fontScale, HERO_MAX_FONT_SCALE)
    val capped = scale / fontScale
    Crossfade(figure == null, animationSpec = Motion.or(reduce) { Motion.standard() }, label = "home-balance") { loading ->
        Column(
            Modifier.fillMaxWidth().then(if (loading) Modifier.clearAndSetSemantics { contentDescription = loadingLabel } else Modifier),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // Each line keeps the same room whatever is in it.
            Box(Modifier.heightIn(min = 20.dp * scale), contentAlignment = Alignment.Center) {
                if (loading) {
                    HeroBar(120.dp, 12.dp)
                } else {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                        Text(
                            label,
                            style = YardFonts.callout.copy(fontSize = 15.sp * capped, lineHeight = 20.sp * capped),
                            color = on.copy(alpha = 0.78f),
                            textAlign = TextAlign.Center,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        if (figure?.currency != null) AmountEyeButton(tint = on.copy(alpha = 0.86f))
                    }
                }
            }
            Spacer(Modifier.height(Spacing.s))
            Box(Modifier.fillMaxWidth().height(56.dp * scale), contentAlignment = Alignment.Center) {
                if (loading) HeroBar(224.dp, 42.dp) else figure?.let { HeroAmount(it, on) }
            }
            if (!loading) figure?.also?.takeIf { it.isNotEmpty() }?.let { HomeAlso(it) }
        }
    }
}

/** The big amount: shrinks as one piece, drops its minor units first, hides with the eye button. */
@Composable
private fun HeroAmount(figure: HomeFigure, color: Color) {
    val reduce = rememberReducedMotion()
    val hidden = LocalAmountPrivacy.current.hidden && figure.currency != null
    BoxWithConstraints(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        val room = constraints.maxWidth.toFloat()
        PrivateContent(
            hidden,
            blur = HiddenBlur.big,
            alignment = Alignment.Center,
            shown = {
                // A refresh crossfades to the new figure.
                AnimatedContent(
                    targetState = figure,
                    transitionSpec = { fadeIn(Motion.or(reduce) { Motion.crossfade() }) togetherWith fadeOut(Motion.or(reduce) { Motion.crossfade() }) using SizeTransform(clip = false) },
                    contentAlignment = Alignment.Center,
                    label = "home-amount",
                ) { f ->
                    val parts = f.parts
                    val (style, fraction) = heroAmountStyle(parts.whole + parts.fraction + parts.suffix, parts.whole + parts.suffix, room)
                    Text(
                        buildAnnotatedString {
                            append(parts.whole)
                            if (fraction) withStyle(SpanStyle(color = color.copy(alpha = 0.5f))) { append(parts.fraction) }
                            append(parts.suffix)
                        },
                        style = style,
                        color = color,
                        maxLines = 1,
                        softWrap = false,
                        modifier = Modifier.clearAndSetSemantics { text = AnnotatedString(f.spoken) },
                    )
                }
            },
            decoy = {
                val currency = figure.currency.orEmpty()
                val stand = hiddenAmount(currency)
                val (style) = heroAmountStyle(stand.whole, stand.whole, room)
                HiddenAmount(currency, style, color, HiddenBlur.big)
            },
        )
    }
}

/** The amount's style at the size that fits [room], and whether the minor units stay ([fitAmount]). */
@Composable
private fun heroAmountStyle(full: String, short: String, room: Float): Pair<androidx.compose.ui.text.TextStyle, Boolean> {
    val density = LocalDensity.current
    val measurer = rememberTextMeasurer()
    return remember(full, short, room, density, measurer) {
        with(density) {
            fun style(px: Float) = YardFonts.number(px.toSp()).copy(fontWeight = FontWeight.SemiBold, letterSpacing = (-0.0174).em, lineHeight = (px * 56f / 46f).toSp())
            val max = 46.dp.toPx() * minOf(fontScale, HERO_MAX_FONT_SCALE)
            fun width(s: String) = measurer.measure(s, style(max), maxLines = 1, softWrap = false).size.width + 1f
            val fit = fitAmount(width(full), width(short), room, max, keepFractionFrom = 34.dp.toPx(), min = 16.dp.toPx())
            style(fit.size) to fit.showsFraction
        }
    }
}

/** A soft white bar on the violet while a figure loads, with the light sweep (still under reduced motion). */
@Composable
private fun HeroBar(width: Dp, height: Dp) {
    val on = Color.yard.onStudioAccent
    val phase = rememberShimmerPhase()
    Box(
        Modifier
            .width(width)
            .height(height)
            .clip(CircleShape)
            .background(on.copy(alpha = 0.24f))
            // Added on top, not tinted: a white sweep would not show on a white bar otherwise.
            .drawBehind { phase?.let { shimmerSweep(it.value, on, 0.32f) } },
    )
}

/**
 * "Also £1,200 · $300": the other currencies, hanging just under the amount without moving it.
 * Hidden, one stand-in, so not even their number shows.
 */
@Composable
private fun HomeAlso(also: List<HomeFigure>) {
    val on = Color.yard.onStudioAccent.copy(alpha = 0.78f)
    val style = YardFonts.caption.copy(fontSize = 13.sp, lineHeight = 18.sp).monospacedDigits()
    val hidden = LocalAmountPrivacy.current.hidden
    Box(
        Modifier.layout { measurable, constraints ->
            val p = measurable.measure(constraints)
            layout(p.width, 0) { p.place(0, 4.dp.roundToPx()) }
        },
    ) {
        PrivateContent(
            hidden,
            alignment = Alignment.Center,
            hiddenLabel = "$HIDDEN_AMOUNT_LABEL in other currencies",
            shown = { Text("Also ${also.joinToString(" · ") { it.spoken }}", style = style, color = on, textAlign = TextAlign.Center, maxLines = 2) },
            decoy = {
                Row {
                    Text("Also ", style = style, color = on)
                    // The first one's symbol; how many others there are stays hidden too.
                    HiddenAmount(also.first().currency.orEmpty(), style, on)
                }
            },
        )
    }
}

// endregion
