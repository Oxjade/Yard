package space.yardstore.app.features.studio

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import space.yardstore.app.core.Formatters
import space.yardstore.app.core.models.PromoCodes
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

// Studio › Promo codes: the models and the rules (website: src/lib/api/contracts/promotions.ts and
// Studio › Promotions). Plain values, unit-tested in StudioPromoCodesTest.
//
//   GET    /api/studio/promotions        → { promotions: […], canEdit }
//   POST   /api/studio/promotions        → { promotion }
//   PATCH  /api/studio/promotions/{id}   only what changes → { promotion }
//   DELETE /api/studio/promotions/{id}
//
// The shop's owner and admins write; every other member reads.

// region Models

/** One of the shop's codes. Read leniently; [isReadable] says whether the app knows all of it. */
@Serializable
data class StudioPromoCode(
    val id: String = "",
    val code: String = "",
    /** For the shop only. */
    val note: String = "",
    val discountType: String = "",
    /** Percentage (1–90), or minor units of [currency]. */
    val value: Long = 0,
    @SerialName("scope") val scopeName: String = "",
    val collectionIds: List<String> = emptyList(),
    val productIds: List<String> = emptyList(),
    /** Days where the shop is ("2027-01-04"), both included. */
    val startsOn: String = "",
    val endsOn: String? = null,
    val usageLimit: Int? = null,
    val oncePerCustomer: Boolean = false,
    val paused: Boolean = false,
    val used: Int = 0,
    val savedMinor: Long = 0,
    /** What the orders that used it sold for, after the code. */
    val salesMinor: Long = 0,
    val currency: String = "",
    @SerialName("status") val statusName: String = "",
) {
    enum class Discount(val raw: String, val title: String) { Percentage("percentage", "Percentage"), Fixed("fixed", "Fixed amount") }
    enum class Scope(val raw: String, val title: String) { All("all", "All products"), Collection("collection", "Collection"), Products("products", "Products") }
    enum class Status(val raw: String, val title: String) {
        Active("active", "Active"),
        Scheduled("scheduled", "Scheduled"),
        Paused("paused", "Paused"),
        Ended("ended", "Ended"),
        UsedUp("used_up", "Limit reached"),
    }

    val discount: Discount get() = Discount.entries.firstOrNull { it.raw == discountType } ?: Discount.Percentage
    val scope: Scope get() = Scope.entries.firstOrNull { it.raw == scopeName } ?: Scope.All
    val status: Status get() = Status.entries.firstOrNull { it.raw == statusName } ?: if (paused) Status.Paused else Status.Active

    /** What makes it a code is there and known. A row that isn't is left out, never shown wrong. */
    val isReadable: Boolean
        get() = id.isNotEmpty() && code.isNotEmpty() && startsOn.isNotEmpty() &&
            Discount.entries.any { it.raw == discountType } && Scope.entries.any { it.raw == scopeName }
}

/** GET /api/studio/promotions. */
@Serializable
data class StudioPromoCodesPage(
    val promotions: List<StudioPromoCode> = emptyList(),
    /** Whether this member may make and change codes; null when the server doesn't say. */
    val canEdit: Boolean? = null,
)

/** POST and PATCH answer. */
@Serializable
data class StudioPromoCodeResponse(val promotion: StudioPromoCode)

/** GET /api/studio/catalog/collections: only what choosing one needs. */
@Serializable
data class StudioCollection(val id: String = "", val name: String = "")

@Serializable
data class StudioCollectionsPage(val collections: List<StudioCollection> = emptyList())

/** The shop's currency and time zone (from its dashboard): what amounts and days are in. */
data class StudioPromoShop(val currency: String, val timeZone: String) {
    val zone: ZoneId get() = runCatching { ZoneId.of(timeZone) }.getOrDefault(ZoneId.systemDefault())
}

/** The form's fields as typed. */
data class StudioPromoCodeForm(
    val code: String = "",
    val note: String = "",
    val discount: StudioPromoCode.Discount = StudioPromoCode.Discount.Percentage,
    /** "10" (percentage) or "5,000" (money). */
    val value: String = "10",
    val scope: StudioPromoCode.Scope = StudioPromoCode.Scope.All,
    val collectionId: String? = null,
    val productIds: List<String> = emptyList(),
    val startsOn: String,
    val noEnd: Boolean = true,
    /** Kept while "No end date" is on. */
    val endsOn: String,
    val isLimited: Boolean = false,
    /** Kept while "Limit total uses" is off. */
    val usageLimit: String = "100",
    val oncePerCustomer: Boolean = true,
    val paused: Boolean = false,
)

