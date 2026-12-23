package space.yardstore.app.core.activity

import java.time.Instant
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
 * Collects what happened in memory and sends it in batches: about ten seconds after the first event
 * and when the app goes to the background ([flush]). One for the whole app ([ActivityCenter]).
 *
 * - [record] only adds to a list; encoding and sending happen on [scope] (a background one).
 * - Nothing is tried twice: when a batch fails, it and what was to go with it are dropped.
 * - Nothing is written to disk or to the log.
 * - [drop] forgets what is waiting and stops what is being sent (sign-out, Clear my activity,
 *   Personal picks switched off).
 */
class ActivityRecorder(
    private val scope: CoroutineScope,
    private val now: () -> Long = System::currentTimeMillis,
    private val flushAfterMs: Long = FLUSH_AFTER_MS,
    /** Sends one body. Throwing drops it. */
    private val send: suspend (String) -> Unit,
) {
    private val lock = Any()
    private val oneAtATime = Mutex()
    private var waiting = ArrayList<ActivityEvent>()
    private var timer: Job? = null
    private val sending = mutableSetOf<Job>()
    private var stopped = false

    /** False while the shopper has Personal picks off: nothing is collected at all. */
    @Volatile var collects: Boolean = true
        set(value) {
            field = value
            if (!value) drop()
        }

    /** How many events wait (for tests). */
    internal val waitingCount: Int get() = synchronized(lock) { waiting.size }
    /** How many batches are on their way (for tests). */
    internal val sendingCount: Int get() = synchronized(lock) { sending.size }

    fun record(event: ActivityEvent) {
        var stamped = event.copy(at = Instant.ofEpochMilli(now()).toString())
        synchronized(lock) {
            if (stopped || !collects) return
            // Of two looks at one piece only one waits, with the longer time, and a piece that was opened wasn't just seen.
            if (event.kind == ActivityKind.ProductView.wire) {
                val same = waiting.filter { it.productId == event.productId && (it.kind == ActivityKind.ProductView.wire || it.kind == ActivityKind.Seen.wire) }
                waiting.removeAll(same)
                stamped = stamped.copy(seconds = (same + event).maxOf { it.seconds ?: 0 })
            }
            if (waiting.size >= MAX_WAITING) return
            waiting += stamped
            if (timer == null) {
                timer = scope.launch {
                    delay(flushAfterMs)
                    flush()
                }
            }
        }
    }

    /** Sends what is waiting now. Returns at once. */
    fun flush() {
        synchronized(lock) {
            timer?.cancel()
            timer = null
            if (waiting.isEmpty() || stopped) return
            val events = waiting
            waiting = ArrayList()
            val job = scope.launch { oneAtATime.withLock { sendAll(events) } }
            sending += job
            job.invokeOnCompletion { synchronized(lock) { sending -= job } }
        }
    }

    private suspend fun sendAll(events: List<ActivityEvent>) {
        for (body in ActivityBatches.bodies(events)) {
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

    /** The server has no `/api/activity` (an older one): nothing is collected any more in this run. */
    fun stop() {
        synchronized(lock) { stopped = true }
        drop()
    }

    companion object {
        const val FLUSH_AFTER_MS = 10_000L
        /** Offline for long: what comes after this many isn't kept. */
        const val MAX_WAITING = 300
    }
}
