package space.yardstore.app.core.networking

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.FakeApi

/** Every way a request can end, as a [RequestWatcher] hears it, and that the request never notices. */
class RequestWatcherTest {
    private val heard = CopyOnWriteArrayList<String>()
    private val watcher = object : RequestWatcher {
        override fun started(method: String, path: String): ((RequestEnd) -> Unit)? {
            if (path == "/api/quiet") return null
            heard += "$method $path"
            return { heard += "$path $it" }
        }
    }
    private val fake = FakeApi { sent ->
        when (sent.path) {
            "/api/ok", "/api/uploads", "/api/quiet" -> FakeApi.ok("{}")
            "/api/broken" -> FakeApi.failure(503, "No")
            "/api/lost" -> FakeApi.nothing().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
            "/api/late" -> FakeApi.ok("{}").setHeadersDelay(2, TimeUnit.SECONDS)
            else -> null
        }
    }

    @After fun tearDown() = fake.shutdown()

    private fun api(timeoutMs: Long = 60_000) =
        APIClient(fake.api.http.newBuilder().readTimeout(timeoutMs, TimeUnit.MILLISECONDS).retryOnConnectionFailure(false).build()).also { it.watcher = watcher }

    private fun ask(path: String, api: APIClient = api()): APIError? = runBlocking {
        try {
            api.send(HTTPMethod.GET, path, query = listOf("q" to "red dress"))
            null
        } catch (e: APIError) {
            e
        }
    }

    @Test fun answered() {
        ask("/api/ok")
        assertEquals(503, ask("/api/broken")!!.status)
        assertEquals(404, ask("/api/unknown")!!.status)
        ask("/api/quiet")
        // Never the query.
        assertEquals(
            listOf(
                "GET /api/ok", "/api/ok Answered(status=200)", "GET /api/broken", "/api/broken Answered(status=503)",
                "GET /api/unknown", "/api/unknown Answered(status=404)",
            ),
            heard,
        )
    }

    @Test fun uploadsToo() = runBlocking {
        val api = api()
        api.execute(api.makeMultipartRequest(HTTPMethod.POST, "/api/uploads", listOf(MultipartPart.Field("purpose", "avatar"))))
        assertEquals(listOf("POST /api/uploads", "/api/uploads Answered(status=200)"), heard)
    }

    @Test fun noAnswerAndTooLate() {
        ask("/api/lost")
        ask("/api/late", api(timeoutMs = 100))
        fake.waitFor { heard.size == 4 }
        assertEquals("/api/lost NoAnswer", heard[1])
        assertEquals("/api/late TimedOut", heard[3])
        // The whole call ran out of time: OkHttp cancels it, and it is still too late.
        heard.clear()
        ask("/api/late", APIClient(fake.api.http.newBuilder().callTimeout(100, TimeUnit.MILLISECONDS).build()).also { it.watcher = watcher })
        fake.waitFor { heard.size == 2 }
        assertEquals("/api/late TimedOut", heard[1])
    }

    @Test fun cancelled() = runBlocking {
        val gate = fake.hold("GET /api/ok")
        val api = api()
        val asked = async(start = CoroutineStart.UNDISPATCHED) { api.send(HTTPMethod.GET, "/api/ok") }
        fake.waitFor { fake.sent.isNotEmpty() }
        asked.cancel()
        gate.open()
        fake.waitFor { heard.size == 2 }
        assertEquals("/api/ok Cancelled", heard[1])
    }

    @Test fun aWatcherThatBreaksIsNobodysProblem() {
        val api = api()
        api.watcher = object : RequestWatcher {
            override fun started(method: String, path: String): ((RequestEnd) -> Unit)? = if (path == "/api/ok") error("No") else { _ -> error("No") }
        }
        assertEquals(null, ask("/api/ok", api))
        assertTrue(ask("/api/broken", api)!!.status == 503)
    }
}
