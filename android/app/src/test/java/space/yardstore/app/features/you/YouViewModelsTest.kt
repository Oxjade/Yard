package space.yardstore.app.features.you

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import okhttp3.CookieJar
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.ToastCenter

/** YouNotificationsModel and YouSecurityModel against a mock server with the website's JSON. */
@OptIn(ExperimentalCoroutinesApi::class)
class YouViewModelsTest {
    private lateinit var server: MockWebServer
    private lateinit var api: APIClient
    private lateinit var root: String
    private lateinit var toast: ToastCenter
    private lateinit var mainExecutor: ExecutorService

    @Before fun setUp() {
        // A real (non-test) main dispatcher: the toast's auto-dismiss delay must not be skipped by
        // runTest's virtual time while a request waits on the mock server.
        mainExecutor = Executors.newSingleThreadExecutor()
        Dispatchers.setMain(mainExecutor.asCoroutineDispatcher())
        server = MockWebServer()
        server.start()
        api = APIClient(APIClient.buildHttpClient(CookieJar.NO_COOKIES))
        root = server.url("").toString().trimEnd('/')
        toast = ToastCenter()
    }

    @After fun tearDown() {
        server.shutdown()
        // The toast's 2.6s auto-dismiss coroutine runs on Dispatchers.Main. Left alone, its delay
        // can fire after resetMain() (during a later test) and hit the missing Android Main
        // dispatcher, which runTest then reports in whichever test runs next. Cancel it, let the
        // main executor finish the cancellation, and only then reset Main.
        toast.dismiss()
        mainExecutor.shutdown()
        check(mainExecutor.awaitTermination(5, TimeUnit.SECONDS)) { "main executor didn't drain" }
        Dispatchers.resetMain()
    }

