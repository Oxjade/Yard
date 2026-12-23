package space.yardstore.app.features.home

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.networking.APIError
import kotlin.coroutines.cancellation.CancellationException

/**
 * Home feed freshness (HomeFreshness.kt): the seeded brand-tile shuffle, unseen-first ordering, the
 * seen record's 500 / 3-day trim, the 15-minute staleness and the sort=fresh → sort=new fallback.
 * Mirrors the iOS HomeFreshnessTests (same vectors).
 */
class HomeFreshnessTest {
    private val letters = "abcdefgh".map { it.toString() }
    private val day = 24L * 60 * 60 * 1000

    // region Seeded shuffle

    @Test fun seededShuffleMatchesTheSharedVectors() {
        // Same SplitMix64 + Fisher–Yates as iOS: the same seed gives the same order on both.
        assertEquals("cfadegbh", HomeFeedOrder.seededShuffle(letters, 0).joinToString(""))
        assertEquals("edchfgab", HomeFeedOrder.seededShuffle(letters, 1).joinToString(""))
        assertEquals("dbgceahf", HomeFeedOrder.seededShuffle(letters, 42).joinToString(""))
        assertEquals("bfdcageh", HomeFeedOrder.seededShuffle(letters, 2_147_483_647).joinToString(""))
    }

    @Test fun seededShuffleIsAStablePermutation() {
        for (seed in listOf(0, 7, 99, 123_456, HomeFeedOrder.MAX_SEED)) {
            val once = HomeFeedOrder.seededShuffle(letters, seed)
            assertEquals(once, HomeFeedOrder.seededShuffle(letters, seed))
            assertEquals(letters, once.sorted())
        }
        assertNotEquals(HomeFeedOrder.seededShuffle(letters, 1), HomeFeedOrder.seededShuffle(letters, 2))
        assertEquals(emptyList<String>(), HomeFeedOrder.seededShuffle(emptyList<String>(), 5))
        assertEquals(listOf("only"), HomeFeedOrder.seededShuffle(listOf("only"), 5))
        // The input is never changed.
        val input = letters.toMutableList()
        HomeFeedOrder.seededShuffle(input, 3)
        assertEquals(letters, input)
    }

    @Test fun randomSeedStaysInTheServerRange() {
        repeat(500) {
            val seed = HomeFeedOrder.randomSeed()
            assertTrue(seed in 0..2_147_483_647)
        }
    }

    // endregion

    // region Seen first

    @Test fun seenFirstPutsUnseenFirstAndKeepsEachGroupsOrder() {
        val ids = listOf("p1", "p2", "p3", "p4", "p5", "p6")
        assertEquals(listOf("p2", "p3", "p5", "p6", "p1", "p4"), HomeFeedOrder.seenFirst(ids, setOf("p1", "p4", "p9")) { it })
        assertEquals(ids, HomeFeedOrder.seenFirst(ids, emptySet()) { it })
        assertEquals(ids, HomeFeedOrder.seenFirst(ids, ids.toSet()) { it })
        assertEquals(emptyList<String>(), HomeFeedOrder.seenFirst(emptyList<String>(), setOf("p1")) { it })
    }

    @Test fun productIdComesFromProductTileKeysOnly() {
        assertEquals("prd_1", HomeFeedOrder.productId("p-prd_1"))
        assertNull(HomeFeedOrder.productId("b-brd_1"))
        assertNull(HomeFeedOrder.productId("d-drp_1"))
        assertNull(HomeFeedOrder.productId("home-founding"))
        assertNull(HomeFeedOrder.productId(42))
        assertNull(HomeFeedOrder.productId(null))
    }

    // endregion

    // region Seen record

    @Test fun trimForgetsOldEntriesAndKeepsTheNewest500() {
        val now = 1_800_000_000_000L
        val trimmed = HomeSeenLog.trimmed(
            mapOf(
                "fresh" to now - 60_000,
                "two-days" to now - 2 * day,
                "almost-three" to now - (2.9 * day).toLong(),
                "too-old" to now - (3.1 * day).toLong(),
            ),
            now,
        )
        assertEquals(setOf("fresh", "two-days", "almost-three"), trimmed.keys)

        // id-0 is the oldest, id-599 the newest; all within the last 3 days.
        val many = (0 until 600).associate { "id-$it" to now - (600 - it) * 1000L }
        val capped = HomeSeenLog.trimmed(many, now)
        assertEquals(500, capped.size)
        assertFalse("id-99" in capped)
        assertTrue("id-100" in capped)
        assertTrue("id-599" in capped)
    }

