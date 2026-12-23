package space.yardstore.app.features.product

import androidx.lifecycle.ViewModelStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import space.yardstore.app.core.FakeApi
import space.yardstore.app.core.activity.ActivityCenter

/** "More like this" and "Not for me". */
@OptIn(ExperimentalCoroutinesApi::class)
class PieceOpinionModelTest {
    @Volatile private var picks = true
    private val server = FakeApi { r ->
        when {
            r.path == "/api/activity" -> FakeApi.nothing()
            r.path == "/api/activity/settings" -> {
                if (r.method == "PATCH") picks = "true" in r.body
                FakeApi.ok("""{"personalPicks":$picks}""")
            }
            else -> null
        }
    }
    private val background = CoroutineScope(Dispatchers.Default + Job())
    private val center by lazy { ActivityCenter(server.api, background, CoroutineScope(Dispatchers.Main + SupervisorJob()), elapsed = { 0L }) }
    private val late = mutableListOf<String>()
    private val screen = ViewModelStore()
    private val model by lazy { PieceOpinionModel(center, late::add).also { screen.put("opinion", it) } }

    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After fun tearDown() {
        background.coroutineContext[Job]!!.cancel()
        server.shutdown()
        Dispatchers.resetMain()
    }

    private fun kinds() = server.to("/api/activity").map { Regex(""""kind":"([a-z_]+)"""").find(it.body)!!.groupValues[1] }

    @Test fun notForMeThenUndo() = runTest {
        model.notForMe("p1", signedIn = true)!!.join()
        assertEquals(PieceOpinionModel.Said.Less, model.said)
        assertEquals(setOf("p1"), center.notForMeSince(0))
        model.undo("p1")!!.join()
        assertNull(model.said)
        assertTrue(center.notForMeSince(0).isEmpty())
        assertEquals(listOf("not_for_me", "undo_not_for_me"), kinds())
    }

    @Test fun moreLikeThisSignedOutAsksNoSetting() = runTest {
        model.moreLikeThis("p1", signedIn = false)!!.join()
        assertEquals(PieceOpinionModel.Said.More, model.said)
        assertEquals(listOf("more_like_this"), kinds())
        assertTrue(server.to("/api/activity/settings").isEmpty())
    }

    @Test fun withPicksOffNothingIsSentAndItSaysSo() = runTest {
        picks = false
        model.moreLikeThis("p1", signedIn = true)!!.join()
        assertEquals(PieceOpinionModel.Said.PicksOff, model.said)
        assertTrue(kinds().isEmpty())
    }

    @Test fun goingBackStraightAfterTheTapLosesNothing() = runTest {
        val asked = server.hold("GET /api/activity/settings")
        val job = model.notForMe("p1", signedIn = true)!!
        server.waitFor { server.sent.size == 1 }
        // The piece has gone from the lists before any answer, and the screen goes before the opinion is sent.
        assertEquals(setOf("p1"), center.notForMeSince(0))
        screen.clear()
        asked.open()
        job.join()
        assertEquals(listOf("not_for_me"), kinds())
        assertEquals(setOf("p1"), center.notForMeSince(0))
        assertTrue(late.isEmpty())
    }

    @Test fun whenItIsNotSavedAfterGoingBackThePieceReturnsAndItSaysSo() = runTest {
        server.route = { FakeApi.failure(500, "Something went wrong on our side.") }
        val sent = server.hold("POST /api/activity")
        val job = model.notForMe("p1", signedIn = false)!!
        server.waitFor { server.sent.size == 1 }
        screen.clear()
        sent.open()
        job.join()
        assertTrue(center.notForMeSince(0).isEmpty())
        assertEquals(listOf("That wasn't saved. Something went wrong on our side."), late)
    }

    @Test fun theButtonsReturnOncePicksIsOnAgain() = runTest {
        picks = false
        model.moreLikeThis("p1", signedIn = true)!!.join()
        assertEquals(PieceOpinionModel.Said.PicksOff, model.said)
        // Settings opened from the line, with the product still underneath.
        center.setPersonalPicks(true)
        assertNull(model.said)
        model.moreLikeThis("p1", signedIn = true)!!.join()
        assertEquals(PieceOpinionModel.Said.More, model.said)
    }

    @Test fun aFailureKeepsTheButtonsAndSaysWhy() = runTest {
        server.route = { FakeApi.failure(429, "Slow down a little.") }
        model.notForMe("p1", signedIn = false)!!.join()
        assertNull(model.said)
        assertEquals("Slow down a little.", model.error)
        assertTrue(late.isEmpty())
        assertFalse(model.isSending)
        assertTrue(center.notForMeSince(0).isEmpty())
    }

    @Test fun anOlderServerHidesTheLine() = runTest {
        server.route = { null }
        model.moreLikeThis("p1", signedIn = true)!!.join()
        assertTrue(model.isHidden)
        assertNull(model.error)
        // Nor on the next piece.
        assertTrue(PieceOpinionModel(center).isHidden)
    }
}
