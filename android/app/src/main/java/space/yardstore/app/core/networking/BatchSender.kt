package space.yardstore.app.core.networking

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Keeps things in memory and sends them in batches: some seconds after the first one, and at once on
 * [flush]. What the app reports by itself goes this way (core/activity, core/quality).
 *
 * - [change] only touches a list; encoding and sending happen on [scope] (a background one).
 * - Nothing is tried twice: when a batch fails, it and what was to go with it are dropped.
 * - Nothing is written to disk or to the log.
 */
internal class BatchSender<T>(
    private val scope: CoroutineScope,
    private val flushAfterMs: Long = FLUSH_AFTER_MS,
    /** The request bodies for what waited. */
    private val bodies: (List<T>) -> List<String>,
    /** Sends one body. Throwing drops it. */
    private val send: suspend (String) -> Unit,
) {
    private val lock = Any()
    private val oneAtATime = Mutex()
    private var waiting = ArrayList<T>()
    private var timer: Job? = null
    private val sending = mutableSetOf<Job>()
    private var stopped = false

    /** How many things wait (for tests). */
    val waitingCount: Int get() = synchronized(lock) { waiting.size }
    /** How many batches are on their way (for tests). */
    val sendingCount: Int get() = synchronized(lock) { sending.size }

    /** Adds to (or changes) what is waiting. */
    fun change(what: (MutableList<T>) -> Unit) {
        synchronized(lock) {
            if (stopped) return
            what(waiting)
            if (timer != null || waiting.isEmpty()) return
            timer = scope.launch {
                delay(flushAfterMs)
                flush()
            }
        }
    }

    /** Sends what is waiting now. Returns at once. */
    fun flush() {
        synchronized(lock) {
            timer?.cancel()
            timer = null
            if (waiting.isEmpty() || stopped) return
            val batch = waiting
            waiting = ArrayList()
            val job = scope.launch { oneAtATime.withLock { sendAll(batch) } }
            sending += job
            job.invokeOnCompletion { synchronized(lock) { sending -= job } }
        }
    }

    private suspend fun sendAll(batch: List<T>) {
        for (body in bodies(batch)) {
            currentCoroutineContext().ensureActive()
            try {
                send(body)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                return
            }
        }
    }

    /** Forgets everything that is waiting or on its way. */
    fun drop() {
        val inFlight = synchronized(lock) {
            timer?.cancel()
            timer = null
            waiting = ArrayList()
            sending.toList().also { sending.clear() }
        }
        inFlight.forEach { it.cancel() }
    }

    /** Nothing is kept or sent any more in this run of the app (an older server without the address). */
    fun stop() {
        synchronized(lock) { stopped = true }
        drop()
    }

    companion object {
        const val FLUSH_AFTER_MS = 10_000L
    }
}
