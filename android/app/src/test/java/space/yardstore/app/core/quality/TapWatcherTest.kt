package space.yardstore.app.core.quality

import org.junit.Assert.assertEquals
import org.junit.Test

/** Four taps on one spot with nothing happening, and nothing less certain than that. */
class TapWatcherTest {
    private var now = 50_000L
    private var stuck = 0
    private val waiting = mutableListOf<Pair<Long, () -> Unit>>()
    private val taps = TapWatcher(later = { ms, then -> waiting += now + ms to then }) { stuck++ }

    private fun pass(ms: Long) {
        now += ms
        waiting.filter { it.first <= now }.forEach { waiting -= it; it.second() }
    }

    private fun tap(x: Float = 100f, y: Float = 200f, after: Long = 200, hold: Long = 60, slide: Float = 0f) {
        taps.down(x, y, now)
        pass(hold)
        taps.up(x + slide, y, now, spot = 48f)
        pass(after)
    }

    @Test fun fourTapsAndNothingHappens() {
        repeat(4) { tap() }
        assertEquals(0, stuck)
        pass(1_000)
        assertEquals(1, stuck)
        // More of the same burst isn't a second time until there are four again.
        tap()
        pass(1_000)
        assertEquals(1, stuck)
    }

    @Test fun threeAreNotEnoughAndNeitherAreFourSlowOnes() {
        repeat(3) { tap() }
        pass(2_000)
        repeat(6) { tap(after = 500) }
        pass(1_000)
        assertEquals(0, stuck)
    }

    @Test fun anythingThatHappensFromTheFirstTapOnIsAnAnswer() {
        tap()
        taps.happened(now)
        repeat(3) { tap() }
        pass(1_000)
        assertEquals(0, stuck)
        // A moment after the last tap, too.
        repeat(4) { tap() }
        taps.happened(now)
        pass(1_000)
        assertEquals(0, stuck)
        // Before the first: nothing to do with them.
        taps.happened(now - 1)
        repeat(4) { tap() }
        pass(1_000)
        assertEquals(1, stuck)
    }

    @Test fun differentSpotsPressesAndSwipesDoNotCount() {
        repeat(8) { i -> tap(x = i * 60f) }
        pass(1_000)
        repeat(4) { tap(after = 10, hold = 450) }
        pass(1_000)
        repeat(4) { tap(slide = 80f) }
        pass(1_000)
        assertEquals(0, stuck)
    }

    @Test fun aSpotWhereFastTapsAreNormalNeverCounts() {
        repeat(6) {
            taps.down(1f, 1f, now)
            taps.lost()
            pass(50)
            taps.up(1f, 1f, now, 48f)
            pass(100)
        }
        // Moving on to a text field in the meantime.
        repeat(4) { tap() }
        taps.lost()
        pass(1_000)
        assertEquals(0, stuck)
    }
}