// endregion

/** "2027-01-04" ↔ the date picker's milliseconds (midnight UTC, so no zone shifts it), and as words. */
object StudioPromoDay {
    private val full: DateTimeFormatter = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.UK)
    private val short: DateTimeFormatter = DateTimeFormatter.ofPattern("d MMM", Locale.UK)

    private fun date(iso: String): LocalDate? = runCatching { LocalDate.parse(iso) }.getOrNull()

    fun millis(iso: String): Long? = date(iso)?.atStartOfDay(ZoneOffset.UTC)?.toInstant()?.toEpochMilli()

    fun iso(millis: Long): String = Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate().toString()

    /** The day it is where the shop is. */
    fun today(zone: ZoneId, now: Instant = Instant.now()): String = now.atZone(zone).toLocalDate().toString()

    /** "4 Jan 2027"; without the year "4 Jan". */
    fun text(iso: String, year: Boolean = true): String = date(iso)?.format(if (year) full else short) ?: iso
}

object StudioPromoCodeRules {
    const val NOTE_MAX = 80
    const val MAX_PERCENT = 90
    const val MAX_USES = 1_000_000
    const val MAX_PRODUCTS = 500
    /** The server's most for one code, in minor units. */
    const val MAX_AMOUNT = 2_000_000_000L

    /** The server's word; an answer without it goes by the role, as the server does. */
    fun canEdit(server: Boolean?, role: String?): Boolean = server ?: (role == "owner" || role == "admin")

    /** Once someone has used it, its code, discount and products stay as they are. */
    fun isLocked(code: StudioPromoCode?): Boolean = (code?.used ?: 0) > 0

    fun canPause(code: StudioPromoCode): Boolean = code.status == StudioPromoCode.Status.Active || code.status == StudioPromoCode.Status.Scheduled

    // region Form

    fun newForm(today: String) = StudioPromoCodeForm(startsOn = today, endsOn = today)

    fun form(c: StudioPromoCode, currency: String): StudioPromoCodeForm = StudioPromoCodeForm(
        code = c.code,
        note = c.note,
        discount = c.discount,
        value = if (c.discount == StudioPromoCode.Discount.Percentage) c.value.toString() else StudioShippingRules.toInput(c.value, currency),
        scope = c.scope,
        collectionId = c.collectionIds.firstOrNull(),
        productIds = c.productIds,
        startsOn = c.startsOn,
        noEnd = c.endsOn == null,
        endsOn = c.endsOn ?: c.startsOn,
        isLimited = c.usageLimit != null,
        usageLimit = (c.usageLimit ?: 100).toString(),
        oncePerCustomer = c.oncePerCustomer,
        paused = c.paused,
    )

    /** The last day never comes before the first: moving the first day past it takes it along. */
    fun settled(f: StudioPromoCodeForm): StudioPromoCodeForm = if (f.endsOn < f.startsOn) f.copy(endsOn = f.startsOn) else f

    /** Changing the kind of discount starts its amount again. */
    fun withDiscount(f: StudioPromoCodeForm, next: StudioPromoCode.Discount): StudioPromoCodeForm =
        if (next == f.discount) f else f.copy(discount = next, value = if (next == StudioPromoCode.Discount.Percentage) "10" else "")

