package space.yardstore.app.features.bag

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import space.yardstore.app.core.models.Cart
import space.yardstore.app.core.models.ChargesConfig
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.core.networking.HTTPMethod
import kotlin.coroutines.cancellation.CancellationException

// Bag + checkout endpoints (website: src/app/api/cart, src/app/api/checkout, src/server/payments/checkout.ts).
// Mirrors BagAPI.swift.
//
//   GET  /api/cart?currency=&to=&city=     → the cart, with per-brand shipping quotes (+ arrival estimates)
//   GET  /api/checkout/options             → { mode: off|stub|test|live, provider, currencies, charges }
//   POST /api/shipping/quote               → per-brand quotes; with `address` (signed in) live courier rates
//   POST /api/checkout                     → BagCheckout (201 new / 200 same idempotency key)
//   GET  /api/checkout/{id}                → BagCheckout
//   POST /api/checkout/{id}/verify         → BagCheckout (asks the provider; payment.providerStatus while pending)

// region Shipping quotes with estimates

/** The shared `ShippingOption` has no arrival estimate; these mirror the server's GroupQuote with it. */
@Serializable
data class BagEstimate(
    val arrivalFrom: String? = null,
    val arrivalTo: String? = null,
) {
    val rangeText: String? get() = BagMarkets.arrivalRange(arrivalFrom, arrivalTo)
}

/** POST /api/shipping/quote sends `price: { amount, currency }` where GET /api/cart sends `priceMinor` + `currency`. */
@Serializable
data class BagPrice(val amount: Int = 0, val currency: String = "USD")

/** A live courier rate's courier (QuoteOptionDto.courier). */
@Serializable
data class BagCourierInfo(
    val name: String = "Courier",
    val image: String? = null,
    val eta: String? = null,
    val expiresAt: String? = null,
)

@Serializable
data class BagQuoteOption(
    /** "standard" | "express" | "pickup". */
    val service: String = "standard",
    val label: String = "Standard",
    val available: Boolean = false,
    val reason: String? = null,
    val priceMinor: Int = 0,
    val currency: String = "USD",
    val free: Boolean = false,
    val estimate: BagEstimate? = null,
    /**
     * What the shopper picks: the service for a brand's own rates, "c:{courier}:{service}" for a
     * live courier rate (absent from older answers: the service is the key then).
     */
    val key: String? = null,
    /** Business days in transit. */
    val transit: List<Int>? = null,
    /** A live courier rate: the courier, its own ETA words and until when the price is held. */
    val courier: BagCourierInfo? = null,
    /** The quote route's price (see [normalized]). */
    val price: BagPrice? = null,
) {
    /** The choice id the server expects (`optionKey` on the website). */
    val optionKey: String get() = key?.takeIf { it.isNotEmpty() } ?: service
    val id: String get() = optionKey
    val isCourier: Boolean get() = courier != null

    /** What delivery costs with this option (0 when free). */
    val chargedMinor: Int get() = if (free) 0 else priceMinor

    /** The quote route's `price` moved into `priceMinor` / `currency`. */
    fun normalized(): BagQuoteOption = price?.let { copy(priceMinor = it.amount, currency = it.currency, price = null) } ?: this

    /** "Est. arrival 11–16 Nov", "Est. ready 11 Nov" (pickup) or null. */
    val arrivalText: String?
        get() {
            if (service == "pickup") {
                val from = estimate?.arrivalFrom
                val day = if (from != null) BagMarkets.arrivalRange(from, from) else null
                return if (day != null) "Est. ready $day" else "Ready once packed"
            }
            val range = estimate?.rangeText ?: return null
            return "Est. arrival $range"
        }

    /**
     * The option's title: Yard's own label ("Standard" / "Express" for its courier picks, the
     * pickup point for store pickup). The courier itself is secondary ([viaText]).
     */
    val title: String get() = label

    /**
     * The second line under a courier or pickup option (the website's ShippingStep copy): the
     * courier's own ETA words (else the transit days), or "Collect from the brand's store".
     */
    val detailNote: String?
        get() {
            if (service == "pickup") return "Collect from the brand's store"
            val c = courier ?: return null
            val eta = c.eta?.trim()
            if (!eta.isNullOrEmpty()) return eta
            val t = transit
            if (t != null && t.size == 2) return "${businessDays(t[0], t[1])} in transit"
            return null
        }

    /**
     * "via GIG Logistics": the courier Yard picked for this Standard / Express option (shown small,
     * with its logo when that loads). Null for a brand's own rates and store pickup.
     */
    val viaText: String?
        get() {
            if (service == "pickup") return null
            val name = courier?.name?.trim()
            return if (name.isNullOrEmpty()) null else "via $name"
        }

    companion object {
        /** "2 business days", "2–4 business days". */
        fun businessDays(low: Int, high: Int): String {
            if (low == high) return if (low == 1) "1 business day" else "$low business days"
            return "$low–$high business days"
        }
    }
}

