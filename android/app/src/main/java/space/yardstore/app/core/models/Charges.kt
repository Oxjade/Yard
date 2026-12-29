package space.yardstore.app.core.models

import kotlinx.serialization.Serializable
import java.math.BigInteger
import kotlin.math.roundToLong

/**
 * What a shopper pays on top of the pieces and their delivery. A port of the website's
 * `src/lib/charges.ts` (keep the two in step); mirrors `Core/Models/Charges.swift`.
 *
 *  - Service fee: Yard's buyer fee, [ChargesConfig.buyerFeeBps] of the items subtotal (after
 *    discounts), clamped to [buyerFeeMinMinor, buyerFeeMaxMinor]. The min/max are NGN minor units,
 *    converted to the checkout currency when it isn't NGN. One fee per checkout.
 *  - VAT: off. [ChargesConfig.vatRateBps] is 0 until the server sends a rate (it can be turned on
 *    without a new app); with one it applies only when the order is delivered in Nigeria (NG) and
 *    charged in NGN, on the items subtotal plus the service fee. Delivery (a brand's rates or a
 *    courier's price, store pickup = 0) is a pass-through charge and is NOT in the VAT base.
 *
 * The server charges with the same numbers (GET /api/checkout/options `charges`), so the total the
 * bag and checkout show is the `expectedTotalMinor` the server checks. Integer minor units; each
 * charge line is rounded half up once; no floats reach a final amount.
 */
@Serializable
data class ChargesConfig(
    /** VAT rate in basis points (750 = 7.5%). 0: no VAT, and no VAT row or words anywhere. */
    val vatRateBps: Int = 0,
    /** Buyer service fee in basis points of the items subtotal (200 = 2%). 0 turns the fee off. */
    val buyerFeeBps: Int = 200,
    /** Smallest fee, NGN minor units (10000 = ₦100). */
    val buyerFeeMinMinor: Int = 10_000,
    /** Largest fee, NGN minor units (250000 = ₦2,500). */
    val buyerFeeMaxMinor: Int = 250_000,
) {
    companion object {
        /** The server's DEFAULT_CHARGES (used until its `charges` load, or when it sends none): no VAT. */
        val DEFAULTS = ChargesConfig()
    }
}

/** One checkout's charges (the website's `Charges`). */
data class ChargeBreakdown(
    val itemsMinor: Long,
    val deliveryMinor: Long,
    val serviceFeeMinor: Long,
    /** The rate actually applied (0 when VAT doesn't apply). */
    val vatRateBps: Int,
    val vatMinor: Long,
    /** items + delivery + service fee + VAT: what the shopper pays. */
    val totalMinor: Long,
)

object Charges {
    /** VAT is charged only on orders delivered here, in this currency. */
    const val VAT_COUNTRY = "NG"
    const val VAT_CURRENCY = "NGN"
    /** The currency the fee's min/max are configured in. */
    const val FEE_BASE_CURRENCY = "NGN"

    /**
     * `amount` × `bps` / 10000, rounded half up, exact for any non-negative Long (no overflow:
     * whole ten-thousands and the remainder apart). Negative input counts as 0.
     */
    fun bpsHalfUp(amountMinor: Long, bps: Int): Long {
        if (amountMinor <= 0 || bps <= 0) return 0
        val whole = amountMinor / 10_000
        val rest = amountMinor % 10_000
        return whole * bps + (rest * bps + 5_000) / 10_000
    }

    /** The fee's NGN min/max in [currency] (the static FX table, as the website converts). */
    private fun feeBound(amountMinor: Long, currency: String): Long =
        if (currency == FEE_BASE_CURRENCY) amountMinor else StaticFX.convert(amountMinor, FEE_BASE_CURRENCY, currency)

    /** The buyer service fee for one checkout: bps of the items subtotal, clamped to the min/max (in [currency]). */
    fun serviceFee(itemsMinor: Long, currency: String, config: ChargesConfig): Long {
        if (config.buyerFeeBps <= 0 || itemsMinor <= 0) return 0
        val raw = bpsHalfUp(itemsMinor, config.buyerFeeBps)
        val low = feeBound(config.buyerFeeMinMinor.toLong(), currency)
        val high = feeBound(config.buyerFeeMaxMinor.toLong(), currency)
        return minOf(high, maxOf(low, raw))
    }

    /** Whether VAT applies: on, delivered in Nigeria, charged in NGN. */
    fun vatApplies(country: String?, currency: String, config: ChargesConfig): Boolean =
        config.vatRateBps > 0 && country == VAT_COUNTRY && currency == VAT_CURRENCY

