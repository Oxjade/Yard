package space.yardstore.app.core.quality

import java.io.File
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.core.networking.RequestEnd

/** Batches, what isn't watched, an older server, and telling at the next start how the last run ended. */
@OptIn(ExperimentalCoroutinesApi::class)
class QualityCenterTest {
    @get:Rule val folder = TemporaryFolder()

    private val scope = TestScope(StandardTestDispatcher())
    private val sent = mutableListOf<String>()
    private var answer: () -> Unit = {}
    private var online = true

    private fun center(app: String = "1.4.0 (12)", crashes: QualityCrashes? = null) = QualityCenter(
        scope.backgroundScope,
        app = app,
        crashes = crashes,
        isOnline = { online },
        now = { scope.testScheduler.currentTime },
        later = { ms, then -> scope.backgroundScope.launch { delay(ms); then() } },
    ) { answer(); sent += it }

    private fun QualityCenter.open(path: String) = show(QualityLayer.Shopper, QualityScreen(QualityPlace(path, path), now()))
    private fun crashes(app: String = "1.4.0 (12)", end: QualityProblem? = null) = QualityCrashes(File(folder.root, "quality"), app) { end }

    @Test fun aBatchTenSecondsAfterTheFirstThing() = scope.runTest {
        val q = center()
        q.appShown()
        q.open("/")
        advanceTimeBy(2_000)
        q.open("/bag")
        advanceTimeBy(9_000)
        q.open("/you")
        assertTrue(sent.isEmpty())
        advanceTimeBy(1_001)
        assertEquals(1, sent.size)
        assertTrue(""""app":"1.4.0 (12)"""" in sent[0] && """"path":"/","ms":0,"seconds":2""" in sent[0] && """"path":"/bag","ms":0,"seconds":9""" in sent[0])
        // Nothing new, nothing sent.
        advanceTimeBy(60_000)
        assertEquals(1, sent.size)
    }

    @Test fun leavingTheAppSendsAtOnceAndDropsWhatFails() = scope.runTest {
        val q = center()
        q.appShown()
        q.open("/")
        advanceTimeBy(2_000)
        answer = { throw APIError(500, "internal", "No") }
        q.appCovered()
        q.appLeft()
        runCurrent()
        answer = {}
        advanceTimeBy(60_000)
        assertTrue(sent.isEmpty())
        // Later ones go again.
        q.appShown()
        advanceTimeBy(1_000)
        q.appLeft()
        runCurrent()
        assertEquals(1, sent.size)
        assertTrue(""""ms":null,"seconds":1""" in sent[0])
    }

    @Test fun anOlderServerSwitchesItOff() = scope.runTest {
        val q = center()
        answer = { throw APIError(404, "not_found", "No") }
        q.appShown()
        q.open("/")
        advanceTimeBy(2_000)
        q.appLeft()
        runCurrent()
        answer = {}
        q.appShown()
        advanceTimeBy(2_000)
        q.appLeft()
        advanceTimeBy(60_000)
        assertTrue(sent.isEmpty())
    }

    @Test fun signingOutInTheMiddleSplitsNothing() = scope.runTest {
        val q = center()
        q.appShown()
        q.open("/")
        advanceTimeBy(1_000)
        q.open("/you")
        advanceTimeBy(3_000)
        q.flush()
        runCurrent()
        assertEquals(1, sent.size)
        advanceTimeBy(4_000)
        q.appLeft()
        runCurrent()
        assertTrue(""""visits":[{"path":"/you","ms":0,"seconds":7""" in sent[1])
    }

    @Test fun theAppsOwnReportsAndPhotosAreNotWatched() {
        val q = center()
        val not = listOf(
            "/api/quality", "/api/activity", "/api/activity/settings", "/api/funnel", "/api/signals", "/api/app/attest/config",
            "/api/media/m_1", "/products/a", "/_next/image",
        )
        for (path in not) assertNull(path, q.started("GET", path))
        for (path in listOf("/api/uploads", "/api/orders/o_1/feedback", "/api/session")) assertTrue(path, q.started("POST", path) != null)
    }

