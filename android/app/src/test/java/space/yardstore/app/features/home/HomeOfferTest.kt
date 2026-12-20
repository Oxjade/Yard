package space.yardstore.app.features.home

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.models.Shopper
import space.yardstore.app.core.models.ShopperBrand
import space.yardstore.app.core.models.YardJson
import java.time.Instant

// The offer strip at the top of Home (HomeOffer.kt): reading GET /api/announcement (null, the seed
// offer, unknown fields, half or unsafe links, bad JSON), who sees it (dismissed id, end date,
// non-sellers), where its link goes, and the store dropping the strip on any failure. Same cases as
// the iOS app's HomeOfferTests.swift.

private const val SEED_OFFER =
    """{"announcement":{"id":"ann_1","message":"Your first 3 months on us.","linkLabel":"Start selling now","linkPath":"/sell","audience":"non_sellers","endsAt":null}}"""

class HomeOfferDecodingTest {
    private fun decode(json: String): HomeAnnouncementResponse =
        YardJson.decodeFromString(HomeAnnouncementResponse.serializer(), json)

    @Test fun nullAnnouncementIsNoStrip() {
        assertNull(decode("""{"announcement":null}""").offer())
        assertNull(decode("""{}""").offer())
    }

    @Test fun theSeedOfferReadsInFull() {
        assertEquals(
            HomeAnnouncement(
                id = "ann_1",
                message = "Your first 3 months on us.",
                link = HomeAnnouncement.Link(label = "Start selling now", path = "/sell"),
                audience = HomeOfferAudience.NonSellers,
                endsAt = null,
            ),
            decode(SEED_OFFER).offer(),
        )
    }

    @Test fun unknownFieldsAreIgnored() {
        val json = """{"announcement":{"id":"ann_2","message":"Hi","linkLabel":null,"linkPath":null,"audience":"everyone","endsAt":"2027-01-01T00:00:00.000Z","theme":"acid","priority":3,"extra":{"a":[1,2]}},"version":2}"""
        val offer = decode(json).offer()!!
        assertEquals("ann_2", offer.id)
        assertEquals("Hi", offer.message)
        assertNull(offer.link)
        assertEquals(HomeOfferAudience.Everyone, offer.audience)
        assertEquals("2027-01-01T00:00:00.000Z", offer.endsAt)
        assertEquals(Instant.parse("2027-01-01T00:00:00Z"), offer.endsAtInstant)
    }

    @Test fun missingIdOrEmptyMessageIsNoStrip() {
        assertNull(decode("""{"announcement":{"message":"Hi","audience":"everyone"}}""").offer())
        assertNull(decode("""{"announcement":{"id":"","message":"Hi"}}""").offer())
        assertNull(decode("""{"announcement":{"id":"a","message":"   "}}""").offer())
        assertNull(decode("""{"announcement":{"id":"a","message":null}}""").offer())
        assertNull(decode("""{"announcement":{"id":7,"message":"Hi"}}""").offer())
        assertNull(decode("""{"announcement":"Your first 3 months on us."}""").offer())
        assertNull(decode("""{"announcement":[1,2]}""").offer())
    }

    @Test fun badJsonFails() {
        assertThrows(Exception::class.java) { decode("""[1,2,3]""") }
        assertThrows(Exception::class.java) { decode("""<html>Bad gateway</html>""") }
    }

    @Test fun messageIsOneLine() {
        val offer = decode("""{"announcement":{"id":"a","message":"  Your first\n3 months\r\n\non us.  "}}""").offer()
        assertEquals("Your first 3 months on us.", offer?.message)
    }

    @Test fun aHalfLinkKeepsTheWordsWithoutALink() {
        val labelOnly = decode("""{"announcement":{"id":"a","message":"Hi","linkLabel":"Start selling now","linkPath":null}}""").offer()
        assertEquals("Hi", labelOnly?.message)
        assertNull(labelOnly?.link)
        val pathOnly = decode("""{"announcement":{"id":"a","message":"Hi","linkLabel":" ","linkPath":"/sell"}}""").offer()
        assertEquals("Hi", pathOnly?.message)
        assertNull(pathOnly?.link)
        val nonString = decode("""{"announcement":{"id":"a","message":"Hi","linkLabel":{"text":"Go"},"linkPath":"/sell"}}""").offer()
        assertEquals("Hi", nonString?.message)
        assertNull(nonString?.link)
    }

    @Test fun anUnsafePathDropsTheLink() {
        val paths = listOf("//evil.example/sell", "https://evil.example/sell", "sell", "javascript:alert(1)", "/\\evil.example", "/sell now", "/sell\u200B")
        for (path in paths) {
            val escaped = path.replace("\\", "\\\\")
            val offer = decode("""{"announcement":{"id":"a","message":"Hi","linkLabel":"Go","linkPath":"$escaped"}}""").offer()
            assertEquals(path, "Hi", offer?.message)
            assertNull(path, offer?.link)
        }
    }

