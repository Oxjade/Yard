package space.yardstore.app.features.studio

import android.content.SharedPreferences
import android.os.Build
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.Crossfade
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.animateDp
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.content.edit
import space.yardstore.app.core.Config
import space.yardstore.app.core.models.MoneyFormatter
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardIcons
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.or
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics

// Hidden amounts, like a bank app: one eye button hides the money on Studio Home, Studio's payouts
// and Admin Home. While it is hidden the real figure is not composed at all (only a fixed stand-in
// is), so neither its digits nor its length show, and TalkBack hears "Amount hidden".

/** Whether money is hidden on this device (one preference, shown by default). */
class AmountPrivacy(private val prefsProvider: () -> SharedPreferences? = { Config.preferences }) {
    var hidden by mutableStateOf(prefsProvider()?.getBoolean(KEY, false) ?: false)
        private set

    fun toggle() {
        hidden = !hidden
        prefsProvider()?.edit { putBoolean(KEY, hidden) }
    }

    companion object {
        const val KEY = "yard.amountsHidden"

        /** The app's one instance: every screen hides and shows together. */
        val shared by lazy { AmountPrivacy() }
    }
}

/** [AmountPrivacy.shared], or a test's own. */
val LocalAmountPrivacy = staticCompositionLocalOf { AmountPrivacy.shared }

/**
 * Whether `Modifier.blur` draws here (Android 12+; it does nothing below). Without it a hidden
 * amount is a row of dots instead of blurred zeros. Tests set it to see both.
 */
internal val LocalBlurSupported = staticCompositionLocalOf { Build.VERSION.SDK_INT >= Build.VERSION_CODES.S }

/** What TalkBack reads in place of a hidden amount. */
internal const val HIDDEN_AMOUNT_LABEL = "Amount hidden"

/** The stand-in for any amount in one currency: its symbol, sharp, and [HIDDEN_DIGITS], blurred. */
internal data class HiddenStandIn(val prefix: String, val suffix: String) {
    /** All of it: always the same length, whatever the amount. */
    val whole: String get() = prefix + HIDDEN_DIGITS + suffix
}

internal const val HIDDEN_DIGITS = "000,000"

/** The stand-in in [currency], with the symbol where that currency's amounts have it ("₦…", "… €"). */
internal fun hiddenAmount(currency: String): HiddenStandIn {
    val zero = MoneyFormatter.format(0L, currency, showCents = false)
    val at = zero.indexOf('0')
    return if (at < 0) HiddenStandIn(MoneyFormatter.info(currency).symbol, "") else HiddenStandIn(zero.take(at), zero.drop(at + 1))
}

/** "₦4,500 refunded" as its [money] ("₦4,500") and its [words] ("refunded"); no money: all words. */
internal data class MoneyWords(val money: String?, val words: String) {
    /** What TalkBack reads: the whole line, or its words with the amount left out. */
    fun label(hidden: Boolean): String = when {
        money == null -> words
        hidden -> "$HIDDEN_AMOUNT_LABEL, $words"
        else -> "$money $words"
    }
}

/**
 * Splits a line that starts with an amount. An amount is a first word with digits and a currency
 * sign or code, so counts ("604 paid") and plain words have none.
 */
internal fun splitMoney(line: String): MoneyWords {
    val first = line.substringBefore(' ')
    val isMoney = first.any(Char::isDigit) && first.any { !it.isDigit() && it !in "+-−.,\u00a0\u202f" }
    return if (isMoney) MoneyWords(first, line.drop(first.length + 1)) else MoneyWords(null, line)
}

/** Blur on the hero's big amount and on small text. */
internal object HiddenBlur {
    val big = 18.dp
    val small = 8.dp
}

/**
 * [shown], or [decoy] while amounts are hidden: the digits blur out as the stand-in fades in, and
 * back; an instant change under reduced motion. Once hidden, [shown] leaves the composition, and
 * from the tap on it is silent for TalkBack.
 */
@Composable
internal fun PrivateContent(
    hidden: Boolean,
    modifier: Modifier = Modifier,
    blur: Dp = HiddenBlur.small,
    alignment: Alignment = Alignment.CenterStart,
    /** What TalkBack reads while it is hidden. */
    hiddenLabel: String = HIDDEN_AMOUNT_LABEL,
    shown: @Composable () -> Unit,
    decoy: @Composable () -> Unit,
) {
    val reduce = rememberReducedMotion()
    AnimatedContent(
        targetState = hidden,
        modifier = modifier,
        transitionSpec = {
            fadeIn(Motion.or(reduce) { Motion.standard() }) togetherWith fadeOut(Motion.or(reduce) { Motion.crossfade() }) using
                SizeTransform(clip = false) { _, _ -> Motion.or(reduce) { Motion.snappy() } }
        },
        contentAlignment = alignment,
        label = "private-amount",
    ) { covered ->
        if (covered) {
            Box(Modifier.clearAndSetSemantics { text = AnnotatedString(hiddenLabel) }) { decoy() }
        } else {
            val radius by transition.animateDp({ Motion.or(reduce) { Motion.standard() } }, label = "amount-blur") {
                if (it == EnterExitState.Visible) 0.dp else blur
            }
            Box(Modifier.blur(radius, BlurredEdgeTreatment.Unbounded).then(if (hidden) Modifier.clearAndSetSemantics {} else Modifier)) { shown() }
        }
    }
}

