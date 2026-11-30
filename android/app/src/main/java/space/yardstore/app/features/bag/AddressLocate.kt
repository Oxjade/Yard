package space.yardstore.app.features.bag

import kotlinx.serialization.Serializable

/**
 * "Use my current location" for address forms, the pure half (docs/APP.md › "Use my current
 * location" for addresses; website `use-my-location.tsx`, checkout `steps.tsx`, `rules.ts`
 * `keepCoordsIfSamePlace`, server `reverse-core.ts` `mapNominatim` / `normaliseRegion`):
 *  - an on-device geocoder result (Android `android.location.Address`, iOS `CLPlacemark`: the same
 *    fields) → the address words, in the shape `POST /api/geo/reverse` answers;
 *  - filling only the empty fields, and the line that says so;
 *  - the checkout's fill (country check, the form's state list, a postcode the form accepts);
 *  - keeping the coordinates only while the address is still the place they were taken.
 * Mirrors `AddressLocate.swift`.
 */
@Serializable
data class GeoAddress(
    /** Street and number, then the area ("12 Bode Thomas Street, Surulere"); null when unknown. */
    val line1: String? = null,
    val city: String? = null,
    /** State / region as the address forms list it ("Lagos", "Federal Capital Territory"). */
    val region: String? = null,
    val postcode: String? = null,
    /** ISO 3166-1 alpha-2, upper case. */
    val country: String? = null,
    /** True when there's no street (only the area or city is known): ask the person to type it. */
    val approximate: Boolean = false,
)

/** A device fix and the address words found for it. */
data class GeoFix(val lat: Double, val lng: Double, val address: GeoAddress)

/** The fields an on-device geocoder gives (Android `Address` / iOS `CLPlacemark` names). */
data class GeoPlacemark(
    val subThoroughfare: String? = null,
    val thoroughfare: String? = null,
    val subLocality: String? = null,
    val locality: String? = null,
    val subAdminArea: String? = null,
    val adminArea: String? = null,
    val postalCode: String? = null,
    val countryCode: String? = null,
)

/** Where the fill left the form: the values to set, or why nothing was filled. */
sealed interface LocateFill {
    /** `values`: field key → new value (only fields that were empty). `keepsCoords`: send lat/lng with this address. */
    data class Filled(val values: Map<String, String>, val keepsCoords: Boolean, val geoCity: String, val message: String) : LocateFill
    data class Refused(val message: String) : LocateFill
}

object AddressLocate {
    const val OFF = "Location is off — type your address instead."
    const val FAILED = "Couldn't get your location — type your address instead."
    const val TIMEOUT = "Finding your location took too long — type your address instead, or try again."
    const val NOT_FOUND = "We couldn't find an address at your location. Type your address instead."
    const val RATE_LIMITED = "You've used your location a lot just now. Type your address, or try again later."
    const val ASKING = "Allow location access to continue."
    const val LOCATING = "Finding your location…"
    const val LOOKING_UP = "Looking up your address…"

    private fun text(v: String?): String? = v?.trim()?.replace(Regex("\\s+"), " ")?.take(120)?.ifEmpty { null }
    private fun same(a: String?, b: String?) = a != null && b != null && a.equals(b, ignoreCase = true)

    /** Nigeria's states as checkout lists them: geocoders say "Lagos State", "FCT" or "Federal Capital Territory". */
    private val NG_STATE_ALIASES = mapOf(
        "fct" to "Federal Capital Territory",
        "abuja" to "Federal Capital Territory",
        "abuja federal capital territory" to "Federal Capital Territory",
        "federal capital territory abuja" to "Federal Capital Territory",
        "nassarawa" to "Nasarawa",
        "akwa-ibom" to "Akwa Ibom",
    )

    /** "Lagos State" → "Lagos", "Greater Accra Region" → "Greater Accra", "FCT" → "Federal Capital Territory". */
    fun normaliseRegion(raw: String?, country: String?): String? {
        val r = text(raw) ?: return null
        if (country == "NG") NG_STATE_ALIASES[r.lowercase().replace(Regex("[.,]"), "").trim()]?.let { return it }
        if (r.equals("Federal Capital Territory", ignoreCase = true)) return "Federal Capital Territory"
        val stripped = r.replace(Regex("\\s+(state|region|province|county)$", RegexOption.IGNORE_CASE), "").trim()
        return stripped.ifEmpty { r }
    }

