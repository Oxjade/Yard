package space.yardstore.app.core

import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import space.yardstore.app.core.networking.APIClient
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** A local server that keeps what it was sent and answers with [route] (null: 404, like an older Yard). */
internal class FakeApi(route: (Sent) -> MockResponse?) {
    class Sent(val method: String, val url: HttpUrl, val body: String, private val request: RecordedRequest) {
        val path: String get() = url.encodedPath
        fun header(name: String): String? = request.getHeader(name)
        override fun toString(): String = "$method $path $body"
    }

    private val server = MockWebServer()
    val sent = CopyOnWriteArrayList<Sent>()
    val api: APIClient

    /** Replace it to change what the server answers from now on. */
    @Volatile var route: (Sent) -> MockResponse? = route

    init {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val one = Sent(request.method!!, request.requestUrl!!, request.body.readUtf8(), request)
                sent += one
                val answer = this@FakeApi.route(one) ?: failure(404, "Not found.")
                gates.forEach { it.waitIfHeld(one) }
                return answer
            }
        }
        server.start()
        val base = server.url("/")
        api = APIClient(
            APIClient.buildHttpClient(CookieJar.NO_COOKIES).newBuilder()
                .addInterceptor { chain ->
                    val one = chain.request()
                    val url = one.url.newBuilder().scheme(base.scheme).host(base.host).port(base.port).build()
                    chain.proceed(one.newBuilder().url(url).build())
                }
                .build(),
        )
    }

    private val gates = CopyOnWriteArrayList<Gate>()

    /** From now on calls like "GET /api/orders" are answered only once [Gate.open] is called. */
    fun hold(call: String): Gate = Gate(call).also { gates += it }

    inner class Gate(private val call: String) {
        private val latch = CountDownLatch(1)

        internal fun waitIfHeld(one: Sent) {
            if ("${one.method} ${one.path}" == call) latch.await(10, TimeUnit.SECONDS)
        }

        fun open() {
            gates -= this
            latch.countDown()
        }
    }

    /** Waits (for real) until [what] is true. */
    fun waitFor(what: () -> Boolean) {
        val end = System.currentTimeMillis() + 5_000
        while (!what()) {
            check(System.currentTimeMillis() < end) { "timed out; sent: $sent" }
            Thread.sleep(5)
        }
    }

    fun to(path: String, method: String? = null) = sent.filter { it.path == path && (method == null || it.method == method) }

    fun shutdown() {
        gates.forEach { it.open() }
        server.shutdown()
    }

    companion object {
        fun ok(body: String, code: Int = 200): MockResponse =
            MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)

        fun nothing(): MockResponse = MockResponse().setResponseCode(204)

        fun failure(code: Int, message: String, fields: String = "{}"): MockResponse =
            ok("""{"error":{"code":"some_code","message":"$message","fields":$fields}}""", code)
    }
}
