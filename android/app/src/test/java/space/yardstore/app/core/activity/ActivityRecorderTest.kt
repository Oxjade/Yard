package space.yardstore.app.core.activity

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Batches every ten seconds, one attempt each, and forgetting. */
@OptIn(ExperimentalCoroutinesApi::class)
class ActivityRecorderTest {
    private val sent = mutableListOf<String>()
    private val scope = TestScope(StandardTestDispatcher())
    private val start = 1_797_000_000_000L // 2026-12-11T14:40:00Z

    private fun recorder(send: suspend (String) -> Unit = { sent += it }) =
        ActivityRecorder(scope.backgroundScope, now = { start + scope.testScheduler.currentTime }, send = send)

    private fun seen(id: String) = ActivityEvent.seen(id, ActivitySource.Home)

    @Test fun waitsTenSecondsThenSendsOneBatch() = scope.runTest {
        val r = recorder()
        r.record(seen("p1"))
        advanceTimeBy(4_000)
        r.record(seen("p2"))
        advanceTimeBy(5_999)
        assertTrue(sent.isEmpty())
        advanceTimeBy(2)
        assertEquals(1, sent.size)
        // "at" is when it happened, not when it was sent.
        assertTrue(""""productId":"p1","source":"home","at":"2026-12-11T14:40:00Z"""" in sent[0])
        assertTrue(""""productId":"p2","source":"home","at":"2026-12-11T14:40:04Z"""" in sent[0])
        assertEquals(0, r.waitingCount)

        // Nothing new: nothing is sent.
        advanceTimeBy(60_000)
        assertEquals(1, sent.size)
        r.record(seen("p3"))
        advanceTimeBy(10_001)
        assertEquals(2, sent.size)
    }

    @Test fun leavingTheAppSendsAtOnce() = scope.runTest {
        val r = recorder()
        r.record(seen("p1"))
        r.flush()
        runCurrent()
        assertEquals(1, sent.size)
        advanceTimeBy(20_000)
        assertEquals(1, sent.size)
        r.flush()
        runCurrent()
        assertEquals(1, sent.size)
    }

    @Test fun whatFailsIsDroppedAndNeverRetried() = scope.runTest {
        var tries = 0
        val r = recorder {
            tries += 1
            if (tries == 1) throw java.io.IOException("offline")
            sent += it
        }
        repeat(60) { i -> r.record(seen("p$i")) }
        advanceTimeBy(60_000)
        // Two bodies waited; after the first failed the second isn't tried either.
        assertEquals(1, tries)
        assertTrue(sent.isEmpty())
        r.record(seen("later"))
        advanceTimeBy(10_001)
        assertEquals(2, tries)
        assertTrue("later" in sent.single() && "p1\"" !in sent.single())
    }

    @Test fun anOlderServerEndsIt() = scope.runTest {
        var tries = 0
        lateinit var r: ActivityRecorder
        r = recorder {
            tries += 1
            r.stop()
        }
        r.record(seen("p1"))
        advanceTimeBy(10_001)
        r.record(seen("p2"))
        advanceTimeBy(60_000)
        assertEquals(1, tries)
        assertEquals(0, r.waitingCount)
    }

    @Test fun aLongerLookTakesTheShorterOnesPlace() = scope.runTest {
        val r = recorder()
        r.record(seen("p1"))
        r.record(seen("p2"))
        r.record(ActivityEvent.productView("p1", 4, ActivitySource.Home))
        r.record(ActivityEvent.productView("p1", 9, ActivitySource.Home))
        assertEquals(2, r.waitingCount)
        advanceTimeBy(10_001)
        assertTrue(""""seconds":9""" in sent.single())
        assertFalse(""""seconds":4""" in sent.single())
    }

    @Test fun aShorterLookNeverTakesTheLongerOnesPlace() = scope.runTest {
        val r = recorder()
        r.record(ActivityEvent.productView("p1", 45, ActivitySource.Home))
        // Opened again for a moment, on a new screen that counts from zero.
        r.record(ActivityEvent.productView("p1", 2, ActivitySource.Search))
        assertEquals(1, r.waitingCount)
        advanceTimeBy(10_001)
        assertTrue(""""seconds":45""" in sent.single())
    }

    @Test fun dropForgetsWhatWaitsAndWhatIsOnItsWay() = scope.runTest {
        val gate = CompletableDeferred<Unit>()
        val r = recorder {
            gate.await()
            sent += it
        }
        r.record(seen("p1"))
        r.flush()
        runCurrent()
        r.record(seen("p2"))
        r.drop()
        gate.complete(Unit)
        advanceUntilIdle()
        advanceTimeBy(20_000)
        assertTrue(sent.isEmpty())
        // It goes on collecting afterwards.
        r.record(seen("p3"))
        advanceTimeBy(10_001)
        assertEquals(1, sent.size)
    }

    @Test fun switchedOffNothingIsCollected() = scope.runTest {
        val r = recorder()
        r.record(seen("p1"))
        r.collects = false
        r.record(seen("p2"))
        advanceTimeBy(20_000)
        assertTrue(sent.isEmpty())
        r.collects = true
        r.record(seen("p3"))
        advanceTimeBy(10_001)
        assertTrue("p3" in sent.single())
    }

    @Test fun recordingNeverWaitsForTheServer() = scope.runTest {
        val r = recorder { CompletableDeferred<Unit>().await() }
        // More than is ever kept: the rest is left, nothing grows without end.
        repeat(1_000) { r.record(seen("p$it")) }
        assertEquals(ActivityRecorder.MAX_WAITING, r.waitingCount)
        r.flush()
        assertEquals(0, r.waitingCount)
    }
}
