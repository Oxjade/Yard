package space.yardstore.app.features.bag

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import space.yardstore.app.core.Config
import space.yardstore.app.core.activity.FunnelCodes
import space.yardstore.app.core.activity.FunnelReporter
import space.yardstore.app.core.activity.FunnelStep
import space.yardstore.app.core.models.Cart
import space.yardstore.app.core.models.CartGroup
import space.yardstore.app.core.models.ChargeBreakdown
import space.yardstore.app.core.models.Charges
import space.yardstore.app.core.models.ChargesConfig
import space.yardstore.app.core.models.PromoCodes
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.core.networking.HTTPMethod
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException

/**
 * Checkout state: the delivery form (with the website's per-country validation), per-brand
 * shipping choices from the server quote, the payment method, and the payment round trip.
 * Mirrors `CheckoutModel.swift`.
 *
 * Flow (website: checkout-flow.tsx, lib/stores/orders.ts placeCheckout, confirmation-view.tsx):
 *   1. POST /api/checkout with an idempotency key (a retry returns the same checkout).
 *   2. The answer carries the provider's hosted page (`payment.authorizationUrl`): open it in-app
 *      (a Custom Tab). With the stub provider there is no page and nothing is charged: go to the confirmation.
 *   3. While the page is open, poll GET /api/checkout/{id} (and POST …/verify now and then).
 *      When the shopper comes back, verify and poll a little longer.
 *   4. Paid → the order confirmation. Failed / expired / left without paying → say so; nothing charged.
 */