    @Test fun audienceValues() {
        assertEquals(HomeOfferAudience.Everyone, HomeOfferAudience.from("everyone"))
        assertEquals(HomeOfferAudience.NonSellers, HomeOfferAudience.from("non_sellers"))
        assertEquals(HomeOfferAudience.Everyone, HomeOfferAudience.from(null))
        assertEquals(HomeOfferAudience.Everyone, HomeOfferAudience.from(""))
        assertEquals(HomeOfferAudience.Unknown("sellers"), HomeOfferAudience.from("sellers"))
    }
}

class HomeOfferRulesTest {
    private val now: Instant = Instant.ofEpochSecond(1_800_000_000)

    private fun offer(id: String = "ann_1", audience: HomeOfferAudience = HomeOfferAudience.Everyone, endsAt: String? = null) =
        HomeAnnouncement(
            id = id,
            message = "Your first 3 months on us.",
            link = HomeAnnouncement.Link("Start selling now", "/sell"),
            audience = audience,
            endsAt = endsAt,
        )

    @Test fun noAnnouncementShowsNothing() {
        assertNull(HomeOfferRules.visible(null, dismissedId = "", isSeller = false, now = now))
    }

    @Test fun aDismissedIdStaysHiddenAndANewIdShowsAgain() {
        assertNull(HomeOfferRules.visible(offer(id = "ann_1"), dismissedId = "ann_1", isSeller = false, now = now))
        assertEquals("ann_2", HomeOfferRules.visible(offer(id = "ann_2"), dismissedId = "ann_1", isSeller = false, now = now)?.id)
        assertEquals("ann_1", HomeOfferRules.visible(offer(id = "ann_1"), dismissedId = "", isSeller = false, now = now)?.id)
    }

    @Test fun anOfferPastItsEndIsHidden() {
        assertNull(HomeOfferRules.visible(offer(endsAt = now.minusSeconds(1).toString()), "", isSeller = false, now = now))
        assertNull(HomeOfferRules.visible(offer(endsAt = now.toString()), "", isSeller = false, now = now))
        assertNotNull(HomeOfferRules.visible(offer(endsAt = now.plusSeconds(3_600).toString()), "", isSeller = false, now = now))
        assertNotNull(HomeOfferRules.visible(offer(endsAt = null), "", isSeller = false, now = now))
    }

    @Test fun nonSellersOffersSkipPeopleWhoAlreadySell() {
        val forNonSellers = offer(audience = HomeOfferAudience.NonSellers)
        assertNotNull(HomeOfferRules.visible(forNonSellers, "", isSeller = false, now = now))
        assertNull(HomeOfferRules.visible(forNonSellers, "", isSeller = true, now = now))
        assertNull("waits for the session", HomeOfferRules.visible(forNonSellers, "", isSeller = null, now = now))
    }

    @Test fun everyoneOffersShowToSellersToo() {
        assertNotNull(HomeOfferRules.visible(offer(audience = HomeOfferAudience.Everyone), "", isSeller = true, now = now))
        assertNotNull(HomeOfferRules.visible(offer(audience = HomeOfferAudience.Everyone), "", isSeller = null, now = now))
    }

    @Test fun anUnknownAudienceIsHidden() {
        assertNull(HomeOfferRules.visible(offer(audience = HomeOfferAudience.Unknown("sellers")), "", isSeller = false, now = now))
    }

    @Test fun whoAlreadySells() {
        val member = ShopperBrand(id = "brd_1", handle = "acme", name = "Acme Studio", role = "owner")
        val shopper = Shopper(id = "u_1", name = "Ada Obi", email = "ada@example.com")
        assertEquals(false, HomeOfferRules.isSeller(sessionLoaded = true, shopper = null))
        assertNull(HomeOfferRules.isSeller(sessionLoaded = false, shopper = null))
        assertEquals(false, HomeOfferRules.isSeller(sessionLoaded = true, shopper = shopper))
        assertEquals(true, HomeOfferRules.isSeller(sessionLoaded = true, shopper = shopper.copy(brands = listOf(member))))
        assertEquals(true, HomeOfferRules.isSeller(sessionLoaded = false, shopper = shopper.copy(brands = listOf(member))))
    }

