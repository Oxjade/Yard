package space.yardstore.app.features.feedback

import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.FakeApi
import space.yardstore.app.core.networking.AppAttest
import space.yardstore.app.core.networking.AppAttestChallenge
import space.yardstore.app.core.networking.AppAttestConfig
import space.yardstore.app.core.networking.AppAttestor
import space.yardstore.app.core.networking.IntegrityTokenSource
import space.yardstore.app.core.stores.SessionStore
import space.yardstore.app.features.feedback.SendFeedbackForm.Outcome
import space.yardstore.app.features.studio.StudioPrefs
import space.yardstore.app.features.studio.StudioStore

/** "Send feedback": what is checked, what is sent, and for whom. */
class SendFeedbackTest {
    private val challenge = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG"
    private val server = FakeApi { r ->
        when (r.path) {
            "/api/feedback" -> FakeApi.ok("""{"ok":true}""", 201)
            "/api/app/attest/config" -> FakeApi.ok(ATTEST_CONFIG)
            "/api/app/attest/challenge" -> FakeApi.ok("""{"challenge":"$challenge"}""")
            "/api/session" -> FakeApi.ok("""{ "shopper": { "id": "u_1", "name": "Ada", "brands": [ { "id": "b_1", "handle": "kachi", "name": "Kachi", "role": "owner", "status": "approved", "canOpenStudio": true } ] } }""")
            "/api/studio/session/switch" -> FakeApi.ok("""{"actor":"brand","profile":{"brand":{"id":"b_1","name":"Kachi"},"role":"owner","permissions":[]}}""")
            else -> null
        }
    }

    init {
        server.api.attestor = AppAttestor(
            source = object : IntegrityTokenSource {
                override suspend fun warmUp(cloudProjectNumber: Long) = true
                override suspend fun token(requestHash: String) = "a.token"
            },
            fetchConfig = { server.api.get<AppAttestConfig>("/api/app/attest/config") },
            fetchChallenge = { server.api.post<AppAttestChallenge>("/api/app/attest/challenge", body = mapOf("purpose" to "request")) },
        )
    }

    private companion object {
        const val ATTEST_CONFIG = """{"mode":"monitor","android":{"cloudProjectNumber":"123456789012"},"ios":null}"""
    }

    @After fun tearDown() = server.shutdown()

    private fun feedback() = server.to("/api/feedback").last()

    @Test fun aKindAndSomeWordsAreNeeded() = runBlocking {
        val form = SendFeedbackForm(FeedbackSender.Shopper(server.api))
        form.write("   ")
        assertNull(form.send())
        assertEquals(mapOf("kind" to "Choose one.", "message" to "Write a few words first."), form.errors)
        form.choose(FeedbackKind.Idea)
        assertEquals(setOf("message"), form.errors.keys)
        form.write("Let me save my size.")
        assertTrue(form.errors.isEmpty())
        assertTrue(server.to("/api/feedback").isEmpty())
        form.write("a".repeat(2_000))
        assertEquals(1_000, form.message.length)
    }

    @Test fun signedInItIsJustTheKindAndTheWords() = runBlocking {
        val form = SendFeedbackForm(FeedbackSender.Shopper(server.api))
        assertFalse(form.asksEmail)
        form.choose(FeedbackKind.Problem)
        form.write(" The map stays grey. ")
        form.writeEmail("ada@example.com") // never sent for an account
        assertEquals(Outcome.Sent, form.send())
        assertEquals("""{"kind":"problem","message":"The map stays grey."}""", feedback().body)
        assertNull(feedback().url.query)
        assertNull(feedback().header(AppAttest.HEADER))
    }

    @Test fun signedOutItIsAttestedAndMayCarryAnEmail() = runBlocking {
        val form = SendFeedbackForm(FeedbackSender.SignedOut(server.api))
        assertTrue(form.asksEmail)
        form.choose(FeedbackKind.Praise)
        form.write("Lovely.")
        assertEquals(Outcome.Sent, form.send())
        assertEquals("""{"kind":"praise","message":"Lovely."}""", feedback().body)
        assertNotNull(feedback().header(AppAttest.HEADER))
        form.writeEmail(" ada@example.com ")
        assertEquals(Outcome.Sent, form.send())
        assertEquals("""{"kind":"praise","message":"Lovely.","email":"ada@example.com"}""", feedback().body)
    }

    @Test fun fromStudioItIsTheBrand() = runBlocking {
        val session = SessionStore(server.api)
        session.refresh()
        val studio = StudioStore(server.api, session, StudioPrefs { null }).also { it.sessionChanged() }
        val form = SendFeedbackForm(FeedbackSender.Brand(studio))
        assertFalse(form.asksEmail)
        form.choose(FeedbackKind.Idea)
        form.write("Bulk prices, please.")
        assertEquals(Outcome.Sent, form.send())
        assertEquals("as=brand", feedback().url.query)
        assertEquals("""{"kind":"idea","message":"Bulk prices, please."}""", feedback().body)
        // The brand session was opened first.
        assertTrue(server.sent.indexOfFirst { it.path == "/api/studio/session/switch" } < server.sent.indexOfFirst { it.path == "/api/feedback" })
    }

    @Test fun theServersWordsShowWhereTheyBelong() = runBlocking {
        val form = SendFeedbackForm(FeedbackSender.SignedOut(server.api))
        form.choose(FeedbackKind.Idea)
        form.write("Hello")
        form.writeEmail("ada")
        server.route = { r -> if (r.path == "/api/feedback") FakeApi.failure(400, "Check the form.", """{"email":"Enter an email like name@example.com, or leave it empty."}""") else null }
        assertNull(form.send())
        assertEquals(setOf("email"), form.errors.keys)
        assertFalse(form.isSending)

        server.route = { r -> if (r.path == "/api/feedback") FakeApi.failure(429, "Thanks, that's a lot of feedback for one day. Try again tomorrow.") else null }
        assertNull(form.send())
        assertEquals("Thanks, that's a lot of feedback for one day. Try again tomorrow.", form.errors["form"])
        // Nothing typed is lost.
        assertEquals("Hello", form.message)
    }

    @Test fun anOlderServerTakesTheFeatureAway() = runBlocking {
        server.route = { null }
        val form = SendFeedbackForm(FeedbackSender.Shopper(server.api))
        form.choose(FeedbackKind.Idea)
        form.write("Hello")
        assertEquals(Outcome.Unavailable, form.send())
    }

    @Test fun theQuestionFollowsTheKind() {
        assertEquals(listOf("idea", "problem", "praise"), FeedbackKind.entries.map { it.wire })
        assertEquals("What happened, and where?", FeedbackKind.Problem.question)
    }
}
