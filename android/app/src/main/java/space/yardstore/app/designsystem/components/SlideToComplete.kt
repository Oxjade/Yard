package space.yardstore.app.designsystem.components

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.or
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.yard
import kotlin.math.roundToInt

/**
 * The pure rules behind [SlideToComplete] (unit-tested): how far the thumb is, which haptic
 * ticks a move crosses, and whether a release completes the action.
 */
object SlideToCompleteMath {
    /** A release at or past this share of the track completes the action. */
    const val COMPLETE_AT = 0.9f
    /** Rising ticks while sliding: one per step (8 steps → a tick every 12.5%). */
    const val TICK_STEPS = 8

    /** Thumb offset (px) → progress 0…1 on a track whose travel is [travel] px. */
    fun progress(offset: Float, travel: Float): Float =
        if (travel <= 0f) 0f else (offset / travel).coerceIn(0f, 1f)

    /** The tick step a progress falls in (0…[TICK_STEPS]). */
    fun step(progress: Float, steps: Int = TICK_STEPS): Int = (progress.coerceIn(0f, 1f) * steps).toInt().coerceIn(0, steps)

    /** Ticks to play moving from [from] to [to]: only forward steps tick (sliding back is silent). */
    fun ticksCrossed(from: Float, to: Float, steps: Int = TICK_STEPS): Int =
        (step(to, steps) - step(from, steps)).coerceAtLeast(0)

    /** True when releasing at [progress] completes the action. */
    fun completes(progress: Float): Boolean = progress >= COMPLETE_AT
}

/** How a [SlideToComplete] looks. */
enum class SlideToCompleteStyle {
    /** An acid track with ink text and an ink knob: the screen's one main action on a light or bold screen. */
    Acid,

    /**
     * Always dark, in both themes (#0B0B0B in the light theme, #161616 in the dark one) with a
     * white hairline; a light label with a soft shimmer; an acid fill growing behind an acid knob
     * with a soft acid glow; faint trailing chevrons that fade as it slides. For black screens and
     * footers (the seller application's last step).
     */
    Dark,
}

/** [SlideToCompleteStyle.Dark]'s track: near-black on a light theme, one step up from the canvas on a dark one. */
private val SlideDarkTrackLightTheme = Color(0xFF0B0B0B)
private val SlideDarkTrackDarkTheme = Color(0xFF161616)

/**
 * A soft highlight sweeping across a light label (on a dark track), then a rest. Off under
 * reduced motion. Drawn only where the text is (SrcAtop).
 */
private fun Modifier.slideLabelShimmer(active: Boolean, highlight: Color): Modifier = composed {
    if (!active) return@composed this
    val transition = rememberInfiniteTransition(label = "slide-shimmer")
    val phase by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(2600, easing = LinearEasing), RepeatMode.Restart),
        label = "slide-shimmer-phase",
    )
    this
        .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
        .drawWithContent {
            drawContent()
            val w = size.width
            val band = w * 0.5f
            // Sweeps during the first ~70% of the cycle, then rests off the text.
            val x = -band + phase * 1.45f * (w + band)
            drawRect(
                brush = Brush.horizontalGradient(
                    colors = listOf(highlight.copy(alpha = 0f), highlight.copy(alpha = 0.95f), highlight.copy(alpha = 0f)),
                    startX = x,
                    endX = x + band,
                ),
                blendMode = BlendMode.SrcAtop,
            )
        }
}

/**
 * "Slide to …" for key actions (submit an application, mark an order shipped, publish): the thumb
 * must travel ~90% of the pill, so it never fires by accident. Rising ticks while sliding, a
 * threshold bump when it would complete, a confirm on release. While [isLoading] the thumb waits
 * at the end with a spinner; when loading ends without the screen moving on, it springs back.
 *
 * Accessible alternatives: TalkBack's double-tap (the semantic click) and the "[label]" custom
 * action run [onComplete]; a long-press anywhere on the pill does too (a deliberate gesture).
 *
 *   SlideToComplete("Slide to publish", isLoading = publishing) { publish() }
 *   SlideToComplete("Slide to apply", style = SlideToCompleteStyle.Dark) { submit() }   // on a black screen
 */