class CheckoutModel(
    quotes: BagQuoteLoader? = null,
    private val api: APIClient = APIClient.shared,
    /** Where the steps and errors of this checkout are counted (codes only); null in previews. */
    private val funnel: FunnelReporter? = null,
    /** A clock in ms for how long a delivery price takes. */
    private val clock: () -> Long = { System.nanoTime() / 1_000_000 },
) : ViewModel() {
    // region Form

    var name by mutableStateOf("")
    var phone by mutableStateOf("")
    private var line1Value by mutableStateOf("")
    var line1: String
        get() = line1Value
        set(value) {
            line1Value = value
            dropStaleCoords()
        }
    var line2 by mutableStateOf("")
    private var cityValue by mutableStateOf("")
    var city: String
        get() = cityValue
        set(value) {
            cityValue = value
            dropStaleCoords()
        }
    var region by mutableStateOf("")
    var postcode by mutableStateOf("")
    var country by mutableStateOf(BagMarkets.shipTo)
        private set
    /**
     * The device location, kept with the address when the shopper filled it from there ("Use my
     * current location") and sent on to the courier (`address.lat/lng`, `shipTo.lat/lng`);
     * [geoCity] is the city it was filled with, so typing another city (or clearing the street)
     * drops coordinates that no longer match (website `keepCoordsIfSamePlace`).
     */
    var lat by mutableStateOf<Double?>(null)
        private set
    var lng by mutableStateOf<Double?>(null)
        private set
    var geoCity by mutableStateOf<String?>(null)
        private set
    /**
     * brandId → chosen option key ("standard" / "express" / "pickup", or "c:{courier}:{service}" for
     * a live courier rate).
     */
    var choices by mutableStateOf<Map<String, String>>(emptyMap())
        private set
    var method by mutableStateOf(BagPaymentMethod.Card)
    /** Set once Pay was tapped: every field's error shows from then on. */
    var attempted by mutableStateOf(false)
        private set
    /** The server's field errors from the last attempt (form key → message). */
    var serverFieldErrors by mutableStateOf<Map<String, String>>(emptyMap())
        private set

    // endregion

    // region Remote

    val quotes: BagQuoteLoader = quotes ?: BagQuoteLoader(api)
    /**
     * Live courier quotes (POST /api/shipping/quote with the address) for the brands that ship by
     * courier, by brandId. They count only for [courierKey] (the address and bag they answer).
     */
    var courierQuotes by mutableStateOf<Map<String, BagGroupQuote>>(emptyMap())
        private set
    var courierLoading by mutableStateOf(false)
        private set
    var courierError by mutableStateOf<APIError?>(null)
        private set
    var courierLoadedKey by mutableStateOf<String?>(null)
        private set
    var options by mutableStateOf<BagCheckoutOptions?>(null)
        private set
    var optionsFailed by mutableStateOf(false)
        private set
    /** The shopper's display currency (CartStore.currency); the checkout may charge in another. */
    var displayCurrency by mutableStateOf("USD")

    // endregion

    // region Payment state

    enum class Phase {
        Idle,
        /** POST /api/checkout in flight. */
        Starting,
        /** The provider's page is open. */
        Paying,
        /** Back from the provider: waiting for its answer. */
        Confirming,
        /** Paid: the view routes to the confirmation. */
        Done,
    }

    var phase by mutableStateOf(Phase.Idle)
        private set
    /** Why the last Pay didn't go through (shown above the Pay slider). */
    var placeError by mutableStateOf<String?>(null)
    /** A neutral note ("You left the payment page…", "Still waiting for…"). */
    var notice by mutableStateOf<String?>(null)
    /** The hosted payment page while it is open. */
    var paymentPage by mutableStateOf<BagPaymentPage?>(null)
        private set
    /** Android: the page id already opened in a Custom Tab (so recomposition never reopens it). */
    var launchedPageId by mutableStateOf<String?>(null)
        private set
    /** Set when the checkout is paid (or charges nothing): the view routes to OrderConfirmationView. */
    var completedCheckoutId by mutableStateOf<String?>(null)
        private set
    /** A checkout still pending after the poll ran out: offer to open its status. */
    var pendingCheckoutId by mutableStateOf<String?>(null)
        private set
    /** Set on a 401: the view presents sign-in. */
    var needsSignIn by mutableStateOf(false)

    private var idempotencyKey: String? = null
    private var keySignature: String? = null
    private var keyMethod: BagPaymentMethod? = null
    private var pollJob: Job? = null
    /** Kept so Done after an automatic close still knows the checkout. */
    private var lastPage: BagPaymentPage? = null

    init {
        CheckoutDraft.load()?.let { draft ->
            name = draft.name
            phone = draft.phone
            line1 = draft.line1
            line2 = draft.line2
            city = draft.city
            region = draft.region
            postcode = draft.postcode
            if (BagMarkets.isSupported(draft.country)) country = draft.country.uppercase()
        }
        // Checkout delivers only inside Yard's delivery area: a shopper browsing as the US starts on Nigeria.
        country = DeliveryArea.checkoutCountry(country, deliveryCountries)
    }

    // endregion

    // region Derived

    val countryInfo: BagCountry get() = BagMarkets.country(country)
    /** Where Yard delivers (GET /api/checkout/options `deliveryCountries`; Nigeria until it loads). */
    val deliveryCountries: List<String> get() = options?.area ?: BagCheckoutOptions.cached?.area ?: DeliveryArea.DEFAULT
    /** The Country field: a fixed "Nigeria" with its note, or a picker of the area's countries. */
    val countryField: DeliveryArea.CountryField get() = DeliveryArea.countryField(deliveryCountries)

    /** "Lagos Uniform doesn't ship to Nigeria. Remove its pieces to continue." (a brand's own gap inside the area). */
    fun brandGapMessage(brand: String): String = DeliveryArea.brandGapMessage(brand, countryInfo.name, deliveryCountries)
    val provider: String get() = options?.provider ?: "paystack"
    val providerName: String get() = BagMarkets.providerName(provider)
    /** The Payment section's note: "You pay on Bachs' secure page. …" (Paystack's for Paystack). */
    val paymentPageNote: String get() = "You pay on ${BagMarkets.possessive(providerName)} secure page. Card details are typed there, never in Yard."
    val optionsReady: Boolean get() = options != null || optionsFailed
    val paymentsClosed: Boolean get() = options?.mode == "off"
    val isStub: Boolean get() = options?.mode == "stub"

    /** Until the options load (or if they fail) only NGN: the live-safe answer, as on the website. */
    val allowedCurrencies: List<String>
        get() {
            val list = options?.currencies
            return if (!list.isNullOrEmpty()) list.map { it.uppercase() } else listOf("NGN")
        }
    val chargeCurrency: String
        get() = BagMarkets.chargeCurrency(displayCurrency, countryInfo, allowedCurrencies)
    val methods: List<BagPaymentMethod>
        get() = BagMarkets.paymentMethods(country, chargeCurrency, provider)
    val effectiveMethod: BagPaymentMethod
        get() {
            val list = methods
            return if (method in list) method else (list.firstOrNull() ?: BagPaymentMethod.Card)
        }

    /** The delivery city for quotes: the address's once typed, else the one saved for the bag. */
    val quoteCity: String?
        get() {
            val c = city.trim()
            return if (c.isEmpty()) BagMarkets.shipToCity else c.take(60)
        }
    val isBusy: Boolean get() = phase == Phase.Starting || phase == Phase.Paying || phase == Phase.Confirming

    /** The cart priced in the charge currency (from the quote read). */
    val cart: Cart? get() = quotes.cart

    /** The buyer service fee (and any VAT) config the server charges with (defaults until it loads). */
    val chargesConfig: ChargesConfig get() = options?.charges ?: ChargesConfig.DEFAULTS

    /** The brands whose parcel is priced by a live courier (GET /api/cart marks them pending). */
    val courierBrandIds: List<String>
        get() {
            val cart = cart ?: return emptyList()
            return cart.groups.map { it.brandId }.filter { quotes.quote(it)?.courierPending == true }
        }

    /** A brand's quote: the live courier one once it answers this address, else the cart's. */
    fun quote(brandId: String): BagGroupQuote? {
        val q = courierQuotes[brandId]
        if (q != null) {
            val key = courierKey
            if (key != null && key == courierLoadedKey) return q
        }
        return quotes.quote(brandId)
    }

    fun option(brandId: String): BagQuoteOption? = quote(brandId)?.option(choiceKey(brandId))

    /**
     * The option key a brand is priced with: the shopper's own pick for it, else (2+ brands) the
     * order-level Standard / Express pick, else null (the quote's default).
     */
    fun choiceKey(brandId: String): String? {
        choices[brandId]?.let { return it }
        val cart = cart ?: return null
        if (cart.groups.size < 2) return null
        val q = quote(brandId) ?: return null
        if (q.unavailable) return null
        return DeliveryPlan.pick(orderDelivery, q.options)?.optionKey
    }

    /** [key] is the option's key ([BagQuoteOption.optionKey]), or a service: a shopper's own pick ("Choose per brand"). */
    fun choose(brandId: String, key: String) {
        choices = choices + (brandId to key)
    }

    // region Delivery for the whole order (2+ brands, DeliveryPlan.kt)

    /** The order-level choice the brands follow unless picked per brand: Standard by default. */
    var orderDelivery by mutableStateOf(DeliveryPlan.Preference.Cheapest)
        private set

    /** "Choose per brand" is open (collapsed by default). */
    var perBrandOpen by mutableStateOf(false)

    /** Standard / Express for every brand: per-brand picks are let go. */
    fun chooseOrderDelivery(preference: DeliveryPlan.Preference) {
        orderDelivery = preference
        choices = emptyMap()
    }

    /** Every brand's parcel with what the checkout prices for it now. */
    val deliveryBrands: List<DeliveryPlan.Brand>
        get() {
            val cart = cart ?: return emptyList()
            return cart.groups.map { g ->
                val q = quote(g.brandId)
                val blocked = q?.unavailable ?: true
                DeliveryPlan.Brand(
                    brandId = g.brandId,
                    name = brandName(g),
                    options = if (blocked) emptyList() else q?.options.orEmpty(),
                    chosen = if (blocked) null else q?.option(choiceKey(g.brandId)),
                    // The courier's answer and the cart's quote both carry `brand.originCity`.
                    fromCity = q?.originCity ?: quotes.quote(g.brandId)?.originCity,
                )
            }
        }

    /**
     * A brand whose own block shows even while "Choose per brand" is closed: the courier is waiting /
     * asking / failed, it doesn't ship here, or the courier left only store pickup.
     */
    fun deliveryNeedsAttention(brandId: String): Boolean {
        when (courierState(brandId)) {
            BagCourierState.WaitingForAddress, BagCourierState.Loading, is BagCourierState.Failed -> return true
            else -> Unit
        }
        val q = quote(brandId) ?: return true
        if (q.unavailable || option(brandId) == null) return true
        return q.shipsByCourier && !q.reason.isNullOrEmpty()
    }

    // endregion

    /** Where a courier brand's prices are (the same for every courier brand in the bag). */
    fun courierState(brandId: String): BagCourierState {
        if (brandId !in courierBrandIds) return BagCourierState.NotCourier
        val key = courierKey ?: return BagCourierState.WaitingForAddress
        if (key == courierLoadedKey && courierQuotes[brandId] != null) return BagCourierState.Ready
        if (courierLoading) return BagCourierState.Loading
        courierError?.let { return BagCourierState.Failed(it.message) }
        return BagCourierState.Loading
    }

    /** Shipping across brands, or null until every brand has an option. */
    val shippingMinor: Int?
        get() {
            val cart = cart ?: return null
            if (cart.groups.isEmpty()) return null
            var sum = 0
            for (g in cart.groups) {
                val q = quote(g.brandId) ?: return null
                if (q.unavailable) return null
                val o = q.option(choiceKey(g.brandId)) ?: return null
                sum += o.chargedMinor
            }
            return sum
        }

    /**
     * The pieces after any promo code, delivery (0 until known: it's pass-through), the service fee
     * on those pieces and any VAT, priced like the server (src/lib/charges.ts).
     */
    val charges: ChargeBreakdown?
        get() {
            val cart = cart ?: return null
            val items = cart.subtotalMinor - discountMinor
            return Charges.compute(items.toLong(), (shippingMinor ?: 0).toLong(), cart.currency, country, chargesConfig)
        }

    /** The pieces after any promo code + delivery + service fee + any VAT: the `expectedTotalMinor` Pay sends. Null until shipping is known. */
    val totalMinor: Int?
        get() {
            if (shippingMinor == null) return null
            return charges?.totalMinor?.toInt()
        }

    /** Any courier brand still waiting for its price (no address yet, or the courier is answering). */
    val shippingAfterAddress: Boolean
        get() = courierBrandIds.any {
            val state = courierState(it)
            state == BagCourierState.WaitingForAddress || state == BagCourierState.Loading
        }

    /** Why Pay can't go yet because of shipping or the cart (the website's shippingBlock). */
    val shippingBlock: String? get() = shippingBlockReason?.message

    /** The same, as a reason: its full message (above the Pay slider after a try) and the short line the locked slider carries. */
    val shippingBlockReason: CheckoutShippingBlock?
        get() {
            val cart = cart ?: return if (quotes.error != null) CheckoutShippingBlock.QuoteFailed else CheckoutShippingBlock.Calculating
            if (cart.lines.any { it.isUnavailable }) {
                return CheckoutShippingBlock.UnavailablePieces
            }
            for (g in cart.groups) {
                val brand = brandName(g)
                when (courierState(g.brandId)) {
                    BagCourierState.WaitingForAddress -> return CheckoutShippingBlock.CourierNeedsAddress(brand)
                    BagCourierState.Loading -> return CheckoutShippingBlock.CourierLoading(brand)
                    is BagCourierState.Failed -> return CheckoutShippingBlock.CourierFailed(brand)
                    BagCourierState.NotCourier, BagCourierState.Ready -> Unit
                }
                val q = quote(g.brandId) ?: return CheckoutShippingBlock.NotReady
                if (q.unavailable || q.option(choiceKey(g.brandId)) == null) {
                    if (q.shipsByCourier) return CheckoutShippingBlock.CourierNotPriced(brand, q.reason)
                    return CheckoutShippingBlock.BrandGap(brand, brandGapMessage(brand))
                }
            }
            return null
        }

    /** What the pay bar shows now ([PayBarState], pure): the slider with the total, locked with what's missing, working, or done. */
    val payBarState: PayBarState
        get() = PayBarState.make(
            phase = phase,
            paymentsClosed = paymentsClosed,
            optionsReady = optionsReady,
            shippingBlock = shippingBlockReason,
            totalMinor = totalMinor,
            currency = cart?.currency ?: chargeCurrency,
            missingFields = localErrors.keys,
        )

    /** How far down the page the shopper is, for the funnel ([CheckoutFunnel.reached]). */
    val stepsReached: List<FunnelStep>
        get() = CheckoutFunnel.reached(localErrors.keys, deliveryPriced = shippingBlockReason == null, canPay = payBarState.isReady)

    fun brandName(group: CartGroup): String {
        cart?.lines(group)?.firstOrNull { !it.brandName.isNullOrEmpty() }?.brandName?.let { return it }
        val q = quote(group.brandId)
        if (q != null && q.brandName.isNotEmpty()) return q.brandName
        return "This brand"
    }

    /** "Payments here are taken in NGN for now…" when the checkout charges in another currency. */
    val currencyNotice: String?
        get() {
            if (!optionsReady) return null
            val charge = chargeCurrency
            val display = displayCurrency.uppercase()
            if (charge == display) return null
            val chargeable = listOf("NGN", "GHS", "ZAR", "KES", "USD")
            if (display in chargeable) {
                return "Payments here are taken in ${list(allowedCurrencies)} for now, so you'll be charged in $charge. Every price in this checkout is shown in $charge."
            }
            return "$providerName can't charge in $display, so you'll be charged in $charge. Every price in this checkout is shown in $charge."
        }

    private fun list(items: List<String>): String {
        if (items.size <= 1) return items.firstOrNull().orEmpty()
        return items.dropLast(1).joinToString(", ") + " and " + items.last()
    }

    // endregion

    // region Validation (rules.ts validateContact / validateAddress)

    val localErrors: Map<String, String>
        get() {
            val rules = countryInfo
            val e = mutableMapOf<String, String>()
            if (name.trim().length < 2) e["name"] = "Enter your full name."
            val p = phone.trim()
            if (p.isEmpty()) {
                e["phone"] = "Enter a phone number so couriers can reach you."
            } else if (BagMarkets.parsePhone(p, rules) == null) {
                e["phone"] = "Enter a ${rules.name} number, for example ${rules.phoneExample}."
            }
            if (line1.trim().length < 3) e["line1"] = "Enter the street address."
            if (city.trim().length < 2) e["city"] = "Enter the city or town."
            if (rules.regionRequired) {
                val r = region.trim()
                val opts = rules.regionOptions
                val valid = if (opts != null) r in opts else r.length >= 2
                if (!valid) {
                    e["region"] = if (opts != null) "Choose a ${rules.regionLabel.lowercase()}." else "Enter the ${rules.regionLabel.lowercase()}."
                }
            }
            val pc = postcode.trim()
            if (pc.isEmpty()) {
                if (rules.postcodeRequired) e["postcode"] = "Enter the ${rules.postcodeLabel.lowercase()}."
            } else if (!BagMarkets.postcodeMatches(pc, rules)) {
                e["postcode"] = "Check the ${rules.postcodeLabel.lowercase()}, for example ${rules.postcodeExample}."
            }
            return e
        }

    /** The message to show under a field (local rules after the first attempt, else the server's). */
    fun error(key: String): String? {
        if (attempted) localErrors[key]?.let { return it }
        return serverFieldErrors[key]
    }

    /** Drops the coordinates once the address is no longer the place they were taken. */
    private fun dropStaleCoords() {
        if (lat == null && lng == null) return
        if (!AddressLocate.keepsCoords(geoCity, cityValue, line1Value)) clearCoords()
    }

    private fun clearCoords() {
        lat = null
        lng = null
        geoCity = null
    }

    /**
     * "Use my current location": fills the empty address fields only and keeps the coordinates for
     * the courier when the city is the found one. Returns what to say.
     */
    fun fillFromLocation(fix: GeoFix): LocateFill {
        val result = AddressLocate.fillCheckout(fix, countryInfo, line1, city, region, postcode, area = deliveryCountries)
        if (result is LocateFill.Filled) {
            result.values["line1"]?.let { line1Value = it }
            result.values["city"]?.let { cityValue = it }
            result.values["region"]?.let { region = it }
            result.values["postcode"]?.let { postcode = it }
            if (result.keepsCoords) {
                lat = fix.lat
                lng = fix.lng
                geoCity = result.geoCity
            } else {
                clearCoords()
            }
        }
        return result
    }

    fun changeCountry(code: String) {
        if (code == country || !DeliveryArea.deliversTo(code, deliveryCountries)) return
        clearCoords()
        country = code
        region = ""
        postcode = ""
        BagMarkets.shipTo = code
    }

    // endregion

    // region Loading

    suspend fun loadOptions() {
        try {
            val loaded = api.get<BagCheckoutOptions>("/api/checkout/options")
            options = loaded
            BagCheckoutOptions.cached = loaded
            optionsFailed = false
            // The area may differ from what checkout started with: keep the country inside it.
            val inArea = DeliveryArea.checkoutCountry(country, loaded.area)
            if (inArea != country) {
                clearCoords()
                country = inArea
                region = ""
                postcode = ""
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e is APIError && e.isCancelled) return
            optionsFailed = true
        }
    }

    suspend fun loadQuotes() {
        val started = clock()
        quotes.load(chargeCurrency, country, quoteCity)
        CheckoutFunnel.quoted(funnel, clock() - started, quotes.error)
    }

    // endregion

    // region Promo codes

    /** The codes on this checkout, each once. What each one saves is in [promos]. */
    var promoCodes by mutableStateOf(BagPromoCheck.kept)
        private set
    /** What the codes take off, as the server last said, and the bag ([promoKey]) it said it about. */
    private var promoAnswer by mutableStateOf<List<BagPromoCheck.Applied>>(emptyList())
    private var promoPricedFor by mutableStateOf<String?>(null)
    /** Why the codes couldn't be priced the last time they were asked about. */
    private var promoFailure by mutableStateOf<APIError?>(null)
    /** The codes are being asked about. */
    var promoChecking by mutableStateOf(false)
        private set
    /** This server has promo codes: false hides the line, null until it is known. */
    var promoSupported by mutableStateOf(if (BagPromoCheck.isKnown) true else null)
        private set
    /** The field is open ("Add promo code" was tapped, or a code was refused). */
    var promoOpen by mutableStateOf(false)
        private set
    /** What is typed in the field: only what a code can be made of. */
    var promoInput by mutableStateOf("")
        private set
    /** Why the last code doesn't count, under the field. */
    var promoError by mutableStateOf<String?>(null)
        private set
    /** The code just typed is being checked. */
    var promoApplying by mutableStateOf(false)
        private set
    /** The newest request wins: an older answer, or one for a code since removed, is dropped. */
    private var promoRun = 0

    /** What the codes take off this bag, one entry per brand at most. Empty until they are priced for it. */
    val promos: List<BagPromoCheck.Applied> get() = if (promoPricedFor == promoKey) promoAnswer else emptyList()

    /**
     * There are codes, but not what they take off this bag: no answer yet, or none could be had. The
     * order isn't placed like this (website: `pending` in use-promo-codes.ts).
     */
    val promosPending: Boolean get() = promoCodes.isNotEmpty() && promoPricedFor != promoKey

    /** The codes couldn't be priced: said under their rows, with Retry. Not when signed out: Pay asks them to sign in. */
    val promosUnchecked: Boolean
        get() = promosPending && !promoChecking && promoFailure?.isUnauthorized == false

    /** A row per code under the subtotal; without an amount until it is priced for this bag. */
    val promoRows: List<BagPromoCheck.Row> get() = BagPromoCheck.rows(promoCodes, if (promosPending) null else promos)

    /** What the codes take off the pieces: never more than the pieces. */
    val discountMinor: Int
        get() = promos.sumOf { it.discountMinor }.coerceIn(0, maxOf(0, cart?.subtotalMinor ?: 0))

    /** "Add promo code" (or the field) shows while a brand in the bag has no code yet. */
    val showsPromoEntry: Boolean
        get() {
            val used = if (promosPending) promoCodes.size else promos.size
            return promoSupported == true && used < minOf(PromoCodes.MAX_PER_CHECKOUT, cart?.groups?.size ?: 0)
        }

    /** A code typed but never applied, that hasn't been refused either. */
    private val waitingPromo: String?
        get() = promoInput.takeIf { showsPromoEntry && promoOpen && promoError == null && it.isNotEmpty() }

    /** The bag and currency the codes are priced for (null until the cart loads). */
    val promoKey: String?
        get() {
            val cart = cart ?: return null
            return cart.currency + "|" + cart.lines.joinToString(",") { "${it.variantId}:${it.qty}:${it.lineMinor}" }
        }

    fun openPromo() {
        promoOpen = true
    }

    fun typePromo(text: String) {
        promoInput = PromoCodes.clean(text)
        promoError = null
    }

    fun applyPromo() {
        viewModelScope.launch { applyPromoNow() }
    }

    internal suspend fun applyPromoNow() {
        val code = promoInput
        if (code.isEmpty() || promoApplying || isBusy) return
        if (promos.any { it.code.equals(code, ignoreCase = true) }) {
            closePromo()
            return
        }
        if (code.length < PromoCodes.MIN_LENGTH) {
            promoError = PROMO_UNKNOWN
            return
        }
        promoApplying = true
        try {
            checkPromos(typed = code)
        } finally {
            promoApplying = false
        }
    }

    fun removePromo(code: String) {
        // An answer still on its way would put it back.
        promoRun += 1
        promoChecking = false
        promoFailure = null
        promoAnswer = promoAnswer.filterNot { it.code == code }
        keepPromos(promoCodes - code)
        // The answer let go above may have been about the ones that stay.
        if (promosPending) checkPromosAgain()
    }

    /** Retry, when the codes couldn't be checked. */
    fun checkPromosAgain() {
        viewModelScope.launch { checkPromos() }
    }

    /** Each once and in a fixed order: they are part of what the attempt key stands for. */
    private fun keepPromos(codes: List<String>) {
        promoCodes = codes.distinct().sorted()
        BagPromoCheck.kept = promoCodes
    }

    private fun closePromo() {
        promoOpen = false
        promoInput = ""
        promoError = null
    }

    /**
     * After the bag loads or changes: finds out once whether this server has promo codes, then
     * prices the codes in use again (a code that no longer counts goes, with its reason under the field).
     */
    suspend fun refreshPromos() {
        if (promoKey == null) return
        if (promoSupported == null) lookForPromos()
        if (promoSupported == true && promosPending) checkPromos()
    }

    private suspend fun lookForPromos() {
        val status = try {
            api.send(HTTPMethod.GET, "/api/checkout/promo")
            200
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            (e as? APIError)?.status ?: 0
        }
        promoSupported = BagPromoCheck.isThere(status) ?: return
        if (promoSupported == true) BagPromoCheck.isKnown = true
    }

    /** Previews and screenshots: the line as it looks with these answers, without a server. */
    internal fun previewPromos(applied: List<BagPromoCheck.Applied> = emptyList(), typed: String? = null, error: String? = null, unchecked: List<String> = emptyList()) {
        promoSupported = true
        promoAnswer = applied
        promoCodes = (applied.map { it.code } + unchecked).distinct().sorted()
        promoPricedFor = if (unchecked.isEmpty()) promoKey else null
        promoFailure = if (unchecked.isEmpty()) null else APIError.network(java.io.IOException())
        promoOpen = typed != null
        promoInput = typed.orEmpty()
        promoError = error
    }

    /** POST /api/checkout/promo: the codes in use, with the one just entered ([typed]). */
    private suspend fun checkPromos(typed: String? = null) {
        val codes = (promoCodes + listOfNotNull(typed)).distinct()
        if (codes.isEmpty()) return
        promoRun += 1
        val run = promoRun
        val key = promoKey
        promoChecking = true
        promoFailure = null
        try {
            val answer = api.post<BagPromoCheck>("/api/checkout/promo", body = BagPromoBody(chargeCurrency, codes))
            if (run != promoRun) return
            BagPromoCheck.isKnown = true
            promoSupported = true
            promoAnswer = answer.applied
            promoPricedFor = key
            keepPromos(answer.applied.map { it.code })
            // A better code for the same brand takes the place of the one in use: nothing to explain.
            if (typed != null && answer.applied.any { it.code.equals(typed, ignoreCase = true) }) {
                closePromo()
                return
            }
            val refused = answer.refused.firstOrNull { it.code.equals(typed, ignoreCase = true) } ?: answer.refused.firstOrNull()
            if (refused != null) {
                promoInput = PromoCodes.clean(refused.code)
                promoError = refused.message.ifBlank { PROMO_UNKNOWN }
                promoOpen = true
            } else if (typed != null) {
                promoError = PROMO_UNKNOWN
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val error = if (e is APIError) e else APIError.network(e)
            if (error.isCancelled || run != promoRun) return
            // The codes in use stay on. Priced for this bag, the server checks them again when the order
            // is placed; not priced yet, Pay asks again first ([promosPending]).
            promoFailure = error
            if (BagPromoCheck.isMissing(error.status)) {
                promoSupported = false
                promoAnswer = emptyList()
                keepPromos(emptyList())
                closePromo()
            } else if (typed != null) {
                promoError = error.message
            }
        } finally {
            if (run == promoRun) promoChecking = false
        }
    }

    /**
     * Right before paying, the codes are priced once more, with one typed but never applied. Null
     * when the order can go ahead, at the total the shopper slid for; else what to say instead.
     */
    private suspend fun promoProblem(total: Int, typed: String?): String? {
        val before = promoCodes
        val wasPending = promosPending
        checkPromos(typed)
        if (typed != null) promoError?.let { return it }
        if (promosPending) {
            val failure = promoFailure ?: return PromoCodes.CHECKING
            if (!failure.isUnauthorized) return PromoCodes.UNCHECKED
            needsSignIn = true
            return SIGN_IN_AGAIN
        }
        val reason = if (promoCodes.containsAll(before)) null else promoError
        // One that had no price yet and doesn't work leaves the total as it was: it is still said first.
        if (totalMinor == total && !(wasPending && reason != null)) return null
        return reason ?: "The total changed. Check it and slide to pay again."
    }

    // endregion

    // region Live courier quotes

    /**
     * The delivery address as Pay sends it (`shipTo`); null until contact and address pass the local
     * rules (with a phone: no phone, no courier rates).
     */
    val shipToValue: BagStartCheckoutBody.ShipTo?
        get() = if (localErrors.isEmpty()) makeShipTo() else null

    private fun makeShipTo(): BagStartCheckoutBody.ShipTo {
        val rules = countryInfo
        val phoneValue = BagMarkets.parsePhone(phone, rules) ?: phone.trim()
        val street = listOf(line1, line2).map { it.trim() }.filter { it.isNotEmpty() }.joinToString(", ")
        val pc = postcode.trim().uppercase()
        return BagStartCheckoutBody.ShipTo(
            name = name.trim().take(80),
            line1 = street.take(120),
            city = BagMarkets.cityLine(city, region).take(60),
            postalCode = if (pc.isEmpty()) null else pc.take(20),
            country = country,
            phone = phoneValue.ifEmpty { null },
            lat = if (lat != null && lng != null) lat else null,
            lng = if (lat != null && lng != null) lng else null,
        )
    }

    /** The live courier quote request for the courier brands and this address (null: nothing to ask). */
    val courierRequest: BagShippingQuoteBody?
        get() {
            val cart = cart ?: return null
            if (quotes.loadedKey == null) return null
            val ids = courierBrandIds
            if (ids.isEmpty()) return null
            val shipTo = shipToValue ?: return null
            val phone = shipTo.phone
            if (phone == null || phone.length < 6) return null
            val groups = cart.groups.filter { it.brandId in ids }.mapNotNull { g ->
                val lines = cart.lines(g).mapNotNull { l ->
                    val productId = l.productId
                    if (productId == null || l.isUnavailable) null else BagShippingQuoteBody.Line(productId, l.variantId, l.qty.coerceIn(1, 20))
                }
                if (lines.isEmpty()) null else BagShippingQuoteBody.Group(g.brandId, lines)
            }
            if (groups.isEmpty()) return null
            val address = BagShippingQuoteBody.Address(name = shipTo.name, phone = phone, line1 = shipTo.line1, city = shipTo.city, postcode = shipTo.postalCode, lat = shipTo.lat, lng = shipTo.lng)
            return BagShippingQuoteBody(to = country, city = quoteCity, currency = chargeCurrency, groups = groups, address = address)
        }

    /** Identifies [courierRequest] (null when there's none): the courier quotes count only for it. */
    val courierKey: String?
        get() {
            val body = courierRequest ?: return null
            return runCatching { YardJson.encodeToString(BagShippingQuoteBody.serializer(), body) }.getOrNull()
        }

    /**
     * Asks the courier for this address (POST /api/shipping/quote with `address`). Without a request
     * (no courier brand, or the address isn't complete) the old answer is dropped.
     */
    suspend fun loadCourierQuotes() {
        val body = courierRequest
        val key = courierKey
        if (body == null || key == null) {
            courierQuotes = emptyMap()
            courierLoadedKey = null
            courierError = null
            return
        }
        courierLoading = true
        courierError = null
        val started = clock()
        try {
            val answer = api.post<BagShippingQuoteResponse>("/api/shipping/quote", body = body)
            val map = answer.groups.map { it.normalized() }.associateBy { it.brandId }
            // The address or bag changed while this was in flight: a newer request follows.
            if (courierKey != key) return
            courierQuotes = map
            courierLoadedKey = key
            CheckoutFunnel.quoted(funnel, clock() - started, null)
            // A chosen option the courier no longer offers falls back to the default (store pickup when it's all there is).
            var next = choices
            for ((brandId, q) in map) {
                val picked = next[brandId] ?: continue
                if (q.options.none { it.available && it.optionKey == picked }) next = next - brandId
            }
            choices = next
        } catch (e: CancellationException) {
            throw e
        } catch (e: APIError) {
            if (!e.isCancelled) courierError = e
            CheckoutFunnel.quoted(funnel, clock() - started, e)
        } catch (e: Exception) {
            val error = APIError.network(e)
            courierError = error
            CheckoutFunnel.quoted(funnel, clock() - started, error)
        } finally {
            courierLoading = false
        }
    }

    /** The cart's quotes, then the courier's for the address (after a "prices changed" answer). */
    suspend fun reloadAllQuotes() {
        loadQuotes()
        loadCourierQuotes()
    }

    // endregion

    // region Pay

    fun pay() {
        viewModelScope.launch { payNow() }
    }

    /** Pay's checks, in order: what to show when a payment can't start yet, or null. */
    private val payProblem: String?
        get() {
            if (localErrors.isNotEmpty()) return "Check the highlighted details."
            if (paymentsClosed) return BagCheckoutOptions.OFF_MESSAGE
            if (!optionsReady) return "Still loading payment options. Try again in a moment."
            shippingBlock?.let { return it }
            if (cart == null || totalMinor == null) return "Shipping isn't ready for every brand yet."
            return null
        }

    /**
     * The locked Pay slider was tapped: run Pay's checks without starting a payment. Every field's
     * error shows from now on and the message is the one Pay would show.
     */
    fun revealPayProblems() {
        if (isBusy) return
        notice = null
        attempted = true
        placeError = payProblem
    }

    /** The part of the page holding the first thing to fix (after [revealPayProblems]), or null. */
    val firstPayProblemPart: CheckoutPart?
        get() {
            val errors = localErrors
            if ("name" in errors || "phone" in errors) return CheckoutPart.Contact
            if (errors.isNotEmpty()) return CheckoutPart.Address
            if (shippingBlockReason != null) return CheckoutPart.Shipping
            return null
        }

    private suspend fun payNow() {
        if (isBusy) return
        placeError = null
        notice = null
        attempted = true
        serverFieldErrors = emptyMap()
        payProblem?.let {
            placeError = it
            return
        }
        val cart = cart
        val total = totalMinor
        if (cart == null || total == null) {
            placeError = "Shipping isn't ready for every brand yet."
            return
        }
        CheckoutDraft(name, phone, line1, line2, city, region, postcode, country).save()
        BagMarkets.shipToCity = city

        // One key per attempt: the same details (and method) reuse it, so a retry returns the same
        // checkout; anything else that changed gets a fresh key (the server would refuse the old one).
        val chosen = effectiveMethod
        var body = startBody(cart)
        fun isNewAttempt() = idempotencyKey == null || signature(body) != keySignature || keyMethod != chosen

        phase = Phase.Starting
        // A retry of the same checkout has its promo codes taken already: only a new one asks again,
        // or codes that have no price yet.
        val typedCode = waitingPromo
        if (typedCode != null || promosPending || (promoCodes.isNotEmpty() && isNewAttempt())) {
            val problem = try {
                promoProblem(total, typedCode)
            } catch (e: CancellationException) {
                phase = Phase.Idle
                throw e
            }
            if (problem != null) {
                placeError = problem
                phase = Phase.Idle
                return
            }
            body = startBody(cart)
        }
        if (isNewAttempt()) {
            idempotencyKey = UUID.randomUUID().toString().lowercase()
            keySignature = signature(body)
            keyMethod = chosen
        }
        body = body.copy(
            idempotencyKey = idempotencyKey ?: UUID.randomUUID().toString().lowercase(),
            expectedTotalMinor = total,
            paymentMethod = chosen.rawValue,
        )

        try {
            val checkout = api.post<BagCheckout>("/api/checkout", body = body)
            handleStarted(checkout)
        } catch (e: CancellationException) {
            phase = Phase.Idle
            throw e
        } catch (e: APIError) {
            phase = Phase.Idle
            handleStartError(e)
        } catch (e: Exception) {
            phase = Phase.Idle
            CheckoutFunnel.orderFailed(funnel, FunnelCodes.of(e))
            placeError = "Your order wasn't placed. Nothing was charged. Try again."
        }
    }

    /** POST /api/checkout's body, without the key, total and method (those don't make it another checkout). */
    private fun startBody(cart: Cart) = BagStartCheckoutBody(
        idempotencyKey = "",
        currency = chargeCurrency,
        shipTo = makeShipTo(),
        shipping = cart.groups.mapNotNull { g -> option(g.brandId)?.let { BagStartCheckoutBody.Choice.of(g.brandId, it) } },
        promoCodes = promoCodes.ifEmpty { null },
    )

    private fun signature(body: BagStartCheckoutBody): String? = runCatching { YardJson.encodeToString(BagStartCheckoutBody.serializer(), body) }.getOrNull()

    private fun handleStartError(e: APIError) {
        if (e.isCancelled) return
        CheckoutFunnel.orderFailed(funnel, FunnelCodes.of(e))
        if (e.isUnauthorized) {
            placeError = SIGN_IN_AGAIN
            needsSignIn = true
            return
        }
        if (e.isConflict) {
            // Prices, delivery or a promo code changed: the message says which; everything is read again.
            placeError = e.message
            viewModelScope.launch {
                reloadAllQuotes()
                checkPromos()
            }
            return
        }
        if (e.status == 400 && e.fields.keys.any { it.startsWith("shipping.") }) {
            placeError = "Your cart changed since you last looked. Check it and place your order again."
            viewModelScope.launch { reloadAllQuotes() }
            return
        }
        if (e.status == 0) {
            placeError = "Couldn't reach Yard. Nothing was placed."
            return
        }
        val mapped = mutableMapOf<String, String>()
        for ((k, v) in e.fields) {
            if (!k.startsWith("shipTo.")) continue
            var key = k.removePrefix("shipTo.")
            if (key == "postalCode") key = "postcode"
            mapped[key] = v
        }
        serverFieldErrors = mapped
        placeError = if (e.status == 503) {
            e.message
        } else {
            val m = if (e.message.endsWith(".")) e.message.dropLast(1) else e.message
            "$m. Nothing was placed."
        }
    }

    private fun handleStarted(checkout: BagCheckout) {
        // An earlier checkout's status stays on offer until the server answers about this one.
        pendingCheckoutId = null
        if (checkout.isSettled) {
            finish(checkout.id)
            return
        }
        when (checkout.status) {
            "failed" -> {
                phase = Phase.Idle
                idempotencyKey = null
                CheckoutFunnel.orderFailed(funnel, CheckoutFunnel.PAYMENT_FAILED)
                placeError = checkout.failureReason ?: "The payment didn't go through. Nothing was charged. Try again."
                return
            }
            "expired" -> {
                phase = Phase.Idle
                idempotencyKey = null
                CheckoutFunnel.orderFailed(funnel, CheckoutFunnel.PAYMENT_EXPIRED)
                placeError = "This checkout expired before payment. Nothing was charged. Place your order again."
                return
            }
        }
        val url = checkout.paymentUrl
        if (url != null) {
            phase = Phase.Paying
            launchedPageId = null
            paymentPage = BagPaymentPage(checkout.id, url)
            startPolling(checkout.id, whilePaying = true)
            return
        }
        if (checkout.payment?.stub == true) {
            // Nothing is charged with the stub provider: the confirmation says so.
            notice = checkout.payment.message
            finish(checkout.id)
            return
        }
        phase = Phase.Idle
        CheckoutFunnel.orderFailed(funnel, CheckoutFunnel.NO_PAYMENT_PAGE)
        placeError = checkout.payment?.message ?: "We couldn't reach the payment provider. Nothing was charged. Try again."
    }

    /** Android: the Custom Tab for [pageId] was opened. */
    fun paymentPageLaunched(pageId: String) {
        launchedPageId = pageId
    }

    /** The shopper came back from the payment page (iOS: tapped Done). */
    fun paymentPageClosed() {
        val page = paymentPage ?: lastPage ?: return
        paymentPage = null
        if (phase != Phase.Paying) return
        phase = Phase.Confirming
        startPolling(page.checkoutId, whilePaying = false)
    }

    private fun startPolling(checkoutId: String, whilePaying: Boolean) {
        pollJob?.cancel()
        paymentPage?.let { lastPage = it }
        pollJob = viewModelScope.launch { poll(checkoutId, whilePaying) }
    }

    private suspend fun poll(checkoutId: String, whilePaying: Boolean) {
        var round = 0
        // While the page is open: every 3 s, asking the provider every 5th round. After it closes:
        // ask right away, then every 2 s for about 30 s.
        val limit = if (whilePaying) Int.MAX_VALUE else 15
        while (round < limit) {
            if (!currentCoroutineIsActive()) return
            val verify = if (whilePaying) round % 5 == 4 else round % 3 == 0
            val checkout = try {
                fetch(checkoutId, verify)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                null
            }
            if (checkout != null) {
                if (!currentCoroutineIsActive()) return
                if (checkout.isSettled) {
                    paymentPage = null
                    finish(checkout.id)
                    return
                }
                if (checkout.status == "failed" || checkout.status == "expired") {
                    paymentPage = null
                    phase = Phase.Idle
                    idempotencyKey = null
                    CheckoutFunnel.orderFailed(
                        funnel,
                        if (checkout.status == "expired") CheckoutFunnel.PAYMENT_EXPIRED else CheckoutFunnel.PAYMENT_FAILED,
                    )
                    placeError = if (checkout.status == "expired") {
                        "This checkout expired before payment. Nothing was charged. Place your order again."
                    } else {
                        checkout.failureReason ?: "The payment didn't go through. Nothing was charged. Try again."
                    }
                    return
                }
                if (!whilePaying && checkout.payment?.providerStatus == "abandoned") {
                    phase = Phase.Idle
                    notice = "You left the payment page before paying. Nothing was charged. Slide to pay to go back to it."
                    return
                }
            }
            round += 1
            delay(if (whilePaying) 3_000L else 2_000L)
        }
        if (!currentCoroutineIsActive()) return
        phase = Phase.Idle
        pendingCheckoutId = checkoutId
        notice = "We're still waiting for $providerName to confirm your payment. If you paid, your order updates shortly."
    }

    private suspend fun currentCoroutineIsActive(): Boolean = kotlin.coroutines.coroutineContext.isActive

    private suspend fun fetch(checkoutId: String, verify: Boolean): BagCheckout {
        val path = "/api/checkout/${Config.encodePath(checkoutId)}"
        return if (verify) api.post<BagCheckout>("$path/verify") else api.get<BagCheckout>(path)
    }

    private fun finish(checkoutId: String) {
        pollJob?.cancel()
        pollJob = null
        idempotencyKey = null
        BagPromoCheck.kept = emptyList()
        phase = Phase.Done
        CheckoutFunnel.placed(funnel)
        completedCheckoutId = checkoutId
    }

    fun cancelPolling() {
        pollJob?.cancel()
        pollJob = null
    }

    override fun onCleared() {
        cancelPolling()
        super.onCleared()
    }

    // endregion

    private companion object {
        /** The server's words for a code no brand in the bag has. */
        const val PROMO_UNKNOWN = "That code doesn't work for the shops in your cart."
        private const val SIGN_IN_AGAIN = "Sign in again to continue with your order."
    }
}

/** The delivery details, kept on the device so the next checkout starts filled in. */
@Serializable
data class CheckoutDraft(
    val name: String = "",
    val phone: String = "",
    val line1: String = "",
    val line2: String = "",
    val city: String = "",
    val region: String = "",
    val postcode: String = "",
    val country: String = "NG",
) {
    fun save() {
        val raw = runCatching { YardJson.encodeToString(serializer(), this) }.getOrNull() ?: return
        Config.preferences?.edit()?.putString(KEY, raw)?.apply()
    }

    companion object {
        private const val KEY = "yard.checkout.draft"

        fun load(): CheckoutDraft? {
            val raw = Config.preferences?.getString(KEY, null) ?: return null
            return runCatching { YardJson.decodeFromString(serializer(), raw) }.getOrNull()
        }

        fun clear() {
            Config.preferences?.edit()?.remove(KEY)?.apply()
        }
    }
}

/** Why Pay can't go yet because of shipping or the cart ([CheckoutModel.shippingBlockReason]). Mirrors `CheckoutShippingBlock` (iOS). */
sealed interface CheckoutShippingBlock {
    data object Calculating : CheckoutShippingBlock
    data object QuoteFailed : CheckoutShippingBlock
    data object UnavailablePieces : CheckoutShippingBlock
    data class CourierNeedsAddress(val brand: String) : CheckoutShippingBlock
    data class CourierLoading(val brand: String) : CheckoutShippingBlock
    data class CourierFailed(val brand: String) : CheckoutShippingBlock
    data object NotReady : CheckoutShippingBlock
    data class CourierNotPriced(val brand: String, val reason: String?) : CheckoutShippingBlock
    data class BrandGap(val brand: String, val text: String) : CheckoutShippingBlock

    /** The full message Pay shows (unchanged wording). */
    val message: String
        get() = when (this) {
            Calculating -> "Shipping is still being calculated."
            QuoteFailed -> "Couldn't calculate shipping. Retry to continue."
            UnavailablePieces -> "Some pieces in your bag aren't available any more. Remove them to continue."
            is CourierNeedsAddress -> "$brand ships by courier, priced once your address is in."
            is CourierLoading -> "Getting courier prices for $brand…"
            is CourierFailed -> "Couldn't get courier prices for $brand. Retry to continue."
            NotReady -> "Shipping isn't ready for every brand yet."
            is CourierNotPriced -> "$brand ships by courier. ${reason ?: "Its courier price isn't ready yet."}"
            is BrandGap -> text
        }

    /** The short line on the locked Pay slider. */
    val lockLabel: String
        get() = when (this) {
            Calculating, is CourierLoading -> "Getting delivery prices…"
            QuoteFailed, is CourierFailed -> "Couldn't get delivery prices"
            UnavailablePieces -> "Remove unavailable pieces to pay"
            is CourierNeedsAddress -> "Add your delivery address to see the total"
            NotReady, is CourierNotPriced -> "Delivery isn't priced yet"
            is BrandGap -> "$brand doesn't ship here"
        }
}

/** A part of the checkout page (scroll targets: the first problem, the pay bar's "Change"). */
enum class CheckoutPart { Contact, Address, Shipping, Payment }
