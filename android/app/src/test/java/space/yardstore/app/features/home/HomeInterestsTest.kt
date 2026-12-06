package space.yardstore.app.features.home

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * For you, made yours (HomeInterests.kt, HomeFreshness.kt): the picks, the `interests=`/`looks=`
 * query, the 400 retry without them before `sort=new`, when For you starts over and the "Make For
 * You yours" card's 14-day "Not now". Mirrors the iOS HomeInterestsTests (same cases).
 */
class HomeInterestsTest {
    private val day = 86_400L
    private val now = 1_800_000_000L

    private fun line(query: List<Pair<String, String?>>) = query.map { "${it.first}=${it.second ?: ""}" }

    // region Picks

    @Test fun picksDropBlanksAndRepeatsAndKeepTheirOrder() {
        val picks = HomePicks(listOf("tops", " ", "outerwear", "tops", " bags "), listOf("vintage", "", "vintage", "luxury"))
        assertEquals(listOf("tops", "outerwear", "bags"), picks.interests)
        assertEquals(listOf("vintage", "luxury"), picks.looks)
        assertFalse(picks.isEmpty)
        assertTrue(HomePicks.Empty.isEmpty)
        assertTrue(HomePicks(listOf(" "), listOf("")).isEmpty)
        assertFalse(HomePicks(emptyList(), listOf("minimalist")).isEmpty)
    }

    @Test fun picksReadTheStoredCommaStringsAndCompareByValue() {
        val picks = HomePicks.fromStored("tops,,outerwear,tops", "")
        assertEquals(HomePicks(listOf("tops", "outerwear"), emptyList()), picks)
        assertEquals(HomePicks(listOf("tops", "outerwear"), emptyList()).hashCode(), picks.hashCode())
        assertEquals(HomePicks.Empty, HomePicks.fromStored("", ""))
        assertNotEquals(HomePicks(listOf("tops"), emptyList()), HomePicks(emptyList(), listOf("tops")))
    }

    @Test fun storedPicksAreEmptyWithoutPreferences() {
        // Plain unit tests have no SharedPreferences.
        assertEquals(HomePicks.Empty, HomePicks.stored())
    }

    // endregion

    // region Query

    @Test fun forYouQueryCarriesThePicksAfterThePage() {
        val picks = HomePicks(listOf("tops", "outerwear"), listOf("vintage", "avant-garde"))
        assertEquals(
            listOf("sort=fresh", "seed=42", "limit=24", "offset=24", "interests=tops,outerwear", "looks=vintage,avant-garde"),
            line(HomeFeedOrder.forYouQuery(42, 24, 24, fresh = true, picks = picks)),
        )
    }

    @Test fun forYouQueryLeavesOutEmptyPicks() {
        assertEquals(
            listOf("sort=fresh", "seed=7", "limit=24", "offset=0", "looks=luxury"),
            line(HomeFeedOrder.forYouQuery(7, 0, 24, fresh = true, picks = HomePicks(emptyList(), listOf("luxury")))),
        )
        assertEquals(
            listOf("sort=fresh", "seed=7", "limit=24", "offset=0", "interests=tops"),
            line(HomeFeedOrder.forYouQuery(7, 0, 24, fresh = true, picks = HomePicks(listOf("tops"), emptyList()))),
        )
        val none = HomeFeedOrder.forYouQuery(7, 0, 24, fresh = true, picks = HomePicks.Empty)
        assertEquals(listOf("sort=fresh", "seed=7", "limit=24", "offset=0"), line(none))
        assertEquals(none, HomeFeedOrder.forYouQuery(7, 0, 24, fresh = true))
    }

    @Test fun forYouQueryWithSortNewNeverCarriesPicks() {
        val picks = HomePicks(listOf("tops"), listOf("vintage"))
        assertEquals(listOf("sort=new", "limit=24", "offset=0"), line(HomeFeedOrder.forYouQuery(42, 0, 24, fresh = false, picks = picks)))
    }

