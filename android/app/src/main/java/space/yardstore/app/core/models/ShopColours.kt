package space.yardstore.app.core.models

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonNull
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt

// A shop's own colours (website: src/lib/storefront/colours.ts). The seller picks two, the page and
// the buttons; the server works out everything else, so text always reads. The app never computes a
// palette of its own, except [ShopPalette.guess] while the server's is on its way.
// Mirrors Models/ShopColours.swift.

/** "#rrggbb" helpers. Pure, no Compose. */
object ShopHex {
    private val sixDigits = Regex("^#?([0-9a-fA-F]{6})$")

    /** "#RRGGBB", "rrggbb" or " #rrggbb " → "#rrggbb"; anything else → null. */
    fun normalise(raw: String?): String? = raw?.trim()?.let { sixDigits.find(it)?.groupValues?.get(1)?.lowercase() }?.let { "#$it" }

    /** 0xRRGGBB, or null when [hex] isn't a colour. */
    fun rgb(hex: String?): Int? = normalise(hex)?.drop(1)?.toInt(16)

    fun of(rgb: Int): String = "#%06x".format(rgb and 0xFFFFFF)

    /** WCAG relative luminance. */
    fun luminance(rgb: Int): Double {
        fun channel(v: Int): Double = (v / 255.0).let { if (it <= 0.04045) it / 12.92 else ((it + 0.055) / 1.055).pow(2.4) }
        return 0.2126 * channel(rgb shr 16 and 0xFF) + 0.7152 * channel(rgb shr 8 and 0xFF) + 0.0722 * channel(rgb and 0xFF)
    }

    /** How far apart two colours read, 1 (the same) to 21 (black on white). */
    fun contrast(a: Int, b: Int): Double {
        val x = luminance(a)
        val y = luminance(b)
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }

    /** [amount] of the way from [from] to [to]. */
    fun mix(from: Int, to: Int, amount: Double): Int {
        fun channel(shift: Int): Int {
            val a = from shr shift and 0xFF
            val b = to shr shift and 0xFF
            return (a + (b - a) * amount).roundToInt().coerceIn(0, 255) shl shift
        }
        return channel(16) or channel(8) or channel(0)
    }

    /** Black or white, whichever reads better on [rgb]. */
    fun inkOn(rgb: Int): Int = if (contrast(0x000000, rgb) >= contrast(0xFFFFFF, rgb)) 0x000000 else 0xFFFFFF
}

/** The two colours a seller picks: the page behind everything, and the buttons ([main]). */
@Serializable
data class ShopColours(val page: String = "", val main: String = "") {
    /** The same pair as lowercase "#rrggbb", or null when either isn't a colour. */
    val normalised: ShopColours?
        get() = ShopHex.normalise(page)?.let { p -> ShopHex.normalise(main)?.let { m -> ShopColours(p, m) } }
}

/**
 * Every colour a shop's page needs, worked out by the server from its [ShopColours] ("#rrggbb").
 * Text ([ink], [ink2], [mainText], [danger]) reads on the page and on every surface; [onMain] reads
 * on [main]. [mainEdge] is an outline for buttons that would vanish into the page, else null.
 */
@Serializable
data class ShopPalette(
    /** "light" (dark text) | "dark" (light text). */
    val tone: String = "",
    val page: String = "",
    val ink: String = "",
    val ink2: String = "",
    val surface: String = "",
    val card: String = "",
    val elevated: String = "",
    val line: String = "",
    val lineSoft: String = "",
    val main: String = "",
    val onMain: String = "",
    val mainText: String = "",
    val mainEdge: String? = null,
    val danger: String = "",
) {
    /** A light page with dark text: dark status-bar icons, the light glass. */
    val isLight: Boolean get() = tone == "light"

    /** The server always sends all of them; a palette with a hole in it is not drawn at all. */
    val isComplete: Boolean
        get() = (tone == "light" || tone == "dark") &&
            listOf(page, ink, ink2, surface, card, elevated, line, lineSoft, main, onMain, mainText, danger).all { ShopHex.rgb(it) != null } &&
            (mainEdge == null || ShopHex.rgb(mainEdge) != null)

    companion object {
        /**
         * A stand-in for a pair the server hasn't answered for yet: black or white text, whichever
         * reads better. Only the Shop colours preview draws it, for the moment before /preview answers.
         */
        fun guess(colours: ShopColours): ShopPalette? {
            val page = ShopHex.rgb(colours.page) ?: return null
            val main = ShopHex.rgb(colours.main) ?: return null
            val ink = ShopHex.inkOn(page)
            // Surfaces step away from the text, so it reads at least as well there as on the page.
            val away = if (ink == 0) 0xFFFFFF else 0x000000
            val apart = ShopHex.contrast(main, page)
            return ShopPalette(
                tone = if (ink == 0) "light" else "dark",
                page = ShopHex.of(page),
                ink = ShopHex.of(ink),
                ink2 = ShopHex.of(ink),
                surface = ShopHex.of(ShopHex.mix(page, away, 0.06)),
                card = ShopHex.of(ShopHex.mix(page, away, 0.1)),
                elevated = ShopHex.of(ShopHex.mix(page, away, 0.16)),
                line = ShopHex.of(ShopHex.mix(page, ink, 0.2)),
                lineSoft = ShopHex.of(ShopHex.mix(page, ink, 0.12)),
                main = ShopHex.of(main),
                onMain = ShopHex.of(ShopHex.inkOn(main)),
                mainText = ShopHex.of(if (apart >= 4.5) main else ink),
                mainEdge = if (apart < 1.6) ShopHex.of(ink) else null,
                danger = ShopHex.of(ink),
            )
        }
    }
}

// region Lenient decoding: a missing, half or unknown value is "no colours" (today's look), never an error

/** Decodes a value or null, so malformed colours never fail the storefront around them. */
abstract class ShopLenientSerializer<T : Any>(private val element: KSerializer<T>, private val accept: (T) -> T?) : KSerializer<T?> {
    private val nullable = element.nullable
    override val descriptor: SerialDescriptor = nullable.descriptor
    override fun deserialize(decoder: Decoder): T? {
        val json = decoder as? JsonDecoder ?: return nullable.deserialize(decoder)
        val raw = json.decodeJsonElement()
        if (raw is JsonNull) return null
        return runCatching { json.json.decodeFromJsonElement(element, raw) }.getOrNull()?.let(accept)
    }
    override fun serialize(encoder: Encoder, value: T?) = nullable.serialize(encoder, value)
}

object ShopColoursLenient : ShopLenientSerializer<ShopColours>(ShopColours.serializer(), { it.normalised })
object ShopPaletteLenient : ShopLenientSerializer<ShopPalette>(ShopPalette.serializer(), { p -> p.takeIf { it.isComplete } })

// endregion
