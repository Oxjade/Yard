package space.yardstore.app.core

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.PersistentCookieJar
import space.yardstore.app.core.stores.SessionRetry
import space.yardstore.app.core.stores.SessionStore
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

// SessionStore.refresh (core/stores/SessionStore.kt): only a 2xx with `shopper: null` is "signed
// out". A failed read with no earlier answer stays "connecting" (hasLoaded false) and tries again
// (SessionRetry); a failed read after an answer keeps it.
@OptIn(ExperimentalCoroutinesApi::class)
class SessionStoreTest {
    private lateinit var server: MockWebServer
    private lateinit var api: APIClient
    private val dispatcher = StandardTestDispatcher()
    /** Answers for GET /api/session in order; the last one repeats. */
    private val answers = ConcurrentLinkedQueue<MockResponse>()
    @Volatile private var last: MockResponse = MockResponse().setResponseCode(404)
    private val sessionReads = AtomicInteger(0)

    @Before fun setUp() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (request.path.orEmpty().substringBefore('?') == "/api/auth/sign-out") return ok("""{"ok":true}""")
                sessionReads.incrementAndGet()
                answers.poll()?.let { last = it }
                return last
            }
        }
        server.start()
        val http = APIClient.buildHttpClient(PersistentCookieJar(null)).newBuilder()
            .addInterceptor { chain ->
                val r = chain.request()
                val url = r.url.newBuilder().scheme("http").host(server.hostName).port(server.port).build()
                chain.proceed(r.newBuilder().url(url).build())
            }
            .build()
        api = APIClient(http)
    }

    @After fun tearDown() {
        server.shutdown()
    }

    private fun ok(body: String) = MockResponse().setBody(body)
    private fun status(code: Int) = MockResponse().setResponseCode(code).setBody("<html>Bad gateway</html>")
    private val signedIn = """{"shopper":{"id":"usr_1","name":"Ada Obi","email":"ada@example.com","status":"active","demo":false,"brands":[]},"brand":null}"""
    private val signedOut = """{"shopper":null,"brand":null}"""

    private fun TestScope.store(delays: List<Long> = listOf(1_000L, 2_000L)) =
        SessionStore(api, retryDelaysMs = delays, retryScope = backgroundScope)

    /** Lets virtual time (the retries wait in backgroundScope) and real network I/O both run until [cond] holds. */
    private fun TestScope.waitFor(timeoutMs: Long = 5_000, cond: () -> Boolean) {
        val end = System.currentTimeMillis() + timeoutMs
        while (true) {
            advanceTimeBy(250)
            runCurrent()
            if (cond()) return
            if (System.currentTimeMillis() > end) fail("Timed out waiting")
            Thread.sleep(5)
        }
    }

    // region The state machine (pure)

    @Test fun retryStepsFollowTheBackoff() {
        val delays = SessionRetry.DELAYS_MS
        assertEquals(listOf(1_000L, 2_000L, 4_000L, 8_000L, 15_000L), delays)
        assertEquals(SessionRetry.Step.KeepState, SessionRetry.afterFailure(hasAnswer = true, retryPending = false, triesSoFar = 0))
        assertEquals(SessionRetry.Step.KeepState, SessionRetry.afterFailure(hasAnswer = true, retryPending = true, triesSoFar = 3))
        assertEquals(SessionRetry.Step.WaitForRetry, SessionRetry.afterFailure(hasAnswer = false, retryPending = true, triesSoFar = 1))
        delays.forEachIndexed { i, ms ->
            assertEquals(SessionRetry.Step.Retry(ms), SessionRetry.afterFailure(hasAnswer = false, retryPending = false, triesSoFar = i))
        }
        assertEquals(SessionRetry.Step.GiveUp, SessionRetry.afterFailure(hasAnswer = false, retryPending = false, triesSoFar = delays.size))
        assertEquals(SessionRetry.Step.GiveUp, SessionRetry.afterFailure(hasAnswer = false, retryPending = false, triesSoFar = -1))
    }

    @Test fun onlyABodyWithTheShopperKeyIsAnAnswer() {
        val out = SessionRetry.answer(signedOut)
        assertNotNull(out)
        assertNull(out!!.shopper)
        assertEquals("usr_1", SessionRetry.answer(signedIn)?.shopper?.id)
        assertNull("an empty 2xx body", SessionRetry.answer(""))
        assertNull("an empty object", SessionRetry.answer("{}"))
        assertNull("a proxy page", SessionRetry.answer("<html>Sign in to the Wi-Fi</html>"))
        assertNull("not an object", SessionRetry.answer("[]"))
    }

    // endregion

    // region The store

    @Test fun a2xxWithNullShopperIsSignedOut() = runTest(dispatcher) {
        answers += ok(signedOut)
        val s = store()
        s.refresh()
        assertTrue(s.hasLoaded)
        assertNull(s.shopper)
        assertTrue(s.isConfirmedSignedOut)
        assertFalse(s.isRetrying)
        assertNull(s.lastError)
    }

    @Test fun withoutARetryScopeAFailedReadShowsWhatThereIsAtOnce() = runTest(dispatcher) {
        // Previews and tests that don't exercise the retries: no timer may outlive them.
        answers += status(502)
        val s = SessionStore(api)
        s.refresh()
        assertTrue("no retries: shows what there is, as before", s.hasLoaded)
        assertFalse(s.isRetrying)
        assertNull(s.shopper)
        assertFalse("still not a confirmed sign-out", s.isConfirmedSignedOut)
        assertEquals(502, s.lastError?.status)
        assertEquals(1, sessionReads.get())
    }

    @Test fun errorWithNoAnswerYetStaysConnectingAndRetries() = runTest(dispatcher) {
        answers += status(502)
        answers += ok(signedIn)
        val s = store()
        s.refresh()
        assertFalse("a 502 at launch is not \"signed out\"", s.hasLoaded)
        assertFalse(s.isConfirmedSignedOut)
        assertTrue("a retry is scheduled", s.isRetrying)
        assertEquals(502, s.lastError?.status)
        assertEquals(1, sessionReads.get())

        waitFor { s.isSignedIn }
        assertTrue(s.hasLoaded)
        assertEquals("usr_1", s.shopper?.id)
        assertFalse(s.isRetrying)
        assertNull(s.lastError)
        assertEquals(2, sessionReads.get())
    }

    @Test fun networkErrorAndEmpty2xxAreNotAnswersEither() = runTest(dispatcher) {
        answers += MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
        val s = store()
        s.refresh()
        assertFalse(s.hasLoaded)
        assertTrue(s.isRetrying)
        assertEquals(0, s.lastError?.status)

        val t = store()
        answers += ok("")
        t.refresh()
        assertFalse("an empty 2xx body never signs out", t.hasLoaded)
        assertFalse(t.isConfirmedSignedOut)
        assertTrue(t.isRetrying)
    }

    @Test fun errorAfterAnAnswerKeepsTheState() = runTest(dispatcher) {
        answers += ok(signedIn)
        answers += status(500)
        val s = store()
        s.refresh()
        assertTrue(s.isSignedIn)
        s.refresh()
        assertTrue("the shopper stays signed in", s.isSignedIn)
        assertTrue(s.hasLoaded)
        assertFalse("no retry: the earlier answer stands", s.isRetrying)
        assertEquals(500, s.lastError?.status)
    }

    @Test fun afterTheLastTryItShowsWhatItHas() = runTest(dispatcher) {
        answers += status(503)
        val s = store(delays = listOf(10L, 20L))
        s.refresh()
        assertFalse(s.hasLoaded)
        waitFor { s.hasLoaded }
        assertEquals("one read and two retries", 3, sessionReads.get())
        assertFalse(s.isRetrying)
        assertNull(s.shopper)
        assertFalse("still not a confirmed sign-out", s.isConfirmedSignedOut)
    }

    @Test fun signingInStopsTheRetries() = runTest(dispatcher) {
        answers += status(502)
        val s = store(delays = listOf(60_000L))
        s.refresh()
        assertTrue(s.isRetrying)
        answers += ok(signedIn)
        s.didSignIn()
        assertTrue(s.isSignedIn)
        assertFalse(s.isRetrying)
        advanceTimeBy(120_000)
        runCurrent()
        assertEquals("the scheduled retry never ran", 2, sessionReads.get())
    }

    @Test fun aRetryStillOutWhenTheShopperSignsInCannotUndoIt() = runTest(dispatcher) {
        answers += status(502)
        // The retry's read goes out with the old cookie and answers late, after the sign-in.
        answers += ok(signedOut).setHeadersDelay(400, TimeUnit.MILLISECONDS)
        answers += ok(signedIn)
        val s = store(delays = listOf(10L))
        s.refresh()
        waitFor { sessionReads.get() == 2 }
        s.didSignIn()
        assertTrue(s.isSignedIn)
        val end = System.currentTimeMillis() + 1_200
        waitFor { System.currentTimeMillis() > end }
        assertEquals(3, sessionReads.get())
        assertTrue("the late answer about the old cookie is dropped", s.isSignedIn)
        assertEquals("usr_1", s.shopper?.id)
    }

    @Test fun signingOutStopsTheRetriesAndIsSignedOut() = runTest(dispatcher) {
        answers += status(502)
        val s = store(delays = listOf(60_000L))
        s.refresh()
        assertTrue(s.isRetrying)
        s.signOut()
        assertFalse(s.isRetrying)
        assertTrue(s.hasLoaded)
        assertTrue(s.isConfirmedSignedOut)
    }

    // endregion
}