    /**
     * The checkout's charges. [country] is the delivery country (null when not known yet: no VAT).
     * VAT base = items + service fee; delivery is pass-through and never in the base.
     */
    fun compute(itemsMinor: Long, deliveryMinor: Long, currency: String, country: String?, config: ChargesConfig): ChargeBreakdown {
        val items = maxOf(0L, itemsMinor)
        val delivery = maxOf(0L, deliveryMinor)
        val fee = serviceFee(items, currency, config)
        val rate = if (vatApplies(country, currency, config)) config.vatRateBps else 0
        val vat = if (rate > 0) bpsHalfUp(items + fee, rate) else 0L
        return ChargeBreakdown(items, delivery, fee, rate, vat, items + delivery + fee + vat)
    }

    /**
     * Splits [totalMinor] across parts in proportion to [weights] (largest remainder): every part is
     * an integer, the parts sum to the total exactly, and leftover units go to the largest
     * fractional remainders (ties: the earlier part). All-zero weights put everything on the first.
     */
    fun splitProRata(totalMinor: Long, weights: List<Long>): List<Long> {
        val total = maxOf(0L, totalMinor)
        if (weights.isEmpty()) return emptyList()
        val w = weights.map { maxOf(0L, it) }
        val sum = w.fold(BigInteger.ZERO) { s, x -> s + BigInteger.valueOf(x) }
        if (sum.signum() == 0) return w.indices.map { if (it == 0) total else 0L }
        val t = BigInteger.valueOf(total)
        val parts = w.map { (t * BigInteger.valueOf(it)) / sum }.toMutableList()
        val rems = w.mapIndexed { i, x -> i to (t * BigInteger.valueOf(x)) % sum }
            .sortedWith { a, b -> if (a.second == b.second) a.first.compareTo(b.first) else b.second.compareTo(a.second) }
        var left = t - parts.fold(BigInteger.ZERO) { s, p -> s + p }
        for ((i, _) in rems) {
            if (left.signum() <= 0) break
            parts[i] = parts[i] + BigInteger.ONE
            left -= BigInteger.ONE
        }
        return parts.map { it.toLong() }
    }

    /**
     * The VAT that goes back with a partial refund of [refundItemsMinor] worth of items (never more
     * than the VAT not yet refunded; the fee's VAT stays).
     */
    fun vatForPartialRefund(subtotalMinor: Long, serviceFeeMinor: Long, vatMinor: Long, refundItemsMinor: Long, vatRefundedMinor: Long = 0): Long {
        if (vatMinor <= 0 || refundItemsMinor <= 0) return 0
        val base = subtotalMinor + serviceFeeMinor
        if (base <= 0) return 0
        val items = minOf(refundItemsMinor, subtotalMinor)
        val two = BigInteger.valueOf(2)
        val b = BigInteger.valueOf(base)
        val share = (BigInteger.valueOf(vatMinor) * BigInteger.valueOf(items) * two + b) / (two * b)
        return maxOf(0L, minOf(share.toLong(), vatMinor - vatRefundedMinor))
    }

    /** "VAT (7.5%)". */
    fun vatLabel(rateBps: Int): String {
        var pct = String.format(java.util.Locale.US, "%.2f", rateBps / 100.0)
        pct = pct.trimEnd('0').trimEnd('.')
        return "VAT ($pct%)"
    }

    /** The one line of copy the bag and checkout show about VAT (null when VAT is off). */
    fun vatNote(applies: Boolean, configuredBps: Int): String? {
        if (configuredBps <= 0) return null
        return if (applies) "VAT is charged on the pieces and the service fee, not on delivery." else "VAT applies only to orders delivered in Nigeria."
    }
}

/** The website's static FX (`src/lib/money.ts` convert + `src/config/markets.ts` perUsd). */
object StaticFX {
    val perUsd: Map<String, Double> = mapOf(
        "USD" to 1.0, "NGN" to 1520.0, "GBP" to 0.78, "EUR" to 0.92, "GHS" to 15.4,
        "KES" to 129.0, "ZAR" to 18.1, "JPY" to 151.0, "KRW" to 1370.0, "MXN" to 17.6,
    )

    /** Same steps as the website: to major, to USD, to the target, to minor, rounded half up. */
    fun convert(amount: Long, from: String, to: String): Long {
        if (from == to) return amount
        val fromRate = perUsd[from] ?: return amount
        val toRate = perUsd[to] ?: return amount
        val majorFrom = amount / pow10(MoneyFormatter.info(from).minor)
        val usd = majorFrom / fromRate
        val majorTo = usd * toRate
        // Math.round (JS) rounds .5 up for positive amounts: floor(x + 0.5).
        return Math.floor(majorTo * pow10(MoneyFormatter.info(to).minor) + 0.5).roundToLong()
    }

    private fun pow10(n: Int): Double {
        var v = 1.0
        repeat(maxOf(0, n)) { v *= 10 }
        return v
    }
}
