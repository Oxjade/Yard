package space.yardstore.app.features.studio

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import space.yardstore.app.core.models.MoneyFormatter
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.features.bag.AddressLocate
import space.yardstore.app.features.bag.BagMarkets
import space.yardstore.app.features.bag.GeoFix
import space.yardstore.app.features.bag.LocateFill
import java.math.BigDecimal
import java.math.RoundingMode

// Studio › Shipping (website `src/components/studio/shipping/*`, contracts `src/lib/api/contracts/shipping.ts`,
// docs/SHIPPING.md): the courier pickup address (GET/PUT /api/studio/shipping/courier) and the
// shipping profile (GET/PUT /api/studio/shipping). Pure rules here, unit-tested in StudioShippingTest.

// region Courier pickup: wire types

/** GET/PUT /api/studio/shipping/courier (`CourierSettingsDto`). */
@Serializable
data class StudioCourierSettings(
    /** A courier aggregator is connected on this deployment. */
    val available: Boolean = false,
    val provider: Provider? = null,
    /** Courier rates are offered only in this currency and from these countries. */
    val currency: String = "",
    val originCountries: List<String> = emptyList(),
    val settings: Saved? = null,
    /** Why shoppers don't see courier rates for this brand yet, when they don't. */
    val blocker: String? = null,
    /** ready | city_default | no_profile | no_pickup | unverified | outside_area | couriers_off. */
    val readiness: String? = null,
    /** After a save: the address was saved but couldn't be verified yet. */
    val notice: String? = null,
) {
    @Serializable
    data class Provider(val id: String = "", val label: String = "", val sandbox: Boolean = false)

    @Serializable
    data class Saved(
        val contactName: String = "",
        val phone: String = "",
        val email: String? = null,
        val address: String = "",
        val city: String = "",
        val state: String = "",
        val country: String = "",
        val parcelWeightGrams: Int = 500,
        val parcelLengthCm: Int = 30,
        val parcelWidthCm: Int = 25,
        val parcelHeightCm: Int = 10,
        val lat: Double? = null,
        val lng: Double? = null,
        val verified: Boolean = false,
        val formattedAddress: String? = null,
        val verifiedAt: String? = null,
        val updatedAt: String = "",
        /** brand | yard | link | city_default ("city_default": Yard's city pickup point's details, not the brand's). */
        val source: String? = null,
        val cityPoint: CityPoint? = null,
    )

    @Serializable
    data class CityPoint(val id: String = "", val city: String = "", val address: String = "")
}

// endregion

// region Courier pickup: the form

/** The pickup form's typed values (website `courier-pickup.tsx` `Draft`). `geoCity`: the city the coordinates belong to. */
data class CourierDraft(
    val contactName: String = "",
    val phone: String = "",
    val email: String = "",
    val address: String = "",
    val city: String = "",
    val state: String = "",
    val country: String = "NG",
    val weight: String = "0.5",
    val length: String = "30",
    val width: String = "25",
    val height: String = "10",
    val lat: Double? = null,
    val lng: Double? = null,
    val geoCity: String? = null,
)

/** How the pickup address stands, for the badge. */
enum class CourierPickupStatus(val label: String) { CityPoint("Yard's point"), Verified("Verified"), NotVerified("Not verified"), NotSet("Not set") }

object CourierPickupRules {
    /**
     * PICKUP_NAME_RE: a person's first and last name, letters (any script), spaces, apostrophes,
     * hyphens and dots; at least two words. JavaScript's `\s` under the `u` flag is every Unicode
     * space, so the space class is spelled out (Android's `\s` is ASCII only).
     */
    private const val SPACE = "[\\s\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]"
    val NAME_RE = Regex("^\\p{L}[\\p{L}'’.-]*(?:$SPACE+\\p{L}[\\p{L}'’.-]*)+$")
    const val NAME_ERROR = "Enter the contact's first and last name, letters only (e.g. Ada Okafor). Not the shop's name."
    const val NAME_HINT = "A person's first and last name, e.g. Ada Okafor. Put the shop or building in the address."
    const val EMAIL_HINT = "Leave empty to use the brand's account email."
    private val PHONE_RE = Regex("^\\+?[0-9 ()-]{6,24}$")
    private val EMAIL_RE = Regex("^\\S+@\\S+\\.\\S+$")