    /** Field (the server's name) → what's wrong, in the website's words. */
    fun validate(f: StudioPromoCodeForm, changing: StudioPromoCode?, others: List<StudioPromoCode>, today: String, currency: String): Map<String, String> = buildMap {
        if (!isLocked(changing)) {
            val word = PromoCodes.clean(f.code)
            when {
                word.isEmpty() -> put("code", "Enter a code shoppers will type at checkout.")
                word.length < PromoCodes.MIN_LENGTH -> put("code", "Use 3 to 20 letters or numbers, no spaces.")
                others.any { it.id != changing?.id && it.code == word } -> put("code", "You already have a promotion with this code.")
            }
            if (value(f, currency) == null) {
                put(
                    "value",
                    when {
                        f.discount == StudioPromoCode.Discount.Percentage -> "Enter a whole percentage from 1 to $MAX_PERCENT."
                        (StudioShippingRules.parseAmount(f.value, currency) ?: 0) > MAX_AMOUNT -> "That's too much for one code."
                        else -> "Enter an amount in $currency, more than 0."
                    },
                )
            }
            if (f.scope == StudioPromoCode.Scope.Collection && f.collectionId.isNullOrEmpty()) put("collectionIds", "Choose a collection.")
            if (f.scope == StudioPromoCode.Scope.Products) {
                if (f.productIds.isEmpty()) put("productIds", "Choose at least one product.")
                else if (f.productIds.size > MAX_PRODUCTS) put("productIds", "Choose at most $MAX_PRODUCTS products.")
            }
        }
        if (f.note.trim().length > NOTE_MAX) put("note", "Keep the note to $NOTE_MAX characters or fewer.")
        if (changing == null && f.startsOn < today) put("startsOn", "Start today or later.")
        if (!f.noEnd && f.endsOn < f.startsOn) put("endsOn", "The end date can't be before the start date.")
        if (f.isLimited) {
            val used = changing?.used ?: 0
            val limit = whole(f.usageLimit) ?: 0
            when {
                limit < 1 -> put("usageLimit", "Allow at least 1 use.")
                limit > MAX_USES -> put("usageLimit", "Allow at most 1,000,000 uses, or leave it with no limit.")
                limit < used -> put("usageLimit", "It's been used ${times(used)} already, so the limit can't go below that.")
            }
        }
    }

    /** The percentage, or the amount in minor units; null when it can't be used. */
    fun value(f: StudioPromoCodeForm, currency: String): Long? = when (f.discount) {
        StudioPromoCode.Discount.Percentage -> whole(f.value)?.takeIf { it in 1..MAX_PERCENT }
        StudioPromoCode.Discount.Fixed -> runCatching { StudioShippingRules.parseAmount(f.value, currency) }.getOrNull()?.takeIf { it in 1..MAX_AMOUNT }
    }

    /**
     * The whole form for a new code; for one that exists, only what changed (and never what is fixed
     * once it has been used). The server refuses other keys; "no end" and "no limit" are sent as
     * `null`. Call it with a form that has no errors.
     */
    fun body(f: StudioPromoCodeForm, changing: StudioPromoCode?, currency: String): JsonObject {
        val next = fullBody(f, currency)
        if (changing == null) return JsonObject(next)
        val now = fullBody(form(changing, currency), currency)
        // What is one choice on the screen travels together.
        val groups = listOf(
            listOf("code"), listOf("discountType", "value"), listOf("scope", "collectionIds", "productIds"),
            listOf("note"), listOf("startsOn"), listOf("endsOn"), listOf("usageLimit"), listOf("oncePerCustomer"), listOf("paused"),
        )
        val open = if (isLocked(changing)) groups.drop(3) else groups
        return JsonObject(open.filter { keys -> keys.any { next[it] != now[it] } }.flatten().associateWith { next.getValue(it) })
    }

    fun pauseBody(paused: Boolean) = JsonObject(mapOf("paused" to JsonPrimitive(paused)))

    private fun fullBody(f: StudioPromoCodeForm, currency: String) = mapOf(
        "code" to JsonPrimitive(PromoCodes.clean(f.code)),
        "note" to JsonPrimitive(f.note.trim()),
        "discountType" to JsonPrimitive(f.discount.raw),
        "value" to JsonPrimitive(value(f, currency)),
        "scope" to JsonPrimitive(f.scope.raw),
        "collectionIds" to strings(if (f.scope == StudioPromoCode.Scope.Collection) listOfNotNull(f.collectionId) else emptyList()),
        "productIds" to strings(if (f.scope == StudioPromoCode.Scope.Products) f.productIds else emptyList()),
        "startsOn" to JsonPrimitive(f.startsOn),
        "endsOn" to if (f.noEnd) JsonNull else JsonPrimitive(f.endsOn),
        "usageLimit" to if (f.isLimited) JsonPrimitive(whole(f.usageLimit)) else JsonNull,
        "oncePerCustomer" to JsonPrimitive(f.oncePerCustomer),
        "paused" to JsonPrimitive(f.paused),
    )

