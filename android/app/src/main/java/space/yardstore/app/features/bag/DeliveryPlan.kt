package space.yardstore.app.features.bag

import space.yardstore.app.core.models.YardDate
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * The checkout's multi-brand delivery logic, kept pure (no state, no network) so it is tested on its
 * own (`DeliveryPlanTest`, mirroring iOS `DeliveryPlanTests`). Mirrors `DeliveryPlan.swift`:
 *
 * - One delivery choice for the whole order: **Standard** (each brand's cheapest parcel option, a tie
 *   going to the faster) or **Express** (each brand's fastest, a tie going to the cheaper; only when it
 *   differs), or **Custom** once the shopper chose per brand. Never store pickup, never an unavailable option.
 * - "Your parcels": each brand's chosen option in arrival order, "arrives first" / "arrives last".
 *
 * Arrival dates are the quote's calendar days ("2026-12-09"), which compare as strings.
 */
object DeliveryPlan {
    /** An order-level delivery choice: each brand's cheapest (Standard) or fastest (Express) option. */
    enum class Preference(val title: String) { Cheapest("Standard"), Fastest("Express") }

    /** What the order's delivery is now ([Custom]: chosen per brand, neither Standard nor Express). */
    enum class Selection { Standard, Express, Custom }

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
    )

    // region Picking

    /** The option [preference] picks among one brand's options (null: no parcel option to pick). */
    fun pick(preference: Preference, options: List<BagQuoteOption>): BagQuoteOption? {
        val candidates = options.filter { it.available && it.service != "pickup" }
        var best = candidates.firstOrNull() ?: return null
        for (o in candidates.drop(1)) if (isBetter(o, best, preference)) best = o
        return best
    }

    /** brandId → option key for every brand [preference] can set. */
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

    /** Express is offered when it changes at least one brand's option. */
    fun offersExpress(brands: List<Brand>): Boolean = choices(Preference.Fastest, brands) != choices(Preference.Cheapest, brands)

    /** Standard / Express / Custom for the current choices (Standard while nothing can be picked yet). */
    fun selection(brands: List<Brand>): Selection {
        val pickable = brands.any { pick(Preference.Cheapest, it.options) != null }
        if (!pickable || matches(Preference.Cheapest, brands)) return Selection.Standard
        if (offersExpress(brands) && matches(Preference.Fastest, brands)) return Selection.Express
        return Selection.Custom
    }

    /**
     * "Kente House ships Standard only" / "2 brands ship Standard only" under Express: the brands Express
     * can't make faster. Null when every brand gets faster (or Express isn't offered).
     */
    fun standardOnlyNote(brands: List<Brand>): String? {
        if (!offersExpress(brands)) return null
        val names = brands.filter { b ->
            val slow = pick(Preference.Cheapest, b.options)
            val fast = pick(Preference.Fastest, b.options)
            slow != null && fast != null && slow.optionKey == fast.optionKey
        }.map { it.name }
        return when (names.size) {
            0 -> null
            1 -> "${names[0]} ships Standard only"
            else -> "${names.size} brands ship Standard only"
        }
    }

    /** Any brand offers store pickup ("Choose per brand (store pickup available)"). */
    fun offersPickup(brands: List<Brand>): Boolean = brands.any { b -> b.options.any { it.available && it.service == "pickup" } }

    // endregion

    // region Order-level totals

    /** An order-level option: its delivery total (null until every brand is priced) and arrival ("Everything arrives by Fri 18 Dec"). */
    data class Quote(val totalMinor: Int?, val arrival: String?)

    /** The whole order with [preference] (a brand it can't pick for keeps its current option). */
    fun quote(preference: Preference, brands: List<Brand>): Quote = total(brands.map { pick(preference, it.options) ?: it.chosen })

    /** The whole order as chosen now. */
    fun current(brands: List<Brand>): Quote = total(brands.map { it.chosen })

    private fun total(options: List<BagQuoteOption?>): Quote {
        var sum: Int? = 0
        var latest: String? = null
        for (o in options) {
            sum = if (o != null && sum != null) sum + o.chargedMinor else null
            if (o != null && o.service != "pickup") {
                val k = arrivalKey(o)
                if (k != null && (latest == null || k.first > latest)) latest = k.first
            }
        }
        return Quote(sum, latest?.let { arrivesBy(it) })
    }

    /**
     * The Express row's subtitle: "Everything arrives by …" when Express brings the whole order forward;
     * otherwise what it does speed up ("2 parcels arrive sooner, by Fri 11 Dec"). Null without estimates.
     */
    fun expressDetail(brands: List<Brand>): String? {
        val standardEnd = latestEnd(brands.map { pick(Preference.Cheapest, it.options) ?: it.chosen })
        val expressEnd = latestEnd(brands.map { pick(Preference.Fastest, it.options) ?: it.chosen })
        if (expressEnd != null && standardEnd != null && expressEnd < standardEnd) return arrivesBy(expressEnd)
        var sooner = 0
        var soonerEnd: String? = null
        for (b in brands) {
            val slow = pick(Preference.Cheapest, b.options) ?: continue
            val fast = pick(Preference.Fastest, b.options) ?: continue
            if (fast.optionKey == slow.optionKey || !arrivesSooner(fast, slow)) continue
            sooner += 1
            val k = arrivalKey(fast)
            if (k != null && (soonerEnd == null || k.first > soonerEnd)) soonerEnd = k.first
        }
        if (sooner == 0) return expressEnd?.let { arrivesBy(it) }
        val count = if (sooner == 1) "1 parcel arrives sooner" else "$sooner parcels arrive sooner"
        val day = soonerEnd?.let { YardDate.parse(it) } ?: return count
        return "$count, by ${dayMonth.format(day)}"
    }

    /** The latest last day among parcel options with an estimate (pickup left out). */
    private fun latestEnd(options: List<BagQuoteOption?>): String? {
        var latest: String? = null
        for (o in options) {
            if (o == null || o.service == "pickup") continue
            val k = arrivalKey(o) ?: continue
            if (latest == null || k.first > latest) latest = k.first
        }
        return latest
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
        /** The chosen option (its price, "Free", "via GIG Logistics"); null until priced. */
        val option: BagQuoteOption?,
        val mark: Mark?,
    ) {
        val isPending: Boolean get() = words == NOT_PRICED
    }

    const val NOT_PRICED = "arrival shown once priced"
    const val PICKUP = "ready for pickup"

    /** The brands' parcels in arrival order (dated, then pickup, then not yet priced). */
    fun parcels(brands: List<Brand>): List<Row> {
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
            rows += Row(d.brand.brandId, d.brand.name, fromText(d.brand.fromCity), BagMarkets.arrivalRange(d.from, d.to) ?: NOT_PRICED, d.brand.chosen, mark)
        }
        pickup.forEach { rows += Row(it.brandId, it.name, fromText(it.fromCity), PICKUP, it.chosen, null) }
        unknown.forEach { rows += Row(it.brandId, it.name, fromText(it.fromCity), NOT_PRICED, it.chosen, null) }
        return rows
    }

    private fun fromText(city: String?): String? = city?.trim()?.takeIf { it.isNotEmpty() }?.let { "from $it" }

    private val dayMonth: DateTimeFormatter = DateTimeFormatter.ofPattern("EEE d MMM", Locale.UK).withZone(ZoneOffset.UTC)

    /** "Everything arrives by Fri 18 Dec". */
    fun arrivesBy(day: String): String? {
        val d = YardDate.parse(day) ?: return null
        return "Everything arrives by ${dayMonth.format(d)}"
    }

    // endregion
}
