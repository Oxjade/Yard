package space.yardstore.app.features.studio

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.drag
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import space.yardstore.app.core.quality.fastTapsAreFine
import space.yardstore.app.core.models.ShopHex
import space.yardstore.app.core.models.ShopPalette
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.YardSheet
import space.yardstore.app.designsystem.components.YardSheetHeader
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.shopColor
import space.yardstore.app.designsystem.yard
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * A colour as a person picks it: which colour ([hue], 0–360), how strong ([strength]) and how light
 * ([light]), 0–1. Kept while picking, so black or white never forgets the hue. Pure.
 */
data class ShopHue(val hue: Float, val strength: Float, val light: Float) {
    val hex: String get() = ShopHex.of(rgb)

    private val rgb: Int
        get() {
            val h = (((hue % 360f) + 360f) % 360f) / 60f
            val c = light * strength
            val x = c * (1 - abs(h % 2 - 1))
            val (r, g, b) = when (h.toInt()) {
                0 -> Triple(c, x, 0f)
                1 -> Triple(x, c, 0f)
                2 -> Triple(0f, c, x)
                3 -> Triple(0f, x, c)
                4 -> Triple(x, 0f, c)
                else -> Triple(c, 0f, x)
            }
            val m = light - c
            fun channel(v: Float) = ((v + m) * 255).roundToInt().coerceIn(0, 255)
            return channel(r) shl 16 or (channel(g) shl 8) or channel(b)
        }

    /** The word TalkBack says for the hue. */
    val name: String
        get() = when (((hue % 360f) + 360f) % 360f) {
            in 0f..<15f -> "Red"
            in 15f..<45f -> "Orange"
            in 45f..<70f -> "Yellow"
            in 70f..<165f -> "Green"
            in 165f..<200f -> "Turquoise"
            in 200f..<255f -> "Blue"
            in 255f..<290f -> "Purple"
            in 290f..<345f -> "Pink"
            else -> "Red"
        }

    companion object {
        /** [hex] as a hue; a grey (or black) keeps [before]'s hue, black its strength too. */
        fun of(hex: String, before: ShopHue? = null): ShopHue? {
            val rgb = ShopHex.rgb(hex) ?: return null
            val r = (rgb shr 16 and 0xFF) / 255f
            val g = (rgb shr 8 and 0xFF) / 255f
            val b = (rgb and 0xFF) / 255f
            val hi = max(r, max(g, b))
            val spread = hi - min(r, min(g, b))
            val hue = when {
                spread == 0f -> before?.hue ?: 0f
                hi == r -> 60f * (((g - b) / spread) + 6f).rem(6f)
                hi == g -> 60f * ((b - r) / spread + 2f)
                else -> 60f * ((r - g) / spread + 4f)
            }
            return ShopHue(hue, if (hi == 0f) before?.strength ?: 0f else spread / hi, hi)
        }
    }
}

/** What may be typed or pasted in the colour box: "#" and six of 0–9, a–f. */
internal fun cleanHexInput(raw: String): String {
    val digits = raw.filter { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }.take(6)
    return if (raw.trim().startsWith("#")) "#$digits" else digits
}

internal object ShopColourTags {
    const val SHADE = "shop-colour-shade"
    const val HUE = "shop-colour-hue"
}

