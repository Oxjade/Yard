package space.yardstore.app.features.studio

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import space.yardstore.app.core.Formatters
import space.yardstore.app.core.models.ShopColours
import space.yardstore.app.core.models.ShopPalette
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardDisplayText
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardIcons
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.components.AdaptiveContent
import space.yardstore.app.designsystem.components.BackAction
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.RemoteImage
import space.yardstore.app.designsystem.components.Skeleton
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardTopBar
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.monospacedDigits
import space.yardstore.app.designsystem.or
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.shopColor
import space.yardstore.app.designsystem.yard

/**
 * Studio › Me › Shop colours (website: the storefront editor's Colours): the shop drawn small, the
 * looks as dots, two colours of the seller's own, and Save. A save changes only the colours, on the
 * live shop straight away. Leaving with an unsaved choice drops it, so the model lives in the screen.
 */
@Composable
fun StudioShopColoursView() {
    val studio = LocalStudioStore.current
    val model = remember(studio.generation) { StudioShopColoursModel(studio) }
    LaunchedEffect(model) { model.load() }
    StudioShopColoursScreen(model)
}

@Composable
internal fun StudioShopColoursScreen(model: StudioShopColoursModel) {
    val nav = LocalStudioNav.current
    val toast = LocalToastCenter.current
    val haptics = rememberYardHaptics()
    val scope = rememberCoroutineScope()
    val back = remember(nav) { BackAction(isClose = false) { nav.pop() } }
    val shopName = LocalStudioStore.current.activeBrand?.name?.ifBlank { null } ?: "Your shop"
    var editing by rememberSaveable { mutableStateOf<ShopColourPart?>(null) }

    // A pair of their own is drawn from a guess for a moment, then in the colours the shop will have.
    val waiting = model.waiting
    LaunchedEffect(model, waiting) { if (waiting != null) model.workOut(waiting) }

    Column(Modifier.fillMaxSize().background(Color.yard.bg)) {
        YardTopBar("Shop colours", back = back)
        val palette = model.palette
        val pair = model.pair
        val error = model.loadError
        when {
            palette != null && pair != null -> {
                AdaptiveContent(Modifier.weight(1f)) {
                    Column(
                        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(top = Spacing.s, bottom = Spacing.xl),
                        verticalArrangement = Arrangement.spacedBy(Spacing.l),
                    ) {
                        ShopColoursPreview(palette, shopName, model.cover, model.pieces, Modifier.padding(horizontal = Spacing.gutter))
                        ShopLookDots(model)
                        Column(Modifier.padding(horizontal = Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
                            StudioSectionTitle("Your own colours")
                            Row(horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
                                ShopColourWell(ShopColourPart.Page, pair.page, Modifier.weight(1f)) { haptics.click(); editing = ShopColourPart.Page }
                                ShopColourWell(ShopColourPart.Buttons, pair.main, Modifier.weight(1f)) { haptics.click(); editing = ShopColourPart.Buttons }
                            }
                            if (palette.mainEdge != null) {
                                Text("Your buttons get an outline so shoppers can see them.", style = YardFonts.caption, color = Color.yard.ink2)
                            }
                        }
                    }
                }
                Row(Modifier.fillMaxWidth().background(Color.yard.bg).navigationBarsPadding().padding(horizontal = Spacing.gutter, vertical = Spacing.m)) {
                    YardButton("Save", isLoading = model.saving, enabled = model.dirty) {
                        scope.launch {
                            val (line, worked) = model.save() ?: return@launch
                            if (worked) haptics.success() else haptics.reject()
                            toast.show(line, if (worked) Toast.Style.Success else Toast.Style.Error, durationMillis = if (worked) 2600 else 5000)
                        }
                    }
                }
                editing?.let { part ->
                    ShopColourPickerSheet(
                        part = part,
                        hex = if (part == ShopColourPart.Page) pair.page else pair.main,
                        palette = palette,
                        shopName = shopName,
                        onChange = { model.mix(part, it) },
                        onDismiss = { editing = null },
                    )
                }
            }
            error != null -> EmptyState(
                "Couldn't load your shop colours.",
                Modifier.weight(1f),
                message = error,
                icon = YardIcons.Palette,
                actionTitle = "Retry",
            ) { scope.launch { model.load() } }
            else -> Column(Modifier.padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.xl)) {
                Skeleton(Modifier.fillMaxWidth().height(340.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(Spacing.l)) { repeat(6) { Skeleton(Modifier.size(DotSize), cornerRadius = DotSize / 2) } }
                Skeleton(Modifier.fillMaxWidth().height(72.dp))
            }
        }
    }
}

// region The shop, small

/** The colours the preview draws with, easing from one look to the next. */
@Immutable
private class PreviewInks(val page: Color, val ink: Color, val ink2: Color, val block: Color, val line: Color, val main: Color, val onMain: Color, val edge: Color)

@Composable
private fun previewInks(p: ShopPalette): PreviewInks {
    val spec = Motion.or<Color>(rememberReducedMotion()) { Motion.standard(260) }
    @Composable
    fun ease(hex: String): Color = animateColorAsState(shopColor(hex), spec, label = "shop-colour").value
    return PreviewInks(
        page = ease(p.page), ink = ease(p.ink), ink2 = ease(p.ink2), block = ease(p.elevated), line = ease(p.line),
        main = ease(p.main), onMain = ease(p.onMain), edge = ease(p.mainEdge ?: p.main),
    )
}

/** Their shop as shoppers will see it: the photo, the name, the Shop button and two pieces. */
@Composable
internal fun ShopColoursPreview(palette: ShopPalette, name: String, cover: String?, pieces: List<StudioProduct>, modifier: Modifier = Modifier) {
    val c = previewInks(palette)
    val photo = cover ?: pieces.firstOrNull()?.imageUrl
    Column(
        modifier
            .fillMaxWidth()
            .clearAndSetSemantics { contentDescription = "$name in these colours" }
            .clip(YardShapes.card)
            .background(c.page)
            .border(BorderStroke(1.dp, Color.yard.line), YardShapes.card),
    ) {
        Box(Modifier.fillMaxWidth().height(160.dp).background(c.main)) {
            if (photo != null) {
                RemoteImage(photo, Modifier.matchParentSize(), maxPixelSize = 1000, placeholder = { Box(Modifier.matchParentSize().background(c.main)) })
                Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(44.dp).background(Brush.verticalGradient(listOf(c.page.copy(alpha = 0f), c.page))))
            }
        }
        Row(
            Modifier.padding(horizontal = Spacing.m).padding(top = Spacing.s),
            horizontalArrangement = Arrangement.spacedBy(Spacing.m),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            YardDisplayText(name, size = 26.sp, color = c.ink, maxLines = 1, modifier = Modifier.weight(1f))
            ShopPill(c.main, c.onMain, c.edge)
        }
        Row(Modifier.padding(Spacing.m), horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
            repeat(2) { i ->
                val piece = pieces.getOrNull(i)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Box(Modifier.fillMaxWidth().aspectRatio(1.3f).clip(YardShapes.small).background(c.block)) {
                        if (piece?.imageUrl != null) RemoteImage(piece.imageUrl, Modifier.matchParentSize(), maxPixelSize = 500, placeholder = { Box(Modifier.matchParentSize().background(c.block)) })
                    }
                    if (piece != null) {
                        Text(piece.title, style = YardFonts.captionEmphasis, color = c.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = Spacing.xs))
                        Text(Formatters.price(piece.priceMinor.toInt(), piece.currency), style = YardFonts.caption.monospacedDigits(), color = c.ink2, maxLines = 1)
                    }
                }
            }
        }
    }
}

