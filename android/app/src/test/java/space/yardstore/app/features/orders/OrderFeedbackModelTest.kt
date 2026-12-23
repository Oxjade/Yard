package space.yardstore.app.features.orders

import androidx.lifecycle.ViewModelStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import space.yardstore.app.core.FakeApi

/** The questions of one order, against a fake server. */
@OptIn(ExperimentalCoroutinesApi::class)
class OrderFeedbackModelTest {
    private fun item(answer: String) = """{"lineId":"l1","productId":"p1","title":"Boxy tee","variantLabel":"Size M","image":{"src":"/m/a","alt":"","width":3,"height":4},"answer":$answer,"canAnswer":true,"until":"2027-01-20T10:00:00.000Z"}"""
    private val server = FakeApi { r ->
        when ("${r.method} ${r.path}") {
            "GET /api/orders/or_1/feedback" -> FakeApi.ok("""{"items":[${item("null")}]}""")
            "PUT /api/orders/or_1/feedback" -> FakeApi.ok("""{"item":${item("""{"answer":"love","about":[],"note":"","answeredAt":"2026-12-23T10:00:00.000Z"}""")}}""")
            else -> null
        }
    }
    private val late = mutableListOf<String>()
    private val screen = ViewModelStore()
    private val model by lazy { OrderFeedbackModel("or_1", server.api, late::add).also { screen.put("feedback", it) } }

    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After fun tearDown() {
        server.shutdown()
        Dispatchers.resetMain()
    }

    @Test fun asksAndSaves() = runTest {
        model.load().join()
        val question = model.questions.single()
        question.choose(OrderAnswerChoice.Love)!!.join()
        assertEquals("""{"lineId":"l1","answer":"love","about":[],"note":""}""", server.to("/api/orders/or_1/feedback", "PUT").single().body)
        assertTrue(question.saysThanks)
        // The order was loaded again: the same question, still open.
        model.load().join()
        assertSame(question, model.questions.single())
        assertTrue(question.isOpen)
    }

    @Test fun goingBackStraightAfterTheTapStillSavesIt() = runTest {
        model.load().join()
        val gate = server.hold("PUT /api/orders/or_1/feedback")
        val job = model.questions.single().choose(OrderAnswerChoice.Love)!!
        server.waitFor { server.to("/api/orders/or_1/feedback", "PUT").size == 1 }
        screen.clear()
        // The order opened again meanwhile waits for the answer, so it never asks what was just answered.
        val again = OrderFeedbackModel("or_1", server.api)
        val loading = again.load()
        assertEquals(1, server.to("/api/orders/or_1/feedback", "GET").size)
        gate.open()
        job.join()
        loading.join()
        assertEquals(listOf("GET", "PUT", "GET"), server.sent.map { it.method })
        assertTrue(late.isEmpty())
    }

    @Test fun anAnswerThatIsNotSavedAfterGoingBackSaysSo() = runTest {
        model.load().join()
        server.route = { FakeApi.failure(422, "You can no longer answer this.") }
        val gate = server.hold("PUT /api/orders/or_1/feedback")
        val job = model.questions.single().choose(OrderAnswerChoice.Love)!!
        server.waitFor { server.to("/api/orders/or_1/feedback", "PUT").size == 1 }
        screen.clear()
        gate.open()
        job.join()
        assertEquals(listOf("That wasn't saved. You can no longer answer this."), late)
    }

    @Test fun nothingToAskOrAnOlderServerShowsNothing() = runTest {
        server.route = { FakeApi.ok("""{"items":[]}""") }
        model.load().join()
        assertTrue(model.questions.isEmpty())
        server.route = { null }
        model.load().join()
        assertTrue(model.questions.isEmpty())
        server.route = { FakeApi.failure(500, "Not now.") }
        model.load().join()
        assertTrue(model.questions.isEmpty())
    }
}
