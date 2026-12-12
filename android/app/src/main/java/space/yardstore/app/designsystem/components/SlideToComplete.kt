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
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardHaptic
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.or
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.yard
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sin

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

    // Opt-in idle hint (`idleHint`, checkout's "Slide to pay"; iOS SlideToConfirmMath.hint*).

    /** One loop of the idle hint (ms): the knob's two chevrons light up in turn, the knob nudges right and back, then it rests. */
    const val HINT_CYCLE_MS = 2_700
    /** How far the knob nudges to the right (dp). */
    const val HINT_NUDGE_DP = 4f
    /** How lit a knob chevron is between its glows (0…1). */
    const val HINT_CHEVRON_REST = 0.35f
    /** How far the label may shrink to fit on one line ("Slide to pay · ₦1,250,000"), like iOS's minimumScaleFactor. */
    const val HINT_LABEL_MIN_SCALE = 0.8f

    /** The knob's nudge (dp, 0…[HINT_NUDGE_DP]) at [tMs] into the loop: out and back between 300 and 1100 ms. */
    fun hintNudge(tMs: Float): Float {
        val start = 300f
        val length = 800f
        if (tMs <= start || tMs >= start + length) return 0f
        return HINT_NUDGE_DP * sin(PI * (tMs - start) / length).toFloat()
    }

    /**
     * How lit knob chevron [index] (0 = the left one) is at [tMs] ([HINT_CHEVRON_REST]…1): each
     * glows in turn, the left one peaking at 350 ms and the right one 200 ms later.
     */
    fun hintChevron(index: Int, tMs: Float): Float {
        val peak = 350f + 200f * index.coerceAtLeast(0)
        val halfWidth = 250f
        val distance = abs(tMs - peak)
        if (distance >= halfWidth) return HINT_CHEVRON_REST
        return HINT_CHEVRON_REST + (1f - HINT_CHEVRON_REST) * (1f - distance / halfWidth)
    }

    // Opt-in completion without celebrating (`celebrate = false`, a payment).

    /** How long the knob waits at the end for the action's work to start (`isLoading`). */
    const val START_GRACE_MS = 400L

    /** The haptic when a slide completes: a confirm when it celebrates, else one firm tap (the result comes later). */
    fun completionHaptic(celebrate: Boolean): YardHaptic = if (celebrate) YardHaptic.Confirm else YardHaptic.Impact

    /** A slide that doesn't celebrate springs back, with a warning, when its action started nothing. */
    fun springsBackUnstarted(celebrate: Boolean, loadingStarted: Boolean): Boolean = !celebrate && !loadingStarted
}

/** How a [SlideToComplete] looks. */
enum class SlideToCompleteStyle {
    /** An acid track with ink text and an ink knob: the screen's one main action on a light or bold screen. */
    Acid,

