package space.yardstore.app.features.home

import android.content.SharedPreferences
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import space.yardstore.app.core.Config
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.core.networking.APIError
import java.util.Collections
import kotlin.random.Random

// What keeps Home from feeling stuck: a fresh For you order per refresh (server `sort=fresh` with a
// seed, brand tiles shuffled with the same seed), seen pieces moved down, and when a feed counts as
// stale. Pure functions here; the model and views wire them (HomeFeedModel, HomeView). Mirrors
// `HomeFreshness.swift`, same algorithms and numbers.

/** Ordering rules for the Home feed (iOS `HomeFeedOrder`). */
object HomeFeedOrder {
    /** The largest seed the server accepts (`seed` is an integer 0…2147483647). */
    const val MAX_SEED: Int = Int.MAX_VALUE
    /** A feed that last loaded this long ago is refreshed when the app comes back (15 minutes). */
    const val STALE_AFTER_MS: Long = 15L * 60 * 1000

    private val GOLDEN: Long = 0x9E3779B97F4A7C15uL.toLong()
    private val MIX_1: Long = 0xBF58476D1CE4E5B9uL.toLong()
    private val MIX_2: Long = 0x94D049BB133111EBuL.toLong()

    /** A new seed for the For you order (a new one on every refresh; paging keeps it). */
    fun randomSeed(): Int = Random.nextInt() and MAX_SEED

    /**
     * [items] shuffled the same way every time for the same [seed] (SplitMix64 drives a
     * Fisher–Yates shuffle; iOS computes the identical order). The For you brand tiles use the
     * feed's seed, so they reshuffle with every refresh and stay put while paging.
     */
    fun <T> seededShuffle(items: List<T>, seed: Int): List<T> {
        val result = items.toMutableList()
        if (result.size < 2) return result
        var state = seed.toLong()
        for (i in result.size - 1 downTo 1) {
            state += GOLDEN
            var z = state
            z = (z xor (z ushr 30)) * MIX_1
            z = (z xor (z ushr 27)) * MIX_2
            z = z xor (z ushr 31)
            val j = (z.toULong() % (i + 1).toULong()).toInt()
            if (j != i) Collections.swap(result, i, j)
        }
        return result
    }

    /**
     * Unseen items first, then the ones already seen; each group keeps its order. Applied to every
     * page as it arrives (so pages already on screen never move).
     */
    fun <T> seenFirst(items: List<T>, seen: Set<String>, id: (T) -> String): List<T> {
        if (seen.isEmpty()) return items
        val (already, unseen) = items.partition { id(it) in seen }
        return unseen + already
    }

    /**
     * Whether a feed that last loaded at [loadedAtMs] should be refreshed when the app comes back to
     * the foreground at [nowMs]: 15 minutes or more. Never for a feed that hasn't loaded yet.
     */
    fun isStale(loadedAtMs: Long?, nowMs: Long): Boolean =
        loadedAtMs != null && nowMs - loadedAtMs >= STALE_AFTER_MS

    /**
     * Whether a failed For you request should be retried ([retryAfterBadRequest]): a 400. With
     * picks, the same page is asked again without them; a `sort=fresh` page without picks falls back
     * to `sort=new` (an older server rejects the unknown sort), and the session then stays on it.
     */
    fun shouldFallBackToNew(error: Throwable): Boolean = error is APIError && error.status == 400

    /**
     * The query of one For you page: `sort=fresh&seed=` while the server takes it, else `sort=new`.
     * A `sort=fresh` page also carries the device's picks (HomeInterests.kt): `interests=<slugs>` and
     * `looks=<slugs>`, comma-separated, each left out when empty.
     */
    fun forYouQuery(
        seed: Int,
        offset: Int,
        limit: Int,
        fresh: Boolean,
        picks: HomePicks = HomePicks.Empty,
    ): List<Pair<String, String?>> = buildList {
        if (fresh) {
            add("sort" to "fresh")
            add("seed" to seed.toString())
        } else {
            add("sort" to "new")
        }
        add("limit" to limit.toString())
        add("offset" to offset.toString())
        if (fresh) {
            if (picks.interests.isNotEmpty()) add("interests" to picks.interests.joinToString(","))
            if (picks.looks.isNotEmpty()) add("looks" to picks.looks.joinToString(","))
        }
    }

    /** The product id behind a feed grid key (`HomeFeedItem.id`, "p-<id>"); null for brand / drop tiles. */
    fun productId(key: Any?): String? = (key as? String)?.takeIf { it.startsWith("p-") }?.substring(2)
}