/**
 * The sheet behind a well on Shop colours: a square of shades, a bar of colours and a box for the
 * exact code. Every change shows in the shop at once; there is nothing to confirm.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ShopColourPickerSheet(part: ShopColourPart, hex: String, palette: ShopPalette, shopName: String, onChange: (String) -> Unit, onDismiss: () -> Unit) {
    // It holds a text box, and dragging a shade must never pull the sheet away: ×, Done and back close it.
    YardSheet(onDismissRequest = onDismiss, skipPartiallyExpanded = true, dismissOnScrimTap = false) {
        ShopColourPicker(part, hex, palette, shopName, onChange, onDismiss)
    }
}

@Composable
internal fun ShopColourPicker(part: ShopColourPart, hex: String, palette: ShopPalette, shopName: String, onChange: (String) -> Unit, onDone: () -> Unit) {
    val haptics = rememberYardHaptics()
    var hue by remember(part) { mutableStateOf(ShopHue.of(hex) ?: ShopHue(0f, 0f, 1f)) }
    var typed by remember(part) { mutableStateOf(hex) }
    var problem by remember(part) { mutableStateOf<String?>(null) }

    fun move(next: ShopHue) {
        hue = next
        typed = next.hex
        problem = null
        onChange(next.hex)
    }

    YardSheetHeader(part.title, subtitle = part.hint, onClose = onDone)
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).imePadding().padding(horizontal = Spacing.gutter).padding(top = Spacing.s, bottom = Spacing.l),
        verticalArrangement = Arrangement.spacedBy(Spacing.l),
    ) {
        ShopColourSample(palette, shopName)
        ShadeSquare(hue, ::move)
        HueBar(hue, ::move)
        StudioTextField(
            typed,
            { raw ->
                typed = cleanHexInput(raw)
                problem = null
                ShopHex.normalise(typed)?.let { exact ->
                    hue = ShopHue.of(exact, before = hue) ?: hue
                    onChange(exact)
                }
            },
            "#6d19d9",
            label = "Colour code",
            error = problem,
            capitalization = KeyboardCapitalization.None,
            onImeAction = { if (ShopHex.normalise(typed) == null) problem = "Use six numbers or letters, like #6d19d9." },
        )
        YardButton("Done", style = YardButtonStyle.Secondary) {
            haptics.click()
            onDone()
        }
    }
}

/** Strength across, light up: drag anywhere in it. */
@Composable
private fun ShadeSquare(hue: ShopHue, onMove: (ShopHue) -> Unit) {
    val now by rememberUpdatedState(hue)
    val move by rememberUpdatedState(onMove)
    fun nudge(strength: Float = 0f, light: Float = 0f): Boolean {
        move(now.copy(strength = (now.strength + strength).coerceIn(0f, 1f), light = (now.light + light).coerceIn(0f, 1f)))
        return true
    }
    val pure = shopColor(ShopHue(hue.hue, 1f, 1f).hex)
    Canvas(
        Modifier
            .fastTapsAreFine()
            .fillMaxWidth()
            .height(180.dp)
            .testTag(ShopColourTags.SHADE)
            .semantics {
                contentDescription = "Shade"
                stateDescription = now.hex
                customActions = listOf(
                    CustomAccessibilityAction("Lighter") { nudge(light = 0.1f) },
                    CustomAccessibilityAction("Darker") { nudge(light = -0.1f) },
                    CustomAccessibilityAction("Stronger") { nudge(strength = 0.1f) },
                    CustomAccessibilityAction("Paler") { nudge(strength = -0.1f) },
                )
            }
            .dragging { at, w, h -> move(now.copy(strength = (at.x / w).coerceIn(0f, 1f), light = (1f - at.y / h).coerceIn(0f, 1f))) }
            .clip(YardShapes.image)
            .border(1.dp, Color.yard.line, YardShapes.image),
    ) {
        drawRect(Brush.horizontalGradient(listOf(Color.White, pure)))
        drawRect(Brush.verticalGradient(listOf(Color.Transparent, Color.Black)))
        val edge = 14.dp.toPx()
        thumb(
            Offset((hue.strength * size.width).coerceIn(edge, size.width - edge), ((1f - hue.light) * size.height).coerceIn(edge, size.height - edge)),
            shopColor(hue.hex),
        )
    }
}

/** Every colour in a line. */
@Composable
private fun HueBar(hue: ShopHue, onMove: (ShopHue) -> Unit) {
    val now by rememberUpdatedState(hue)
    val move by rememberUpdatedState(onMove)
    /** Picking a colour from white, grey or black gives the colour itself, not another grey. */
    fun turn(to: Float) {
        val plain = now.strength < 0.05f || now.light < 0.05f
        move(ShopHue(to.coerceIn(0f, 359.9f), if (plain) 1f else now.strength, if (plain) 1f else now.light))
    }
    val rainbow = remember { (0..6).map { shopColor(ShopHue(it * 60f, 1f, 1f).hex) } }
    Canvas(
        Modifier
            .fastTapsAreFine()
            .fillMaxWidth()
            .height(48.dp)
            .testTag(ShopColourTags.HUE)
            .semantics {
                contentDescription = "Colour"
                stateDescription = now.name
                progressBarRangeInfo = ProgressBarRangeInfo(now.hue, 0f..360f)
                setProgress { turn(it); true }
            }
            .dragging { at, w, _ -> turn(at.x / w * 360f) },
    ) {
        // A slim bar inside a 48dp touch target.
        val bar = 28.dp.toPx()
        val top = (size.height - bar) / 2
        drawRoundRect(
            Brush.horizontalGradient(rainbow),
            topLeft = Offset(0f, top),
            size = Size(size.width, bar),
            cornerRadius = CornerRadius(bar / 2),
        )
        val edge = bar / 2
        thumb(Offset((hue.hue / 360f * size.width).coerceIn(edge, size.width - edge), size.height / 2), shopColor(ShopHue(hue.hue, 1f, 1f).hex))
    }
}

/** The colour in hand, ringed in white and black so it shows on any shade. */
private fun DrawScope.thumb(at: Offset, fill: Color) {
    val r = 12.dp.toPx()
    drawCircle(fill, r, at)
    drawCircle(Color.Black, r + 1.dp.toPx(), at, style = Stroke(1.dp.toPx()))
    drawCircle(Color.White, r - 1.dp.toPx(), at, style = Stroke(3.dp.toPx()))
}

/** Reports every point a finger touches. Moves are consumed, so the sheet around it stays put. */
private fun Modifier.dragging(onPoint: (at: Offset, width: Float, height: Float) -> Unit): Modifier = pointerInput(Unit) {
    fun report(at: Offset) = onPoint(at, size.width.toFloat(), size.height.toFloat())
    awaitEachGesture {
        val down = awaitFirstDown()
        down.consume()
        report(down.position)
        drag(down.id) { change ->
            change.consume()
            report(change.position)
        }
    }
}
