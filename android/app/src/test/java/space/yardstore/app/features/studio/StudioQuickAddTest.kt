package space.yardstore.app.features.studio

import android.app.Application
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import okhttp3.CookieJar
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.stores.SessionStore
import space.yardstore.app.designsystem.YardPreview

/** Without the categories nobody gets past the second step: a failure says so and offers another try. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h915dp-port-xhdpi")
class StudioQuickAddTest {
    @get:Rule val compose = createComposeRule()

    private lateinit var server: MockWebServer
    private lateinit var model: StudioQuickAddModel
    /** The answer to `GET /api/catalog/categories`. */
    @Volatile private var categories = json("""{"error":{"code":"unavailable","message":"Yard is busy. Try again."}}""", 503)

    private fun json(body: String, code: Int = 200) =
        MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)

    @Before fun setUp() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                if (request.requestUrl!!.encodedPath == "/api/catalog/categories") categories.clone() else MockResponse().setResponseCode(404)
        }
        server.start()
        val base = server.url("/")
        val http = APIClient.buildHttpClient(CookieJar.NO_COOKIES).newBuilder()
            .addInterceptor { chain ->
                val original = chain.request()
                chain.proceed(original.newBuilder().url(original.url.newBuilder().scheme(base.scheme).host(base.host).port(base.port).build()).build())
            }
            .build()
        val api = APIClient(http)
        val store = StudioStore(api, SessionStore(api), StudioPrefs { null })
        model = StudioQuickAddModel(store)
        compose.setContent {
            YardPreview(darkTheme = false) {
                CompositionLocalProvider(LocalStudioStore provides store) { StudioQuickAddScreen(model, onClose = {}) }
            }
        }
        compose.runOnIdle {
            model.photos.add(QuickAddPhoto(ByteArray(0), ImageBitmap(1, 1)))
            model.title = "Cedar candle"
            model.loadCategories()
        }
    }

    @After fun tearDown() = server.shutdown()

    private fun shows(text: String) = compose.waitUntil(5_000) { compose.onAllNodes(hasText(text)).fetchSemanticsNodes().isNotEmpty() }
    private fun tap(text: String) = compose.onNode(hasText(text) and hasClickAction()).performClick()

    @Test fun categoriesThatFailedCanBeTriedAgain() {
        tap("Continue")
        shows("Yard is busy. Try again.")
        compose.onNodeWithText("Couldn't load this").performScrollTo().assertIsDisplayed()

        // An answer without any is no better.
        categories = json("""{"categories":[]}""")
        compose.onNodeWithText("Try again").performScrollTo()
        tap("Try again")
        shows("We couldn't find that.")

        categories = json("""{"categories":[{"slug":"home","name":"Home"}]}""")
        tap("Try again")
        shows("Home")
        compose.onNodeWithText("Couldn't load this").assertDoesNotExist()
        tap("Home")
        tap("Continue")
        compose.runOnIdle { assertEquals(QuickAddStep.Price, model.step) }
    }
}