    // endregion

    // region 400 retry

    @Test fun aFourHundredWithPicksRetriesWithoutThemBeforeSortNew() {
        val first = HomeForYouRequest(fresh = true, picks = HomePicks(listOf("tops"), listOf("vintage")))
        val second = HomeFeedOrder.retryAfterBadRequest(first)
        assertEquals(HomeForYouRequest(fresh = true, picks = HomePicks.Empty), second)
        val third = second?.let { HomeFeedOrder.retryAfterBadRequest(it) }
        assertEquals(HomeForYouRequest(fresh = false, picks = HomePicks.Empty), third)
        assertNull(third?.let { HomeFeedOrder.retryAfterBadRequest(it) })
    }

    @Test fun aFourHundredWithoutPicksFallsStraightBackToSortNew() {
        assertEquals(
            HomeForYouRequest(fresh = false, picks = HomePicks.Empty),
            HomeFeedOrder.retryAfterBadRequest(HomeForYouRequest(fresh = true, picks = HomePicks.Empty)),
        )
        assertNull(HomeFeedOrder.retryAfterBadRequest(HomeForYouRequest(fresh = false, picks = HomePicks.Empty)))
    }

    // endregion

    // region Starting over

    @Test fun forYouStartsOverOnlyWhenThePicksDiffer() {
        val picks = HomePicks(listOf("tops"), emptyList())
        assertFalse(HomeFeedOrder.picksChanged(null, picks))
        assertFalse(HomeFeedOrder.picksChanged(picks, HomePicks(listOf("tops", " "), listOf(""))))
        assertTrue(HomeFeedOrder.picksChanged(HomePicks.Empty, picks))
        assertTrue(HomeFeedOrder.picksChanged(picks, HomePicks.Empty))
        assertTrue(HomeFeedOrder.picksChanged(picks, HomePicks(listOf("tops"), listOf("vintage"))))
    }

    // endregion

    // region "Make For You yours" card

    @Test fun cardShowsWithoutPicksUntilNotNow() {
        assertTrue(HomeInterestsPrompt.shouldShow(HomePicks.Empty, 0, now))
        assertFalse(HomeInterestsPrompt.shouldShow(HomePicks(listOf("tops"), emptyList()), 0, now))
        assertFalse(HomeInterestsPrompt.shouldShow(HomePicks(emptyList(), listOf("vintage")), 0, now))
    }

    @Test fun notNowHidesTheCardForFourteenDays() {
        assertFalse(HomeInterestsPrompt.shouldShow(HomePicks.Empty, now, now))
        assertFalse(HomeInterestsPrompt.shouldShow(HomePicks.Empty, now - 13 * day, now))
        assertFalse(HomeInterestsPrompt.shouldShow(HomePicks.Empty, now - 14 * day + 1, now))
        assertTrue(HomeInterestsPrompt.shouldShow(HomePicks.Empty, now - 14 * day, now))
        assertTrue(HomeInterestsPrompt.shouldShow(HomePicks.Empty, now - 30 * day, now))
        // Picks saved later still hide it, whatever the dismissal.
        assertFalse(HomeInterestsPrompt.shouldShow(HomePicks(listOf("tops"), emptyList()), now - 30 * day, now))
    }

    @Test fun cardWords() {
        assertEquals("Make For You yours", HomeInterestsPrompt.TITLE)
        assertEquals("Pick what you're into and we'll show more of it.", HomeInterestsPrompt.MESSAGE)
        assertEquals("Pick", HomeInterestsPrompt.PICK)
        assertEquals("Not now", HomeInterestsPrompt.NOT_NOW)
        assertEquals(14 * day, HomeInterestsPrompt.SNOOZE_SECONDS)
        assertEquals("yard.home.interestsCardDismissedAt", HomeInterestsPrompt.DISMISSED_AT_KEY)
    }

    // endregion
}