/** An amount that hides with the eye button. [currency] null: a count, never hidden. */
@Composable
internal fun PrivateAmount(text: String, currency: String?, style: TextStyle, color: Color, modifier: Modifier = Modifier, blur: Dp = HiddenBlur.small) {
    PrivateContent(
        LocalAmountPrivacy.current.hidden && currency != null,
        modifier,
        blur,
        shown = { AmountText(text, style, color) },
        decoy = { HiddenAmount(currency.orEmpty(), style, color, blur) },
    )
}

/** The stand-in ([hiddenAmount]): its digits blurred, or dots in their place where blur isn't available. */
@Composable
internal fun HiddenAmount(currency: String, style: TextStyle, color: Color, blur: Dp = HiddenBlur.small) {
    val stand = hiddenAmount(currency)
    val cover = if (LocalBlurSupported.current) Modifier.blur(blur, BlurredEdgeTreatment.Unbounded) else Modifier.drawWithContent {
        // Never drawContent(): the zeros only size the row.
        val step = size.width / HIDDEN_DOTS
        val radius = minOf(size.height * 0.13f, step * 0.3f)
        repeat(HIDDEN_DOTS) { i -> drawCircle(color.copy(alpha = color.alpha * 0.85f), radius, Offset((i + 0.5f) * step, size.height / 2)) }
    }
    Row {
        if (stand.prefix.isNotEmpty()) AmountText(stand.prefix, style, color)
        AmountText(HIDDEN_DIGITS, style, color, cover)
        if (stand.suffix.isNotEmpty()) AmountText(stand.suffix, style, color)
    }
}

private const val HIDDEN_DOTS = 6

@Composable
private fun AmountText(text: String, style: TextStyle, color: Color, modifier: Modifier = Modifier) {
    Text(text, style = style, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = modifier)
}

/**
 * A line that may start with an amount ("₦4,500 refunded"): the amount hides, its words stay. At
 * large text the words go under the amount, so neither is cut.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PrivateLine(line: String, currency: String?, style: TextStyle, color: Color, modifier: Modifier = Modifier, maxLines: Int = 1) {
    val parts = splitMoney(line)
    val money = parts.money
    if (money == null || currency == null) {
        Text(line, style = style, color = color, maxLines = maxLines, overflow = TextOverflow.Ellipsis, modifier = modifier)
        return
    }
    val label = parts.label(LocalAmountPrivacy.current.hidden)
    FlowRow(modifier.clearAndSetSemantics { text = AnnotatedString(label) }, horizontalArrangement = Arrangement.spacedBy(Spacing.xs)) {
        PrivateAmount(money, currency, style, color)
        Text(parts.words, style = style, color = color, maxLines = maxLines, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * The eye: hides or shows every amount. Bare (an 18dp icon, on Home's violet card) or on a 28dp
 * [disc] in the colours of the surface it sits on, with a 44dp hit area that takes no room (it
 * reaches past the icon into the space around it).
 */
@Composable
internal fun AmountEyeButton(tint: Color, modifier: Modifier = Modifier, disc: Color? = null) {
    val privacy = LocalAmountPrivacy.current
    val haptics = rememberYardHaptics()
    val reduce = rememberReducedMotion()
    val label = if (privacy.hidden) "Show amounts" else "Hide amounts"
    val seen = if (disc != null) 28.dp else 18.dp
    Box(modifier.size(seen), contentAlignment = Alignment.Center) {
        Box(
            Modifier
                .requiredSize(44.dp)
                .semantics { contentDescription = label }
                .pressableClick(pressedScale = 0.9f) { haptics.tick(); privacy.toggle() },
            contentAlignment = Alignment.Center,
        ) {
            Box(Modifier.size(seen).then(if (disc != null) Modifier.background(disc, CircleShape) else Modifier), contentAlignment = Alignment.Center) {
                Crossfade(privacy.hidden, animationSpec = Motion.or(reduce) { Motion.crossfade() }, label = "amount-eye") { hidden ->
                    val icon = when {
                        disc == null -> if (hidden) YardIcons.EyeSlash else YardIcons.Eye
                        else -> if (hidden) YardIcons.EyeSlashBold else YardIcons.EyeBold
                    }
                    Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(if (disc != null) 16.dp else 18.dp))
                }
            }
        }
    }
}
