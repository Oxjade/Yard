package space.yardstore.app.features.bag

import space.yardstore.app.core.models.YardDate
import java.time.format.DateTimeFormatter
import java.time.ZoneOffset
import java.util.Locale

/**
 * The checkout's multi-brand delivery logic, kept pure (no state, no network) so it is tested on its
 * own (`DeliveryPlanTest`, mirroring iOS `DeliveryPlanTests`). Mirrors `DeliveryPlan.swift`:
 *
 * - "Set all": the Cheapest / Fastest option per brand (never store pickup, never an unavailable
 *   option), shown only when 2+ brands have 2+ delivery options to choose from.
 * - "Your parcels": the chosen options in arrival order, "arrives first" / "arrives last", and the
 *   "Everything arrives between …" line over the priced, dated parcel options.
 *
 * Arrival dates are the quote's calendar days ("2026-12-09"), which compare as strings.
 */
object DeliveryPlan {
    enum class Preference(val title: String) { Cheapest("Cheapest"), Fastest("Fastest") }

    /** One brand's parcel: what the quote offers and what the checkout prices for it now. */
    data class Brand(
        val brandId: String,
        val name: String,
        /** The quote's options (any availability; the plan filters). */
        val options: List<BagQuoteOption>,
        /** The option the checkout prices for the brand now (null: not priced yet, or blocked). */
        val chosen: BagQuoteOption?,
        /** The city the parcel ships from, when the server says. */
        val fromCity: String? = null,
    ) {
        /** Available parcel options (store pickup is never auto-selected). */
        val deliveryOptions: List<BagQuoteOption> get() = options.filter { it.available && it.service != "pickup" }
    }

    // region Set all

    /** "Set all" shows when 2+ brands each have 2+ delivery options. */
    fun showsSetAll(brands: List<Brand>): Boolean =
        brands.size >= 2 && brands.count { it.deliveryOptions.size >= 2 } >= 2

    /** The option [preference] picks among one brand's options (null: no parcel option to pick). */
    fun pick(preference: Preference, options: List<BagQuoteOption>): BagQuoteOption? {
        val candidates = options.filter { it.available && it.service != "pickup" }
        var best = candidates.firstOrNull() ?: return null
        for (o in candidates.drop(1)) if (isBetter(o, best, preference)) best = o
        return best
    }

    /** brandId → option key for every brand [preference] can set (other brands keep their choice). */
    fun choices(preference: Preference, brands: List<Brand>): Map<String, String> {
        val out = linkedMapOf<String, String>()
        for (b in brands) pick(preference, b.options)?.let { out[b.brandId] = it.optionKey }
        return out
    }

    /** The current choices already are what [preference] would set (every brand it can set). */
    fun matches(preference: Preference, brands: List<Brand>): Boolean {
        var any = false
        for (b in brands) {
            val o = pick(preference, b.options) ?: continue
            any = true
            if (b.chosen?.optionKey != o.optionKey) return false
        }
        return any
    }

    /** What delivery would cost with [preference] minus what it costs now (null until every brand is priced). */
    fun difference(preference: Preference, brands: List<Brand>): Int? {
        var now = 0
        var then = 0
        for (b in brands) {
            val chosen = b.chosen ?: return null
            now += chosen.chargedMinor
            then += (pick(preference, b.options) ?: chosen).chargedMinor
        }
        return then - now
    }

    /** Cheapest: lower price, a tie goes to the faster. Fastest: earlier arrival, a tie goes to the cheaper. */
    private fun isBetter(a: BagQuoteOption, b: BagQuoteOption, preference: Preference): Boolean = when (preference) {
        Preference.Cheapest ->
            if (a.chargedMinor != b.chargedMinor) a.chargedMinor < b.chargedMinor else arrivesSooner(a, b)
        Preference.Fastest -> when {
            arrivesSooner(a, b) -> true
            arrivesSooner(b, a) -> false
            else -> a.chargedMinor < b.chargedMinor
        }
    }