@Composable
private fun ShopPill(main: Color, onMain: Color, edge: Color, modifier: Modifier = Modifier) {
    Box(
        modifier.background(main, YardShapes.pill).border(BorderStroke(1.dp, edge), YardShapes.pill).padding(horizontal = 18.dp, vertical = 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text("Shop", style = YardFonts.captionEmphasis, color = onMain, maxLines = 1)
    }
}

/** The two colours together, on top of the picker (the screen's preview is under the sheet). */
@Composable
internal fun ShopColourSample(palette: ShopPalette, name: String) {
    Row(
        Modifier
            .fillMaxWidth()
            .clearAndSetSemantics { contentDescription = "$name in these colours" }
            .background(shopColor(palette.page), YardShapes.card)
            .border(BorderStroke(1.dp, Color.yard.line), YardShapes.card)
            .padding(horizontal = Spacing.l, vertical = Spacing.m),
        horizontalArrangement = Arrangement.spacedBy(Spacing.m),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        YardDisplayText(name, size = 24.sp, color = shopColor(palette.ink), maxLines = 1, modifier = Modifier.weight(1f))
        ShopPill(shopColor(palette.main), shopColor(palette.onMain), shopColor(palette.mainEdge ?: palette.main))
    }
}

// endregion

// region Dots

private val DotSize = 40.dp
private val PickedDotSize = 52.dp
private val PickedRing = 70.dp
private val DotCell = 52.dp
private val PickedCell = 84.dp

/** One dot of the row. */
@Immutable
private class LookDot(val key: String, val name: String, val main: String, val page: String, val edge: String?, val picked: Boolean, val pick: () -> Unit)

/** The looks in a row, the seller's own mix first: the ring is the buttons, the middle is the page. */
@Composable
private fun ShopLookDots(model: StudioShopColoursModel) {
    val haptics = rememberYardHaptics()
    val picked = model.look
    val dots = buildList {
        model.own?.let { own -> model.paletteFor(own)?.let { add(LookDot("own", "Yours", it.main, it.page, it.mainEdge, model.ownPicked) { model.pickOwn() }) } }
        model.looks.forEach { look -> look.palette?.let { add(LookDot(look.id, look.name, it.main, it.page, it.mainEdge, look === picked) { model.pick(look) }) } }
    }
    val state = rememberLazyListState()
    val reduce = rememberReducedMotion()
    val at = dots.indexOfFirst { it.picked }
    val density = LocalDensity.current
    var settled by remember(model) { mutableStateOf(false) }
    LaunchedEffect(at, dots.size) {
        if (at < 0) return@LaunchedEffect
        // Keep the picked dot in the middle, like the ring in the film. Straight there the first time.
        val width = snapshotFlow { state.layoutInfo.viewportSize.width }.first { it > 0 }
        val offset = with(density) { (Spacing.gutter + PickedCell / 2).roundToPx() } - width / 2
        if (settled && !reduce) state.animateScrollToItem(at, offset) else state.scrollToItem(at, offset)
        settled = true
    }
    LazyRow(
        Modifier.fillMaxWidth().selectableGroup(),
        state = state,
        contentPadding = PaddingValues(horizontal = Spacing.gutter),
        verticalAlignment = Alignment.Top,
    ) {
        items(dots.size, key = { dots[it].key }) { i ->
            val dot = dots[i]
            ShopLookDot(dot) {
                if (!dot.picked) {
                    haptics.tick()
                    dot.pick()
                }
            }
        }
    }
}

@Composable
private fun ShopLookDot(dot: LookDot, onPick: () -> Unit) {
    val reduce = rememberReducedMotion()
    val size by animateDpAsState(if (dot.picked) PickedDotSize else DotSize, Motion.or(reduce) { Motion.snappy() }, label = "dot")
    val cell by animateDpAsState(if (dot.picked) PickedCell else DotCell, Motion.or(reduce) { Motion.snappy() }, label = "dot-cell")
    val ring by animateFloatAsState(if (dot.picked) 1f else 0f, Motion.or(reduce) { Motion.snappy() }, label = "dot-ring")
    Column(
        Modifier
            .width(cell)
            .selectable(selected = dot.picked, interactionSource = null, indication = null, role = Role.RadioButton, onClick = onPick)
            .semantics { contentDescription = dot.name },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Spacing.xs),
    ) {
        val ink = Color.yard.ink
        Box(
            Modifier.height(PickedRing + 4.dp).fillMaxWidth().drawBehind {
                if (ring > 0f) drawCircle(ink.copy(alpha = ring), PickedRing.toPx() / 2 * (0.8f + 0.2f * ring), style = Stroke(1.5.dp.toPx()))
            },
            contentAlignment = Alignment.Center,
        ) { ShopDot(dot.main, dot.page, dot.edge, size) }
        Text(
            dot.name,
            style = YardFonts.captionEmphasis,
            color = ink,
            maxLines = 1,
            softWrap = false,
            modifier = Modifier.wrapContentWidth(unbounded = true).alpha(ring).clearAndSetSemantics { },
        )
    }
}