    /** The readiness states a pickup address fixes (the banner's FIXABLE). */
    val FIXABLE = setOf("no_pickup", "unverified", "no_profile")

    /** A trimmed contact name passes PICKUP_NAME_RE. */
    fun isValidName(name: String): Boolean = NAME_RE.matches(name.trim())

    /** The saved values as the form starts. On Yard's city point the brand starts from empty fields (the parcel stays). */
    fun toDraft(d: StudioCourierSettings?): CourierDraft {
        val saved = d?.settings
        val s = saved?.takeIf { it.source != "city_default" }
        val coords = s != null && s.lat != null && s.lng != null
        return CourierDraft(
            contactName = s?.contactName.orEmpty(),
            phone = s?.phone.orEmpty(),
            email = s?.email.orEmpty(),
            address = s?.address.orEmpty(),
            city = s?.city.orEmpty(),
            state = s?.state.orEmpty(),
            country = s?.country?.ifBlank { null } ?: d?.originCountries?.firstOrNull() ?: "NG",
            weight = if (saved != null) kgText(saved.parcelWeightGrams) else "0.5",
            length = (saved?.parcelLengthCm ?: 30).toString(),
            width = (saved?.parcelWidthCm ?: 25).toString(),
            height = (saved?.parcelHeightCm ?: 10).toString(),
            lat = if (coords) s!!.lat else null,
            lng = if (coords) s!!.lng else null,
            geoCity = if (coords) s!!.city else null,
        )
    }

    /** Grams → the kg the field shows ("0.5", "1.25", "2"). */
    fun kgText(grams: Int): String = BigDecimal(grams).divide(BigDecimal(1000)).stripTrailingZeros().toPlainString()

    /** The kg typed ("0,5" too) → whole grams (the website's `Math.round(kg * 1000)`); null when it isn't a number. */
    fun grams(kgText: String): Int? {
        val kg = kgText.trim().replace(",", ".").toBigDecimalOrNull() ?: return null
        return Math.round(kg.toDouble() * 1000).toInt()
    }

    /** What the weight field accepts while typing: digits, `.` and `,`, six characters at most. */
    fun weightInput(raw: String): String = raw.filter { it.isDigit() || it == '.' || it == ',' }.take(6)

    /** What a box-size field accepts: digits only, three at most. */
    fun dimInput(raw: String): String = raw.filter { it.isDigit() }.take(3)

    /** Drops the coordinates once the address no longer matches where they were taken. */
    fun keepCoords(d: CourierDraft): CourierDraft {
        if (d.lat == null || d.lng == null) return d
        return if (AddressLocate.keepsCoords(d.geoCity, d.city, d.address)) d else d.copy(lat = null, lng = null, geoCity = null)
    }

    /** The client-side checks (website `toBody`): field key → sentence. `dims` covers the three box fields. */
    fun validate(d: CourierDraft): Map<String, String> {
        val e = LinkedHashMap<String, String>()
        val name = d.contactName.trim()
        if (name.isEmpty()) e["contactName"] = "Add a contact name." else if (!NAME_RE.matches(name)) e["contactName"] = NAME_ERROR
        if (!PHONE_RE.matches(d.phone.trim())) e["phone"] = "Enter a phone number the courier can call."
        if (d.email.isNotBlank() && !EMAIL_RE.matches(d.email.trim())) e["email"] = "Enter an email address."
        if (d.address.trim().length < 5) e["address"] = "Add the street address."
        if (d.city.isBlank()) e["city"] = "Add the city."
        val kg = d.weight.trim().replace(",", ".").toBigDecimalOrNull()
        if (kg == null || kg < BigDecimal("0.01") || kg > BigDecimal(70)) e["parcelWeightGrams"] = "Use a weight from 0.01 to 70 kg."
        val dims = listOf(d.length, d.width, d.height).map { it.trim().toIntOrNull() }
        if (dims.any { it == null || it < 1 || it > 300 }) e["dims"] = "Use whole centimetres from 1 to 300."
        return e
    }