@Composable
fun SlideToComplete(
    label: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    isLoading: Boolean = false,
    /** Track colours: ink-on-acid by default (the screen's one main action). */
    trackColor: Color = Color.yard.acid,
    contentColor: Color = Color.yard.onAcid,
    thumbColor: Color = Color.yard.onAcid,
    thumbIconColor: Color = Color.yard.acid,
    /** [SlideToCompleteStyle.Dark] ignores the four colours above. */
    style: SlideToCompleteStyle = SlideToCompleteStyle.Acid,
    onComplete: () -> Unit,
) {
    val haptics = rememberYardHaptics()
    val reduce = rememberReducedMotion()
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val complete by rememberUpdatedState(onComplete)
    val thumbSize = 56.dp
    val inset = 4.dp
    var travel by remember { mutableFloatStateOf(0f) }
    val offset = remember { Animatable(0f) }
    var done by remember { mutableStateOf(false) }
    var armed by remember { mutableStateOf(false) }

    fun finish() {
        if (done || !enabled) return
        done = true
        haptics.confirm()
        scope.launch {
            if (travel > 0f) offset.animateTo(travel, Motion.or(reduce) { Motion.snappy() })
        }
        complete()
    }

    // Loading finished and we're still here (an error, a retry): spring back to the start.
    LaunchedEffect(isLoading) {
        if (!isLoading && done) {
            done = false
            armed = false
            offset.animateTo(0f, Motion.or(reduce) { spring(dampingRatio = 0.6f, stiffness = 380f) })
        }
    }

    val progress = SlideToCompleteMath.progress(offset.value, travel)
    val dragState = rememberDraggableState { delta ->
        if (done || !enabled) return@rememberDraggableState
        val before = SlideToCompleteMath.progress(offset.value, travel)
        val next = (offset.value + delta).coerceIn(0f, travel)
        scope.launch { offset.snapTo(next) }
        val after = SlideToCompleteMath.progress(next, travel)
        repeat(SlideToCompleteMath.ticksCrossed(before, after)) { haptics.slideTick() }
        val nowArmed = SlideToCompleteMath.completes(after)
        if (nowArmed && !armed) haptics.threshold()
        armed = nowArmed
    }

    val dark = style == SlideToCompleteStyle.Dark
    val acid = Color.yard.acid
    val track = when {
        dark -> if (Color.yard.isDark) SlideDarkTrackDarkTheme else SlideDarkTrackLightTheme
        enabled -> trackColor
        else -> Color.yard.surface2
    }
    // The dark track is dark in both themes: a white hairline and white text on it.
    val light = Color.yard.onPhoto
    val knob = if (dark) acid else if (enabled) thumbColor else Color.yard.ink3
    val knobIcon = if (dark) Color.yard.onAcid else thumbIconColor

    BoxWithConstraints(
        modifier
            .fillMaxWidth()
            .height(thumbSize + inset * 2)
            .graphicsLayer { if (dark && !enabled) alpha = 0.4f }
            .clip(YardShapes.pill)
            .background(track, YardShapes.pill)
            .border(1.dp, if (dark) light.copy(alpha = 0.10f) else Color.yard.line, YardShapes.pill)
            .clearAndSetSemantics {
                role = Role.Button
                contentDescription = label
                if (isLoading) stateDescription = "Working"
                if (!enabled) disabled()
                onClick(label) { finish(); true }
                customActions = listOf(CustomAccessibilityAction(label) { finish(); true })
            }
            .combinedClickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                enabled = enabled && !done,
                onClick = { haptics.tick() },
                onLongClick = { finish() },
            ),
    ) {
        val full = with(density) { maxWidth.toPx() }
        val thumbPx = with(density) { (thumbSize + inset * 2).toPx() }
        travel = (full - thumbPx).coerceAtLeast(0f)
        val fg = when {
            dark -> light.copy(alpha = 0.8f)
            enabled -> contentColor
            else -> Color.yard.ink3
        }

        // The trail behind the thumb fills in as it moves (acid on the dark track).
        Box(
            Modifier
                .fillMaxHeight()
                .width(with(density) { (offset.value + thumbPx).toDp() })
                .padding(inset)
                .clip(YardShapes.pill)
                .background(
                    if (dark) {
                        Brush.horizontalGradient(listOf(acid.copy(alpha = 0.08f), acid.copy(alpha = 0.34f)))
                    } else {
                        Brush.horizontalGradient(listOf(thumbColor.copy(alpha = 0.0f), thumbColor.copy(alpha = 0.16f)))
                    },
                    YardShapes.pill,
                ),
        )
        if (dark) {
            Row(
                Modifier.fillMaxWidth().fillMaxHeight().padding(start = thumbSize + inset * 2, end = 18.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    if (isLoading) "Working…" else label,
                    style = YardFonts.bodyEmphasis,
                    color = fg,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    textAlign = TextAlign.Center,
                    modifier = Modifier
                        .weight(1f)
                        .graphicsLayer { alpha = if (isLoading) 1f else (1f - progress * 1.4f).coerceIn(0f, 1f) }
                        .slideLabelShimmer(active = enabled && !isLoading && !done && progress == 0f && !reduce, highlight = light),
                )
                // Faint chevrons pointing the way; they fade as the knob moves.
                val fade = (1f - progress * 2.2f).coerceIn(0f, 1f)
                Row(horizontalArrangement = Arrangement.spacedBy((-11).dp), verticalAlignment = Alignment.CenterVertically) {
                    listOf(0.14f, 0.26f, 0.42f).forEach { a ->
                        Icon(
                            Icons.AutoMirrored.Filled.KeyboardArrowRight,
                            contentDescription = null,
                            tint = light.copy(alpha = a * fade),
                            modifier = Modifier.size(22.dp),
                        )
                    }
                }
            }
        } else {
            Row(
                Modifier.fillMaxWidth().fillMaxHeight().padding(start = thumbSize + inset * 2, end = 20.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    if (isLoading) "Working…" else label,
                    style = YardFonts.bodyEmphasis,
                    color = fg,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier
                        .weight(1f)
                        .graphicsLayer { alpha = if (isLoading) 1f else (1f - progress * 1.4f).coerceIn(0f, 1f) },
                )
                Text("»", style = YardFonts.title, color = fg.copy(alpha = (0.55f - progress).coerceIn(0f, 0.55f)))
            }
        }
        Box(
            Modifier
                .offset { IntOffset(offset.value.roundToInt(), 0) }
                .padding(inset)
                .size(thumbSize)
                .graphicsLayer {
                    val s = if (armed && !done) 1.06f else 1f
                    scaleX = s
                    scaleY = s
                }
                .then(
                    if (dark) {
                        // A soft acid glow around the knob (stronger once a release would complete).
                        Modifier.drawBehind {
                            val r = size.minDimension * 0.95f
                            drawCircle(
                                brush = Brush.radialGradient(
                                    listOf(acid.copy(alpha = if (armed || done) 0.55f else 0.32f), acid.copy(alpha = 0f)),
                                    center = center,
                                    radius = r,
                                ),
                                radius = r,
                            )
                        }
                    } else {
                        Modifier
                    },
                )
                .background(knob, CircleShape)
                .draggable(
                    state = dragState,
                    orientation = Orientation.Horizontal,
                    enabled = enabled && !done,
                    onDragStopped = {
                        if (done) return@draggable
                        val p = SlideToCompleteMath.progress(offset.value, travel)
                        if (SlideToCompleteMath.completes(p)) {
                            finish()
                        } else {
                            armed = false
                            offset.animateTo(0f, Motion.or(reduce) { spring(dampingRatio = 0.55f, stiffness = 420f) })
                        }
                    },
                ),
            contentAlignment = Alignment.Center,
        ) {
            when {
                isLoading -> CircularProgressIndicator(color = knobIcon, strokeWidth = 2.dp, modifier = Modifier.size(22.dp))
                done -> Icon(Icons.Filled.Check, contentDescription = null, tint = knobIcon, modifier = Modifier.size(24.dp))
                else -> Icon(Icons.AutoMirrored.Filled.ArrowForward, contentDescription = null, tint = if (enabled || dark) knobIcon else Color.yard.surface2, modifier = Modifier.size(24.dp))
            }
        }
    }
}
