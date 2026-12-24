package space.yardstore.app.core.quality

import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import java.time.Duration
import java.util.concurrent.TimeUnit
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import space.yardstore.app.app.MainActivity
import space.yardstore.app.app.YardApp
import space.yardstore.app.features.home.HomeSeenStore
import space.yardstore.app.screenshots.FakeImages
import space.yardstore.app.screenshots.FakeYardBackend

/** The real app and its real activity: coming, going, starting again in place, and touches. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = YardApp::class, qualifiers = "w412dp-h915dp-port-xhdpi")
class QualityActivityTest {
    @get:Rule val compose = createEmptyComposeRule()

    private val handler = Thread.getDefaultUncaughtExceptionHandler()
    private lateinit var server: MockWebServer
    private val app by lazy { Robolectric.buildActivity(MainActivity::class.java) }

    @Before fun setUp() {
        compose.mainClock.autoAdvance = false
        server = FakeYardBackend.start(RuntimeEnvironment.getApplication())
        FakeImages.install(RuntimeEnvironment.getApplication())
        val answers = server.dispatcher
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                if (request.path == QualityCenter.PATH) MockResponse().setResponseCode(204) else answers.dispatch(request)
        }
    }

    @After fun tearDown() {
        // Nothing of it may still be running when the next test starts.
        app.destroy()
        shadowOf(Looper.getMainLooper()).idle()
        HomeSeenStore.shared.clear()
        server.shutdown()
        Thread.setDefaultUncaughtExceptionHandler(handler)
    }

    /** Lets [ms] go by for Compose and for everything else, with a little real time for the server. */
    private fun pass(ms: Long) = repeat((ms / 50).toInt()) {
        compose.mainClock.advanceTimeBy(50)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(50))
        Thread.sleep(2)
    }

    private fun sent(): List<String> =
        generateSequence { server.takeRequest(1, TimeUnit.SECONDS) }.filter { it.path == QualityCenter.PATH }.map { it.body.readUtf8() }.toList()

    private fun tap(activity: MainActivity, x: Float, y: Float) {
        val at = SystemClock.uptimeMillis()
        for ((action, after) in listOf(MotionEvent.ACTION_DOWN to 0L, MotionEvent.ACTION_UP to 50L)) {
            val event = MotionEvent.obtain(at, at + after, action, x, y, 0)
            activity.dispatchTouchEvent(event)
            event.recycle()
            pass(50)
        }
    }

    @Test fun comingAndGoing() {
        app.setup()
        pass(3_000)
        // Dark mode, a bigger text size: the same visit goes on.
        app.recreate()
        pass(2_000)
        app.pause()
        pass(500)
        app.stop()
        pass(60_000)
        app.restart().resume()
        pass(3_000)
        app.pause().stop()
        val (first, second) = sent()
        assertTrue(first, Regex(""".*"visits":\[\{"path":"/","ms":\d+,"seconds":[56],"bad":\[]}],"problems":\[]}""").matches(first))
        assertTrue(second, """"visits":[{"path":"/","ms":null,"seconds":3,"bad":[]}],"problems":[]}""" in second)
    }

    @Test fun tapsThatDoNothing() {
        app.setup()
        pass(3_000)
        // The empty corner beside the clock, then a tab: one does nothing, the other opens the bag.
        repeat(4) { tap(app.get(), 400f, 60f) }
        pass(1_000)
        app.pause().stop()
        assertTrue(""""bad":["stuck"]}],"problems":[{"kind":"stuck","path":"/","code":null""" in sent().single())
        app.restart().resume()
        pass(3_000)
        repeat(4) { tap(app.get(), 480f, 1750f) }
        pass(1_000)
        app.pause().stop()
        val answered = sent().single()
        assertTrue(answered, """"path":"/bag"""" in answered && """"problems":[]""" in answered)
    }
}