    /** Same rule as the website's `sellsOnYard` (and iOS): only an owner or admin membership (any status) counts. */
    @Test fun onlyOwnersAndAdminsCountAsSellers() {
        fun shopper(vararg roles: String) = Shopper(
            id = "u_1",
            name = "Ada Obi",
            email = "ada@example.com",
            brands = roles.mapIndexed { i, role -> ShopperBrand(id = "brd_$i", handle = "acme$i", name = "Acme $i", role = role) },
        )
        assertEquals(true, HomeOfferRules.isSeller(sessionLoaded = true, shopper = shopper("admin")))
        assertEquals(true, HomeOfferRules.isSeller(sessionLoaded = true, shopper = shopper("viewer", "owner")))
        assertEquals(false, HomeOfferRules.isSeller(sessionLoaded = true, shopper = shopper("designer", "fulfilment", "finance", "viewer")))
        assertEquals(false, HomeOfferRules.isSeller(sessionLoaded = true, shopper = shopper("yard_setup")))
        val pendingOwner = Shopper(
            id = "u_1",
            name = "Ada Obi",
            email = "ada@example.com",
            brands = listOf(ShopperBrand(id = "brd_1", handle = "acme", name = "Acme", role = "owner", status = "pending_review")),
        )
        assertEquals(true, HomeOfferRules.isSeller(sessionLoaded = true, shopper = pendingOwner))
        val designer = HomeOfferRules.isSeller(sessionLoaded = true, shopper = shopper("designer"))
        assertNotNull(HomeOfferRules.visible(offer(audience = HomeOfferAudience.NonSellers), "", isSeller = designer, now = now))
    }

    @Test fun theSellLinkOpensTheAppsOwnApplicationWhenSignedIn() {
        val base = "https://yardstore.space"
        assertEquals(HomeOfferLinkAction.SellerApplication, HomeOfferRules.action("/sell", signedIn = true, base = base))
        assertEquals(HomeOfferLinkAction.SellerApplication, HomeOfferRules.action("/sell?ref=strip", signedIn = true, base = base))
        assertEquals(HomeOfferLinkAction.SellerApplication, HomeOfferRules.action("/sell/apply", signedIn = true, base = base))
        assertEquals(HomeOfferLinkAction.Web("https://yardstore.space/sell"), HomeOfferRules.action("/sell", signedIn = false, base = base))
        assertEquals(HomeOfferLinkAction.Web("https://yardstore.space/sell?ref=strip"), HomeOfferRules.action("/sell?ref=strip", signedIn = false, base = "$base/"))
    }

    @Test fun otherPathsArePagesOnTheSite() {
        val base = "https://yardstore.space"
        assertEquals(HomeOfferLinkAction.Page("https://yardstore.space/drops"), HomeOfferRules.action("/drops", signedIn = true, base = base))
        assertEquals(HomeOfferLinkAction.Page("https://yardstore.space/sellers"), HomeOfferRules.action("/sellers", signedIn = true, base = base))
        assertEquals(HomeOfferLinkAction.Page("https://yardstore.space/selling-guide"), HomeOfferRules.action("/selling-guide", signedIn = false, base = base))
        assertNull(HomeOfferRules.action("//evil.example", signedIn = true, base = base))
        assertNull(HomeOfferRules.action("https://evil.example/sell", signedIn = true, base = base))
    }

    @Test fun sitePaths() {
        assertTrue(HomeOfferRules.isSitePath("/sell"))
        assertTrue(HomeOfferRules.isSitePath("/brands/acme?tab=drops"))
        assertFalse(HomeOfferRules.isSitePath(""))
        assertFalse(HomeOfferRules.isSitePath("//cdn.example"))
        assertFalse(HomeOfferRules.isSitePath("https://yardstore.space/sell"))
        assertFalse(HomeOfferRules.isSitePath("/\\evil.example"))
        assertFalse(HomeOfferRules.isSitePath("/sell\nnow"))
    }