    /**
     * PUT /api/studio/shipping/courier (`courierSettingsBody`, strict): `state` only when typed,
     * `email` "" means the brand's account email, `lat`/`lng` both or neither. Null when [validate] fails.
     */
    fun body(d: CourierDraft): JsonObject? {
        if (validate(d).isNotEmpty()) return null
        return buildJsonObject {
            put("contactName", d.contactName.trim())
            put("phone", d.phone.trim())
            put("email", d.email.trim())
            put("address", d.address.trim())
            put("city", d.city.trim())
            d.state.trim().takeIf { it.isNotEmpty() }?.let { put("state", it) }
            put("country", d.country)
            put("parcelWeightGrams", grams(d.weight)!!)
            put("parcelLengthCm", d.length.trim().toInt())
            put("parcelWidthCm", d.width.trim().toInt())
            put("parcelHeightCm", d.height.trim().toInt())
            if (d.lat != null && d.lng != null) {
                put("lat", d.lat)
                put("lng", d.lng)
            }
        }
    }

    /** A server field (400 `fields`) → the form field that shows it. */
    fun fieldFor(serverKey: String): String = when (serverKey) {
        "parcelLengthCm", "parcelWidthCm", "parcelHeightCm" -> "dims"
        "lat", "lng" -> "address"
        else -> serverKey
    }

    /** The server's 400 fields, on the form's fields. */
    fun fieldErrors(fields: Map<String, String>): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        for ((k, v) in fields) out.putIfAbsent(fieldFor(k), v)
        return out
    }

    fun countryName(code: String): String = BagMarkets.countries.firstOrNull { it.code == code.uppercase() }?.name ?: code

    /**
     * "Use my current location" (website `CourierPickupForm` fill): a fix outside the pickup country
     * fills nothing; otherwise the empty street / city / state fill, and the coordinates go with the
     * address only when its city is the found one.
     */
    fun fill(fix: GeoFix, d: CourierDraft): Pair<CourierDraft, LocateFill> {
        val a = fix.address
        if (a.country != null && a.country != d.country) {
            return d to LocateFill.Refused("Your location is outside ${countryName(d.country)}, where couriers collect. Type the pickup address instead.")
        }
        val (values, message) = AddressLocate.fillEmpty(
            listOf(
                "address" to AddressLocate.Field("Street address", d.address, a.line1),
                "city" to AddressLocate.Field("City", d.city, a.city),
                "state" to AddressLocate.Field("State", d.state, a.region),
            ),
            a.approximate,
        )
        val next = d.copy(address = values["address"] ?: d.address, city = values["city"] ?: d.city, state = values["state"] ?: d.state)
        val samePlace = a.city == null || next.city.trim().equals(a.city.trim(), ignoreCase = true)
        val out = if (samePlace) next.copy(lat = fix.lat, lng = fix.lng, geoCity = next.city) else next
        return out to LocateFill.Filled(
            values = values,
            keepsCoords = samePlace,
            geoCity = out.city,
            message = if (samePlace) message else "$message Your location is in another city, so it isn't sent with this address.",
        )
    }

    fun status(d: StudioCourierSettings?): CourierPickupStatus {
        val s = d?.settings ?: return CourierPickupStatus.NotSet
        return when {
            s.cityPoint != null -> CourierPickupStatus.CityPoint
            s.verified -> CourierPickupStatus.Verified
            else -> CourierPickupStatus.NotVerified
        }
    }

    /** The badge's words ("Yard's Lagos point" names the city). */
    fun statusLabel(d: StudioCourierSettings?): String {
        val point = d?.settings?.cityPoint
        return if (point != null) "Yard's ${point.city} point" else status(d).label
    }

    /** The intro under "Courier pickup". */
    fun intro(d: StudioCourierSettings): String =
        if (d.available) "Shoppers paying in ${d.currency} see live courier prices at checkout. You book the pickup from the order; Yard pays the courier, and the shipping the shopper paid never counts toward your earnings."
        else "No courier service is connected on Yard yet. Save your pickup address now and it's checked when one is."

    /** The one status line under the intro (city point, blocker or the verified address), or null. */
    fun statusLine(d: StudioCourierSettings): Pair<String, Boolean>? {
        val s = d.settings
        val point = s?.cityPoint
        return when {
            point != null -> "Your deliveries start from Yard's ${point.city} pickup point (${point.address}) for now: riders collect there. Tap \"Use my current location\" at your shop and save, so riders collect from you." to false
            d.blocker != null && d.available -> d.blocker to false
            s?.verified == true && !s.formattedAddress.isNullOrBlank() -> "Couriers collect from ${s.formattedAddress}." to true
            else -> null
        }
    }

    fun saveTitle(d: StudioCourierSettings): String = if (d.available) "Save and verify pickup address" else "Save pickup address"

    /** The toast after a save (website: warning with the notice, else verified / saved). */
    fun savedMessage(r: StudioCourierSettings): Pair<String, Boolean> = when {
        !r.notice.isNullOrBlank() -> "Pickup address saved, not verified yet. ${r.notice}" to false
        r.settings?.verified == true -> "Pickup address verified with ${r.provider?.label ?: "the courier service"}" to true
        else -> "Pickup address saved" to true
    }

    /** "Couriers collect in Nigeria." */
    fun countryHint(d: StudioCourierSettings): String =
        "Couriers collect in ${d.originCountries.ifEmpty { listOf("NG") }.joinToString(", ") { countryName(it) }}."
}

