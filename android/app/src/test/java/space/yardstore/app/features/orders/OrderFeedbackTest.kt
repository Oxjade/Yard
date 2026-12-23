package space.yardstore.app.features.orders

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.core.networking.APIError

/** "How is it?": one question at a time. */
@OptIn(ExperimentalCoroutinesApi::class)
class OrderFeedbackTest {
    private val scope = TestScope()
    private val saved = mutableListOf<OrderFeedbackBody>()
    private val asked = OrderFeedbackItem("l1", "p1", "Boxy tee", "Size M", canAnswer = true)

    private fun question(item: OrderFeedbackItem = asked, save: suspend (OrderFeedbackBody) -> OrderFeedbackItem = { body ->
        saved += body
        item.copy(answer = OrderAnswer(body.answer, body.about, body.note, "2026-12-23T10:00:00.000Z"))
    }) = OrderQuestion(item, scope, save = save)

    @Test fun readsWhatTheServerSends() {
        val json = """{"items":[{"lineId":"l1","productId":"p1","title":"Boxy tee","variantLabel":"","image":{"src":"/m/a","alt":"","width":3,"height":4},
            "answer":{"answer":"love","about":["fit","new_one"],"note":"Soft.","answeredAt":"2026-12-20T10:00:00.000Z"},"canAnswer":true,"until":"2027-01-20T10:00:00.000Z"},
            {"lineId":"l2","productId":"p2","title":"Hat","variantLabel":"One size","image":{"src":"","alt":"","width":0,"height":0},"answer":null,"canAnswer":true,"until":"2027-01-20T10:00:00.000Z"}]}"""
        val items = YardJson.decodeFromString(OrderFeedbackResult.serializer(), json).items
        val first = question(items[0])
        assertEquals(OrderAnswerChoice.Love, first.answer)
        // A chip this app doesn't know is left out of the line, not of what is sent back.
        assertEquals(listOf("Fit", "Soft."), first.added)
        assertEquals(listOf("fit", "new_one"), first.about)
        assertNull(question(items[1]).answer)
    }

    @Test fun aTapSavesAndOpensTheRest() = scope.runTest {
        val gate = CompletableDeferred<Unit>()
        val q = question { body ->
            saved += body
            gate.await()
            asked.copy(answer = OrderAnswer(body.answer))
        }
        q.choose(OrderAnswerChoice.Love)
        // Chosen while it saves; a second tap waits.
        assertEquals(OrderAnswerChoice.Love, q.answer)
        assertTrue(q.isSaving)
        assertFalse(q.isSavingDetails)
        assertNull(q.choose(OrderAnswerChoice.Okay))
        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf(OrderFeedbackBody("l1", "love", emptyList(), "")), saved)
        assertTrue(q.isOpen)
        assertTrue(q.saysThanks)
        // The same answer again does nothing.
        assertNull(q.choose(OrderAnswerChoice.Love))
    }

    @Test fun saveSendsTheWholeAnswerAndCloses() = scope.runTest {
        val q = question()
        q.choose(OrderAnswerChoice.Okay)
        runCurrent()
        q.toggle(OrderAnswerAbout.Fit)
        q.toggle(OrderAnswerAbout.Quality)
        q.toggle(OrderAnswerAbout.Fit)
        q.write("  A bit big.  ")
        q.saveDetails()
        assertTrue(q.isSavingDetails)
        runCurrent()
        assertEquals(OrderFeedbackBody("l1", "okay", listOf("quality"), "A bit big."), saved.last())
        assertFalse(q.isOpen)
        assertEquals(listOf("Quality", "A bit big."), q.added)
    }

    @Test fun anotherAnswerKeepsTheSavedChipsAndNote() = scope.runTest {
        val q = question(asked.copy(answer = OrderAnswer("love", listOf("quality"), "Soft.")))
        q.open()
        // Typed but not saved: it stays in the field and isn't sent with the tap.
        q.write("Soft. And")
        q.choose(OrderAnswerChoice.NotForMe)
        runCurrent()
        assertEquals(OrderFeedbackBody("l1", "not_for_me", listOf("quality"), "Soft."), saved.single())
        assertEquals("Soft. And", q.note)
        assertTrue(q.isOpen)
    }

    @Test fun aFailureGoesBackAndSaysWhy() = scope.runTest {
        val refused = question { throw APIError(422, "closed", "You can no longer answer this.") }
        refused.choose(OrderAnswerChoice.Love)
        runCurrent()
        assertNull(refused.answer)
        assertFalse(refused.isOpen)
        assertEquals("You can no longer answer this.", refused.error)

        val offline = question { throw java.io.IOException("no route") }
        offline.choose(OrderAnswerChoice.Love)
        runCurrent()
        assertEquals("That wasn't saved. Check your connection and try again.", offline.error)
    }

    @Test fun aNoteIsThreeHundredLettersAtMost() {
        val q = question()
        q.write("a".repeat(400))
        assertEquals(300, q.note.length)
    }

    @Test fun loadingTheOrderAgainNeverLosesWhatIsBeingTyped() {
        val q = question(asked.copy(answer = OrderAnswer("love")))
        q.open()
        q.write("Half a sent")
        q.refresh(asked.copy(answer = OrderAnswer("love"), canAnswer = true))
        assertEquals("Half a sent", q.note)
    }

    @Test fun anAnswerWithoutChipsOrNoteHasNothingAdded() {
        assertTrue(question(asked.copy(answer = OrderAnswer("love"), canAnswer = false)).added.isEmpty())
        assertTrue(question().added.isEmpty())
    }
}
