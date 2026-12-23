package space.yardstore.app.core.activity

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import space.yardstore.app.core.FakeApi
import space.yardstore.app.core.networking.APIError

/** The switch, the opinions, clearing and changing accounts, against a fake server. */
class ActivityCenterTest {
    @Volatile private var picks = true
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
    /** The app's main thread. */
    private val main = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    private val saves = CoroutineScope(main + SupervisorJob())
    private var cleared = 0
    /** What Home was told about Personal picks. */
    private val told = CopyOnWriteArrayList<Boolean?>()
    private val center = ActivityCenter(
        server.api, background, saves, now = { 1_797_000_000_000L }, elapsed = { 0L },
        onCleared = { cleared += 1 }, onPicks = { told += it },
    )

    @After fun tearDown() {
        background.cancel()
        saves.cancel()
        server.shutdown()
        main.close()
    }

    private fun seen(id: String) = center.record(ActivityEvent.seen(id, ActivitySource.Home))

    private fun waitFor(what: () -> Boolean) = server.waitFor(what)

    private fun <T> onMain(block: () -> T): T = runBlocking(main) { block() }

    /** Everything that was going to be sent has been. */
    private fun flushed() {
        center.flush()
        waitFor { center.recorder.waitingCount == 0 && center.recorder.sendingCount == 0 }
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
        // Asking for more like a piece takes back "Not for me", as on the server.
        center.say(ActivityKind.MoreLikeThis, "p2")
        assertTrue(center.notForMeSince(before).isEmpty())
    }

    @Test fun aPieceLeavesWithTheTapAndComesBackWhenItIsNotSaved() = runBlocking {
        val gate = server.hold("POST /api/activity")
        val said = saves.async { runCatching { center.say(ActivityKind.NotForMe, "p1") } }
        waitFor { server.to("/api/activity").size == 1 }
        // The server hasn't answered yet.
        assertEquals(setOf("p1"), center.notForMeSince(0))
        gate.open()
        assertTrue(said.await().getOrThrow())
        assertEquals(setOf("p1"), center.notForMeSince(0))

        // An Undo that fails: the server still leaves it out, so the app does too.
        server.route = { FakeApi.failure(500, "Not now.") }
        assertTrue(runCatching { center.say(ActivityKind.UndoNotForMe, "p1") }.isFailure)
        assertEquals(setOf("p1"), center.notForMeSince(0))
    }

    @Test fun opinionsReachTheServerInTheOrderTheyWereGiven() = runBlocking {
        val gate = server.hold("POST /api/activity")
        val first = saves.async { center.say(ActivityKind.NotForMe, "p1") }
        val second = saves.async { center.say(ActivityKind.MoreLikeThis, "p1") }
        waitFor { server.to("/api/activity").size == 1 }
        assertTrue(center.notForMeSince(0).isEmpty())
        gate.open()
        first.await()
        second.await()
        assertEquals(listOf(true, false), server.to("/api/activity").map { "not_for_me" in it.body })
        assertTrue(center.notForMeSince(0).isEmpty())
    }

    @Test fun withPicksOffAnOpinionIsNotSentAndHidesNothing() = runBlocking {
        picks = false
        assertFalse(center.say(ActivityKind.NotForMe, "p1", asksSetting = true))
        assertTrue(server.to("/api/activity").isEmpty())
        assertTrue(center.notForMeSince(0).isEmpty())
        assertEquals(false, center.picks)
    }