    @Test fun seenStorePersistsMarksAndForgetsOldOnes() {
        val prefs = HomeMemoryPrefs()
        var now = 1_800_000_000_000L
        val store = HomeSeenStore(prefsProvider = { prefs }, clock = { now })
        assertTrue(store.seenIds().isEmpty())

        store.markSeen("prd_1")
        store.markSeen("prd_2")
        store.markSeen("prd_old", atMs = now - 4 * day)
        assertEquals(setOf("prd_1", "prd_2"), store.seenIds())
        store.flush()
        assertTrue(prefs.getString(HomeSeenStore.STORAGE_KEY, null)!!.contains("prd_2"))

        val reopened = HomeSeenStore(prefsProvider = { prefs }, clock = { now })
        assertEquals(setOf("prd_1", "prd_2"), reopened.seenIds())
        now += 4 * day
        assertEquals(emptySet<String>(), reopened.seenIds())

        reopened.clear()
        assertNull(prefs.getString(HomeSeenStore.STORAGE_KEY, null))
    }

    @Test fun seenStoreWritesAtMostEveryFewSeconds() {
        val prefs = HomeMemoryPrefs()
        var now = 1_800_000_000_000L
        val store = HomeSeenStore(prefsProvider = { prefs }, clock = { now })
        store.markSeen("prd_1") // first mark: written
        assertTrue(prefs.getString(HomeSeenStore.STORAGE_KEY, null)!!.contains("prd_1"))
        now += 1_000
        store.markSeen("prd_2") // within the interval: kept in memory
        assertFalse(prefs.getString(HomeSeenStore.STORAGE_KEY, null)!!.contains("prd_2"))
        assertTrue("prd_2" in store.seenIds())
        now += HomeSeenStore.SAVE_INTERVAL_MS
        store.markSeen("prd_3") // past the interval: everything written
        val written = prefs.getString(HomeSeenStore.STORAGE_KEY, null)!!
        assertTrue(written.contains("prd_2") && written.contains("prd_3"))
    }

    @Test fun withPersonalPicksOffNoListIsKept() {
        val prefs = HomeMemoryPrefs()
        val store = HomeSeenStore(prefsProvider = { prefs })
        store.markSeen("prd_1")
        store.personalPicks(false)
        assertNull(prefs.getString(HomeSeenStore.STORAGE_KEY, null))
        store.markSeen("prd_2")
        store.flush()
        assertTrue(store.seenIds().isEmpty())
        assertNull(prefs.getString(HomeSeenStore.STORAGE_KEY, null))
        // Switched on again: it starts from nothing.
        store.personalPicks(true)
        store.markSeen("prd_3")
        assertEquals(setOf("prd_3"), store.seenIds())
    }

    @Test fun untilPersonalPicksIsKnownNothingIsWritten() {
        val prefs = HomeMemoryPrefs()
        val store = HomeSeenStore(prefsProvider = { prefs })
        store.personalPicks(null)
        store.markSeen("prd_1")
        store.flush()
        assertEquals(setOf("prd_1"), store.seenIds())
        assertNull(prefs.getString(HomeSeenStore.STORAGE_KEY, null))
        store.personalPicks(true)
        assertTrue(prefs.getString(HomeSeenStore.STORAGE_KEY, null)!!.contains("prd_1"))
    }

    @Test fun seenStoreWithoutPreferencesKeepsMarksInMemory() {
        val store = HomeSeenStore(prefsProvider = { null })
        store.markSeen("prd_1")
        store.flush()
        assertEquals(setOf("prd_1"), store.seenIds())
    }

    // endregion

    // region Staleness and fallback

    @Test fun staleAfterFifteenMinutes() {
        val loaded = 1_800_000_000_000L
        assertFalse(HomeFeedOrder.isStale(null, loaded))
        assertFalse(HomeFeedOrder.isStale(loaded, loaded))
        assertFalse(HomeFeedOrder.isStale(loaded, loaded + 14 * 60_000 + 59_000))
        assertTrue(HomeFeedOrder.isStale(loaded, loaded + 15 * 60_000))
        assertTrue(HomeFeedOrder.isStale(loaded, loaded + 3 * 60 * 60_000))
    }

    @Test fun fallsBackToNewOnlyOnA400() {
        assertTrue(HomeFeedOrder.shouldFallBackToNew(APIError(400, "validation", "Invalid sort.")))
        assertFalse(HomeFeedOrder.shouldFallBackToNew(APIError(500, "server_error", "Boom")))
        assertFalse(HomeFeedOrder.shouldFallBackToNew(APIError(429, "rate_limited", "Slow down")))
        assertFalse(HomeFeedOrder.shouldFallBackToNew(APIError(0, "network", "Offline")))
        assertFalse(HomeFeedOrder.shouldFallBackToNew(CancellationException("gone")))
    }

    @Test fun forYouQueryCarriesTheSeedOnlyWithFresh() {
        assertEquals(
            listOf("sort" to "fresh", "seed" to "42", "limit" to "24", "offset" to "24"),
            HomeFeedOrder.forYouQuery(seed = 42, offset = 24, limit = 24, fresh = true),
        )
        assertEquals(
            listOf("sort" to "new", "limit" to "24", "offset" to "0"),
            HomeFeedOrder.forYouQuery(seed = 42, offset = 0, limit = 24, fresh = false),
        )
    }

    // endregion
}