    private fun json(body: String, code: Int = 200) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)

    private val prefsAllOn = """{"preferences":{"email":{"drops":true,"price_drops":true,"back_in_stock":true,"brand_news":true},
        "inApp":{"drops":true,"price_drops":true,"back_in_stock":true,"brand_news":true}}}"""
    private val prefsEmailOff = """{"preferences":{"email":{"drops":false,"price_drops":false,"back_in_stock":false,"brand_news":false},
        "inApp":{"drops":true,"price_drops":false,"back_in_stock":true,"brand_news":false}}}"""
    private val serverError = """{"error":{"code":"internal","message":"Something went wrong on our side."}}"""

    // MARK: Notifications

    @Test fun notificationsLoad() = runTest {
        server.enqueue(json(prefsAllOn))
        server.enqueue(json("""{"readReceipts":false}"""))
        val m = YouNotificationsModel(api, root)
        m.fetch()
        assertEquals(YouNotificationsModel.Phase.Loaded, m.phase)
        assertTrue(m.emailOn)
        assertEquals(false, m.readReceipts)
        assertEquals("/api/notifications/preferences?as=shopper", server.takeRequest().path)
        assertEquals("/api/inbox/settings", server.takeRequest().path)
    }

    @Test fun notificationsLoadFailureShowsMessage() = runTest {
        server.enqueue(json(serverError, 500))
        val m = YouNotificationsModel(api, root)
        m.fetch()
        assertEquals(YouNotificationsModel.Phase.Failed("Something went wrong on our side."), m.phase)
    }

    @Test fun readReceiptsFailureOnlyHidesThatRow() = runTest {
        server.enqueue(json(prefsAllOn))
        server.enqueue(json("""{"error":{"code":"unauthorized","message":"Sign in."}}""", 401))
        val m = YouNotificationsModel(api, root)
        m.fetch()
        assertEquals(YouNotificationsModel.Phase.Loaded, m.phase)
        assertNull(m.readReceipts)
    }

    @Test fun topicWritesEmailFlagOnlyWhileEmailIsOn() = runTest {
        server.enqueue(json(prefsAllOn)); server.enqueue(json("""{"readReceipts":true}"""))
        val m = YouNotificationsModel(api, root)
        m.fetch(); server.takeRequest(); server.takeRequest()

        server.enqueue(json(prefsAllOn.replace("\"price_drops\":true", "\"price_drops\":false")))
        m.setTopicNow(YouNotifyTopic.PriceDrops, false, toast)
        val req = server.takeRequest()
        assertEquals("PATCH", req.method)
        assertEquals("/api/notifications/preferences?as=shopper", req.path)
        assertEquals("""{"email":{"price_drops":false},"inApp":{"price_drops":false}}""", req.body.readUtf8())
        assertEquals("Promotions off. Saved.", m.lastChange)
        assertEquals(false, m.prefs.inApp.priceDrops)

        // Email off: a topic switch never restarts email.
        val off = YouNotificationsModel(api, root)
        server.enqueue(json(prefsEmailOff)); server.enqueue(json("""{"readReceipts":true}"""))
        off.fetch(); server.takeRequest(); server.takeRequest()
        server.enqueue(json(prefsEmailOff))
        off.setTopicNow(YouNotifyTopic.BrandNews, true, toast)
        assertEquals("""{"inApp":{"brand_news":true}}""", server.takeRequest().body.readUtf8())
    }

    @Test fun failedSaveRollsBackAndToasts() = runTest {
        server.enqueue(json(prefsAllOn)); server.enqueue(json("""{"readReceipts":true}"""))
        val m = YouNotificationsModel(api, root)
        m.fetch()
        server.enqueue(json(serverError, 500))
        m.setTopicNow(YouNotifyTopic.Drops, false, toast)
        assertEquals(true, m.prefs.inApp.drops)
        assertEquals(true, m.prefs.email.drops)
        assertEquals(Toast.Style.Error, toast.current?.style)
        assertEquals("Notification settings weren't saved. Try again.", toast.current?.message)
        assertNull(m.lastChange)
    }

    @Test fun emailSwitchFollowsInAppTopics() = runTest {
        server.enqueue(json(prefsEmailOff)); server.enqueue(json("""{"readReceipts":true}"""))
        val m = YouNotificationsModel(api, root)
        m.fetch(); server.takeRequest(); server.takeRequest()
        assertTrue(!m.emailOn)

        server.enqueue(json(prefsAllOn))
        m.setEmailNow(true, toast)
        assertEquals(
            """{"email":{"drops":true,"price_drops":false,"back_in_stock":true,"brand_news":false}}""",
            server.takeRequest().body.readUtf8(),
        )
        assertEquals("Email notifications on. Saved.", m.lastChange)

        server.enqueue(json(prefsEmailOff))
        m.setEmailNow(false, toast)
        assertEquals(
            """{"email":{"drops":false,"price_drops":false,"back_in_stock":false,"brand_news":false}}""",
            server.takeRequest().body.readUtf8(),
        )
        assertTrue(!m.emailOn)
    }

    @Test fun readReceiptsToggle() = runTest {
        server.enqueue(json(prefsAllOn)); server.enqueue(json("""{"readReceipts":true}"""))
        val m = YouNotificationsModel(api, root)
        m.fetch(); server.takeRequest(); server.takeRequest()

        server.enqueue(json("""{"readReceipts":false}"""))
        m.setReadReceiptsNow(false, toast)
        val req = server.takeRequest()
        assertEquals("PATCH", req.method)
        assertEquals("""{"readReceipts":false}""", req.body.readUtf8())
        assertEquals(false, m.readReceipts)
        assertEquals("Read receipts off. Saved.", m.lastChange)

        server.enqueue(json(serverError, 500))
        m.setReadReceiptsNow(true, toast)
        assertEquals(false, m.readReceipts)
        assertEquals(Toast.Style.Error, toast.current?.style)
    }

    // MARK: Offers & picks

    private val prefsOffersOff = """{"preferences":{"email":{"drops":true,"price_drops":true,"back_in_stock":true,"brand_news":true,"marketing":false},
        "inApp":{"drops":true,"price_drops":true,"back_in_stock":true,"brand_news":true,"offers":false}}}"""

    @Test fun offersOffByDefaultAndWhenTheServerOmitsIt() = runTest {
        server.enqueue(json(prefsOffersOff)); server.enqueue(json("""{"readReceipts":true}"""))
        val m = YouNotificationsModel(api, root)
        m.fetch()
        assertEquals(false, m.prefs.inApp.offers)
        assertEquals(null, m.prefs.email.offers)

        // An older server without the key: null, which the switch reads as off.
        val old = YouNotificationsModel(api, root)
        server.enqueue(json(prefsAllOn)); server.enqueue(json("""{"readReceipts":true}"""))
        old.fetch()
        assertNull(old.prefs.inApp.offers)
    }

    @Test fun offersSwitchSendsOnlyOffersFromSettings() = runTest {
        server.enqueue(json(prefsOffersOff)); server.enqueue(json("""{"readReceipts":true}"""))
        val m = YouNotificationsModel(api, root)
        m.fetch(); server.takeRequest(); server.takeRequest()

        server.enqueue(json(prefsOffersOff.replace("\"offers\":false", "\"offers\":true")))
        m.setOffersNow(true, toast)
        val req = server.takeRequest()
        assertEquals("PATCH", req.method)
        assertEquals("/api/notifications/preferences?as=shopper", req.path)
        // Never an email flag (the server has no email.offers) and never the other switches.
        assertEquals("""{"inApp":{"offers":true},"offersSource":"settings"}""", req.body.readUtf8())
        assertEquals(true, m.prefs.inApp.offers)
        assertEquals("Offers & picks on. Saved.", m.lastChange)
        assertTrue(m.emailOn)

        server.enqueue(json(prefsOffersOff))
        m.setOffersNow(false, toast)
        assertEquals("""{"inApp":{"offers":false},"offersSource":"settings"}""", server.takeRequest().body.readUtf8())
        assertEquals(false, m.prefs.inApp.offers)
        assertEquals("Offers & picks off. Saved.", m.lastChange)
    }

    @Test fun offersFailedSaveRollsBackAndToasts() = runTest {
        server.enqueue(json(prefsOffersOff)); server.enqueue(json("""{"readReceipts":true}"""))
        val m = YouNotificationsModel(api, root)
        m.fetch(); server.takeRequest(); server.takeRequest()
        server.enqueue(json(serverError, 500))
        m.setOffersNow(true, toast)
        assertEquals(false, m.prefs.inApp.offers)
        assertEquals(Toast.Style.Error, toast.current?.style)
        assertEquals("Notification settings weren't saved. Try again.", toast.current?.message)
        assertNull(m.lastChange)
    }

    @Test fun topicAndEmailSavesNeverCarryOffers() = runTest {
        server.enqueue(json(prefsOffersOff.replace("\"offers\":false", "\"offers\":true"))); server.enqueue(json("""{"readReceipts":true}"""))
        val m = YouNotificationsModel(api, root)
        m.fetch(); server.takeRequest(); server.takeRequest()
        server.enqueue(json(prefsAllOn))
        m.setTopicNow(YouNotifyTopic.Drops, false, toast)
        assertEquals("""{"email":{"drops":false},"inApp":{"drops":false}}""", server.takeRequest().body.readUtf8())
        server.enqueue(json(prefsEmailOff))
        m.setEmailNow(false, toast)
        assertEquals(
            """{"email":{"drops":false,"price_drops":false,"back_in_stock":false,"brand_news":false}}""",
            server.takeRequest().body.readUtf8(),
        )
    }

    @Test fun offersApiFromThePrompt() = runTest {
        server.enqueue(json(prefsOffersOff))
        assertEquals(false, YouOffersAPI.preferences(api, root).inApp.offers)
        assertEquals("/api/notifications/preferences?as=shopper", server.takeRequest().path)

        server.enqueue(json(prefsOffersOff.replace("\"offers\":false", "\"offers\":true")))
        assertEquals(true, YouOffersAPI.set(true, YouOffersSource.Prompt, api, root).inApp.offers)
        val req = server.takeRequest()
        assertEquals("PATCH", req.method)
        assertEquals("""{"inApp":{"offers":true},"offersSource":"prompt"}""", req.body.readUtf8())
    }

    @Test fun offersCopyStatesTheRules() {
        assertEquals("Offers & picks", YouOffersCopy.TITLE)
        assertEquals("New from brands you follow, drops, price and stock alerts, weekly picks. Max 1 a day.", YouOffersCopy.DETAIL)
        val footer = YouOffersCopy.FOOTER
        assertTrue(footer.contains("Off unless you switch it on"))
        assertTrue(footer.contains("At most 1 a day and 3 a week"))
        assertTrue(footer.contains("nothing between 10pm and 8am"))
        assertTrue(footer.contains("Switch it off here any time"))
        // Offers never count as an email topic.
        assertTrue(!YouPrefFlags(offers = true).anyOn)
    }

    // MARK: Security

    private val securityJson = """{"method":"password","demo":false,"emailVerified":true,"hasPassword":true,
        "identities":[{"id":"idn_1","provider":"google","email":"ada@example.com"}],
        "providers":{"google":true,"apple":false},"mfa":null,"reauthAgeSec":null,"deletion":null}"""

    @Test fun securityLoadAndFailure() = runTest {
        val m = YouSecurityModel(api, root)
        assertEquals(YouSecurityModel.Phase.Idle, m.phase)
        server.enqueue(json(securityJson))
        m.fetch()
        assertEquals(YouSecurityModel.Phase.Loaded, m.phase)
        assertEquals("/api/auth/security?as=shopper", server.takeRequest().path)
        assertEquals(1, m.security?.identities?.size)

        // A failed refresh keeps what was loaded.
        server.enqueue(json(serverError, 500))
        m.fetch()
        assertEquals(YouSecurityModel.Phase.Loaded, m.phase)

        m.reset()
        assertNull(m.security)
        server.enqueue(json(serverError, 500))
        m.fetch()
        assertEquals(YouSecurityModel.Phase.Failed("Something went wrong on our side."), m.phase)
    }

    @Test fun unlinkIdentity() = runTest {
        val m = YouSecurityModel(api, root)
        server.enqueue(json(securityJson)); m.fetch(); server.takeRequest()

        server.enqueue(json("""{"ok":true}"""))
        server.enqueue(json(securityJson.replace("""{"id":"idn_1","provider":"google","email":"ada@example.com"}""", "")))
        m.unlinkNow(YouIdentity("idn_1", "google", "ada@example.com"), toast)
        val req = server.takeRequest()
        assertEquals("DELETE", req.method)
        assertEquals("/api/auth/identities/idn_1?as=shopper", req.path)
        assertEquals("Google disconnected.", toast.current?.message)
        assertEquals(0, m.security?.identities?.size)
        assertNull(m.unlinkingId)

        // 422: the only way left to sign in.
        server.enqueue(json("""{"error":{"code":"validation","message":"Set a password before you disconnect your last sign-in method."}}""", 422))
        m.unlinkNow(YouIdentity("idn_2", "apple", null), toast)
        assertEquals("Set a password before you disconnect your last sign-in method.", toast.current?.message)
        assertEquals(Toast.Style.Error, toast.current?.style)
    }
}