/** The readiness banner (website `courier-ready-banner.tsx`) for one courier answer, or null when it has nothing to ask. */
sealed interface CourierBanner {
    /** On Yard's city pickup point: a softer ask for the brand's exact spot. */
    data class CityPoint(val city: String, val address: String) : CourierBanner {
        val title get() = "Your deliveries start from Yard's $city pickup point. Set your exact pickup spot so riders collect from you."
        val detail get() = "Shoppers already get live delivery prices. Until you set your spot, riders collect at $address, so take parcels there."
        val action get() = "Set my pickup spot"
    }

    data class NeedsPickup(val detail: String) : CourierBanner {
        val title get() = "Add your pickup address so shoppers get live courier prices at checkout."
        val action get() = "Add pickup address"
    }

    companion object {
        fun of(d: StudioCourierSettings?): CourierBanner? {
            if (d == null || !d.available || d.readiness == null) return null
            val point = d.settings?.cityPoint
            if (d.readiness == "city_default" && point != null) return CityPoint(point.city, point.address)
            if (d.blocker == null || d.readiness !in CourierPickupRules.FIXABLE) return null
            return NeedsPickup((if (d.readiness == "no_pickup") "" else "${d.blocker} ") + "Until then, checkout shows your own delivery prices.")
        }
    }
}

/** Banners closed for this run of the app (the website keeps them closed for the browser session). */
object StudioCourierBannerDismissals {
    private val closed = androidx.compose.runtime.mutableStateListOf<String>()
    fun isDismissed(brandId: String?): Boolean = brandId != null && brandId in closed
    fun dismiss(brandId: String?) {
        if (brandId != null && brandId !in closed) closed.add(brandId)
    }
}

// endregion

// region Shipping profile: wire types (typed for display; the raw JSON is kept for the PUT)

