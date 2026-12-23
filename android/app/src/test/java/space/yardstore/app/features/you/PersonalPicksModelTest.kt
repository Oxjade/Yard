package space.yardstore.app.features.you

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
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import space.yardstore.app.core.FakeApi
import space.yardstore.app.core.activity.ActivityCenter
import space.yardstore.app.core.activity.ActivityEvent
import space.yardstore.app.core.activity.ActivitySource
import space.yardstore.app.features.you.PersonalPicksModel.Outcome
import space.yardstore.app.features.you.PersonalPicksModel.Phase

/** Settings: the Personal picks switch and Clear my activity. */
@OptIn(ExperimentalCoroutinesApi::class)
class PersonalPicksModelTest {
    @Volatile private var picks = true
    private val server = FakeApi { r ->
        when (r.method) {
            "GET" -> FakeApi.ok("""{"personalPicks":$picks}""")
            "PATCH" -> {
                picks = "true" in r.body
                FakeApi.ok(r.body)
            }
            else -> FakeApi.nothing()
        }
    }
    private val background = CoroutineScope(Dispatchers.Default + Job())
    private var cleared = 0
    private val center by lazy {
        ActivityCenter(server.api, background, CoroutineScope(Dispatchers.Main + SupervisorJob()), elapsed = { 0L }, onCleared = { cleared += 1 })
    }
    private val screen = ViewModelStore()
    private val model by lazy { PersonalPicksModel(center).also { screen.put("picks", it) } }
    private val said = mutableListOf<Outcome>()

    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After fun tearDown() {
        background.coroutineContext[Job]!!.cancel()
        server.shutdown()
        Dispatchers.resetMain()
    }

    @Test fun theSwitchIsSavedAndSaysSo() = runTest {
        model.load().join()
        assertEquals(Phase.Loaded, model.phase)
        assertTrue(model.isOn)
        model.change(false, said::add)!!.join()
        assertFalse(model.isOn)
        assertEquals(listOf(Outcome("Personal picks off. Saved.", ok = true)), said)
        assertEquals(1, center.feedVersion)
    }

    @Test fun theSwitchGoesBackWhenItIsNotSaved() = runTest {
        model.load().join()
        server.route = { FakeApi.failure(500, "Something went wrong on our side.") }
        model.change(false, said::add)!!.join()
        assertTrue(model.isOn)
        assertFalse(model.isSaving)
        assertEquals(listOf(Outcome("That setting wasn't saved. Something went wrong on our side.", ok = false)), said)
        assertEquals(0, center.feedVersion)
    }

    @Test fun leavingSettingsStopsNeitherTheSwitch() = runTest {
        model.load().join()
        val gate = server.hold("PATCH /api/activity/settings")
        val job = model.change(false, said::add)!!
        server.waitFor { server.to("/api/activity/settings", "PATCH").size == 1 }
        screen.clear()
        gate.open()
        job.join()
        assertEquals(listOf(Outcome("Personal picks off. Saved.", ok = true)), said)
        assertEquals(1, center.feedVersion)
        center.record(ActivityEvent.seen("p1", ActivitySource.Home))
        assertEquals(0, center.recorder.waitingCount)
        // Settings opened again shows it.
        assertFalse(PersonalPicksModel(center).isOn)
    }

    @Test fun norClearing() = runTest {
        val gate = server.hold("DELETE /api/activity")
        val job = model.clear(said::add)!!
        server.waitFor { server.sent.size == 1 }
        screen.clear()
        gate.open()
        job.join()
        assertEquals(1, cleared)
        assertEquals(1, center.feedVersion)
        assertEquals(listOf(Outcome("Your activity is cleared.", ok = true)), said)
    }

    @Test fun aReadThatAnswersLateNeverMovesTheSwitchBack() = runTest {
        model.load().join()
        val read = server.hold("GET /api/activity/settings")
        val save = server.hold("PATCH /api/activity/settings")
        // Back on Settings: it is read again, and tapped before the answer.
        val again = model.load()
        server.waitFor { server.to("/api/activity/settings", "GET").size == 2 }
        val job = model.change(false, said::add)!!
        read.open()
        again.join()
        server.waitFor { server.to("/api/activity/settings", "PATCH").size == 1 }
        assertFalse(model.isOn)
        assertEquals(false, center.picks)
        save.open()
        job.join()
        assertFalse(model.isOn)
        assertEquals(Phase.Loaded, model.phase)
    }

    @Test fun clearing() = runTest {
        model.clear(said::add)!!.join()
        assertEquals(listOf(Outcome("Your activity is cleared.", ok = true)), said)
        assertEquals("DELETE /api/activity ", server.sent.single().toString())
        server.route = { FakeApi.failure(500, "Something went wrong on our side.") }
        model.clear(said::add)!!.join()
        assertFalse(said.last().ok)
        assertFalse(model.isClearing)
    }

    @Test fun anOlderServerHidesTheRowsAndAFailureCanBeTriedAgain() = runTest {
        server.route = { FakeApi.failure(500, "Something went wrong on our side.") }
        model.load().join()
        assertEquals(Phase.Failed, model.phase)
        server.route = { null }
        assertFalse(model.isHidden)
        model.load().join()
        assertTrue(model.isHidden)
        assertTrue(said.isEmpty())
    }
}
