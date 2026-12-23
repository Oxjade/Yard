package space.yardstore.app.core.activity

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import space.yardstore.app.core.models.YardJson

/** What `POST /api/activity` takes (Docs/activity.md). Saves, follows, the bag and orders are never sent: the server sees those itself. */
enum class ActivityKind(val wire: String) {
    ProductView("product_view"),
    Seen("seen"),
    Search("search"),
    Share("share"),
    MoreLikeThis("more_like_this"),
    NotForMe("not_for_me"),
    UndoNotForMe("undo_not_for_me"),
}

/** The kind of screen something happened on, or a product was opened from. */
enum class ActivitySource(val wire: String) {
    Home("home"),
    ForYou("for_you"),
    Search("search"),
    Shop("shop"),
    Category("category"),
    Brand("brand"),
    Collection("collection"),
    Drop("drop"),
    Product("product"),
    Saved("saved"),
    /** A link from outside the app (a message, a notification, the web). */
    Link("link"),
}

/** One event as it is sent. [at] is when it happened (ISO 8601), stamped by [ActivityRecorder.record]. */
@Serializable
data class ActivityEvent(
    val kind: String,
    val productId: String? = null,
    val brandId: String? = null,
    val seconds: Int? = null,
    val query: String? = null,
    val results: Int? = null,
    val categorySlug: String? = null,
    val source: String? = null,
    val at: String? = null,
) {
    /** Never what was looked at or searched for, should an event ever reach a log. */
    override fun toString(): String = "ActivityEvent($kind)"

    companion object {
        /** `seconds` is capped by the server too. */
        const val MAX_SECONDS = 600
        const val MAX_QUERY = 80

        fun productView(productId: String, seconds: Int, source: ActivitySource?) =
            ActivityEvent(ActivityKind.ProductView.wire, productId = productId, seconds = seconds.coerceAtMost(MAX_SECONDS), source = source?.wire)

        fun seen(productId: String, source: ActivitySource?) =
            ActivityEvent(ActivityKind.Seen.wire, productId = productId, source = source?.wire)

        fun search(query: String, results: Int?, categorySlug: String?) =
            ActivityEvent(ActivityKind.Search.wire, query = query.take(MAX_QUERY), results = results, categorySlug = categorySlug, source = ActivitySource.Search.wire)

        fun shareProduct(productId: String, source: ActivitySource?) =
            ActivityEvent(ActivityKind.Share.wire, productId = productId, source = source?.wire)

        fun shareBrand(brandId: String, source: ActivitySource?) =
            ActivityEvent(ActivityKind.Share.wire, brandId = brandId, source = source?.wire)

        /** "More like this", "Not for me" and its Undo: always from under a piece's details. */
        fun opinion(kind: ActivityKind, productId: String) =
            ActivityEvent(kind.wire, productId = productId, source = ActivitySource.Product.wire)
    }
}

/** The request bodies for a list of events: at most [MAX_EVENTS] and [MAX_BYTES] each. */
object ActivityBatches {
    const val MAX_EVENTS = 50
    const val MAX_BYTES = 16 * 1024
    private const val OPEN = "{\"events\":["
    private const val CLOSE = "]}"

    fun bodies(events: List<ActivityEvent>, json: Json = YardJson): List<String> {
        val bodies = mutableListOf<String>()
        val waiting = mutableListOf<String>()
        val wrapper = OPEN.length + CLOSE.length
        var bytes = wrapper
        fun close() {
            if (waiting.isNotEmpty()) bodies += waiting.joinToString(",", OPEN, CLOSE)
            waiting.clear()
            bytes = wrapper
        }
        for (event in events) {
            val one = json.encodeToString(event)
            val size = one.toByteArray(Charsets.UTF_8).size
            // One event too large on its own can never be sent.
            if (wrapper + size > MAX_BYTES) continue
            // The comma before it counts too.
            if (waiting.size == MAX_EVENTS || bytes + size + (if (waiting.isEmpty()) 0 else 1) > MAX_BYTES) close()
            bytes += size + (if (waiting.isEmpty()) 0 else 1)
            waiting += one
        }
        close()
        return bodies
    }
}
