package space.yardstore.app.features.orders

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
    private val model by lazy { OrderFeedbackModel("or_1", server.api) }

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
