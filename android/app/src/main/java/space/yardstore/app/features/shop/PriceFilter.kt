package space.yardstore.app.features.shop

import space.yardstore.app.core.Formatters
import space.yardstore.app.core.models.MoneyFormatter
import space.yardstore.app.core.models.StaticFX
import java.math.BigDecimal
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.util.Locale
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.roundToLong

/**
 * The shop's price filter (website `src/lib/price-filter.ts`, docs/APP.md › Shop: price filter):
 * a range in major units of one currency ("₦10,000 to ₦25,000"), both ends included. The quick
 * ranges, labels and parsing are the website's; the catalogue (`GET /api/catalog/products`) takes
 * it as `minPrice` / `maxPrice` / `cur`, the search (`GET /api/search`) as `min` / `max` in minor
 * units of the shopper's currency. Pure, so unit tests cover it. Mirrors `PriceFilter.swift`.
 */
data class PriceFilterRange(val min: Double? = null, val max: Double? = null) {
    val isEmpty: Boolean get() = min == null && max == null
}

/** A set price filter: the range and the currency it is in. */
data class PriceFilterValue(val range: PriceFilterRange, val cur: String)

object PriceFilter {
    /** The highest bound a filter takes, in major units (any currency). */
    const val MAX_MAJOR = 1_000_000_000.0

    /** The currencies the catalogue takes as `cur` (others fall back to naira). */
    val currencies = listOf("NGN", "USD", "GBP", "EUR", "GHS", "KES", "ZAR", "JPY", "KRW", "MXN")

    /** The currency a filter is in for a shopper currency: theirs when the catalogue knows it, else naira. */
    fun filterCurrency(shopper: String): String = shopper.uppercase().let { if (it in currencies) it else "NGN" }

    /** Shown under the sheet's title (website PRICE_NOTE). */
    const val NOTE = "Brands in other currencies are matched at an indicative rate."

    private const val EPS = 1e-6

    /** The preset edges in naira: under ₦10k, ₦10k–25k, ₦25k–50k, ₦50k and up. */
    private val NGN_EDGES = listOf(10_000.0, 25_000.0, 50_000.0)
    /** Round numbers a preset edge snaps to (times a power of ten). */
    private val NICE = listOf(1.0, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0, 6.0, 8.0, 10.0)

    private fun rate(from: String, to: String): Double {
        if (from == to) return 1.0
        val f = StaticFX.perUsd[from] ?: return 1.0
        val t = StaticFX.perUsd[to] ?: return 1.0
        return t / f
    }

    private fun minorDigits(currency: String) = MoneyFormatter.info(currency).minor

    /** The round number nearest `n` (by ratio): 6.58 → 6, 16.4 → 15, 993 → 1000. */
    fun niceRound(n: Double): Double {
        if (!(n > 0)) return 0.0
        val pow = 10.0.pow(floor(log10(n)))
        var best = NICE[0] * pow
        for (k in NICE) if (abs(ln((k * pow) / n)) < abs(ln(best / n))) best = k * pow
        return best
    }

    /**
     * The four quick ranges for a currency, in its major units. Naira keeps its own round edges; any
     * other currency gets the same edges converted and snapped to round numbers (≈ $6, $15, $30).
     */
    fun presets(currency: String): List<PriceFilterRange> {
        val edges = mutableListOf<Double>()
        for (edge in NGN_EDGES) {
            val converted = if (currency == "NGN") edge else niceRound(edge * rate("NGN", currency))
            if (converted > (edges.lastOrNull() ?: 0.0)) edges.add(converted)
        }
        val out = mutableListOf(PriceFilterRange(max = edges.first()))
        for (i in 1 until edges.size) out.add(PriceFilterRange(min = edges[i - 1], max = edges[i]))
        out.add(PriceFilterRange(min = edges.last()))
        return out
    }

    /** A range in major units of `from` as major units of `to`, rounded outwards to whole units for display. */
    fun convertRange(range: PriceFilterRange, from: String, to: String): PriceFilterRange {
        if (from == to) return range
        val r = rate(from, to)
        return PriceFilterRange(
            min = range.min?.let { floor(it * r + EPS) },
            max = range.max?.let { ceil(it * r - EPS) },
        )
    }

    // region Labels

    /** One bound, short: "₦10K", "$15", "£2.50". */
    fun boundLabel(major: Double, currency: String): String {
        val info = MoneyFormatter.info(currency)
        if (major >= 1000) return info.symbol + Formatters.compactNumber(major)
        val minor = (major * 10.0.pow(info.minor)).roundToLong().toInt()
        return MoneyFormatter.format(minor, currency)
    }

    /**
     * The label of a range: "Under ₦10K" (a preset's open bottom), "₦10K–₦25K", "₦50K+", or for a
     * typed range "Up to ₦8K" / "From ₦12K". Empty for no range.
     */
    fun rangeLabel(range: PriceFilterRange, currency: String): String {
        val min = range.min
        val max = range.max
        if (min != null && max != null) return "${boundLabel(min, currency)}–${boundLabel(max, currency)}"
        val preset = presets(currency)
        if (max != null) {
            return if (preset.any { it.min == null && it.max == max }) "Under ${boundLabel(max, currency)}" else "Up to ${boundLabel(max, currency)}"
        }
        if (min != null) {
            return if (preset.any { it.max == null && it.min == min }) "${boundLabel(min, currency)}+" else "From ${boundLabel(min, currency)}"
        }
        return ""
    }

