package space.yardstore.app.features.admin

import space.yardstore.app.core.models.MoneyFormatter
import space.yardstore.app.features.studio.StudioPillStyle
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Instant

/** Yard's markets (src/config/markets.ts): country code, name, its currency. */
data class AdminMarket(val code: String, val name: String, val currency: String)

/**
 * The onboarding decisions (pure, unit-tested): Yard's markets, handles, the claim-link status per
 * founding brand, and how a scanned product becomes what Create store sends.
 */
object AdminOnboardRules {
    val markets = listOf(
        AdminMarket("NG", "Nigeria", "NGN"),
        AdminMarket("GH", "Ghana", "GHS"),
        AdminMarket("KE", "Kenya", "KES"),
        AdminMarket("ZA", "South Africa", "ZAR"),
        AdminMarket("GB", "United Kingdom", "GBP"),
        AdminMarket("FR", "France", "EUR"),
        AdminMarket("DE", "Germany", "EUR"),
        AdminMarket("US", "United States", "USD"),
        AdminMarket("MX", "Mexico", "MXN"),
        AdminMarket("JP", "Japan", "JPY"),
        AdminMarket("KR", "South Korea", "KRW"),
    )
    val currencies = listOf("NGN", "GHS", "KES", "ZAR", "GBP", "EUR", "USD", "MXN", "JPY", "KRW")

    fun currencyFor(country: String?): String? = markets.firstOrNull { it.code == country }?.currency

    /** A typed handle as Yard stores it: lowercase letters, numbers and single hyphens, ≤ 30. */
    fun handle(text: String): String =
        text.lowercase().replace(Regex("[\\s_.]+"), "-").filter { it in 'a'..'z' || it in '0'..'9' || it == '-' }
            .replace(Regex("-{2,}"), "-").trimStart('-').take(30)

    /** The website's handle rule (founding.ts): 3–30, `^[a-z0-9]+(?:-[a-z0-9]+)*$`. Null when fine. */
    fun handleProblem(handle: String): String? = when {
        handle.length < 3 -> "Use at least 3 characters."
        handle.length > 30 -> "Use 30 characters or fewer."
        !Regex("^[a-z0-9]+(?:-[a-z0-9]+)*$").matches(handle) -> "Use lowercase letters, numbers and single hyphens."
        else -> null
    }

    /** An Instagram / TikTok handle without @ or a link (null when empty). */
    fun social(text: String?): String? = text?.trim()?.removePrefix("@")?.ifEmpty { null }

    // region Claim link status

    enum class ClaimAction { Send, Resend, NewLink, None }

    /** What a founding brand's row says about its claim link, and the action its screen offers. */
    data class ClaimState(val label: String, val style: StudioPillStyle, val detail: String?, val action: ClaimAction)

    fun claimState(b: FoundingBrand, now: Instant = Instant.now()): ClaimState {
        val link = b.claimLink
        val expired = link != null && (link.status == "expired" || runCatching { Instant.parse(link.expiresAt) <= now }.getOrDefault(false))
        return when {
            b.status == "live" -> ClaimState("Live", StudioPillStyle.Success, b.claimedBy?.name?.let { "Claimed by $it" }, ClaimAction.None)
            b.claimStatus == "claimed" || b.status == "claimed" -> ClaimState("Claimed", StudioPillStyle.Success, b.claimedBy?.name?.let { "Claimed by $it" }, ClaimAction.None)
            link != null && expired -> ClaimState("Link expired", StudioPillStyle.Danger, "Sent to ${link.email}", ClaimAction.NewLink)
            link != null -> ClaimState("Link sent", StudioPillStyle.Violet, "Sent to ${link.email}", ClaimAction.Resend)
            else -> ClaimState("No link yet", StudioPillStyle.Neutral, null, ClaimAction.Send)
        }
    }

    fun actionTitle(a: ClaimAction): String = when (a) {
        ClaimAction.Send -> "Send claim link"
        ClaimAction.Resend -> "Resend link"
        ClaimAction.NewLink -> "Send a new link"
        ClaimAction.None -> ""
    }

    /** The text the Android share sheet carries (Instagram DM, WhatsApp, X, SMS). */
    fun shareText(brandName: String, url: String): String =
        "Your Yard store for $brandName is ready. Claim it here (single use, works for 7 days): $url"

    // endregion

    // region Products from a website scan

    /** A scanned product as the admin edits it before Create store. */
    data class ProductDraft(val on: Boolean, val title: String, val price: String, val categorySlug: String)

    private fun major(minor: Long, currency: String): String {
        val digits = MoneyFormatter.info(currency).minor
        return BigDecimal.valueOf(minor).movePointLeft(digits).stripTrailingZeros().toPlainString()
    }

    /**
     * Where a scanned product starts: ticked unless it looks like a duplicate or has no price. A price
     * in another currency than the brand's starts empty (the website converts at Yard's reference rate;
     * the app asks for the price in the brand's currency instead).
     */
    fun draft(p: WebsiteScan.Product, brandCurrency: String, brandCategory: String?, categories: List<WebsiteScan.Category>): ProductDraft {
        val sameCurrency = p.currency == null || p.currency.equals(brandCurrency, ignoreCase = true)
        val price = if (p.priceMinor != null && sameCurrency) major(p.priceMinor, brandCurrency) else ""
        return ProductDraft(
            on = p.duplicate == null && price.isNotEmpty(),
            title = p.title.take(120),
            price = price,
            categorySlug = p.categorySlug ?: brandCategory ?: categories.firstOrNull()?.slug.orEmpty(),
        )
    }

    /** Typed major units → minor units in [currency]; null unless a positive amount. */
    fun minor(text: String, currency: String): Long? {
        val v = text.trim().replace(",", "").toBigDecimalOrNull() ?: return null
        if (v <= BigDecimal.ZERO) return null
        return runCatching { v.movePointRight(MoneyFormatter.info(currency).minor).setScale(0, RoundingMode.HALF_UP).longValueExact() }.getOrNull()
    }

    /** Why a ticked product can't be sent yet, or null. */
    fun draftProblem(d: ProductDraft, currency: String): String? = when {
        d.title.trim().length < 2 -> "Name the product."
        minor(d.price, currency) == null -> "Enter a price in $currency."
        d.categorySlug.isBlank() -> "Choose a category."
        else -> null
    }

    /** What Create store carries for one ticked product (importChoiceBody). */
    fun choice(p: WebsiteScan.Product, d: ProductDraft, currency: String): ImportChoice {
        val onlySizes = p.options.all { it.name == "Size" }
        val order = p.options.map { it.name }
        val stock = mutableMapOf<String, Int>()
        for (v in p.variants) {
            val label = order.mapNotNull { v.options[it] }.joinToString(" / ").ifEmpty { "One size" }
            if (v.stock != null && v.stock >= 0) stock[label] = v.stock
        }
        return ImportChoice(
            key = p.key,
            title = d.title.trim(),
            priceMinor = minor(d.price, currency) ?: 0,
            currency = currency,
            categorySlug = d.categorySlug,
            subcategory = if (d.categorySlug == p.categorySlug) p.subcategory else null,
            sizes = if (onlySizes) p.options.firstOrNull { it.name == "Size" }?.values?.map { it.value.take(40) }.orEmpty() else null,
            stock = stock,
            allowDuplicate = p.duplicate != null,
        )
    }

    // endregion
}