/** GET /api/studio/shipping (`StudioShippingDto`), the parts the app shows. */
@Serializable
data class StudioShipping(
    val brand: Brand = Brand(),
    val profile: Profile = Profile(),
    val zones: List<Zone> = emptyList(),
    val closures: List<Closure> = emptyList(),
    val holidays: List<Holiday> = emptyList(),
    val pickupOptions: List<PickupOption> = emptyList(),
    val provider: Provider? = null,
) {
    @Serializable data class Brand(val id: String = "", val name: String = "", val currency: String = "", val country: String = "")

    @Serializable
    data class Profile(
        val originCountry: String = "NG",
        val originCity: String = "",
        val timeZone: String = "",
        val handlingMin: Int = 1,
        val handlingMax: Int = 3,
        val cutoffLocal: String = "14:00",
        val workdays: Int = 31,
        val localPickup: Boolean = false,
        val pickupLocationId: String? = null,
        val providerId: String = "",
        val currency: String = "",
        val updatedAt: String = "",
        val updatedBy: String? = null,
    )

    @Serializable data class Rate(val id: String = "", val minSubtotalMinor: Long = 0, val amountMinor: Long = 0)

    @Serializable
    data class Method(
        val id: String = "",
        val service: String = "standard",
        val label: String = "",
        val enabled: Boolean = true,
        val transitMin: Int = 0,
        val transitMax: Int = 0,
        val carrierLabel: String? = null,
        val rates: List<Rate> = emptyList(),
    )

    @Serializable
    data class Zone(
        val id: String = "",
        val name: String = "",
        /** domestic | regional | international | custom. */
        val kind: String = "custom",
        val countries: List<String> = emptyList(),
        val enabled: Boolean = true,
        val methods: List<Method> = emptyList(),
    )

    @Serializable data class Closure(val id: String = "", val dateFrom: String = "", val dateTo: String = "", val reason: String? = null)
    @Serializable data class Holiday(val date: String = "", val name: String = "", val country: String = "", val kind: String = "public", val estimated: Boolean = false)
    @Serializable data class PickupOption(val id: String = "", val name: String = "", val kind: String = "", val area: String = "")
    @Serializable data class Provider(val id: String = "", val label: String = "", val kind: String = "manual")
}

/** One GET answer: the typed view and the raw JSON it came from (sent back on save, unknown fields and all). */
data class StudioShippingData(val raw: JsonObject, val dto: StudioShipping) {
    companion object {
        fun of(raw: JsonObject) = StudioShippingData(raw, YardJson.decodeFromJsonElement(StudioShipping.serializer(), raw))
    }
}

// endregion

// region Shipping profile: the mobile form

/** A method as the app edits it (website `MethodForm`): base price and "free over" from the rates. */
data class ShippingMethodForm(
    val service: String,
    val label: String,
    val enabled: Boolean,
    val transitMin: String,
    val transitMax: String,
    val price: String,
    val freeOver: String,
    /** Price tiers the form doesn't show (kept as they are). */
    val extraTiers: Int = 0,
)

data class ShippingZoneForm(
    val name: String,
    val kind: String,
    val countries: List<String>,
    val enabled: Boolean,
    val methods: List<ShippingMethodForm>,
)

/** What the app edits. Everything else (pickup, closures, zone names and countries, extra tiers) is sent back unchanged. */
data class ShippingForm(
    val originCountry: String,
    val originCity: String,
    val handlingMin: String,
    val handlingMax: String,
    val cutoffLocal: String,
    val workdays: Int,
    val zones: List<ShippingZoneForm>,
)

