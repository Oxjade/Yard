package space.yardstore.app.features.product

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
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
    private var picks = true
    private val server = FakeApi { r ->
        when {
            r.path == "/api/activity" -> FakeApi.nothing()
            r.path == "/api/activity/settings" -> FakeApi.ok("""{"personalPicks":$picks}""")
            else -> null
        }
    }
    private val background = CoroutineScope(Dispatchers.Default + Job())
    private val center = ActivityCenter(server.api, background, elapsed = { 0L })
    private val model by lazy { PieceOpinionModel(center) }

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

    @Test fun aFailureKeepsTheButtonsAndSaysWhy() = runTest {
        server.route = { FakeApi.failure(429, "Slow down a little.") }
        model.notForMe("p1", signedIn = false)!!.join()
        assertNull(model.said)
        assertEquals("Slow down a little.", model.error)
        assertFalse(model.isSending)
        assertTrue(center.notForMeSince(0).isEmpty())
    }

    @Test fun anOlderServerHidesTheLine() = runTest {
        server.route = { null }
        model.moreLikeThis("p1", signedIn = true)!!.join()
        assertTrue(model.isHidden)
        assertNull(model.error)
    }
}
