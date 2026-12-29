package space.yardstore.app.core.models

/**
 * Promo codes as every screen writes them (checkout, orders, Studio). A discount comes off the
 * pieces only: `subtotalMinor` from the server is always what is left after it, and
 * `discountMinor` is how much came off (absent on older servers and orders: 0).
 */
object PromoCodes {
    const val MIN_LENGTH = 3
    const val MAX_LENGTH = 20
    /** Codes of several brands can be used in one checkout, one each, up to this many. */
    const val MAX_PER_CHECKOUT = 10
    /** The codes on a checkout have no price for its bag yet: the order waits (the website's words). */
    const val UNCHECKED = "Your promo code couldn't be checked. Try again, or remove it."
    const val CHECKING = "Your promo code is being checked."

    /** A code as typed or pasted → as it is kept: A–Z and 0–9 in capitals, at most 20 of them. */
    fun clean(raw: String): String = buildString {
        for (c in raw) {
            if (length == MAX_LENGTH) break
            when (c) {
                in 'A'..'Z', in '0'..'9' -> append(c)
                in 'a'..'z' -> append(c - 32)
                else -> Unit
            }
        }
    }

    /** The row's name: "Promo WELCOME10", "Promo WELCOME10, SAVE20", or "Promo" without a code. */
    fun label(codes: List<String>): String =
        (listOf("Promo") + codes.map { it.trim() }.filter { it.isNotEmpty() }.joinToString(", ")).filter { it.isNotEmpty() }.joinToString(" ")

    fun label(code: String?): String = label(listOfNotNull(code))

    /** "−₦2,500". */
    fun amount(discountMinor: Long, currency: String): String = "−" + MoneyFormatter.format(discountMinor, currency)

    fun amount(discountMinor: Int, currency: String): String = amount(discountMinor.toLong(), currency)

    /** The pieces at full price: what a screen shows as Subtotal when a promo row follows. */
    fun beforeDiscount(subtotalMinor: Int, discountMinor: Int): Int = subtotalMinor + maxOf(0, discountMinor)
}