    @Test fun whatHappensOfflineIsNoProblem() = scope.runTest {
        val q = center()
        q.appShown()
        q.open("/")
        online = false
        q.started("GET", "/api/cart")!!(RequestEnd.NoAnswer)
        q.photoFailed(q.photoStarted())
        advanceTimeBy(1_000)
        online = true
        q.photoFailed(q.photoStarted())
        q.started("GET", "/api/cart")!!(RequestEnd.NoAnswer)
        q.appLeft()
        runCurrent()
        assertTrue(""""bad":["photo","failed"]""" in sent.single())
        assertTrue(""""code":"network","api":"GET /api/cart"""" in sent.single())
    }

    @Test fun aPhotoCutOffByPuttingTheAppAwayIsNoProblem() = scope.runTest {
        val q = center()
        q.appShown()
        q.open("/")
        val cutOff = q.photoStarted()
        advanceTimeBy(1_000)
        q.appLeft()
        advanceTimeBy(60_000)
        q.appShown()
        advanceTimeBy(200)
        q.photoFailed(cutOff)
        advanceTimeBy(1_000)
        q.appLeft()
        q.appShown()
        q.photoFailed(q.photoStarted())
        q.appLeft()
        runCurrent()
        assertEquals(listOf("[]", "[]", "[\"photo\"]"), sent.flatMap { Regex(""""bad":(\[.*?])""").findAll(it) }.map { it.groupValues[1] })
    }

    @Test fun aSlowScreenIsToldWhileTheyAreStillOnIt() = scope.runTest {
        val q = center()
        val place = QualityPlace("/", "/")
        q.appShown()
        q.open("/")
        repeat(2) { q.placeholderShown(place) }
        advanceTimeBy(5_000)
        repeat(2) { q.placeholderGone(place) }
        advanceTimeBy(20_000)
        assertTrue(sent.single().endsWith(""""visits":[],"problems":[{"kind":"slow","path":"/","code":"screen","api":null,"message":null,"where":null,"killed":false}]}"""))
        q.appLeft()
        runCurrent()
        assertTrue(""""ms":5000,"seconds":25,"bad":["slow"]""" in sent.last())
    }

    @Test fun aScreenThatGoesWhileItLoadsIsNotThere() = scope.runTest {
        val q = center()
        val place = QualityPlace("/studio", "/studio")
        q.appShown()
        q.open("/")
        q.show(QualityLayer.Studio, QualityScreen(place, q.now()))
        q.placeholderShown(place)
        advanceTimeBy(3_000)
        // Studio is closed: what it shows goes a moment before it says so.
        q.placeholderGone(place)
        q.hide(QualityLayer.Studio)
        advanceTimeBy(1_000)
        q.appLeft()
        runCurrent()
        assertTrue(""""path":"/studio","ms":null,"seconds":3""" in sent.single())
    }

    @Test fun aCrashIsToldAtTheNextStartWithItsOwnVersion() = scope.runTest {
        val before = crashes("1.3.0 (9)")
        val first = center("1.3.0 (9)", before)
        first.start()
        first.appOpening()
        first.appShown()
        first.open("/products/boxy-tee")
        runCurrent()
        before.crashed(IllegalStateException("No size for 'Ada'"))
        assertTrue(sent.isEmpty())

        // Offline at the next start: it waits.
        answer = { throw APIError(0, "network", "No") }
        center(crashes = crashes()).start()
        runCurrent()
        answer = {}
        center(crashes = crashes()).start()
        runCurrent()
        val body = sent.single()
        assertTrue(body, body.startsWith("""{"app":"1.3.0 (9)","visits":[],"problems":[{"kind":"crash","path":"/products/boxy-tee","code":"illegal_state_exception","api":null,"message":"No size for …""""))
        assertTrue(body, body.endsWith(""""killed":true}]}"""))
        assertTrue(File(folder.root, "quality").list()!!.isEmpty())

        center(crashes = crashes()).start()
        runCurrent()
        assertEquals(1, sent.size)
    }

    @Test fun aFreezeIsToldOnceToo() = scope.runTest {
        val first = center(crashes = crashes())
        first.appOpening()
        first.appShown()
        first.open("/")
        first.open("/bag")
        runCurrent()
        // Killed by Android: only the screen is on disk, and Android says why.
        assertEquals(listOf("screen"), File(folder.root, "quality").list()!!.toList())
        assertEquals("1.4.0 (12)\n/bag", File(folder.root, "quality/screen").readText())
        val frozen = QualityProblem(QualityKind.Frozen, "/bag", where = "HomeModel.sort", killed = true)
        repeat(2) {
            center(crashes = crashes("1.5.0 (13)", end = frozen)).start()
            runCurrent()
        }
        assertEquals(
            """{"app":"1.4.0 (12)","visits":[],"problems":[{"kind":"frozen","path":"/bag","code":null,"api":null,"message":null,"where":"HomeModel.sort","killed":true}]}""",
            sent.single(),
        )
    }

    @Test fun aCrashInTheBackgroundTakesNoVisitWithIt() = scope.runTest {
        val crashes = crashes()
        val q = center(crashes = crashes)
        q.appOpening()
        q.appShown()
        q.open("/you/orders")
        advanceTimeBy(1_000)
        q.appLeft()
        crashes.crashed(NullPointerException())
        val ending = crashes().endings().single()
        assertEquals("/you/orders" to false, ending.problem.path to ending.problem.killed)
    }
}
