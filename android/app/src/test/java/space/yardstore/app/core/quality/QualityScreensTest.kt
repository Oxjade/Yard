package space.yardstore.app.core.quality

import android.app.Application
import androidx.compose.ui.test.junit4.createComposeRule
import java.io.File
import java.time.Duration
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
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
        FakeImages.install(RuntimeEnvironment.getApplication())
        crashes = QualityCrashes(File(folder.root, "quality"), "1.4.0 (12)") { null }
        container = AppContainer(RuntimeEnvironment.getApplication(), crashes)
    }

    @After fun tearDown() {
        // Home remembers what it has shown for as long as the process lives.
        HomeSeenStore.shared.clear()
        server.shutdown()
        FakeYardBackend.sessionBrands = emptyList()
    }

    private fun settle() = repeat(8) {
        compose.mainClock.advanceTimeBy(250)
        compose.waitForIdle()
        Thread.sleep(20)
    }

    private val shown = mutableListOf<String>()

    /** Does [what], and says which screen is in front then; it stays there for a second. */
    private fun after(what: () -> Unit): String {
        compose.runOnIdle(what)
        settle()
        ShadowSystemClock.advanceBy(Duration.ofSeconds(1))
        shown += crashes.screen!!
        return crashes.screen!!
    }

    private fun visits(): List<Pair<String, Int>> {
        val bodies = generateSequence { server.takeRequest(500, TimeUnit.MILLISECONDS) }.filter { it.path == QualityCenter.PATH }.map { it.body.readUtf8() }.toList()
        return bodies.flatMap { Json.parseToJsonElement(it).jsonObject.getValue("visits").jsonArray }
            .map { it.jsonObject.getValue("path").jsonPrimitive.content to it.jsonObject.getValue("seconds").jsonPrimitive.content.toInt() }
    }

    @Test fun everyScreenOnceInTheOrderItCame() {
        val router = container.router
        compose.runOnIdle { container.quality.appOpening(); container.quality.appShown() }
        compose.setContent { YardTheme { RootView(container) } }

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

        compose.runOnIdle { container.quality.appCovered(); container.quality.appLeft() }
        val expected = listOf(
            "/studio", "/", "/shop", "/bag", "/you", "/you/orders", "/sign-in", "/products/boxy-tee", "/drops/d_1", "/", "/studio/orders", "/studio/products/p_1", "/",
        )
        val visits = visits()
        assertEquals(expected, visits.map { it.first })
        // A second for each step, none of them lost; the piece had two.
        assertEquals(shown.size, visits.sumOf { it.second })
        assertEquals(2, visits.first { it.first == "/products/boxy-tee" }.second)
    }
}
