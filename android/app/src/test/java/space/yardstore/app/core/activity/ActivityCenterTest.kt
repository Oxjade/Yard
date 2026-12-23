package space.yardstore.app.core.activity

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import space.yardstore.app.core.FakeApi
import space.yardstore.app.core.networking.APIError

/** The switch, the opinions, clearing and changing accounts, against a fake server. */
class ActivityCenterTest {
    private var picks = true
    private val server = FakeApi { r ->
        when ("${r.method} ${r.path}") {
            "POST /api/activity", "DELETE /api/activity", "POST /api/funnel" -> FakeApi.nothing()
            "GET /api/activity/settings" -> FakeApi.ok("""{"personalPicks":$picks}""")
            "PATCH /api/activity/settings" -> {
                picks = "true" in r.body
                FakeApi.ok("""{"personalPicks":$picks}""")
            }
            else -> null
        }
    }
    private val background = CoroutineScope(Dispatchers.Default + Job())
    private var cleared = 0
    private val center = ActivityCenter(server.api, background, now = { 1_797_000_000_000L }, elapsed = { 0L }, onCleared = { cleared += 1 })

    @After fun tearDown() {
        background.coroutineContext[Job]!!.cancel()
        server.shutdown()
    }

    private fun seen(id: String) = center.record(ActivityEvent.seen(id, ActivitySource.Home))

    private fun waitFor(what: () -> Boolean) {
        val end = System.currentTimeMillis() + 5_000
        while (!what()) {
            if (System.currentTimeMillis() > end) fail("timed out")
            Thread.sleep(5)
        }
    }

    @Test fun anOpinionGoesAtOnceOnItsOwn() = runBlocking {
        seen("p9")
        center.say(ActivityKind.NotForMe, "p1")
        assertEquals("""{"events":[{"kind":"not_for_me","productId":"p1","source":"product","at":"2026-12-11T14:40:00Z"}]}""", server.to("/api/activity").single().body)
        // The rest still waits for its batch.
        assertEquals(1, center.recorder.waitingCount)
    }

    @Test fun notForMeLeavesListsThatWereAlreadyOpen() = runBlocking {
        val before = center.marks
        center.say(ActivityKind.NotForMe, "p1")
        assertEquals(setOf("p1"), center.notForMeSince(before))
        // A list opened now shows what the server answers.
        assertTrue(center.notForMeSince(center.marks).isEmpty())
        center.say(ActivityKind.NotForMe, "p2")
        center.say(ActivityKind.UndoNotForMe, "p1")
        assertEquals(setOf("p2"), center.notForMeSince(before))
        center.say(ActivityKind.MoreLikeThis, "p2")
        assertEquals(setOf("p2"), center.notForMeSince(before))
    }

    @Test fun anOpinionThatFailsHidesNothing() = runBlocking {
        server.route = { FakeApi.failure(500, "Not now.") }
        try {
            center.say(ActivityKind.NotForMe, "p1")
            fail("should throw")
        } catch (e: APIError) {
            assertEquals("Not now.", e.message)
        }
        assertTrue(center.notForMeSince(0).isEmpty())
    }

    @Test fun switchingPicksOffDropsWhatWaitsAndStartsForYouAgain() = runBlocking {
        seen("p1")
        assertFalse(center.setPersonalPicks(false))
        assertEquals("""{"personalPicks":false}""", server.to("/api/activity/settings", "PATCH").single().body)
        assertEquals(0, center.recorder.waitingCount)
        assertEquals(1, center.feedVersion)
        seen("p2")
        assertEquals(0, center.recorder.waitingCount)
        assertTrue(center.setPersonalPicks(true))
        assertEquals(2, center.feedVersion)
        seen("p3")
        assertEquals(1, center.recorder.waitingCount)
        assertTrue(server.to("/api/activity").isEmpty())
    }

    @Test fun aSwitchThatIsNotSavedChangesNothing() = runBlocking {
        server.route = { FakeApi.failure(500, "Not now.") }
        assertTrue(runCatching { center.setPersonalPicks(false) }.isFailure)
        assertEquals(0, center.feedVersion)
        seen("p1")
        assertEquals(1, center.recorder.waitingCount)
    }

    @Test fun readingTheSwitchOffStopsCollecting() = runBlocking {
        picks = false
        seen("p1")
        assertFalse(center.personalPicks())
        assertEquals(0, center.recorder.waitingCount)
        assertEquals(0, center.feedVersion)
    }

    @Test fun clearingEmptiesEverythingHereToo() = runBlocking {
        seen("p1")
        center.say(ActivityKind.NotForMe, "p2")
        center.clear()
        assertEquals(1, server.to("/api/activity", "DELETE").size)
        assertEquals(0, center.recorder.waitingCount)
        assertTrue(center.notForMeSince(0).isEmpty())
        assertEquals(1, cleared)
        assertEquals(1, center.feedVersion)
        // It goes on afterwards.
        seen("p3")
        assertEquals(1, center.recorder.waitingCount)
    }

    @Test fun signingInKeepsWhatWaitsAndSigningOutForgetsIt() {
        center.accountChanged(null)
        seen("p1")
        center.accountChanged("u1")
        assertEquals(1, center.recorder.waitingCount)
        assertEquals(0, center.feedVersion)
        center.accountChanged("u1")
        assertEquals(1, center.recorder.waitingCount)
        center.accountChanged(null)
        assertEquals(0, center.recorder.waitingCount)
        assertEquals(1, center.feedVersion)
    }

    @Test fun anotherAccountCollectsAgain() = runBlocking {
        center.accountChanged("u1")
        center.setPersonalPicks(false)
        center.accountChanged("u2")
        seen("p1")
        assertEquals(1, center.recorder.waitingCount)
    }

    @Test fun anOlderServerIsAskedOnce() {
        server.route = { null }
        seen("p1")
        center.flush()
        waitFor { server.to("/api/activity").size == 1 }
        // The recorder gives up for this run: nothing is kept any more.
        waitFor {
            seen("p2")
            center.recorder.waitingCount == 0
        }
        center.flush()
        Thread.sleep(50)
        assertEquals(1, server.to("/api/activity").size)
    }
}