/** Two colours as one dot: the buttons around the page. A hairline keeps either from melting into its surroundings. */
@Composable
private fun ShopDot(main: String, page: String, edge: String?, size: Dp) {
    val hairline = Color.yard.ink.copy(alpha = 0.22f)
    Box(
        Modifier.size(size).drawBehind {
            val r = this.size.minDimension / 2
            val line = 1.dp.toPx()
            drawCircle(shopColor(main), r)
            drawCircle(hairline, r - line / 2, style = Stroke(line))
            drawCircle(shopColor(page), r / 2)
            if (edge != null) drawCircle(shopColor(edge), r / 2, style = Stroke(line))
        },
    )
}

// endregion

/** A colour of their own: tap to change it. */
@Composable
private fun ShopColourWell(part: ShopColourPart, hex: String, modifier: Modifier = Modifier, onOpen: () -> Unit) {
    Row(
        modifier
            .background(Color.yard.surface, YardShapes.card)
            .pressableClick(onClickLabel = "Change", onClick = onOpen)
            .semantics(mergeDescendants = true) { contentDescription = "${part.title} colour" }
            .padding(Spacing.m),
        horizontalArrangement = Arrangement.spacedBy(Spacing.m),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(40.dp).background(shopColor(hex), CircleShape).border(BorderStroke(1.dp, Color.yard.ink.copy(alpha = 0.22f)), CircleShape))
        Column(Modifier.weight(1f)) {
            Text(part.title, style = YardFonts.bodyEmphasis, color = Color.yard.ink, maxLines = 1)
            Text(hex, style = YardFonts.caption.monospacedDigits(), color = Color.yard.ink2, maxLines = 1)
        }
    }
}
