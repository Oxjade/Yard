package space.yardstore.app.core.activity

import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import space.yardstore.app.core.networking.BatchSender

/**
 * Collects what happened in memory and sends it in batches ([BatchSender]): about ten seconds after
 * the first event and when the app goes to the background ([flush]). One for the whole app ([ActivityCenter]).
 *
 * - [record] only adds to a list; encoding and sending happen on [scope] (a background one).
 * - Nothing is tried twice: when a batch fails, it and what was to go with it are dropped.
 * - Nothing is written to disk or to the log.
 * - [drop] forgets what is waiting and stops what is being sent (sign-out, Clear my activity,
 *   Personal picks switched off).
 */
class ActivityRecorder(
    scope: CoroutineScope,
    private val now: () -> Long = System::currentTimeMillis,
    flushAfterMs: Long = BatchSender.FLUSH_AFTER_MS,
    /** Sends one body. Throwing drops it. */
    send: suspend (String) -> Unit,
) {
    private val batches = BatchSender<ActivityEvent>(scope, flushAfterMs, { ActivityBatches.bodies(it) }, send)

    /** False while the shopper has Personal picks off: nothing is collected at all. */
    @Volatile var collects: Boolean = true
        set(value) {
            field = value
            if (!value) drop()
        }

    /** How many events wait (for tests). */
    internal val waitingCount: Int get() = batches.waitingCount
    /** How many batches are on their way (for tests). */
    internal val sendingCount: Int get() = batches.sendingCount

    fun record(event: ActivityEvent) {
        var stamped = event.copy(at = Instant.ofEpochMilli(now()).toString())
        batches.change { waiting ->
            if (!collects) return@change
            // Of two looks at one piece only one waits, with the longer time, and a piece that was opened wasn't just seen.
            if (event.kind == ActivityKind.ProductView.wire) {
                val same = waiting.filter { it.productId == event.productId && (it.kind == ActivityKind.ProductView.wire || it.kind == ActivityKind.Seen.wire) }
                waiting.removeAll(same)
                stamped = stamped.copy(seconds = (same + event).maxOf { it.seconds ?: 0 })
            }
            if (waiting.size < MAX_WAITING) waiting += stamped
        }
    }

    /** Sends what is waiting now. Returns at once. */
    fun flush() = batches.flush()

    /** Forgets everything that is waiting or on its way. */
    fun drop() = batches.drop()

    /** The server has no `/api/activity` (an older one): nothing is collected any more in this run. */
    fun stop() = batches.stop()

    companion object {
        /** Offline for long: what comes after this many isn't kept. */
        const val MAX_WAITING = 300
    }
}
