package space.yardstore.app.core.networking

import java.io.IOException
import java.io.InterruptedIOException
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.Response

/** How a request ended, as far as the person waiting for it is concerned. */
sealed interface RequestEnd {
    /** The server answered, whatever it said. */
    data class Answered(val status: Int) : RequestEnd
    /** Too slow, and given up. */
    data object TimedOut : RequestEnd
    /** The connection failed. */
    data object NoAnswer : RequestEnd
    /** Nobody wants the answer any more (the screen has gone). */
    data object Cancelled : RequestEnd
}

/**
 * Hears about every request the app makes to the API: [APIClient]'s own calls and uploads alike,
 * since all share its OkHttp client. Called on any thread and in the request's way, so it returns
 * at once.
 */
interface RequestWatcher {
    /** A request starts. The result is told how it ended, once; null: not interested. */
    fun started(method: String, path: String): ((RequestEnd) -> Unit)?
}

/** One call, told to a [RequestWatcher]. What goes wrong here never reaches the request. */
internal class WatchedCall(private val watcher: RequestWatcher) : EventListener() {
    private var ended: ((RequestEnd) -> Unit)? = null
    private var status = 0

    override fun callStart(call: Call) {
        runCatching { ended = watcher.started(call.request().method, call.request().url.encodedPath) }
    }

    override fun responseHeadersEnd(call: Call, response: Response) {
        status = response.code
    }

    override fun callEnd(call: Call) = end(RequestEnd.Answered(status))

    override fun callFailed(call: Call, ioe: IOException) = end(
        when {
            // First: OkHttp cancels a call whose time is up, too.
            ioe is InterruptedIOException -> RequestEnd.TimedOut
            call.isCanceled() -> RequestEnd.Cancelled
            else -> RequestEnd.NoAnswer
        },
    )

    private fun end(how: RequestEnd) {
        val tell = ended ?: return
        ended = null
        runCatching { tell(how) }
    }
}
