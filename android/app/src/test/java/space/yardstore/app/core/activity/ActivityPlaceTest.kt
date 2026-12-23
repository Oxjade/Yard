package space.yardstore.app.core.activity

import android.app.Application
import android.os.Looper
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import okhttp3.CookieJar
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import space.yardstore.app.app.LocalRouter
import space.yardstore.app.designsystem.LocalScreenShown
import space.yardstore.app.app.Route
import space.yardstore.app.app.Router
import space.yardstore.app.core.networking.APIClient
import java.time.Duration

/** Real cards in a real list: half on screen for a second, once in a visit, and nothing behind another screen. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, qualifiers = "w400dp-h800dp-port-mdpi")
class ActivityPlaceTest {
    @get:Rule val compose = createComposeRule()

    private val background = CoroutineScope(Job())
    private val center = ActivityCenter(
        APIClient(APIClient.buildHttpClient(CookieJar.NO_COOKIES)), background, background,
        elapsed = { compose.mainClock.currentTime },
    )
    private val router = Router()
    private var shown by mutableStateOf(true)
    private lateinit var list: LazyListState
    private var place: ActivityPlace? = null

    @After fun tearDown() = background.coroutineContext[Job]!!.cancel()

    /** Four cards of 300 dp in a window of 800 dp: the first two are whole, two thirds of the third shows. */
    @Composable
    private fun Cards() {
        list = rememberLazyListState()
        LazyColumn(state = list) {
            items(12) { i -> Box(Modifier.seenCard("p$i").fillMaxWidth().height(300.dp)) }
        }
    }

    private fun show() {
        compose.mainClock.autoAdvance = false
        compose.setContent {
            CompositionLocalProvider(LocalActivityCenter provides center, LocalRouter provides router, LocalScreenShown provides shown) {
                ActivityPlaceHost(ActivitySource.Shop) {
                    place = LocalActivityPlace.current
                    Cards()
                }
            }
        }
        pass(100)
    }

    /** Lets [ms] go by for Compose and for the platform's own timers. */
    private fun pass(ms: Long) {
        repeat((ms / 16).toInt()) {
            compose.mainClock.advanceTimeByFrame()
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(16))
        }
        compose.waitForIdle()
    }

    private val seen: Int get() = center.recorder.waitingCount

    @Test fun halfACardForASecondOnceInAVisit() {
        show()
        pass(700)
        assertEquals(0, seen)
        pass(700)
        assertEquals(3, seen)
        // Standing still, or down and back up: nothing more for those three.
        pass(3_000)
        assertEquals(3, seen)
        compose.runOnUiThread { list.requestScrollToItem(6) }
        pass(1_600)
        assertEquals(6, seen)
        compose.runOnUiThread { list.requestScrollToItem(0) }
        pass(1_600)
        assertEquals(6, seen)
    }

    @Test fun scrollingPastCountsNothing() {
        show()
        for (i in 1..9) {
            compose.runOnUiThread { list.requestScrollToItem(i) }
            pass(300)
        }
        // A card is on screen for a second at most here; the last ones stay.
        val passed = seen
        assertTrue("$passed", passed <= 3)
        pass(1_500)
        assertTrue(seen in passed..passed + 3)
    }

    @Test fun nothingUnderASheetAndAgainOnTheNextVisit() {
        router.present(Route.SignIn)
        show()
        pass(3_000)
        assertEquals(0, seen)
        assertEquals(false, place!!.front)
        compose.runOnUiThread { router.dismissSheet() }
        pass(1_600)
        assertEquals(3, seen)
        // Another screen on top, then back: the next visit.
        compose.runOnUiThread { shown = false }
        pass(2_000)
        assertEquals(3, seen)
        compose.runOnUiThread { shown = true }
        pass(1_600)
        assertEquals(6, seen)
    }

    @Test fun aScreenToldWhenItIsInFront() {
        val heard = mutableListOf<Boolean>()
        show()
        val stop = place!!.whileInFront(heard::add)
        compose.runOnUiThread { shown = false }
        pass(100)
        compose.runOnUiThread { shown = true }
        pass(100)
        stop()
        compose.runOnUiThread { shown = false }
        pass(100)
        assertEquals(listOf(true, false, true), heard)
        // A piece opened from here came from the shop.
        assertEquals(ActivitySource.Shop, center.trail.arrivalAt("boxy-tee"))
    }
}