    /**
     * Always dark, in both themes (#0B0B0B in the light theme, #161616 in the dark one) with a
     * white hairline; a light label with a soft shimmer; a faint white fill growing behind a solid
     * white knob with a black arrow (no yellow, no glow); faint trailing chevrons that fade as it slides. For black screens and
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
private fun Modifier.slideLabelShimmer(active: Boolean, highlight: Color, periodMs: Int = 2600): Modifier = composed {
    if (!active) return@composed this
    val transition = rememberInfiniteTransition(label = "slide-shimmer")
    val phase by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(periodMs, easing = LinearEasing), RepeatMode.Restart),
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
 *
 * Opt-in (checkout's Pay; every default stays as it is):
 * - `celebrate = false`: no confirm haptic or check before the result. One firm tap at the end and
 *   the knob holds there; the caller's [isLoading] shows the spinner. If the action starts nothing
 *   (it refused, e.g. a form error) the knob springs back with a warning.
 * - `idleHint = true`: the knob carries a double chevron that lights up in turn while the knob
 *   nudges right and back (a 2.7 s loop, with the label's sheen); nothing moves under reduced motion.
 *   The label shrinks (down to 0.8×) before it would cut off its end (the amount).
 * - `accessibilityLabel`: what TalkBack reads instead of [label] ("Pay ₦18,500").
 * - `longPressCompletes = false`: a long-press on the pill doesn't complete.
 * - `locksWhenDisabled = true`: disabled reads as locked: a lock on a dimmed knob, no motion, and
 *   the label stays readable (it says what is missing, on up to two lines). [onLockedClick] runs
 *   on a tap or TalkBack's action.
 *
 *   SlideToComplete("Slide to pay · ₦18,500", style = SlideToCompleteStyle.Dark, celebrate = false, idleHint = true,
 *       accessibilityLabel = "Pay ₦18,500", longPressCompletes = false, isLoading = paying) { pay() }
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
    /** false: nothing celebrates before the result (see above). */
    celebrate: Boolean = true,
    /** true: the knob's chevrons and nudge invite a slide (see above). */
    idleHint: Boolean = false,
    /** What TalkBack reads (and its action is called) instead of [label]. */
    accessibilityLabel: String? = null,
    /** false: a long-press on the pill doesn't complete (a payment). */
    longPressCompletes: Boolean = true,
    /** true: disabled shows as locked, saying what is missing (see above). */
    locksWhenDisabled: Boolean = false,
    /** Locked only: what a tap (or TalkBack's action) does; null: nothing. */
    onLockedClick: (() -> Unit)? = null,
    onComplete: () -> Unit,
) {
    val haptics = rememberYardHaptics()
    val reduce = rememberReducedMotion()
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val complete by rememberUpdatedState(onComplete)
    val loadingNow by rememberUpdatedState(isLoading)
    val thumbSize = 56.dp
    val inset = 4.dp
    var travel by remember { mutableFloatStateOf(0f) }
    val offset = remember { Animatable(0f) }
    var done by remember { mutableStateOf(false) }
    var armed by remember { mutableStateOf(false) }
    /** `celebrate = false`: loading started after the last completion. */
    var loadingStarted by remember { mutableStateOf(false) }
    val locked = !enabled && locksWhenDisabled
    val lockedTap = if (locked && !isLoading) onLockedClick else null
    /** `celebrate = false`: the knob waits at the end while the work runs. */
    val holdAtEnd = !celebrate && isLoading

    fun finish() {
        if (done || !enabled || holdAtEnd) return
        done = true
        haptics.perform(SlideToCompleteMath.completionHaptic(celebrate))
        scope.launch {
            if (travel > 0f) offset.animateTo(travel, Motion.or(reduce) { Motion.snappy() })
        }
        if (!celebrate) {
            loadingStarted = false
            scope.launch {
                delay(SlideToCompleteMath.START_GRACE_MS)
                // The action started nothing (it refused): back to the start, with a warning.
                if (done && SlideToCompleteMath.springsBackUnstarted(celebrate, loadingStarted || loadingNow)) {
                    haptics.reject()
                    done = false
                    armed = false
                    offset.animateTo(0f, Motion.or(reduce) { spring(dampingRatio = 0.6f, stiffness = 380f) })
                }
            }
        }
        complete()
    }

    // Loading finished and we're still here (an error, a retry): spring back to the start.
    LaunchedEffect(isLoading) {
        if (isLoading) loadingStarted = true
        if (!isLoading && done) {
            done = false
            armed = false
            offset.animateTo(0f, Motion.or(reduce) { spring(dampingRatio = 0.6f, stiffness = 380f) })
        }
    }

    val progress = SlideToCompleteMath.progress(offset.value, travel)
    // The idle hint's clock (ms into the loop), read only while drawing: nothing recomposes per frame.
    val hinting = idleHint && enabled && !isLoading && !done && progress == 0f && !reduce
    val hintClock: State<Float>? = if (hinting) {
        rememberInfiniteTransition(label = "slide-hint").animateFloat(
            initialValue = 0f,
            targetValue = SlideToCompleteMath.HINT_CYCLE_MS.toFloat(),
            animationSpec = infiniteRepeatable(tween(SlideToCompleteMath.HINT_CYCLE_MS, easing = LinearEasing), RepeatMode.Restart),
            label = "slide-hint-t",
        )
    } else {
        null
    }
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
    val track = when {
        dark -> if (Color.yard.isDark) SlideDarkTrackDarkTheme else SlideDarkTrackLightTheme
        enabled -> trackColor
        else -> Color.yard.surface2
    }
    // The dark track is dark in both themes: a white hairline and white text on it.
    val light = Color.yard.onPhoto
    val knob = if (dark) light else if (enabled) thumbColor else Color.yard.ink3
    val knobIcon = if (dark) Color.yard.onAcid else thumbIconColor

    BoxWithConstraints(
        modifier
            .fillMaxWidth()
            .height(thumbSize + inset * 2)
            .graphicsLayer { if (dark && !enabled && !locked) alpha = 0.4f }
            .clip(YardShapes.pill)
            .background(track, YardShapes.pill)
            .border(1.dp, if (dark) light.copy(alpha = 0.10f) else Color.yard.line, YardShapes.pill)
            .clearAndSetSemantics {
                val spoken = accessibilityLabel ?: label
                contentDescription = spoken
                if (isLoading) stateDescription = "Working"
                if (locked) {
                    // Locked: a tap says what is missing (or nothing to do: not a button).
                    val tap = lockedTap
                    if (tap != null) {
                        role = Role.Button
                        onClick("see what's missing") { tap(); true }
                    } else {
                        disabled()
                    }
                } else {
                    role = Role.Button
                    if (!enabled) disabled()
                    onClick(spoken) { finish(); true }
                    customActions = listOf(CustomAccessibilityAction(spoken) { finish(); true })
                }
            }
            .combinedClickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                enabled = (enabled && !done) || lockedTap != null,
                onClick = {
                    val tap = lockedTap
                    if (tap != null) tap() else haptics.tick()
                },
                onLongClick = if (longPressCompletes) ({ finish() }) else null,
            ),
    ) {
        val full = with(density) { maxWidth.toPx() }
        val thumbPx = with(density) { (thumbSize + inset * 2).toPx() }
        travel = (full - thumbPx).coerceAtLeast(0f)
        // Where the knob is drawn: at the end while the work runs (`celebrate = false`).
        val shown = if (holdAtEnd) travel else offset.value
        val fg = when {
            dark && locked -> light.copy(alpha = 0.65f)
            dark -> light.copy(alpha = 0.8f)
            enabled -> contentColor
            else -> Color.yard.ink3
        }

        // The trail behind the thumb fills in as it moves (a faint white one on the dark track, no yellow haze).
        Box(
            Modifier
                .fillMaxHeight()
                .width(with(density) { (shown + thumbPx).toDp() })
                .padding(inset)
                .clip(YardShapes.pill)
                .background(
                    if (dark) {
                        Brush.horizontalGradient(listOf(light.copy(alpha = 0.04f), light.copy(alpha = 0.10f)))
                    } else {
                        Brush.horizontalGradient(listOf(thumbColor.copy(alpha = 0.0f), thumbColor.copy(alpha = 0.16f)))
                    },
                    YardShapes.pill,
                ),
        )
        if (dark) {
            Row(
                // With the idle hint the knob carries the chevrons: the label centres in the rest.
                Modifier.fillMaxWidth().fillMaxHeight().padding(start = thumbSize + inset * 2, end = if (idleHint) Spacing.l else 18.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val labelText = if (isLoading) "Working…" else label
                val labelStyle = if (locked) YardFonts.callout.copy(fontWeight = FontWeight.SemiBold) else YardFonts.bodyEmphasis
                val labelModifier = Modifier
                    .weight(1f)
                    .graphicsLayer { alpha = if (isLoading) 1f else (1f - progress * 1.4f).coerceIn(0f, 1f) }
                    .slideLabelShimmer(
                        active = enabled && !isLoading && !done && progress == 0f && !reduce,
                        highlight = light,
                        periodMs = if (idleHint) SlideToCompleteMath.HINT_CYCLE_MS else 2600,
                    )
                if (idleHint && !locked) {
                    // "Slide to pay · ₦1,250,000" at a large font size: shrink (like iOS) rather than cut off the amount.
                    val size = labelStyle.fontSize
                    BasicText(
                        labelText,
                        modifier = labelModifier,
                        style = labelStyle.copy(color = fg, textAlign = TextAlign.Center),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        autoSize = TextAutoSize.StepBased(minFontSize = size * SlideToCompleteMath.HINT_LABEL_MIN_SCALE, maxFontSize = size, stepSize = 1.sp),
                    )
                } else {
                    Text(
                        labelText,
                        style = labelStyle,
                        color = fg,
                        maxLines = if (locked) 2 else 1,
                        overflow = TextOverflow.Ellipsis,
                        textAlign = TextAlign.Center,
                        modifier = labelModifier,
                    )
                }
                if (!idleHint) {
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
                .offset {
                    // The idle hint's nudge (read here, while placing: no recomposition per frame).
                    val nudge = hintClock?.let { SlideToCompleteMath.hintNudge(it.value).dp.toPx() } ?: 0f
                    IntOffset((shown + nudge).roundToInt(), 0)
                }
                .padding(inset)
                .size(thumbSize)
                .graphicsLayer {
                    val s = if (armed && !done) 1.06f else 1f
                    scaleX = s
                    scaleY = s
                    if (locked) alpha = 0.5f
                }
                .background(knob, CircleShape)
                .draggable(
                    state = dragState,
                    orientation = Orientation.Horizontal,
                    enabled = enabled && !done && !holdAtEnd,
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
            val iconTint = if (enabled || dark) knobIcon else Color.yard.surface2
            when {
                isLoading -> CircularProgressIndicator(color = knobIcon, strokeWidth = 2.dp, modifier = Modifier.size(22.dp))
                locked -> Icon(Icons.Filled.Lock, contentDescription = null, tint = iconTint, modifier = Modifier.size(20.dp))
                done && celebrate -> Icon(Icons.Filled.Check, contentDescription = null, tint = knobIcon, modifier = Modifier.size(24.dp))
                idleHint -> Row(horizontalArrangement = Arrangement.spacedBy((-13).dp), verticalAlignment = Alignment.CenterVertically) {
                    // "»": dark chevrons on the white knob, lighting up in turn with the hint.
                    repeat(2) { index ->
                        Icon(
                            Icons.AutoMirrored.Filled.KeyboardArrowRight,
                            contentDescription = null,
                            tint = iconTint,
                            modifier = Modifier
                                .size(24.dp)
                                .graphicsLayer { alpha = hintClock?.let { SlideToCompleteMath.hintChevron(index, it.value) } ?: 1f },
                        )
                    }
                }
                else -> Icon(Icons.AutoMirrored.Filled.ArrowForward, contentDescription = null, tint = iconTint, modifier = Modifier.size(24.dp))
            }
        }
    }
}
