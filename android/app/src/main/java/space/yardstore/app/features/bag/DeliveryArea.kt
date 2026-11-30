package space.yardstore.app.features.bag

/**
 * Where Yard delivers, ported from the website's src/lib/delivery-area.ts.
 *
 * The server decides it (YARD_DELIVERY_COUNTRIES, default NG) and says so in
 * GET /api/checkout/options `deliveryCountries`; an older server leaves it out, which means
 * Nigeria. Browsing, the bag, wishlists and follows work for every market: only the checkout
 * address has to be inside the area. Outside it the bag and product page read "Delivers within
 * Nigeria only for now" (never "Doesn't ship to United States"), and the checkout's country picker
 * offers only the area (one country: a fixed "Nigeria" with "Yard delivers within Nigeria only for
 * now." under it). A brand's own gap inside the area keeps "doesn't ship to Nigeria".
 */
object DeliveryArea {
    /** Yard's delivery area until the server says otherwise. */
    val DEFAULT: List<String> = listOf("NG")

    /** The checkout's Country field: one country is a fixed value; several are a picker of just those. */
    data class CountryField(val options: List<String>, val fixed: String?, val note: String)

    /** The server's list, checked against Yard's markets; missing, empty or nothing valid means Nigeria. */
    fun countries(list: List<String>?): List<String> {
        val out = mutableListOf<String>()
        for (raw in list.orEmpty()) {
            val c = raw.trim().uppercase()
            if (BagMarkets.isSupported(c) && c !in out) out += c
        }
        return out.ifEmpty { DEFAULT }
    }

    fun deliversTo(country: String, area: List<String>): Boolean = country.uppercase() in countries(area)

    /** The country checkout delivers to: the shopper's own when Yard delivers there, else the first in the area. */
    fun checkoutCountry(country: String, area: List<String>): String {
        val list = countries(area)
        return if (country.uppercase() in list) country.uppercase() else list[0]
    }

    private fun inSentence(code: String): String {
        val name = BagMarkets.country(code).name
        return if (code == "GB" || code == "US") "the $name" else name
    }

    private fun join(names: List<String>, last: String): String =
        if (names.size <= 1) names.firstOrNull().orEmpty() else names.dropLast(1).joinToString(", ") + " $last " + names.last()

    /** "within Nigeria" for one country, "to Nigeria and Ghana" for several. */
    fun phrase(area: List<String>): String {
        val names = countries(area).map(::inSentence)
        return if (names.size == 1) "within ${names[0]}" else "to ${join(names, "and")}"
    }

    /** "Yard delivers within Nigeria only for now." (the server's refusal, word for word). */
    fun reason(area: List<String>): String = "Yard delivers ${phrase(area)} only for now."

    /** "Delivers within Nigeria only for now": the bag's and product page's delivery line. */
    fun line(area: List<String>): String = "Delivers ${phrase(area)} only for now"

    /** "Nigeria", "Nigeria or Ghana": where a checkout address has to be. */
    fun names(area: List<String>): String = join(countries(area).map(::inSentence), "or")

    /** The bag's and product page's line for a shopper country outside the area, else null. */
    fun outsideLine(country: String, area: List<String>): String? = if (deliversTo(country, area)) null else line(area)

    fun countryField(area: List<String>): CountryField {
        val list = countries(area)
        return if (list.size == 1) CountryField(list, list[0], reason(list))
        else CountryField(list, null, "${reason(list)} Changing the country updates shipping prices and payment options.")
    }

    /** A brand that doesn't ship to the checkout's country inside the area. */
    fun brandGapMessage(brand: String, countryName: String, area: List<String>): String =
        if (countries(area).size > 1) "$brand doesn't ship to $countryName. Remove its pieces or change the delivery country."
        else "$brand doesn't ship to $countryName. Remove its pieces to continue."
}
