package space.yardstore.app.core.quality

import android.app.Application
import androidx.activity.OnBackPressedDispatcher
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performClick
import java.io.File
import java.time.Duration
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowSystemClock
import space.yardstore.app.app.AppContainer
import space.yardstore.app.app.AppTab
import space.yardstore.app.app.RootView
import space.yardstore.app.app.Route
import space.yardstore.app.core.models.ProductResponse
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.designsystem.YardTheme
import space.yardstore.app.features.home.HomeSeenStore
import space.yardstore.app.features.studio.StudioLink
import space.yardstore.app.screenshots.FakeImages
import space.yardstore.app.screenshots.FakeYardBackend
import space.yardstore.app.screenshots.StudioFixtures

/** The whole app, driven through its own navigation: which screen is in front, and one visit for each. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h915dp-port-xhdpi")
class QualityScreensTest {
    @get:Rule val compose = createComposeRule()
    @get:Rule val folder = TemporaryFolder()

    private lateinit var server: MockWebServer
    private lateinit var crashes: QualityCrashes
    private lateinit var container: AppContainer

    @Before fun setUp() {
        FakeYardBackend.sessionBrands = listOf(StudioFixtures.liveBrand)
        server = FakeYardBackend.start(RuntimeEnvironment.getApplication())
        val answers = server.dispatcher
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                if (path == QualityCenter.PATH) return MockResponse().setResponseCode(204)
                held.entries.firstOrNull { it.key(path) }?.value?.await(60, TimeUnit.SECONDS)
                if (path != "/api/catalog/products/boxy-tee") return answers.dispatch(request)
                val piece = ProductResponse(FakeYardBackend.products.first().copy(slug = "boxy-tee"))
                return MockResponse().setHeader("Content-Type", "application/json").setBody(YardJson.encodeToString(piece))
            }
        }
        FakeImages.install(RuntimeEnvironment.getApplication())
        crashes = QualityCrashes(File(folder.root, "quality"), "1.4.0 (12)") { null }
        container = AppContainer(RuntimeEnvironment.getApplication(), crashes)
    }

    @After fun tearDown() {
        held.values.forEach { it.countDown() }
        // Home remembers what it has shown for as long as the process lives.
        HomeSeenStore.shared.clear()
        server.shutdown()
        FakeYardBackend.sessionBrands = emptyList()
    }

    /** Which paths the server answers only once their latch opens. */
    private val held = ConcurrentHashMap<(String) -> Boolean, CountDownLatch>()
    private fun hold(which: (String) -> Boolean) = CountDownLatch(1).also { held[which] = it }
    private fun CountDownLatch.release() {
        countDown()
        held.values.remove(this)
    }

    private fun settle() = repeat(8) {
        compose.mainClock.advanceTimeBy(250)
        compose.waitForIdle()
        Thread.sleep(20)
    }

    private val shown = mutableListOf<String>()

    private fun open(alongside: @Composable () -> Unit = {}) {
        compose.runOnIdle { container.quality.appOpening(); container.quality.appShown() }
        compose.setContent {
            alongside()
            YardTheme { RootView(container) }
        }
    }

    private fun leave() = compose.runOnIdle { container.quality.appCovered(); container.quality.appLeft() }

    /** Does [what], and says which screen is in front then; it stays there for [ms]. */
    private fun after(ms: Long = 1_000, what: () -> Unit): String {
        compose.waitForIdle()
        what()
        settle()
        ShadowSystemClock.advanceBy(Duration.ofMillis(ms))
        shown += crashes.screen!!
        return crashes.screen!!
    }

    private fun visits(): List<QualityVisit> {
        val bodies = generateSequence { server.takeRequest(500, TimeUnit.MILLISECONDS) }.filter { it.path == QualityCenter.PATH }.map { it.body.readUtf8() }.toList()
        return bodies.flatMap { Json.parseToJsonElement(it).jsonObject.getValue("visits").jsonArray }.map { Json.decodeFromJsonElement(it) }
    }

    @Test fun everyScreenOnceInTheOrderItCame() {
        val router = container.router
        open()

        // Somebody with a shop starts in Studio.
        assertEquals("/studio", after { })
        assertEquals("/", after { container.studio.leave() })
        assertEquals("/shop", after { router.select(AppTab.Search) })
        assertEquals("/bag", after { router.select(AppTab.Bag) })
        assertEquals("/you", after { router.select(AppTab.You) })
        assertEquals("/you/orders", after { router.push(Route.Orders) })
        assertEquals("/products/boxy-tee", after { router.push(Route.Product("boxy-tee")) })
        // Over the piece, which goes on afterwards.
        assertEquals("/sign-in", after { router.present(Route.SignIn) })
        after { router.dismissSheet() }
        assertEquals("/drops/d_1", after { router.show(Route.Drop("d_1"), AppTab.Home) })
        assertEquals("/", after { router.select(AppTab.Home) })
        assertEquals("/studio/orders", after { container.studio.openLink(StudioLink.Orders) })
        assertEquals("/studio/products/p_1", after { container.studio.openLink(StudioLink.Product("p_1")) })
        assertEquals("/", after { container.studio.leave() })

        leave()
        val expected = listOf(
            "/studio", "/", "/shop", "/bag", "/you", "/you/orders", "/sign-in", "/products/boxy-tee", "/drops/d_1", "/", "/studio/orders", "/studio/products/p_1", "/",
        )
        val visits = visits()
        assertEquals(expected, visits.map { it.path })
        // A second for each step, none of them lost; the piece had two.
        assertEquals(shown.size, visits.sumOf { it.seconds })
        assertEquals(2, visits.first { it.path == "/products/boxy-tee" }.seconds)
    }

    @Test fun aPieceIsThereWithoutItsRailsAndTheYouTabWithoutItsBadges() {
        val router = container.router
        open()
        after { container.studio.leave() }
        val piece = hold { it == "/api/catalog/products/boxy-tee" }
        hold { it in listOf("/api/shipping/estimate", "/api/checkout/options", "/api/catalog/products", "/api/orders", "/api/notifications", "/api/drops/me") }
        after(700) { router.push(Route.Product("boxy-tee")) }
        after(6_000) { piece.release() }
        after(5_000) { router.select(AppTab.You) }
        leave()
        held.values.forEach { it.countDown() }
        val (product, you) = visits().takeLast(2)
        assertTrue(product.toString(), product.ms in 700..1_200 && product.bad.isEmpty())
        assertEquals(QualityVisit("/you", 0, 5), you)
    }

    /** A new screen draws its loading state with `Skeleton`, or says so with `countsAsPlaceholder`. */
    @Test fun whateverHasToLoadIsWaitedFor() {
        val router = container.router
        open()
        after { container.studio.leave() }
        hold { it != "/api/session" }
        // They have nothing to load, or have had it since the start.
        val complete = setOf(Route.SignIn, Route.You, Route.Appearance, Route.Addresses)
        for (route in everyRoute) {
            after(4_000) { router.push(route) }
            compose.runOnIdle { router.popToRoot() }
            settle()
        }
        // In a sheet too, which comes up from below the edge.
        after(4_000) { router.present(Route.Orders) }
        after { router.dismissSheet() }
        val studio = listOf(
            StudioLink.Orders, StudioLink.Order("o_1"), StudioLink.Inbox, StudioLink.Conversation("c_1"), StudioLink.Support, StudioLink.Products,
            StudioLink.Product("p_1"), StudioLink.Suggestions(), StudioLink.Payouts, StudioLink.Shipping(), StudioLink.Shipping(pickup = true),
        )
        for (link in studio) after(4_000) { container.studio.openLink(link) }
        leave()
        held.values.forEach { it.countDown() }

        val visits = visits().filter { it.path != "/" }
        assertEquals(visits.joinToString("\n"), everyRoute.size + 1 + studio.size, visits.size)
        val (waited, there) = visits.partition { it.bad == listOf(QualityKind.Slow) && it.ms!! >= 4_000 }
        assertEquals(complete.map { it.sitePath }, there.map { it.path })
        assertEquals(everyRoute.size - complete.size + 1 + studio.size, waited.size)
    }

    @Test fun whatOpensOverStudioOnlyCoversIt() {
        lateinit var back: OnBackPressedDispatcher
        open { back = LocalOnBackPressedDispatcherOwner.current!!.onBackPressedDispatcher }
        val banks = hold { it == "/api/studio/payouts/banks" }
        assertEquals("/studio", after { })
        assertEquals("/studio/products/quick", after { compose.onNode(hasText("Add product") and hasClickAction()).performClick() })
        assertEquals("/studio", after { back.onBackPressed() })
        assertEquals("/studio/payouts", after { container.studio.openLink(StudioLink.Payouts) })
        // The payout account comes up from below the edge as well, and waits for its banks.
        after(2_000) { compose.onNode(hasText("Change") and hasClickAction()).performClick() }
        after { banks.release() }
        after { back.onBackPressed() }
        leave()
        val visits = visits()
        assertEquals(listOf("/studio/products/quick" to 1, "/studio" to 2, "/studio/payouts" to 3, "/studio/payouts" to 2), visits.map { it.path to it.seconds })
        assertTrue(visits.toString(), visits[2].ms in 2_000..2_500 && visits[3].ms!! < 1_000)
    }
}