    @Test fun dismissingHidesThatIdOnlyAndBumpsChanges() {
        try {
            val before = HomeOfferDismissal.changes
            HomeOfferDismissal.dismiss("ann_1")
            assertEquals(before + 1, HomeOfferDismissal.changes)
            assertEquals("ann_1", HomeOfferDismissal.dismissedId)
            assertNull(HomeOfferRules.visible(offer(id = "ann_1"), HomeOfferDismissal.dismissedId, isSeller = false, now = now))
            // An admin edit publishes a new id: the strip comes back.
            assertNotNull(HomeOfferRules.visible(offer(id = "ann_2"), HomeOfferDismissal.dismissedId, isSeller = false, now = now))
        } finally {
            HomeOfferDismissal.dismiss("")
        }
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class HomeOfferStoreTest {
    private var fake: HomeFakeServer? = null

    @After fun tearDown() {
        fake?.shutdown()
    }

    /** Answers /api/announcement with [answer] (changeable mid-test). */
    private class Answer(var response: okhttp3.mockwebserver.MockResponse)

    private fun serve(answer: Answer) = HomeFakeServer { path, _ ->
        if (path == HomeOfferRules.PATH) answer.response else errorJson(404, "Not found")
    }.also { fake = it }

    /** A store on the test's background scope whose clock follows the test's virtual time. */
    private fun TestScope.store(f: HomeFakeServer, start: Instant = Instant.ofEpochSecond(1_800_000_000)) =
        HomeOfferStore(backgroundScope, f.api, clock = { start.plusMillis(testScheduler.currentTime) })

    @Test fun aGoodAnswerShowsTheOffer() = runTest {
        val f = serve(Answer(json(SEED_OFFER)))
        val s = store(f)
        s.load().join()
        assertEquals("ann_1", s.announcement?.id)
        assertEquals("/sell", s.announcement?.link?.path)
        assertEquals("GET", f.requestsTo(HomeOfferRules.PATH).single().method)
    }

    @Test fun anyFailureDropsTheOffer() = runTest {
        val answer = Answer(json(SEED_OFFER))
        val f = serve(answer)
        val s = store(f)
        s.load().join()
        assertNotNull(s.announcement)

        answer.response = errorJson(500, "Something went wrong.")
        s.load().join()
        assertNull("a server error shows no strip", s.announcement)

        answer.response = json(SEED_OFFER)
        s.load().join()
        assertNotNull(s.announcement)
        answer.response = json("<html>Bad gateway</html>")
        s.load().join()
        assertNull("bad JSON shows no strip", s.announcement)

        answer.response = json(SEED_OFFER)
        s.load().join()
        assertNotNull(s.announcement)
        answer.response = json("""{"announcement":null}""")
        s.load().join()
        assertNull("an offer switched off shows no strip", s.announcement)
    }

    @Test fun noNetworkShowsNoStrip() = runTest {
        val f = serve(Answer(json(SEED_OFFER)))
        val s = store(f)
        f.shutdown()
        s.load().join()
        assertNull(s.announcement)
    }

    @Test fun resumingAsksAtMostOnceAMinute() = runTest {
        val f = serve(Answer(json(SEED_OFFER)))
        val start = Instant.ofEpochSecond(1_800_000_000)
        val s = store(f, start)
        s.loadIfStale()!!.join()
        assertEquals(1, f.requestsTo(HomeOfferRules.PATH).size)
        assertNull(s.loadIfStale(now = start.plusSeconds(30)))
        assertEquals(1, f.requestsTo(HomeOfferRules.PATH).size)
        s.loadIfStale(now = start.plusSeconds(61))!!.join()
        assertEquals(2, f.requestsTo(HomeOfferRules.PATH).size)
        // Pull to refresh always asks.
        s.load().join()
        assertEquals(3, f.requestsTo(HomeOfferRules.PATH).size)
    }

    @Test fun aFailingRouteIsAlsoAskedAtMostOnceAMinute() = runTest {
        val answer = Answer(errorJson(404, "Not found."))
        val f = serve(answer)
        val start = Instant.ofEpochSecond(1_800_000_000)
        val s = store(f, start)
        s.loadIfStale()!!.join()
        assertNull(s.announcement)
        assertNull("a failure isn't asked again on every return to Home", s.loadIfStale(now = start.plusSeconds(30)))
        assertEquals(1, f.requestsTo(HomeOfferRules.PATH).size)

        answer.response = json(SEED_OFFER)
        s.loadIfStale(now = start.plusMillis(HomeOfferRules.RELOAD_AFTER_MS + 1_000))!!.join()
        assertEquals(2, f.requestsTo(HomeOfferRules.PATH).size)
        assertEquals("ann_1", s.announcement?.id)
    }

    @Test fun anOfferIsClearedWhenItsEndPasses() = runTest {
        val start = Instant.ofEpochSecond(1_800_000_000)
        val ends = start.plusSeconds(2 * 86_400 + 3_600) // more than a day away: the timer looks again daily
        val f = serve(Answer(json("""{"announcement":{"id":"ann_3","message":"Weekend offer.","audience":"everyone","endsAt":"$ends"}}""")))
        val s = store(f, start)
        s.load().join()
        assertEquals("ann_3", s.announcement?.id)

        advanceTimeBy(2L * 86_400_000)
        runCurrent()
        assertEquals("still on a day before the end", "ann_3", s.announcement?.id)

        advanceTimeBy(3_600_000L + 1)
        runCurrent()
        assertNull(s.announcement)
    }

    @Test fun anOfferAlreadyPastItsEndIsNotShown() = runTest {
        val start = Instant.ofEpochSecond(1_800_000_000)
        val f = serve(Answer(json("""{"announcement":{"id":"ann_4","message":"Over.","endsAt":"${start.minusSeconds(5)}"}}""")))
        val s = store(f, start)
        s.load().join()
        assertNull(s.announcement)
    }
}
