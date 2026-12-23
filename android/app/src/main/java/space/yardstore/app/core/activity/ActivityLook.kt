package space.yardstore.app.core.activity

/** Where the shopper is and what a product was opened from. Used on the main thread only. */
class ActivityTrail {
    private var current: ActivitySource? = null
    private var linked: String? = null

    /** A screen came to the front (null: one that isn't a source, e.g. the bag). */
    fun entered(source: ActivitySource?) {
        current = source
    }

    /** The product [slug] is about to be opened by a link from outside the app. */
    fun linkedTo(slug: String) {
        linked = slug
    }

    /** What the product [slug] was opened from. Ask once, when its screen first appears. */
    fun arrivalAt(slug: String): ActivitySource? {
        val fromLink = linked == slug
        linked = null
        return if (fromLink) ActivitySource.Link else current
    }
}

/**
 * How long one product screen was in front, in seconds. The time stops while another screen, a
 * sheet or another app covers it. Each time it stops being in front the total so far goes to
 * [onLook]; the server makes looks at the same piece within half an hour one longer look, so the
 * total starts again after a longer break, and once what was collected is forgotten.
 */
class ProductLook(
    private val now: () -> Long,
    /** Goes up when what was collected is forgotten ([ActivityCenter.forgotten]). */
    private val forgotten: () -> Int,
    private val onLook: (seconds: Int) -> Unit,
) {
    private var since: Long? = null
    private var total = 0L
    private var sent = 0
    private var leftAt: Long? = null
    private var counted = forgotten()

    fun front(inFront: Boolean) {
        val at = now()
        if (inFront) {
            if (since != null) return
            if (leftAt?.let { at - it > SAME_LOOK_MS } == true) startAgain()
            startAgainIfForgotten()
            since = at
            return
        }
        val from = since ?: return
        since = null
        leftAt = at
        // Signed out with the piece still on screen: that time was the last person's.
        if (startAgainIfForgotten()) return
        total += (at - from).coerceAtLeast(0)
        if (total < 1000) return
        val seconds = Math.round(total / 1000.0).toInt().coerceAtMost(ActivityEvent.MAX_SECONDS)
        if (seconds <= sent) return
        sent = seconds
        onLook(seconds)
    }

    private fun startAgain() {
        total = 0
        sent = 0
    }

    private fun startAgainIfForgotten(): Boolean {
        val times = forgotten()
        if (times == counted) return false
        counted = times
        startAgain()
        return true
    }

    companion object {
        const val SAME_LOOK_MS = 30 * 60_000L
    }
}

/**
 * One visit to a screen with cards on it: a piece whose card stayed at least half on screen for a
 * second is seen, once in the visit. Pure bookkeeping on the main thread; [ActivityPlace] keeps the
 * one coroutine that waits for [due].
 */
class SeenVisit(
    private val now: () -> Long,
    private val onSeen: (productId: String) -> Unit,
) {
    private class Showing(val productId: String, var since: Long)

    private val showing = LinkedHashMap<Any, Showing>()
    private val seen = HashSet<String>()

    /** Is the screen itself in front? */
    var front: Boolean = false
        set(value) {
            if (field == value) return
            field = value
            if (value) showing.values.forEach { it.since = now() }
        }

    /** The screen was left and opened again: everything can be seen once more. */
    fun startAgain() {
        seen.clear()
        showing.values.forEach { it.since = now() }
    }

    /** At least half of [card] (one tile) is on screen, or no longer is. */
    fun card(card: Any, productId: String, halfShown: Boolean) {
        if (!halfShown) {
            showing.remove(card)
            return
        }
        if (showing[card]?.productId != productId) showing[card] = Showing(productId, now())
    }

    fun gone(card: Any) {
        showing.remove(card)
    }

    /** Reports the pieces that have been on screen for long enough; returns how long until the next one is, or null. */
    fun due(): Long? {
        if (!front) return null
        val at = now()
        var next: Long? = null
        for (it in showing.values) {
            if (it.productId in seen) continue
            val left = SEEN_MS - (at - it.since)
            if (left <= 0) {
                seen += it.productId
                onSeen(it.productId)
            } else {
                next = minOf(next ?: left, left)
            }
        }
        return next
    }

    companion object {
        const val SEEN_MS = 1000L
    }
}

/** Searches worth sending: two letters or more, and the same words once in ten minutes. In memory only. */
class SearchReports(private val now: () -> Long, private val onSearch: (ActivityEvent) -> Unit) {
    private val last = HashMap<String, Long>()

    /** [results]: the pieces found; null when filters narrowed them. */
    fun search(query: String, results: Int? = null, categorySlug: String? = null) {
        val words = query.trim().lowercase()
        val at = now()
        if (words.length < 2 || last[words]?.let { at - it < SAME_SEARCH_MS } == true) return
        last[words] = at
        onSearch(ActivityEvent.search(words, results, categorySlug))
    }

    fun forget() = last.clear()

    companion object {
        const val SAME_SEARCH_MS = 10 * 60_000L
    }
}