    /**
     * A geocoder result → the address words (the server's `mapNominatim` rules): house number +
     * street, then the area → line1; the town, else (Nigeria) the state's city, else the LGA → city;
     * the state → region. Null when it says nothing at all.
     */
    fun fromPlacemark(p: GeoPlacemark): GeoAddress? {
        val cc = text(p.countryCode)?.uppercase()?.takeIf { Regex("^[A-Z]{2}$").matches(it) }
        val road = text(p.thoroughfare)
        val number = text(p.subThoroughfare)
        val town = text(p.locality)
        // Lagos is often mapped without a city: the LGA is the area people name, and the city is the state's.
        val lga = text(p.subAdminArea)
        val area = text(p.subLocality) ?: (if (town == null) lga else null)
        val region = normaliseRegion(p.adminArea, cc)
        val city = town ?: (if (cc == "NG" && region != null) (if (region == "Federal Capital Territory") "Abuja" else region) else lga)
        // Geocoders sometimes put the number in the street already ("12 Bode Thomas Street").
        val street = road?.let { if (number != null && !it.startsWith("$number ")) "$number $it" else it }
        val areaPart = area?.takeIf { !same(it, city) && !same(it, road) }
        val line1 = listOfNotNull(street, areaPart).joinToString(", ").ifEmpty { null }
        val postcode = text(p.postalCode)?.take(20)
        if (line1 == null && city == null && region == null && cc == null) return null
        return GeoAddress(line1, city, region, postcode, cc, approximate = street == null)
    }

    /** One field for [fillEmpty]: its label (for the "kept" line), what's typed and what was found. */
    data class Field(val label: String, val current: String, val next: String?)

    /**
     * Fills the empty fields from the found address and names the ones it kept (website `fillEmpty`).
     * Returns the new values (by key) and the line to show.
     */
    fun fillEmpty(fields: List<Pair<String, Field>>, approximate: Boolean): Pair<Map<String, String>, String> {
        val values = LinkedHashMap<String, String>()
        val kept = mutableListOf<String>()
        for ((key, f) in fields) {
            val next = f.next?.takeIf { it.isNotBlank() } ?: continue
            if (f.current.isBlank()) values[key] = next
            else if (!f.current.trim().equals(next.trim(), ignoreCase = true)) kept += f.label.lowercase()
        }
        val filled = values.isNotEmpty()
        var message = when {
            !filled -> "Your address fields are already filled, so nothing was changed."
            approximate -> "Filled from your location — add your street and number, and check it."
            else -> "Filled from your location — check it."
        }
        if (filled && kept.isNotEmpty()) message += " Kept the ${kept.joinToString(" and ")} you typed."
        return values to message
    }

    /**
     * The checkout's delivery address from a fix (website `AddressStep` fill): a location in another
     * country fills nothing; the state must be one the form lists; the postcode must fit the
     * country's pattern. The coordinates go with the address only when its city is the found one.
     */
    fun fillCheckout(
        fix: GeoFix,
        country: BagCountry,
        line1: String,
        city: String,
        region: String,
        postcode: String,
        countryName: (String) -> String? = { code -> BagMarkets.countries.firstOrNull { it.code == code }?.name },
        /** Yard's delivery area (DeliveryArea.kt): a location outside it says where Yard delivers instead of "change the country above". */
        area: List<String>? = null,
    ): LocateFill {
        val a = fix.address
        if (a.country != null && a.country != country.code) {
            val where = countryName(a.country)
            if (area != null && !DeliveryArea.deliversTo(a.country, area)) {
                val place = if (where != null) "in $where, not" else "outside"
                return LocateFill.Refused("Your location is $place ${country.name}. ${DeliveryArea.reason(area)} Type the delivery address in ${DeliveryArea.names(area)} instead.")
            }
            return LocateFill.Refused(
                if (where != null) "Your location is in $where, not ${country.name}. Change the country above if you're sending it there, or type your address."
                else "Your location is outside ${country.name}. Change the country above if you're sending it there, or type your address.",
            )
        }
        val options = country.regionOptions
        val foundRegion = a.region?.let { r -> if (options == null) r else options.firstOrNull { it.equals(r, ignoreCase = true) } }
        val foundPostcode = a.postcode?.takeIf { Regex(country.postcodePattern, RegexOption.IGNORE_CASE).matches(it) }
        val (values, message) = fillEmpty(
            listOf(
                "line1" to Field("Street address", line1, a.line1),
                "city" to Field("City", city, a.city),
                "region" to Field(country.regionLabel, region, foundRegion),
                "postcode" to Field(country.postcodeLabel, postcode, foundPostcode),
            ),
            a.approximate,
        )
        val nextCity = values["city"] ?: city
        val samePlace = a.city == null || nextCity.trim().equals(a.city.trim(), ignoreCase = true)
        return LocateFill.Filled(
            values = values,
            keepsCoords = samePlace,
            geoCity = nextCity,
            message = if (samePlace) message else "$message Your location is in another city, so it isn't sent with this address.",
        )
    }

    /** Website `keepCoordsIfSamePlace`: coordinates stay only while the city is the one they were filled with and the street isn't empty. */
    fun keepsCoords(geoCity: String?, city: String, line1: String): Boolean =
        (geoCity ?: "").trim().equals(city.trim(), ignoreCase = true) && line1.isNotBlank()
}
