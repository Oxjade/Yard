package space.yardstore.app.core.activity

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Seconds in front, half a card for a second, searches, and where a piece was opened from. */
class ActivityLookTest {
    private var now = 0L

    // region Seconds in front

    private val looks = mutableListOf<Int>()
    private var forgotten = 0
    private val look = ProductLook({ now }, { forgotten }, looks::add)

    private fun front(value: Boolean, afterMs: Long = 0) {
        now += afterMs
        look.front(value)
    }

    @Test fun countsOnlyTheTimeInFront() {
        front(true)
        front(false, 4_000) // put away, or another screen on top
        front(true, 60_000)
        front(false, 5_400)
        assertEquals(listOf(4, 9), looks)
    }

    @Test fun underASecondIsNoLook() {
        front(true)
        front(false, 900)
        assertTrue(looks.isEmpty())
        // The parts of one look still add up.
        front(true, 1_000)
        front(false, 300)
        assertEquals(listOf(1), looks)
    }

    @Test fun neverMoreThanTenMinutes() {
        front(true)
        front(false, 3_600_000)
        front(true, 1_000)
        front(false, 60_000)
        assertEquals(listOf(600), looks)
    }

    @Test fun theSameStateTwiceChangesNothing() {
        front(false)
        front(true)
        front(true, 2_000)
        front(false, 2_000)
        front(false, 2_000)
        assertEquals(listOf(4), looks)
    }

    @Test fun afterHalfAnHourItIsAnotherLook() {
        front(true)
        front(false, 20_000)
        front(true, 31 * 60_000L)
        front(false, 3_000)
        assertEquals(listOf(20, 3), looks)
    }

    @Test fun timeFromBeforeItWasForgottenNeverCountsAgain() {
        front(true)
        front(false, 60_000)
        // Clear my activity, signed out, or Personal picks switched, all within the half hour.
        forgotten += 1
        front(true, 5_000)
        front(false, 1_000)
        assertEquals(listOf(60, 1), looks)
    }

    @Test fun aLookThatWasGoingOnWhenItWasForgottenIsNoLook() {
        front(true)
        now += 30_000
        forgotten += 1
        front(false, 1_000)
        front(true, 1_000)
        front(false, 2_000)
        assertEquals(listOf(2), looks)
    }

    // endregion

    // region Half a card for a second

    private val seen = mutableListOf<String>()
    private val visit = SeenVisit({ now }, seen::add)

    @Test fun halfACardForASecondOnceInAVisit() {
        visit.front = true
        visit.card("tile1", "p1", halfShown = true)
        assertEquals(1_000L, visit.due())
        now += 600
        assertEquals(400L, visit.due())
        now += 400
        assertNull(visit.due())
        assertEquals(listOf("p1"), seen)
        // Scrolled away and back, or in a second tile: once is enough.
        visit.card("tile1", "p1", halfShown = false)
        visit.card("tile1", "p1", halfShown = true)
        visit.card("tile2", "p1", halfShown = true)
        now += 5_000
        assertNull(visit.due())
        assertEquals(listOf("p1"), seen)
    }

    @Test fun scrolledPastIsNotSeen() {
        visit.front = true
        visit.card("tile1", "p1", halfShown = true)
        now += 700
        visit.card("tile1", "p1", halfShown = false)
        now += 700
        assertNull(visit.due())
        visit.card("tile1", "p1", halfShown = true)
        now += 700
        assertEquals(300L, visit.due())
        assertTrue(seen.isEmpty())
    }

    @Test fun nothingIsSeenBehindAnotherScreen() {
        visit.card("tile1", "p1", halfShown = true)
        now += 5_000
        assertNull(visit.due())
        visit.front = true
        // The second starts when the screen is in front.
        assertEquals(1_000L, visit.due())
        now += 500
        visit.front = false
        now += 5_000
        visit.front = true
        assertEquals(1_000L, visit.due())
        assertTrue(seen.isEmpty())
    }

    @Test fun theNextVisitCountsAgain() {
        visit.front = true
        visit.card("tile1", "p1", halfShown = true)
        now += 1_000
        visit.due()
        visit.front = false
        visit.startAgain()
        visit.front = true
        now += 1_000
        visit.due()
        assertEquals(listOf("p1", "p1"), seen)
    }

    @Test fun aTileThatIsUsedForAnotherPieceStartsAgain() {
        visit.front = true
        visit.card("tile1", "p1", halfShown = true)
        now += 900
        visit.card("tile1", "p2", halfShown = true)
        assertEquals(1_000L, visit.due())
        visit.gone("tile1")
        now += 2_000
        assertNull(visit.due())
        assertTrue(seen.isEmpty())
    }

    // endregion

    // region Searches

    private val searches = mutableListOf<ActivityEvent>()
    private val reports = SearchReports({ now }, searches::add)

    @Test fun theSameWordsOnceInTenMinutes() {
        reports.search("  Lace Top ", results = 12, categorySlug = "tops")
        reports.search("lace top", results = 12)
        reports.search("l")
        reports.search("  ")
        assertEquals(1, searches.size)
        with(searches.single()) {
            assertEquals(listOf("search", "lace top", 12, "tops", "search"), listOf(kind, query, results, categorySlug, source))
        }
        now += SearchReports.SAME_SEARCH_MS
        reports.search("lace top")
        reports.search("x".repeat(200))
        assertEquals(3, searches.size)
        assertEquals(80, searches.last().query!!.length)
        reports.forget()
        reports.search("lace top")
        assertEquals(4, searches.size)
    }

    // endregion

    // region Where from

    @Test fun aPieceKnowsWhereItWasOpenedFrom() {
        val trail = ActivityTrail()
        assertNull(trail.arrivalAt("boxy-tee"))
        trail.entered(ActivitySource.ForYou)
        assertEquals(ActivitySource.ForYou, trail.arrivalAt("boxy-tee"))
        trail.linkedTo("boxy-tee")
        assertEquals(ActivitySource.Link, trail.arrivalAt("boxy-tee"))
        // Only the piece that was linked, and only once.
        assertEquals(ActivitySource.ForYou, trail.arrivalAt("boxy-tee"))
        trail.linkedTo("cargo-pant")
        assertEquals(ActivitySource.ForYou, trail.arrivalAt("boxy-tee"))
        assertEquals(ActivitySource.ForYou, trail.arrivalAt("cargo-pant"))
        trail.entered(null)
        assertNull(trail.arrivalAt("cargo-pant"))
    }

    // endregion
}