    /** (last day, first day) of an option's estimate; null without both. */
    internal fun arrivalKey(o: BagQuoteOption?): Pair<String, String>? {
        val from = o?.estimate?.arrivalFrom ?: return null
        val to = o.estimate.arrivalTo ?: return null
        if (YardDate.parse(from) == null || YardDate.parse(to) == null) return null
        return to to from
    }

    /** Strictly sooner: an earlier last day, then an earlier first day; an option without an estimate never beats one with. */
    private fun arrivesSooner(a: BagQuoteOption, b: BagQuoteOption): Boolean {
        val ka = arrivalKey(a) ?: return false
        val kb = arrivalKey(b) ?: return true
        if (ka.first != kb.first) return ka.first < kb.first
        return ka.second < kb.second
    }

    // endregion

    // region Your parcels

    enum class Mark(val text: String) { First("arrives first"), Last("arrives last") }

    data class Row(
        val brandId: String,
        val name: String,
        /** "from Lagos", or null. */
        val from: String?,
        /** "9–12 Dec", "ready for pickup" or "arrival shown once priced". */
        val words: String,
        val mark: Mark?,
    ) {
        /** Not priced or dated yet. */
        val isPending: Boolean get() = words == NOT_PRICED
    }

    data class Summary(
        /** "Everything arrives between Tue 9 and Fri 12 Dec"; null when no parcel has an estimate. */
        val rangeLine: String?,
        val rows: List<Row>,
    )

    const val NOT_PRICED = "arrival shown once priced"
    const val PICKUP = "ready for pickup"

    /** The summary under the per-brand choices (null for a single brand). */
    fun summary(brands: List<Brand>): Summary? {
        if (brands.size < 2) return null
        data class Dated(val brand: Brand, val to: String, val from: String)
        val dated = mutableListOf<Dated>()
        val pickup = mutableListOf<Brand>()
        val unknown = mutableListOf<Brand>()
        for (b in brands) {
            val key = arrivalKey(b.chosen)
            when {
                b.chosen?.service == "pickup" -> pickup += b
                key != null -> dated += Dated(b, key.first, key.second)
                else -> unknown += b
            }
        }
        // Stable: equal arrivals keep the checkout's brand order.
        val order = dated.sortedWith(compareBy<Dated>({ it.to }, { it.from }))
        val marks = order.size >= 2 && (order.first().to != order.last().to || order.first().from != order.last().from)
        val rows = mutableListOf<Row>()
        order.forEachIndexed { i, d ->
            val mark = when {
                marks && i == 0 -> Mark.First
                marks && i == order.lastIndex -> Mark.Last
                else -> null
            }
            rows += Row(d.brand.brandId, d.brand.name, fromText(d.brand.fromCity), BagMarkets.arrivalRange(d.from, d.to) ?: NOT_PRICED, mark)
        }
        pickup.forEach { rows += Row(it.brandId, it.name, fromText(it.fromCity), PICKUP, null) }
        unknown.forEach { rows += Row(it.brandId, it.name, fromText(it.fromCity), NOT_PRICED, null) }

        val start = order.minOfOrNull { it.from }
        val end = order.maxOfOrNull { it.to }
        val line = if (start != null && end != null) rangeLine(start, end) else null
        return Summary(line, rows)
    }

    private fun fromText(city: String?): String? = city?.trim()?.takeIf { it.isNotEmpty() }?.let { "from $it" }

    private val dayMonth: DateTimeFormatter = DateTimeFormatter.ofPattern("EEE d MMM", Locale.UK).withZone(ZoneOffset.UTC)
    private val day: DateTimeFormatter = DateTimeFormatter.ofPattern("EEE d", Locale.UK).withZone(ZoneOffset.UTC)

    /** "Everything arrives between Tue 9 and Fri 12 Dec" / "… between Tue 30 Dec and Fri 2 Jan" / "Everything arrives on Fri 12 Dec". */
    fun rangeLine(from: String, to: String): String? {
        val a = YardDate.parse(from) ?: return null
        val b = YardDate.parse(to) ?: return null
        if (from == to) return "Everything arrives on ${dayMonth.format(b)}"
        val start = if (from.take(7) == to.take(7)) day.format(a) else dayMonth.format(a)
        return "Everything arrives between $start and ${dayMonth.format(b)}"
    }

    // endregion
}