object StudioShippingRules {
    val DAYS = listOf("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
    fun serviceName(service: String) = when (service) {
        "express" -> "Express"
        "pickup" -> "Pickup"
        else -> "Standard"
    }

    /** Profile fields the GET carries that `shippingProfileBody` (strict) doesn't take. */
    val PROFILE_READ_ONLY = setOf("timeZone", "providerId", "currency", "updatedAt", "updatedBy")

    private val CUTOFF_RE = Regex("^([01]\\d|2[0-3]):[0-5]\\d$")
    private fun whole(s: String) = Regex("^\\d+$").matches(s.trim())

    /** Website `toInput`: minor units → the price field ("2500", "12.50"). */
    fun toInput(minor: Long, currency: String): String {
        val digits = MoneyFormatter.info(currency.uppercase()).minor
        val major = BigDecimal(minor).movePointLeft(digits)
        return if (major.stripTrailingZeros().scale() <= 0) major.setScale(0, RoundingMode.UNNECESSARY).toPlainString() else major.setScale(digits).toPlainString()
    }

    /** Website `parseAmount`: "9,120.50" → minor units; null when it isn't a non-negative amount. */
    fun parseAmount(text: String, currency: String): Long? {
        val clean = text.replace(Regex("[,\\s]"), "")
        if (clean.isEmpty() || !Regex("^\\d+(\\.\\d+)?$").matches(clean)) return null
        val digits = MoneyFormatter.info(currency.uppercase()).minor
        val decimals = clean.substringAfter('.', "").length
        if (decimals > digits) return null
        return BigDecimal(clean).movePointRight(digits).setScale(0, RoundingMode.HALF_UP).toLong()
    }

    private fun baseRate(m: StudioShipping.Method) = m.rates.firstOrNull { it.minSubtotalMinor == 0L }
    private fun freeRate(m: StudioShipping.Method) = m.rates.filter { it.amountMinor == 0L && it.minSubtotalMinor > 0 }.minByOrNull { it.minSubtotalMinor }

    /** Website `fromDto`. */
    fun fromDto(d: StudioShipping): ShippingForm {
        val cur = d.profile.currency.ifBlank { d.brand.currency }
        return ShippingForm(
            originCountry = d.profile.originCountry,
            originCity = d.profile.originCity,
            handlingMin = d.profile.handlingMin.toString(),
            handlingMax = d.profile.handlingMax.toString(),
            cutoffLocal = d.profile.cutoffLocal,
            workdays = d.profile.workdays,
            zones = d.zones.map { z ->
                ShippingZoneForm(
                    name = z.name,
                    kind = z.kind,
                    countries = z.countries,
                    enabled = z.enabled,
                    methods = z.methods.map { m ->
                        val base = baseRate(m)
                        val free = freeRate(m)
                        ShippingMethodForm(
                            service = m.service,
                            label = m.label,
                            enabled = m.enabled,
                            transitMin = m.transitMin.toString(),
                            transitMax = m.transitMax.toString(),
                            price = toInput(base?.amountMinor ?: 0, cur),
                            freeOver = free?.let { toInput(it.minSubtotalMinor, cur) }.orEmpty(),
                            extraTiers = m.rates.count { it !== base && it !== free },
                        )
                    },
                )
            },
        )
    }

    /** Website `validate`, for what the app edits: keys are the body's paths (the server uses the same). */
    fun validate(f: ShippingForm, currency: String): Map<String, String> {
        val e = LinkedHashMap<String, String>()
        if (f.originCity.isBlank()) e["originCity"] = "Enter the city you ship from."
        else if (f.originCity.trim().length > 60) e["originCity"] = "Keep the city to 60 characters."
        val hMin = f.handlingMin.trim().toIntOrNull()
        val hMax = f.handlingMax.trim().toIntOrNull()
        if (!whole(f.handlingMin) || (hMin ?: 99) > 30) e["handlingMin"] = "Use 0 to 30 business days."
        if (!whole(f.handlingMax) || (hMax ?: 99) > 30) e["handlingMax"] = "Use 0 to 30 business days."
        else if (whole(f.handlingMin) && hMin != null && hMax != null && hMin > hMax) e["handlingMax"] = "The longest time can't be shorter than the shortest."
        if (!CUTOFF_RE.matches(f.cutoffLocal)) e["cutoffLocal"] = "Use a time like 14:00."
        if (f.workdays and 127 == 0) e["workdays"] = "Choose at least one day."
        if (f.zones.none { it.enabled }) e["zones"] = "Turn on at least one zone, or shoppers can't check out."
        f.zones.forEachIndexed { i, z ->
            if (z.enabled && z.methods.none { it.enabled && it.service != "pickup" }) e["zones.$i.methods"] = "Turn on Standard or Express, or turn the zone off."
            z.methods.forEachIndexed { k, m ->
                if (m.service == "pickup") return@forEachIndexed
                val at = "zones.$i.methods.$k"
                if (m.label.isBlank()) e["$at.label"] = "Give it a name."
                else if (m.label.trim().length > 40) e["$at.label"] = "Keep it to 40 characters."
                val tMin = m.transitMin.trim().toIntOrNull()
                val tMax = m.transitMax.trim().toIntOrNull()
                if (!whole(m.transitMin) || (tMin ?: 99) > 60) e["$at.transitMin"] = "Use 0 to 60 days."
                if (!whole(m.transitMax) || (tMax ?: 99) > 60) e["$at.transitMax"] = "Use 0 to 60 days."
                else if (whole(m.transitMin) && tMin != null && tMax != null && tMin > tMax) e["$at.transitMax"] = "The longest time can't be shorter than the shortest."
                if (parseAmount(m.price, currency) == null) e["$at.price"] = "Enter a price in $currency, or 0 for free."
                if (m.freeOver.isNotBlank()) {
                    val t = parseAmount(m.freeOver, currency)
                    if (t == null || t == 0L) e["$at.freeOver"] = "Enter an order amount in $currency, or leave it empty."
                }
            }
        }
        return e
    }

    private fun JsonElement?.minOf(): Long? = (this as? JsonObject)?.get("minSubtotalMinor")?.jsonPrimitive?.longOrNull
    private fun JsonElement?.amountOf(): Long? = (this as? JsonObject)?.get("amountMinor")?.jsonPrimitive?.longOrNull

    private fun JsonObject.with(vararg pairs: Pair<String, JsonElement>): JsonObject = JsonObject(this + pairs)

    /**
     * The edited method's rates, keeping every rate object it had (ids and any field the app
     * doesn't know): the base price on the `minSubtotalMinor = 0` rate, "free over" on the lowest
     * free tier (added or dropped as typed), every other tier untouched (website `toBody`).
     */
    private fun ratesBody(original: JsonArray, m: ShippingMethodForm, currency: String): JsonArray {
        val objects = original.mapNotNull { it as? JsonObject }
        val base = objects.firstOrNull { it.minOf() == 0L }
        val free = objects.filter { it.amountOf() == 0L && (it.minOf() ?: 0) > 0 }.minByOrNull { it.minOf() ?: 0 }
        val price = parseAmount(m.price, currency) ?: 0
        val out = mutableListOf<JsonObject>()
        out += (base ?: JsonObject(emptyMap())).with("minSubtotalMinor" to JsonPrimitive(0), "amountMinor" to JsonPrimitive(price))
        val threshold = m.freeOver.takeIf { it.isNotBlank() }?.let { parseAmount(it, currency) }?.takeIf { it > 0 }
        if (threshold != null) out += (free ?: JsonObject(emptyMap())).with("minSubtotalMinor" to JsonPrimitive(threshold), "amountMinor" to JsonPrimitive(0))
        for (r in objects) {
            if (r === base || r === free) continue
            if (out.none { it.minOf() == r.minOf() }) out += r
        }
        return JsonArray(out)
    }

    private fun methodBody(raw: JsonObject, initial: ShippingMethodForm?, m: ShippingMethodForm, currency: String): JsonObject {
        if (initial == m || m.service == "pickup") return raw
        return raw.with(
            "enabled" to JsonPrimitive(m.enabled),
            "label" to JsonPrimitive(m.label.trim()),
            "transitMin" to JsonPrimitive(m.transitMin.trim().toInt()),
            "transitMax" to JsonPrimitive(m.transitMax.trim().toInt()),
            "rates" to ratesBody(raw["rates"] as? JsonArray ?: JsonArray(emptyList()), m, currency),
        )
    }

    private fun zoneBody(raw: JsonObject, initial: ShippingZoneForm?, z: ShippingZoneForm, currency: String): JsonObject {
        if (initial == z) return raw
        val methods = (raw["methods"] as? JsonArray ?: JsonArray(emptyList())).mapIndexed { k, el ->
            val obj = el as? JsonObject ?: return@mapIndexed el
            val form = z.methods.getOrNull(k) ?: return@mapIndexed el
            methodBody(obj, initial?.methods?.getOrNull(k), form, currency)
        }
        return raw.with("enabled" to JsonPrimitive(z.enabled), "methods" to JsonArray(methods))
    }

    /**
     * PUT /api/studio/shipping (replaces the whole profile): the GET's profile, zones and closures
     * sent back as received (unknown fields included), with only what the app edits changed. The
     * GET-only profile fields ([PROFILE_READ_ONLY]) are left out because the body is strict.
     * Null when [validate] fails.
     */
    fun body(data: StudioShippingData, initial: ShippingForm, form: ShippingForm): JsonObject? {
        val currency = data.dto.profile.currency.ifBlank { data.dto.brand.currency }
        if (validate(form, currency).isNotEmpty()) return null
        val profile = data.raw["profile"]?.jsonObject ?: JsonObject(emptyMap())
        val zones = (data.raw["zones"] as? JsonArray ?: JsonArray(emptyList())).mapIndexed { i, el ->
            val obj = el as? JsonObject ?: return@mapIndexed el
            val z = form.zones.getOrNull(i) ?: return@mapIndexed el
            zoneBody(obj, initial.zones.getOrNull(i), z, currency)
        }
        val edited = initial != form
        return buildJsonObject {
            for ((k, v) in profile) if (k !in PROFILE_READ_ONLY) put(k, v)
            if (edited) {
                put("originCountry", form.originCountry)
                put("originCity", form.originCity.trim())
                put("handlingMin", form.handlingMin.trim().toInt())
                put("handlingMax", form.handlingMax.trim().toInt())
                put("cutoffLocal", form.cutoffLocal)
                put("workdays", form.workdays)
            }
            put("zones", JsonArray(zones))
            put("closures", data.raw["closures"] ?: JsonArray(emptyList()))
        }
    }

    /** Website `countriesLabel`. */
    fun countriesLabel(list: List<String>): String {
        if ("*" in list) return "Everywhere no other zone covers"
        val names = list.map { CourierPickupRules.countryName(it) }
        return if (names.size > 3) "${names.take(3).joinToString(", ")} and ${names.size - 3} more" else names.joinToString(", ")
    }

    /** "Shoppers here see “Doesn't ship to …”". */
    fun offZoneLine(z: ShippingZoneForm): String =
        "Shoppers here see “Doesn't ship to ${if (z.kind == "international") "their country" else countriesLabel(z.countries)}”."

    /** "Lagos" from "Africa/Lagos". */
    fun timeZoneCity(tz: String): String = tz.substringAfterLast('/').replace('_', ' ')

    /** "Your role (Viewer) can't change shipping settings. Ask an owner or admin." (`roleCantSentence`). */
    fun roleCantSentence(role: String?): String {
        val label = when (role) {
            "yard_setup" -> "Yard setup"
            null, "" -> "Member"
            else -> role.replaceFirstChar { it.uppercase() }
        }
        return "Your role ($label) can't change shipping settings. Ask an owner or admin."
    }

    /** Field errors: the local ones once Save was tapped, then the server's (they win). */
    fun mergedErrors(local: Map<String, String>, submitted: Boolean, server: Map<String, String>): Map<String, String> =
        (if (submitted) local else emptyMap()) + server

    fun attentionLine(count: Int): String? = when (count) {
        0 -> null
        1 -> "One field needs attention."
        else -> "$count fields need attention."
    }

    /** "Mon 9 Nov" from "2026-11-09". */
    fun day(iso: String): String = runCatching {
        val d = java.time.LocalDate.parse(iso)
        d.format(java.time.format.DateTimeFormatter.ofPattern("EEE d MMM", java.util.Locale.UK))
    }.getOrDefault(iso)

    fun closureLine(c: StudioShipping.Closure): String {
        val range = if (c.dateFrom == c.dateTo) day(c.dateFrom) else "${day(c.dateFrom)} – ${day(c.dateTo)}"
        return listOfNotNull(range, c.reason?.ifBlank { null }).joinToString(" · ")
    }
}

/** Reads an int out of raw JSON (tests and previews). */
internal fun JsonObject.intAt(key: String): Int? = this[key]?.jsonPrimitive?.intOrNull

// endregion