    @Test fun anOpinionIsNeverSentForWhoeverComesNext() = runBlocking {
        onMain { center.accountChanged("u1") }
        val gate = server.hold("GET /api/activity/settings")
        val said = saves.async { runCatching { center.say(ActivityKind.NotForMe, "p1", asksSetting = true) } }
        waitFor { server.to("/api/activity/settings").size == 1 }
        // Signed out while the switch was being read.
        onMain { center.accountChanged(null) }
        gate.open()
        assertTrue(said.await().isFailure)
        assertTrue(server.to("/api/activity").isEmpty())
        assertTrue(center.notForMeSince(0).isEmpty())
        assertEquals(true, center.picks)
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

    @Test fun aSwitchWithoutAnAnswerIsReadAgainBeforeAnythingIsSent() = runBlocking {
        center.personalPicks()
        val answers = server.route
        server.route = { r ->
            if (r.method != "PATCH") answers(r) else {
                picks = false // saved, but the answer never arrives
                MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
            }
        }
        assertTrue(runCatching { center.setPersonalPicks(false) }.isFailure)
        assertNull(center.picks)
        seen("p1")
        flushed()
        waitFor { center.picks == false }
        assertTrue(server.to("/api/activity").isEmpty())
    }

    @Test fun anAnswerFromBeforeTheSwitchWasTappedNoLongerCounts() = runBlocking {
        val gate = server.hold("GET /api/activity/settings")
        val read = saves.async { center.personalPicks() }
        waitFor { server.to("/api/activity/settings", "GET").size == 1 }
        val saved = saves.async { center.setPersonalPicks(false) }
        waitFor { center.picks == false }
        gate.open()
        // It says on, and is late.
        assertFalse(read.await())
        assertEquals(false, center.picks)
        assertFalse(saved.await())
        seen("p1")
        assertEquals(0, center.recorder.waitingCount)
    }

    @Test fun aReadWaitsForTheSwitchThatIsBeingSaved() = runBlocking {
        val gate = server.hold("PATCH /api/activity/settings")
        val saved = saves.async { center.setPersonalPicks(false) }
        waitFor { server.to("/api/activity/settings", "PATCH").size == 1 }
        val read = saves.async { center.personalPicks() }
        gate.open()
        assertFalse(saved.await())
        assertFalse(read.await())
        assertEquals(listOf("PATCH", "GET"), server.to("/api/activity/settings").map { it.method })
    }

    // region Before the switch is known

    @Test fun someoneWhoSwitchedPicksOffSendsNothingAfterAStartOrASignIn() {
        picks = false
        onMain { center.accountChanged("u1") }
        center.searched("silver ring", results = 3)
        center.record(ActivityEvent.productView("p1", 14, ActivitySource.Search))
        assertEquals(2, center.recorder.waitingCount)
        // The app is put away before anything asked.
        flushed()
        waitFor { told == listOf(null, false) }
        assertEquals(false, center.picks)
        assertEquals(listOf("GET /api/activity/settings "), server.sent.map { it.toString() })
        seen("p2")
        assertEquals(0, center.recorder.waitingCount)
    }

    @Test fun withPicksOnTheSwitchIsReadOnce() {
        onMain { center.accountChanged("u1") }
        onMain { center.askPicks() }
        seen("p1")
        flushed()
        seen("p2")
        flushed()
        assertEquals(1, server.to("/api/activity/settings").size)
        assertEquals(2, server.to("/api/activity").size)
        onMain { center.askPicks() }
        assertEquals(1, server.to("/api/activity/settings").size)
        assertEquals(listOf(null, true), told)
    }

    @Test fun whenTheSwitchCannotBeReadTheBatchIsDroppedAndTheNextAsksAgain() {
        val answers = server.route
        server.route = { FakeApi.failure(500, "Not now.") }
        onMain { center.accountChanged("u1") }
        seen("p1")
        flushed()
        assertNull(center.picks)
        server.route = answers
        seen("p2")
        flushed()
        assertTrue("p2" in server.to("/api/activity").single().body && "p1" !in server.to("/api/activity").single().body)
        assertEquals(2, server.to("/api/activity/settings").size)
    }

    @Test fun signedOutThereIsNoSwitchToRead() {
        onMain { center.accountChanged(null) }
        seen("p1")
        flushed()
        assertEquals(listOf("/api/activity"), server.sent.map { it.path })
        assertEquals(listOf<Boolean?>(true), told)
    }

    // endregion

    /** What a look at a piece counted before then must not be sent after it ([ProductLook]). */
    @Test fun whatWasCountedIsForgottenWithTheRest() = runBlocking {
        fun forgets(what: suspend () -> Unit): Boolean {
            val before = center.forgotten
            runBlocking { what() }
            return center.forgotten != before
        }
        center.accountChanged(null)
        assertFalse(forgets { center.accountChanged("u1") })
        assertFalse(forgets { center.personalPicks() })
        assertTrue(forgets { center.clear() })
        assertTrue(forgets { center.setPersonalPicks(false) })
        assertTrue(forgets { center.setPersonalPicks(true) })
        assertFalse(forgets { center.setPersonalPicks(true) })
        assertTrue(forgets { center.forget() })
        assertTrue(forgets { center.accountChanged("u2") })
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
        onMain { center.accountChanged(null) }
        server.route = { null }
        seen("p1")
        center.flush()
        waitFor { server.to("/api/activity").size == 1 }
        // It gives up for this run: nothing is kept any more, and no piece asks for an opinion.
        waitFor { !center.isSupported }
        seen("p2")
        assertEquals(0, center.recorder.waitingCount)
        assertEquals(1, server.to("/api/activity").size)
    }
}