@Serializable
data class BagGroupQuote(
    val brandId: String = "",
    val brandName: String = "",
    val unavailable: Boolean = false,
    val reason: String? = null,
    val options: List<BagQuoteOption> = emptyList(),
    /** The brand ships with a live courier: its prices come once the full address is in (checkout). */
    val courierAtCheckout: Boolean = false,
    /** Its parcel delivery is priced by the courier at checkout (no address yet): "At checkout", not a number. */
    val courierPending: Boolean = false,
    /**
     * The brand who ships it (`brand: { id, name, originCity, originCountry, … }`, ShippingBrandDto): the
     * quote route names the brand here instead of `brandName` (see [normalized]); both routes carry the
     * origin city. Kept as raw JSON so an odd value never fails the cart.
     */
    val brand: JsonElement? = null,
) {
    /** The city the parcel ships from (`brand.originCity`); null when absent, empty or odd. */
    val originCity: String? get() = brandString("originCity")

    private fun brandString(field: String): String? =
        ((brand as? JsonObject)?.get(field) as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()?.takeIf { it.isNotEmpty() }

    /** Ships by courier (GET /api/cart marks only `courierPending`; a pending group ships by courier too). */
    val shipsByCourier: Boolean get() = courierAtCheckout || courierPending

    /** The parcel waits for the courier's price (no address yet). */
    val isPricedAtCheckout: Boolean get() = courierPending && !unavailable

    /** The quote route's shape moved into the cart's (brand name, option prices). */
    fun normalized(): BagGroupQuote = copy(
        brandName = brandName.ifEmpty { brandString("name").orEmpty() },
        options = options.map { it.normalized() },
    )

    /**
     * The option a bag or checkout prices for a brand (the website's optionFor + priceCart): the
     * chosen one (by key, or by service for a brand's own rates) when offered, else standard (the
     * cheapest courier when couriers price it), else the first parcel option; and for a courier
     * brand the courier couldn't price for the address, its store pickup.
     */
    fun option(choice: String?): BagQuoteOption? {
        val available = options.filter { it.available }
        if (!choice.isNullOrEmpty()) {
            available.firstOrNull { it.optionKey == choice }?.let { return it }
            available.firstOrNull { it.service == choice && !it.isCourier }?.let { return it }
        }
        (available.firstOrNull { it.service == "standard" } ?: available.firstOrNull { it.service != "pickup" })?.let { return it }
        if (shipsByCourier && !courierPending) return available.firstOrNull { it.service == "pickup" }
        return null
    }
}

// region Live courier quotes (checkout, with the address)

/** POST /api/shipping/quote body (quoteBody, strict: null optionals are left out). */
@Serializable
data class BagShippingQuoteBody(
    val to: String,
    val city: String? = null,
    val currency: String,
    val groups: List<Group>,
    val address: Address,
) {
    @Serializable
    data class Line(val productId: String, val variantId: String, val qty: Int)

    @Serializable
    data class Group(val brandId: String, val lines: List<Line>)

    /**
     * The full delivery address: live courier rates need it. Sent exactly as Pay sends `shipTo`, so
     * the courier price held for this address is the one charged.
     */
    @Serializable
    data class Address(
        val name: String,
        val phone: String,
        val line1: String,
        val city: String,
        val postcode: String? = null,
        /** The device location from "Use my current location" (both or neither; omitted when null). */
        val lat: Double? = null,
        val lng: Double? = null,
    )
}

/** POST /api/shipping/quote answer: one group per brand asked for. */
@Serializable
data class BagShippingQuoteResponse(val groups: List<BagGroupQuote> = emptyList())

/** The checkout's live courier prices, for the brands that ship by courier, once the address is in. */
sealed interface BagCourierState {
    /** No brand in the bag ships by courier. */
    data object NotCourier : BagCourierState
    /** The address isn't complete yet: the courier prices delivery once it is. */
    data object WaitingForAddress : BagCourierState
    data object Loading : BagCourierState
    /** The quote request itself failed (network, server): say so with Retry. */
    data class Failed(val message: String) : BagCourierState
    /** The courier answered (its options, or its reason why not, are in the group's quote). */
    data object Ready : BagCourierState
}

// endregion

/** Only the per-brand quotes of GET /api/cart (decoded from the same body as `Cart`). */
@Serializable
internal data class BagQuoteEnvelope(val groups: List<Group> = emptyList()) {
    @Serializable
    data class Group(val brandId: String = "", val shipping: BagGroupQuote? = null)
}

/**
 * Reads the cart priced for a destination (and currency) with per-brand delivery quotes.
 * The bag uses it next to `CartStore` for estimates; the checkout uses it for everything it shows
 * (lines, subtotal and options in the currency it will charge).
 */
class BagQuoteLoader(private val api: APIClient = APIClient.shared) {
    var cart: Cart? by mutableStateOf(null)
        private set
    /** brandId → quote. */
    var quotes: Map<String, BagGroupQuote> by mutableStateOf(emptyMap())
        private set
    var isLoading: Boolean by mutableStateOf(false)
        private set
    var error: APIError? by mutableStateOf(null)
        private set
    /** The query the current `cart`/`quotes` answer. */
    var loadedKey: String? by mutableStateOf(null)
        private set

    fun quote(brandId: String): BagGroupQuote? = quotes[brandId]

    suspend fun load(currency: String, to: String, city: String?) {
        val key = "$currency|$to|${city.orEmpty()}"
        isLoading = true
        val query = mutableListOf<Pair<String, String?>>("currency" to currency, "to" to to)
        if (!city.isNullOrEmpty()) query += "city" to city.take(60)
        try {
            val raw = api.data(HTTPMethod.GET, "/api/cart", query)
            // Two decodes of the whole cart body: off the main thread.
            val (decodedCart, map) = withContext(Dispatchers.Default) {
                val decoded = api.decode(Cart.serializer(), raw)
                val envelope = api.decode(BagQuoteEnvelope.serializer(), raw)
                val quotes = mutableMapOf<String, BagGroupQuote>()
                for (g in envelope.groups) {
                    g.shipping?.let { quotes[g.brandId] = it }
                }
                decoded to quotes
            }
            cart = decodedCart
            quotes = map
            loadedKey = key
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: APIError) {
            if (!e.isCancelled) error = e
        } catch (e: Exception) {
            error = APIError.network(e)
        } finally {
            isLoading = false
        }
    }

    companion object {
        /** Previews only. */
        fun preview(cart: Cart?, quotes: List<BagGroupQuote>): BagQuoteLoader {
            val l = BagQuoteLoader()
            l.cart = cart
            l.quotes = quotes.associateBy { it.brandId }
            l.loadedKey = "preview"
            return l
        }
    }
}

// endregion

// region Checkout

/** GET /api/checkout/options. */
@Serializable
data class BagCheckoutOptions(
    /** "off" | "stub" | "test" | "live". */
    val mode: String = "live",
    /** "paystack" | "bachs" | "stub" | "off". */
    val provider: String = "paystack",
    val currencies: List<String> = listOf("NGN"),
    /** The buyer service fee (and any VAT rate) the server charges (src/lib/charges.ts); an older server sends none: the defaults. */
    val charges: ChargesConfig = ChargesConfig.DEFAULTS,
    /** Where Yard delivers (DeliveryArea.kt); an older server sends none: Nigeria. Read through [area]. */
    val deliveryCountries: List<String>? = null,
) {
    /** The delivery area, checked against Yard's markets (Nigeria when missing). */
    val area: List<String> get() = DeliveryArea.countries(deliveryCountries)

    companion object {
        /** The last options loaded (the checkout refreshes it). */
        @Volatile var cached: BagCheckoutOptions? = null

        /** The options for the bag and product page (no payment state needed), loaded once; null when they can't load. */
        suspend fun loadShared(api: APIClient = APIClient.shared): BagCheckoutOptions? {
            cached?.let { return it }
            return try {
                api.get<BagCheckoutOptions>("/api/checkout/options").also { cached = it }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                null
            }
        }

        /** The charges config for the bag; the defaults when it can't load. */
        suspend fun loadCharges(api: APIClient = APIClient.shared): ChargesConfig = loadShared(api)?.charges ?: ChargesConfig.DEFAULTS

        /** Where Yard delivers; Nigeria when the options can't load (the server refuses anywhere else anyway). */
        suspend fun loadDeliveryCountries(api: APIClient = APIClient.shared): List<String> = loadShared(api)?.area ?: DeliveryArea.DEFAULT

        /**
         * The server's PAYMENTS_OFF_MESSAGE (src/server/payments/config.ts); POST /api/checkout answers
         * 503 with the same words while payments are off.
         */
        const val OFF_MESSAGE = "Payments open soon. Your cart is saved — you can place your order once payments open."
    }
}

/** The server's CheckoutView (named apart from the `CheckoutView` screen). */
@Serializable
data class BagCheckout(
    val id: String,
    /** "pending_payment" | "paid" | "failed" | "expired" | "review". */
    val status: String = "pending_payment",
    val currency: String = "USD",
    /** The pieces after any discount. */
    val subtotalMinor: Int = 0,
    /** What promo codes took off the pieces, and which (none on older servers). */
    val discountMinor: Int = 0,
    val promoCodes: List<String> = emptyList(),
    val shippingMinor: Int = 0,
    /** VAT and Yard's buyer service fee for the whole checkout (0 on older checkouts or servers). */
    val vatMinor: Int = 0,
    val vatRateBps: Int = 0,
    val serviceFeeMinor: Int = 0,
    val totalMinor: Int = 0,
    val orderIds: List<String> = emptyList(),
    val failureReason: String? = null,
    val payment: Payment? = null,
) {
    @Serializable
    data class Payment(
        val id: String = "",
        /** "paystack" | "bachs" | "stub". */
        val provider: String = "paystack",
        val status: String = "initialized",
        val authorizationUrl: String? = null,
        /** True for the stub: nothing is charged and the app must say so. */
        val stub: Boolean = false,
        val message: String? = null,
        /** Only on a verify answer while pending: "abandoned" = left the provider's page without paying. */
        val providerStatus: String? = null,
    )

    val isPending: Boolean get() = status == "pending_payment"
    /** Paid, or paid and held for review: either way the orders exist and the confirmation explains. */
    val isSettled: Boolean get() = status == "paid" || status == "review"
    val paymentUrl: String? get() = payment?.authorizationUrl?.takeIf { it.isNotEmpty() }
}

/** POST /api/checkout body (startCheckoutBody, strict: null optionals are left out). */
@Serializable
data class BagStartCheckoutBody(
    val idempotencyKey: String,
    val currency: String,
    val shipTo: ShipTo,
    val shipping: List<Choice>,
    /** The promo codes in use; left out when there are none (older servers don't know the field). */
    val promoCodes: List<String>? = null,
    val expectedTotalMinor: Int? = null,
    val paymentMethod: String? = null,
) {
    @Serializable
    data class ShipTo(
        val name: String,
        val line1: String,
        val city: String,
        val postalCode: String? = null,
        val country: String,
        val phone: String? = null,
        /** Exactly what the courier quote sent (`address.lat/lng`), or the held courier price isn't found again. */
        val lat: Double? = null,
        val lng: Double? = null,
    )

    /** `option`: the chosen option's key when it isn't the service itself (a live courier rate, "c:{courier}:{service}"). */
    @Serializable
    data class Choice(val brandId: String, val service: String, val option: String? = null) {
        companion object {
            /** The choice for an option: its service, plus its key when that differs. */
            fun of(brandId: String, o: BagQuoteOption): Choice =
                Choice(brandId = brandId, service = o.service, option = o.optionKey.takeIf { it != o.service })
        }
    }
}

// endregion

// region Promo codes

/** POST /api/checkout/promo body: the codes in use and the one just typed, asked for together. */
@Serializable
data class BagPromoBody(val currency: String, val codes: List<String>)

/** POST /api/checkout/promo answer for the shopper's cart: which codes count, what they save, and why others don't. */
@Serializable
data class BagPromoCheck(
    val applied: List<Applied> = emptyList(),
    val refused: List<Refused> = emptyList(),
    /** What all of [applied] take off the pieces together. */
    val discountMinor: Int = 0,
) {
    @Serializable
    data class Applied(
        val brandId: String = "",
        val brandName: String = "",
        val code: String = "",
        /** "10% off", "₦5,000 off". */
        val label: String = "",
        val discountMinor: Int = 0,
    )

    @Serializable
    data class Refused(val code: String = "", val message: String = "")

    /** A code's row under the subtotal. [discountMinor] is null until the server has priced it. */
    data class Row(val code: String, val discountMinor: Int?)

    companion object {
        /**
         * One row per code: a word two brands both use is one code to the shopper, with what it takes
         * off at both added up (website: `promosByCode`). [applied] null: not priced yet.
         */
        fun rows(codes: List<String>, applied: List<Applied>?): List<Row> = codes.map { code ->
            Row(code, applied?.filter { it.code == code }?.sumOf { it.discountMinor })
        }

        /** The server said it takes promo codes in this run of the app, so checkouts show the line at once. */
        @Volatile var isKnown: Boolean = false

        /**
         * The codes in use, kept while the shopper goes back to the bag and returns. They are asked
         * about again before they count, and let go once the order is placed.
         */
        @Volatile var kept: List<String> = emptyList()

        /**
         * Whether this server takes promo codes, from GET /api/checkout/promo: reading is no try, so
         * it doesn't count towards the limit on guesses. A server that has the route only takes POST
         * there: 405. An older one looks for a checkout called "promo": 404. Null: it can't be told
         * (offline, signed out, a fault), so the line stays hidden and the next checkout asks again.
         */
        fun isThere(getStatus: Int): Boolean? = when (getStatus) {
            in 200..299, 405 -> true
            404 -> false
            else -> null
        }

        /** POST on an older server: 405 (it only reads a checkout by its id there), or 404. */
        fun isMissing(postStatus: Int): Boolean = postStatus == 404 || postStatus == 405
    }
}

// endregion