    /** The Price chip's title: "Price" until a range is set, then its label in the shopper's currency. */
    fun chipLabel(value: PriceFilterValue?, currency: String): String {
        if (value == null || value.range.isEmpty) return "Price"
        val shown = filterCurrency(currency)
        return rangeLabel(convertRange(value.range, value.cur, shown), shown)
    }

    // endregion

    // region Parsing and fields

    sealed interface Bound {
        data object Empty : Bound
        data object Invalid : Bound
        data class Value(val amount: Double) : Bound
    }

    /**
     * One bound as typed: digits with an optional decimal part (at most the currency's minor digits),
     * thousands separators and spaces ignored. Empty when blank; Invalid when malformed or above the cap.
     */
    fun parseBound(value: String?, currency: String): Bound {
        if (value == null) return Bound.Empty
        val v = value.replace(Regex("[\\s,_  ]"), "")
        if (v.isEmpty()) return Bound.Empty
        val digits = minorDigits(currency)
        val re = if (digits > 0) Regex("^\\d{1,10}(?:\\.\\d{1,$digits})?$") else Regex("^\\d{1,10}$")
        if (!re.matches(v)) return Bound.Invalid
        val n = v.toDoubleOrNull() ?: return Bound.Invalid
        return if (n.isFinite() && n <= MAX_MAJOR) Bound.Value(n) else Bound.Invalid
    }

    /** The fields' errors (website `validateRange`): format errors on their own field, "max below min" on Max. */
    data class FieldCheck(val minError: String? = null, val maxError: String? = null, val range: PriceFilterRange? = null) {
        val isValid: Boolean get() = minError == null && maxError == null
    }

    fun check(minText: String, maxText: String, currency: String): FieldCheck {
        val lo = parseBound(minText, currency)
        val hi = parseBound(maxText, currency)
        var minError: String? = null
        var maxError: String? = null
        if (lo is Bound.Invalid) minError = if (looksTooBig(minText)) "Enter a smaller amount." else "Enter an amount of zero or more."
        if (hi is Bound.Invalid) maxError = if (looksTooBig(maxText)) "Enter a smaller amount." else "Enter an amount above zero."
        if (hi is Bound.Value && hi.amount <= 0) maxError = "Enter an amount above zero."
        val a = (lo as? Bound.Value)?.amount
        val b = (hi as? Bound.Value)?.amount
        if (minError == null && maxError == null && a != null && b != null && a > b) maxError = "Max must be higher than min."
        if (minError != null || maxError != null) return FieldCheck(minError, maxError)
        // A minimum of 0 is no minimum (the website sends `min || undefined`).
        return FieldCheck(range = PriceFilterRange(min = a?.takeIf { it > 0 }, max = b))
    }

    private fun looksTooBig(text: String): Boolean {
        val v = text.replace(Regex("[\\s,_  ]"), "")
        return Regex("^\\d+(\\.\\d+)?$").matches(v) && (v.toDoubleOrNull() ?: 0.0) > MAX_MAJOR
    }

    /** A bound as the fields show it: "10,000", "49.99". */
    fun grouped(major: Double, currency: String): String {
        val f = DecimalFormat("#,##0", DecimalFormatSymbols(Locale.US))
        f.maximumFractionDigits = minorDigits(currency)
        f.minimumFractionDigits = 0
        return f.format(major)
    }

    /** A bound as the API takes it: plain decimal, at most the currency's minor digits ("10000", "49.99"). */
    fun plain(major: Double, currency: String): String =
        BigDecimal(major).setScale(minorDigits(currency), java.math.RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()

    // endregion

    // region Requests

    /** `minPrice` / `maxPrice` / `cur` for GET /api/catalog/products (nothing when no range is set). */
    fun catalogQuery(value: PriceFilterValue?): List<Pair<String, String?>> {
        if (value == null || value.range.isEmpty) return emptyList()
        return buildList {
            value.range.min?.let { add("minPrice" to plain(it, value.cur)) }
            value.range.max?.let { add("maxPrice" to plain(it, value.cur)) }
            add("cur" to value.cur)
        }
    }

    /** `min` / `max` for GET /api/search: minor units of the search's `currency` (website `catalogSearchQuery`). */
    fun searchQuery(value: PriceFilterValue?, currency: String): List<Pair<String, String?>> {
        if (value == null || value.range.isEmpty) return emptyList()
        fun minorIn(major: Double): String {
            val own = (major * 10.0.pow(minorDigits(value.cur))).roundToLong()
            return StaticFX.convert(own, value.cur, currency.uppercase()).toString()
        }
        return buildList {
            value.range.min?.let { add("min" to minorIn(it)) }
            value.range.max?.let { add("max" to minorIn(it)) }
        }
    }

    // endregion
}
