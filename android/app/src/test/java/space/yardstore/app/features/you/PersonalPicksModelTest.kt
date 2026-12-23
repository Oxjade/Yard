package space.yardstore.app.features.you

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
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import space.yardstore.app.core.FakeApi
import space.yardstore.app.core.activity.ActivityCenter
import space.yardstore.app.features.you.PersonalPicksModel.Outcome
import space.yardstore.app.features.you.PersonalPicksModel.Phase

/** Settings: the Personal picks switch and Clear my activity. */
@OptIn(ExperimentalCoroutinesApi::class)
class PersonalPicksModelTest {
    private val server = FakeApi { r ->
        when (r.method) {
            "GET" -> FakeApi.ok("""{"personalPicks":true}""")
            "PATCH" -> FakeApi.ok(r.body)
            else -> FakeApi.nothing()
        }
    }
    private val background = CoroutineScope(Dispatchers.Default + Job())
    private val center = ActivityCenter(server.api, background, elapsed = { 0L })
    private val model by lazy { PersonalPicksModel(center) }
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
        assertFalse(said.single().ok)
        assertEquals(0, center.feedVersion)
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
        model.load().join()
        assertEquals(Phase.Hidden, model.phase)
        assertTrue(said.isEmpty())
    }
}