    private fun strings(list: List<String>) = JsonArray(list.map { JsonPrimitive(it) })

    private val fields = setOf("code", "note", "value", "collectionIds", "productIds", "startsOn", "endsOn", "usageLimit")

    /** What a used code keeps (the server's `FIXED_ONCE_USED`). */
    private val fixedOnceUsed = setOf("code", "discountType", "value", "scope", "collectionIds", "productIds")

    /** The server's field errors without the ones about what a used code keeps: the form no longer has those fields. */
    fun withoutFixed(errors: Map<String, String>): Map<String, String> = errors.filterKeys { it.substringBefore('.') !in fixedOnceUsed }

    /** The server's field errors: on their fields, and the ones the form has no field for. */
    fun fieldErrors(errors: Map<String, String>): Pair<Map<String, String>, List<String>> {
        val mapped = mutableMapOf<String, String>()
        val other = mutableListOf<String>()
        for ((key, message) in errors.toSortedMap()) {
            // "productIds.3" is about the products.
            val field = key.substringBefore('.')
            if (field in fields) mapped.getOrPut(field) { message } else if (message !in other) other += message
        }
        return mapped to other
    }

    private fun whole(s: String): Long? = s.trim().takeIf { t -> t.isNotEmpty() && t.all { it in '0'..'9' } }?.toLongOrNull()

    // endregion

    // region Words

    /** Active first, then scheduled, paused, and the ones that are over; the newest start first. */
    fun sorted(codes: List<StudioPromoCode>): List<StudioPromoCode> {
        fun rank(s: StudioPromoCode.Status) = when (s) {
            StudioPromoCode.Status.Active -> 0
            StudioPromoCode.Status.Scheduled -> 1
            StudioPromoCode.Status.Paused -> 2
            StudioPromoCode.Status.Ended, StudioPromoCode.Status.UsedUp -> 3
        }
        return codes.sortedWith(compareBy<StudioPromoCode> { rank(it.status) }.thenByDescending { it.startsOn })
    }

    /** "10% off", "₦5,000 off". */
    fun discountText(c: StudioPromoCode): String =
        (if (c.discount == StudioPromoCode.Discount.Percentage) "${c.value}%" else studioMoney(c.value, c.currency)) + " off"

    /** "All products", the collection's name, "1 product", "12 products". */
    fun scopeText(c: StudioPromoCode, collections: List<StudioCollection>): String = when (c.scope) {
        StudioPromoCode.Scope.All -> c.scope.title
        StudioPromoCode.Scope.Collection -> collectionName(c.collectionIds.firstOrNull(), collections) ?: "A collection"
        StudioPromoCode.Scope.Products -> productsText(c.productIds.size)
    }

    fun collectionName(id: String?, collections: List<StudioCollection>): String? =
        collections.firstOrNull { it.id == id }?.name?.ifEmpty { null }

    fun productsText(count: Int): String = if (count == 1) "1 product" else "${Formatters.grouped(count)} products"

    /** "From 4 Jan 2027", "20 Oct to 31 Dec 2026", "20 Dec 2026 to 4 Jan 2027", "4 Jan 2027" for one day. */
    fun datesText(c: StudioPromoCode): String {
        val end = c.endsOn ?: return "From ${StudioPromoDay.text(c.startsOn)}"
        if (end == c.startsOn) return StudioPromoDay.text(end)
        return "${StudioPromoDay.text(c.startsOn, year = c.startsOn.take(4) != end.take(4))} to ${StudioPromoDay.text(end)}"
    }

    /** "Not used yet", "Used 12 times", "Used 12 of 100", with what it sold: "Used 12 times · ₦120,000 in sales". */
    fun usesText(c: StudioPromoCode): String {
        val uses = when {
            c.usageLimit != null -> "Used ${Formatters.grouped(c.used)} of ${Formatters.grouped(c.usageLimit)}"
            c.used == 0 -> "Not used yet"
            else -> "Used ${times(c.used)}"
        }
        return if (c.salesMinor > 0) "$uses · ${studioMoney(c.salesMinor, c.currency)} in sales" else uses
    }

    private fun times(count: Int): String = if (count == 1) "1 time" else "${Formatters.grouped(count)} times"

    // endregion
}
