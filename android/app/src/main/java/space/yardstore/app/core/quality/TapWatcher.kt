package space.yardstore.app.core.quality

import android.view.MotionEvent
import android.view.Window
import kotlin.math.hypot

/**
 * Notices somebody tapping the same spot again and again with nothing happening: no other screen, no
 * request and nothing drawn from the first tap until a moment after the last. It only looks on.
 * Where fast taps are normal ([lost], from `Modifier.fastTapsAreFine`) and while a text field has the
 * keyboard it looks away. Main thread, apart from [happened].
 */
internal class TapWatcher(
    /** Runs something on the main thread after so many ms. */
    private val later: (Long, () -> Unit) -> Unit,
    private val onStuck: () -> Unit,
) {
    private class Tap(val x: Float, val y: Float, val at: Long)

    private var down: Tap? = null
    private val taps = ArrayDeque<Tap>()
    private var deciding = false
    @Volatile private var lastHappened = Long.MIN_VALUE

    /** A finger came down. [at], as everywhere here: the clock touches are timed with. */
    fun down(x: Float, y: Float, at: Long) {
        down = Tap(x, y, at)
    }

    /** Not a tap after all, or not one that counts. */
    fun lost() {
        down = null
        taps.clear()
    }

    /** The finger left; [spot]: how far apart two places are still the same spot. */
    fun up(x: Float, y: Float, at: Long, spot: Float) {
        val tap = down ?: return
        down = null
        if (at - tap.at > MAX_PRESS_MS || hypot(x - tap.x, y - tap.y) > spot) return taps.clear()
        taps.firstOrNull()?.let { if (hypot(it.x - tap.x, it.y - tap.y) > spot) taps.clear() }
        while (taps.isNotEmpty() && at - taps.first().at > WITHIN_MS) taps.removeFirst()
        taps.addLast(tap)
        if (taps.size < TAPS || deciding) return
        val since = taps.first().at
        deciding = true
        later(DECIDE_MS) {
            deciding = false
            // Another spot, or a text field, in the meantime: not sure any more.
            val still = taps.isNotEmpty()
            taps.clear()
            if (still && lastHappened < since) onStuck()
        }
    }

    /** Something happened on screen or on its way there. Any thread. */
    fun happened(at: Long) {
        lastHappened = at
    }

    companion object {
        const val TAPS = 4
        const val WITHIN_MS = 1_500L
        const val DECIDE_MS = 600L
        private const val MAX_PRESS_MS = 400L
    }
}

/** Two taps this far apart (dp) are still on the same spot. */
private const val SPOT_DP = 24f

/** Shows a touch to [QualityCenter.taps] on its way to the screen. Never throws: the touch goes on whatever happens here. */
fun QualityCenter.touched(event: MotionEvent, window: Window) {
    runCatching {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN ->
                // A text field has the keyboard: taps there move the cursor and pick words.
                if (window.currentFocus?.onCheckIsTextEditor() == true) taps.lost() else taps.down(event.x, event.y, event.eventTime)
            MotionEvent.ACTION_UP -> taps.up(event.x, event.y, event.eventTime, SPOT_DP * window.context.resources.displayMetrics.density)
            MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_CANCEL -> taps.lost()
        }
    }
}