/** The seen record's rules: product id → when its tile last appeared (ms since 1970). iOS `HomeSeenLog`. */
object HomeSeenLog {
    /** Keep at most this many ids (the most recently seen). */
    const val LIMIT: Int = 500
    /** Forget ids not seen for this long (3 days). */
    const val MAX_AGE_MS: Long = 3L * 24 * 60 * 60 * 1000

    /** [entries] without ids older than 3 days, then only the 500 most recently seen. */
    fun trimmed(entries: Map<String, Long>, nowMs: Long): Map<String, Long> {
        val oldest = nowMs - MAX_AGE_MS
        val recent = entries.filterValues { it >= oldest }
        if (recent.size <= LIMIT) return recent
        return recent.entries
            .sortedWith(compareByDescending<Map.Entry<String, Long>> { it.value }.thenBy { it.key })
            .take(LIMIT)
            .associate { it.key to it.value }
    }
}

/**
 * Product ids whose tiles appeared in the Home feed, kept on this device only (the app's
 * SharedPreferences `yard`, key `yard.home.seen`: a JSON object id → ms since 1970): the last 500,
 * none older than 3 days. New pages put unseen pieces first. Writes are batched (at most every few
 * seconds, plus [flush] when the app leaves the foreground). In memory when there are no
 * preferences (unit tests). With Personal picks off there is no such list ([personalPicks]).
 * iOS `HomeSeenStore` (UserDefaults).
 */
class HomeSeenStore(
    private val prefsProvider: () -> SharedPreferences? = { Config.preferences },
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private var entries: MutableMap<String, Long>? = null
    private var lastSaveMs: Long = Long.MIN_VALUE
    private var hasUnsaved = false
    /** Personal picks as last told; a store that isn't told keeps its list. */
    private var picks: Boolean? = true

    /**
     * Personal picks: off forgets the list and keeps none, so every page stays in the server's order;
     * null (not known yet) keeps it in memory and writes nothing.
     */
    @Synchronized
    fun personalPicks(on: Boolean?) {
        picks = on
        if (on == false) clear() else flush()
    }

    /** Ids seen in the last 3 days (at most 500). */
    @Synchronized
    fun seenIds(nowMs: Long = clock()): Set<String> = HomeSeenLog.trimmed(loaded(), nowMs).keys

    /** A product tile appeared on screen. */
    @Synchronized
    fun markSeen(productId: String, atMs: Long = clock()) {
        if (picks == false) return
        val map = loaded()
        map[productId] = atMs
        if (map.size > HomeSeenLog.LIMIT + 100) replace(HomeSeenLog.trimmed(map, atMs))
        hasUnsaved = true
        if (lastSaveMs == Long.MIN_VALUE || atMs - lastSaveMs >= SAVE_INTERVAL_MS) save(atMs)
    }

    /** Writes marks not saved yet (the app is leaving the foreground, a feed refreshes). */
    @Synchronized
    fun flush() {
        if (hasUnsaved) save(clock())
    }

    /** Forgets everything (tests, screenshots). */
    @Synchronized
    fun clear() {
        entries = mutableMapOf()
        hasUnsaved = false
        lastSaveMs = Long.MIN_VALUE
        prefsProvider()?.edit()?.remove(STORAGE_KEY)?.apply()
    }

    private fun loaded(): MutableMap<String, Long> {
        entries?.let { return it }
        val raw = prefsProvider()?.getString(STORAGE_KEY, null)
        val stored = raw?.let { runCatching { YardJson.decodeFromString(serializer, it) }.getOrNull() }.orEmpty()
        return HomeSeenLog.trimmed(stored, clock()).toMutableMap().also { entries = it }
    }

    private fun replace(map: Map<String, Long>) {
        entries = map.toMutableMap()
    }

    private fun save(nowMs: Long) {
        if (picks != true) return
        val trimmed = HomeSeenLog.trimmed(loaded(), nowMs)
        replace(trimmed)
        prefsProvider()?.edit()?.putString(STORAGE_KEY, YardJson.encodeToString(serializer, trimmed))?.apply()
        lastSaveMs = nowMs
        hasUnsaved = false
    }

    companion object {
        const val STORAGE_KEY = "yard.home.seen"
        /** Ms between two writes while tiles keep appearing. */
        const val SAVE_INTERVAL_MS: Long = 3_000

        private val serializer = MapSerializer(String.serializer(), Long.serializer())

        /** The app's record (Home feed models use it); `ActivityCenter` tells it about Personal picks. */
        val shared: HomeSeenStore by lazy { HomeSeenStore().apply { personalPicks(null) } }
    }
}
