package space.yardstore.app.features.studio

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.WindowInfo
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.core.app.ActivityOptionsCompat
import androidx.core.content.edit
import androidx.lifecycle.Lifecycle
import kotlinx.coroutines.runBlocking
import okhttp3.CookieJar
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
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
import org.robolectric.shadows.ShadowSystemClock
import org.robolectric.util.ReflectionHelpers
import space.yardstore.app.app.AppContainer
import space.yardstore.app.app.RootView
import space.yardstore.app.app.Route
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.stores.LocalSessionStore
import space.yardstore.app.core.stores.SessionStore
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.YardTheme
import space.yardstore.app.features.home.HomeSeenStore
import space.yardstore.app.features.notifications.NotificationsPermission
import space.yardstore.app.features.notifications.NotificationsPopupAnswer
import space.yardstore.app.features.notifications.NotificationsStanding
import space.yardstore.app.features.notifications.PushDevicesAPI
import space.yardstore.app.features.notifications.YardPushCenter
import space.yardstore.app.features.notifications.YardPushNotifications
import space.yardstore.app.features.studio.StudioNotificationsRule.Banner
import space.yardstore.app.features.studio.StudioNotificationsRule.Step
import space.yardstore.app.features.studio.StudioPushTopic.LowStock
import space.yardstore.app.features.studio.StudioPushTopic.Messages
import space.yardstore.app.features.studio.StudioPushTopic.Orders
import space.yardstore.app.features.studio.StudioPushTopic.Payouts
import space.yardstore.app.screenshots.FakeImages
import space.yardstore.app.screenshots.FakeYardBackend
import space.yardstore.app.screenshots.StudioFixtures
import java.time.Duration
import java.util.concurrent.CopyOnWriteArrayList

private const val DAY = 86_400L
private const val NOW = 1_800_000_000L

/** When a seller is asked, and how: the rule by itself. */
class StudioNotificationsRuleTest {
    private fun step(
        standing: NotificationsStanding?,
        canOpenStudio: Boolean = true,
        getsPushes: Boolean = true,
        studioOnScreen: Boolean = true,
        askedAt: Long = 0,
        inTheWay: Boolean = false,
    ) = StudioNotificationsRule.step(standing, canOpenStudio, getsPushes, studioOnScreen, askedAt, NOW, inTheWay)

    @Test fun neverAskedGetsTheSystemPopupInStudioAndWhileShopping() {
        assertEquals(Step.SystemPopup, step(NotificationsStanding.NeverAsked))
        assertEquals(Step.SystemPopup, step(NotificationsStanding.NeverAsked, studioOnScreen = false))
    }

    @Test fun saidNoBeforeGetsTheAlertInStudioOnly() {
        for (off in listOf(NotificationsStanding.CanAskAgain, NotificationsStanding.SettingsOnly)) {
            assertEquals(Step.Alert, step(off))
            assertEquals(Step.Nothing, step(off, studioOnScreen = false))
        }
    }

    @Test fun nothingWhenAllowedOrNotReadYet() {
        assertEquals(Step.Nothing, step(NotificationsStanding.Allowed))
        assertEquals(Step.Nothing, step(null))
    }

    @Test fun shoppersAndMembersWithoutPushesAreNeverAsked() {
        for (standing in NotificationsStanding.entries) {
            assertEquals(Step.Nothing, step(standing, canOpenStudio = false, studioOnScreen = false))
            assertEquals(Step.Nothing, step(standing, getsPushes = false))
        }
    }

    @Test fun waitsWhileSomethingIsInTheWay() {
        for (standing in NotificationsStanding.entries) assertEquals(Step.Nothing, step(standing, inTheWay = true))
    }

    @Test fun atMostOnceInSevenDays() {
        val off = NotificationsStanding.SettingsOnly
        assertEquals(Step.Nothing, step(off, askedAt = NOW))
        assertEquals(Step.Nothing, step(off, askedAt = NOW - 7 * DAY + 1))
        assertEquals(Step.Alert, step(off, askedAt = NOW - 7 * DAY))
        // Backed out of the system popup without an answer: that waits too.
        assertEquals(Step.Nothing, step(NotificationsStanding.NeverAsked, askedAt = NOW - DAY))
        // The clock was set back: a time still to come holds nothing up.
        assertEquals(Step.Alert, step(off, askedAt = NOW + DAY))
    }

    /** Turned on in the settings, or Studio gone from under it: "Notifications are off" closes. */
    @Test fun theAlertHoldsOnlyWhileItIsTrue() {
        for (standing in NotificationsStanding.entries + null) {
            val off = standing == NotificationsStanding.CanAskAgain || standing == NotificationsStanding.SettingsOnly
            assertEquals(off, StudioNotificationsRule.alertHolds(standing, getsPushes = true, studioOnScreen = true))
            assertFalse(StudioNotificationsRule.alertHolds(standing, getsPushes = false, studioOnScreen = true))
            assertFalse(StudioNotificationsRule.alertHolds(standing, getsPushes = true, studioOnScreen = false))
        }
    }

    /** How the system popup ended, from what Android tells: allowed or not, its rationale before and after, and the time. */
    @Test fun aClosedPopupIsNotARefusal() {
        fun answer(allowed: Boolean, before: Boolean, now: Boolean, tookMs: Long) = NotificationsPopupAnswer.of(allowed, before, now, tookMs)
        for (tookMs in listOf(20L, 5_000L)) {
            assertEquals(NotificationsPopupAnswer.Allowed, answer(true, before = false, now = false, tookMs))
            assertEquals(NotificationsPopupAnswer.Refused, answer(false, before = false, now = true, tookMs))
            assertEquals(NotificationsPopupAnswer.Refused, answer(false, before = true, now = false, tookMs))
            assertEquals(NotificationsPopupAnswer.Closed, answer(false, before = true, now = true, tookMs))
        }
        assertEquals(NotificationsPopupAnswer.NotShown, answer(false, before = false, now = false, NotificationsPopupAnswer.AT_ONCE_MS - 1))
        assertEquals(NotificationsPopupAnswer.Closed, answer(false, before = false, now = false, NotificationsPopupAnswer.AT_ONCE_MS))
        // The phone was started again under it: no time to go by, so nothing opens by itself.
        assertEquals(NotificationsPopupAnswer.Closed, answer(false, before = false, now = false, -1))
    }

    private fun banner(standing: NotificationsStanding?, getsPushes: Boolean = true, closed: Boolean = false, askedAt: Long = 0) =
        StudioNotificationsRule.banner(standing, getsPushes, closed, askedAt, NOW)

    @Test fun bannerWhileOffThenCourier() {
        assertEquals(Banner.Notifications, banner(NotificationsStanding.CanAskAgain))
        assertEquals(Banner.Notifications, banner(NotificationsStanding.SettingsOnly))
        assertEquals(Banner.Notifications, banner(NotificationsStanding.SettingsOnly, askedAt = NOW))
        assertEquals(Banner.Courier, banner(NotificationsStanding.Allowed))
        assertEquals(Banner.Courier, banner(NotificationsStanding.SettingsOnly, closed = true))
        assertEquals(Banner.Courier, banner(NotificationsStanding.SettingsOnly, getsPushes = false))
    }

    @Test fun noBannerBeforeTheAnswerIsKnown() {
        assertEquals(Banner.None, banner(null))
        // The system popup is about to come up by itself; without an answer to it, the banner stays.
        assertEquals(Banner.None, banner(NotificationsStanding.NeverAsked))
        assertEquals(Banner.Notifications, banner(NotificationsStanding.NeverAsked, askedAt = NOW - DAY))
    }

    /** The server's TOPIC_ROLES (src/server/push/studio.ts), role by role. */
    @Test fun topicsFollowTheServer() {
        val all = StudioPushTopic.entries.toSet()
        assertEquals(all, StudioPushTopic.of("owner"))
        assertEquals(all, StudioPushTopic.of("admin"))
        assertEquals(setOf(Orders, Messages, LowStock), StudioPushTopic.of("fulfilment"))
        assertEquals(setOf(Messages, LowStock), StudioPushTopic.of("designer"))
        assertEquals(setOf(Messages, Payouts), StudioPushTopic.of("finance"))
        for (none in listOf("viewer", "yard_setup", "somebody", "", null)) assertEquals(emptySet<StudioPushTopic>(), StudioPushTopic.of(none))
    }

    @Test fun theBrandSessionsPermissionsWinOverTheRole() {
        assertEquals(setOf(Messages), StudioPushTopic.of("designer", listOf("inbox.read")))
        assertEquals(setOf(Orders, LowStock), StudioPushTopic.of("packer", listOf("orders.fulfil")))
        // A profile without a list says nothing: the role stands.
        assertEquals(setOf(Messages, Payouts), StudioPushTopic.of("finance", emptyList()))
        assertEquals(emptySet<StudioPushTopic>(), StudioPushTopic.of("viewer", listOf("inbox.read")))
    }

    @Test fun wordsSayWhatThePersonGets() {
        fun words(role: String) = StudioPushTopic.of(role).let { StudioNotificationsCopy.banner(it) to StudioNotificationsCopy.alert(it) }
        assertEquals(
            "Turn on notifications so you never miss an order." to "You won't hear about new orders until they're on. It's one switch.",
            words("owner"),
        )
        assertEquals(words("owner"), words("fulfilment"))
        assertEquals(
            "Turn on notifications so you never miss a message or payout." to "You won't hear about new messages or payouts until they're on. It's one switch.",
            words("finance"),
        )
        assertEquals(
            "Turn on notifications so you never miss a message." to "You won't hear about new messages until they're on. It's one switch.",
            words("designer"),
        )
        assertEquals("Turn on notifications so you never miss a payout.", StudioNotificationsCopy.banner(setOf(Payouts)))
        assertEquals("Turn on notifications so you never miss a low stock alert.", StudioNotificationsCopy.banner(setOf(LowStock)))
    }
}

/**
 * The ask on a device (Robolectric, Android 15), as the root composes it: the system popup by itself,
 * "Notifications are off", the banner, "Turn on", and the phone's registration with the website.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h915dp-port-xhdpi")
class StudioNotificationsHostTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: Application get() = RuntimeEnvironment.getApplication()
    private lateinit var server: MockWebServer
    private lateinit var session: SessionStore
    private lateinit var studio: StudioStore
    /** POST /api/devices, as sent. */
    private val registered = CopyOnWriteArrayList<String>()
    @Volatile private var devicesStatus = 204
    /** GET /api/session. */
    @Volatile private var sessionBody = ""

    private var covered by mutableStateOf(false)
    private var place by mutableStateOf("home")
    private var focused by mutableStateOf(true)
    private val window = object : WindowInfo { override val isWindowFocused get() = focused }

    /** The system popup: how often it was asked for. The answer comes from [answer]. */
    private val popups = mutableListOf<Int>()
    private val registry = object : ActivityResultRegistry() {
        override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
            assertEquals(Manifest.permission.POST_NOTIFICATIONS, input)
            popups += requestCode
        }
    }

    @Before fun setUp() {
        server = MockWebServer()
        server.start()
        YardPushCenter.acceptPriming()
        // A registration cut off by the end of an earlier test would be sent again in this one.
        YardPushCenter.deviceToken = null
        runBlocking { YardPushCenter.unregisterBeforeSignOut() }
    }

    @After fun tearDown() {
        PushDevicesAPI.clientOverride = null
        YardPushCenter.deviceToken = null
        YardPushCenter.studioCapable = false
        YardPushCenter.acceptPriming()
        server.shutdown()
    }

    private fun json(body: String, code: Int = 200) =
        MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)

    /** Signed in as [role] in one brand (null: a shopper without one). */
    private fun signedIn(role: String?, id: String = "u_1"): String {
        val brands = if (role == null) "[]" else """[{"id":"b_1","handle":"kachi","name":"Kachi Studio","role":"$role","status":"approved","canOpenStudio":true}]"""
        return """{"shopper":{"id":"$id","name":"Ada","brands":$brands}}"""
    }

    /** What the server says about the session from now on, as the app reads it on the way back. */
    private fun sessionBecomes(body: String) {
        sessionBody = body
        runBlocking { session.refresh() }
        change { studio.sessionChanged() }
    }

    /** The app as [role] (null: a shopper without a brand), in Studio or shopping. */
    private fun open(role: String?, inStudio: Boolean = true) {
        sessionBody = signedIn(role)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.requestUrl!!.encodedPath) {
                "/api/session" -> json(sessionBody)
                "/api/devices" -> {
                    val answer = MockResponse().setResponseCode(devicesStatus)
                    registered += request.body.readUtf8()
                    answer
                }
                else -> json("{}", 404)
            }
        }
        val base = server.url("/")
        val http = APIClient.buildHttpClient(CookieJar.NO_COOKIES).newBuilder()
            .addInterceptor { chain ->
                val original = chain.request()
                chain.proceed(original.newBuilder().url(original.url.newBuilder().scheme(base.scheme).host(base.host).port(base.port).build()).build())
            }
            .build()
        val api = APIClient(http)
        PushDevicesAPI.clientOverride = api
        session = SessionStore(api)
        studio = StudioStore(api, session, StudioPrefs { null })
        runBlocking { session.refresh() }
        studio.sessionChanged()
        if (inStudio) studio.enter() else studio.leave()
        YardPushCenter.didRegister(app, "fcm-1")
        val owner = object : ActivityResultRegistryOwner { override val activityResultRegistry = registry }
        compose.setContent {
            YardPreview(darkTheme = true) {
                CompositionLocalProvider(
                    LocalActivityResultRegistryOwner provides owner,
                    LocalSessionStore provides session,
                    LocalStudioStore provides studio,
                    LocalWindowInfo provides window,
                ) {
                    Column {
                        StudioNotificationsBanner()
                        StudioNotificationsOffCard()
                    }
                    YardPushNotifications()
                    StudioNotificationsHost(covered = { covered }, place = { place })
                }
            }
        }
        compose.waitForIdle()
    }

    private fun pass(ms: Long) {
        compose.mainClock.advanceTimeBy(ms)
        compose.waitForIdle()
    }

    private fun settle() = pass(STUDIO_ASK_SETTLE_MS + 200)

    private fun prefs() = YardPushCenter.prefs(app)
    private val askedAt: Long get() = prefs().getLong(YardPushCenter.STUDIO_ASKED_KEY, 0L)

    private fun allow() = shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
    /** Android offers a rationale after the first no, and none after the second. */
    private fun rationale(on: Boolean) = shadowOf(app.packageManager).setShouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS, on)
    /** Said no [times] before. */
    private fun refuse(times: Int) {
        prefs().edit { putBoolean(YardPushCenter.REQUESTED_KEY, true) }
        rationale(times == 1)
    }

    /** The popup's answer [afterMs] after it was asked for: the activity was paused under it. */
    private fun popupEnds(allowed: Boolean, afterMs: Long, answer: () -> Unit) {
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        ShadowSystemClock.advanceBy(Duration.ofMillis(afterMs))
        answer()
        compose.runOnUiThread { registry.dispatchResult(popups.last(), allowed) }
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitForIdle()
    }

    /** "Allow", or "Don't allow" for the first or second time. */
    private fun answer(allowed: Boolean, times: Int = 1) = popupEnds(allowed, 3_000) { if (allowed) allow() else rationale(times == 1) }
    /** Back, a swipe or a tap outside: Android reports a no, and keeps everything as it was. */
    private fun closePopup() = popupEnds(allowed = false, 3_000) {}
    /** Android no longer shows its popup: the no is back before anybody saw one. */
    private fun systemSaysNoByItself() = popupEnds(allowed = false, 150) {}

    /** "Turn on" in the banner, or in Me's card where there is no banner. */
    private fun tapTurnOn() {
        compose.onAllNodes(hasText("Turn on"))[0].performClick()
        compose.waitForIdle()
    }

    private val standing get() = NotificationsPermission.standing(compose.activity)

    private fun change(what: () -> Unit) {
        compose.runOnIdle(what)
        compose.waitForIdle()
    }

    /** Away to the system settings and back. */
    private fun awayAndBack(change: () -> Unit) {
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        change()
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitForIdle()
    }

    private fun shows(text: String): Boolean = compose.onAllNodes(hasText(text)).fetchSemanticsNodes().isNotEmpty()
    private fun assertAlert(shown: Boolean) = assertEquals("alert", shown, shows("Notifications are off"))
    private fun assertBanner(shown: Boolean) = assertEquals("banner", shown, compose.onAllNodes(hasContentDescription("Dismiss for now")).fetchSemanticsNodes().isNotEmpty())
    private fun waitForRegistrations(count: Int) = compose.waitUntil(5_000) { registered.size >= count }
    private fun openedSettings(): Boolean {
        val intent = shadowOf(compose.activity).nextStartedActivity ?: return false
        assertEquals(Settings.ACTION_APP_NOTIFICATION_SETTINGS, intent.action)
        assertEquals(app.packageName, intent.getStringExtra(Settings.EXTRA_APP_PACKAGE))
        return true
    }

    @Test fun aSellerGetsTheSystemPopupOnceTheScreenHasSettled() {
        open("owner")
        assertBanner(false)
        pass(STUDIO_ASK_SETTLE_MS - 400)
        assertEquals(0, popups.size)
        pass(600)
        assertEquals(1, popups.size)
        assertBanner(false)

        answer(allowed = true)
        settle()
        assertEquals(1, popups.size)
        assertAlert(false)
        assertBanner(false)
    }

    @Test fun theSamePopupWhileShopping() {
        open("fulfilment", inStudio = false)
        settle()
        assertEquals(1, popups.size)
    }

    @Test fun theShopperSheetsNotNowDoesntHoldItBack() {
        prefs().edit { putLong(YardPushCenter.DECLINED_AT_KEY, StudioNotificationsState.nowSeconds()) }
        open("owner", inStudio = false)
        settle()
        assertEquals(1, popups.size)
    }

    @Test fun aSellerNeverGetsTheShopperSheet() {
        open("owner", inStudio = false)
        compose.runOnUiThread { YardPushCenter.offerPermission(compose.activity, YardPushCenter.PrimingReason.Follow) }
        assertNull(YardPushCenter.primingReason)
    }

    @Test fun shoppersKeepTheirSheetAndNothingElse() {
        open(role = null, inStudio = false)
        settle()
        assertEquals(0, popups.size)
        compose.runOnUiThread { YardPushCenter.offerPermission(compose.activity, YardPushCenter.PrimingReason.Follow) }
        assertEquals(YardPushCenter.PrimingReason.Follow, YardPushCenter.primingReason)
    }

    @Test fun aViewerIsNotAsked() {
        refuse(times = 1)
        open("viewer")
        settle()
        assertEquals(0, popups.size)
        assertAlert(false)
        assertBanner(false)
        // The sheet for shoppers stays theirs.
        assertFalse(YardPushCenter.studioAsks)
    }

    @Test fun waitsUntilNothingIsInTheWay() {
        covered = true
        open("owner")
        settle()
        assertEquals(0, popups.size)
        change { covered = false }
        settle()
        assertEquals(1, popups.size)
    }

    /** Sheets, dialogs and system prompts are windows of their own: the app's loses the focus. */
    @Test fun waitsForTheWindowToHaveTheFocus() {
        focused = false
        open("owner")
        settle()
        assertEquals(0, popups.size)
        change { focused = true }
        settle()
        assertEquals(1, popups.size)
    }

    @Test fun waitsForTheShopperSheetToClose() {
        // Up before the account turned out to have a shop.
        YardPushCenter.offerPermission(app, YardPushCenter.PrimingReason.Follow)
        open("owner", inStudio = false)
        settle()
        assertEquals(0, popups.size)
        change { YardPushCenter.declinePriming(app) }
        settle()
        assertEquals(1, popups.size)
    }

    @Test fun movingOnStartsTheWaitAgain() {
        open("owner")
        pass(1_000)
        change { place = "orders" }
        pass(1_000)
        assertEquals(0, popups.size)
        pass(1_000)
        assertEquals(1, popups.size)
    }

    @Test fun leavingTheAppWaitsForTheNextTime() {
        open("owner")
        pass(500)
        awayAndBack { compose.mainClock.advanceTimeBy(STUDIO_ASK_SETTLE_MS * 2) }
        settle()
        assertEquals(1, popups.size)
    }

    @Test fun noAnswerRightAfterDontAllowOnlyTheBanner() {
        open("owner")
        settle()
        answer(allowed = false)
        settle()
        assertAlert(false)
        assertBanner(true)
        assertTrue(askedAt > 0)
        compose.onNodeWithText("Turn on notifications so you never miss an order.").assertExists()

        // "Turn on": Android shows its popup a second time. No again: the system settings from then on.
        tapTurnOn()
        assertEquals(2, popups.size)
        assertFalse(openedSettings())
        answer(allowed = false, times = 2)
        assertFalse(openedSettings())
        assertEquals(NotificationsStanding.SettingsOnly, standing)
        tapTurnOn()
        systemSaysNoByItself()
        assertTrue(openedSettings())
        assertEquals(NotificationsStanding.SettingsOnly, standing)
    }

    @Test fun aPopupClosedWithoutAnAnswerComesUpAgainFromTheButton() {
        open("owner")
        settle()
        closePopup()
        settle()
        // Not answered, so still never asked: 7 days of quiet, and the banner meanwhile.
        assertEquals(NotificationsStanding.NeverAsked, standing)
        assertEquals(1, popups.size)
        assertAlert(false)
        assertBanner(true)

        // However often it is closed, and never on to the settings.
        for (count in 2..3) {
            tapTurnOn()
            assertEquals(count, popups.size)
            closePopup()
            assertFalse(openedSettings())
            assertBanner(true)
        }
        tapTurnOn()
        answer(allowed = true)
        assertFalse(openedSettings())
        assertBanner(false)
    }

    @Test fun aPopupClosedWithoutAnAnswerComesByItselfAgainAWeekLater() {
        open("owner", inStudio = false)
        settle()
        closePopup()
        settle()
        assertEquals(1, popups.size)
        prefs().edit { putLong(YardPushCenter.STUDIO_ASKED_KEY, StudioNotificationsState.nowSeconds() - 8 * DAY) }
        awayAndBack {}
        settle()
        assertEquals(2, popups.size)
    }

    /** The app was closed with the popup up, so no answer ever came: it wasn't one. */
    @Test fun anAppClosedUnderThePopupHasStillNeverAsked() {
        open("owner")
        settle()
        assertEquals(1, popups.size)
        assertTrue(askedAt > 0)
        assertEquals(NotificationsStanding.NeverAsked, standing)
    }

    /** The sheet for shoppers counts a closed popup as asked, so it reads like two refusals. */
    @Test fun aPopupClosedWhileAShopperComesUpFromTheButton() {
        refuse(times = 2)
        prefs().edit { putLong(YardPushCenter.STUDIO_ASKED_KEY, StudioNotificationsState.nowSeconds()) }
        open("owner")
        assertEquals(NotificationsStanding.SettingsOnly, standing)
        tapTurnOn()
        assertEquals(1, popups.size)
        closePopup()
        assertFalse(openedSettings())
        assertEquals(NotificationsStanding.NeverAsked, standing)
        assertBanner(true)
    }

    @Test fun closingTheSecondPopupKeepsItForNextTime() {
        refuse(times = 1)
        prefs().edit { putLong(YardPushCenter.STUDIO_ASKED_KEY, StudioNotificationsState.nowSeconds()) }
        open("owner")
        tapTurnOn()
        closePopup()
        assertFalse(openedSettings())
        assertEquals(NotificationsStanding.CanAskAgain, standing)
        tapTurnOn()
        assertEquals(2, popups.size)
    }

    /** Nobody asks a viewer, but Me has the button. */
    @Test fun aViewerWhoClosesThePopupFromMeStaysInTheApp() {
        open("viewer")
        settle()
        assertEquals(0, popups.size)
        for (count in 1..2) {
            tapTurnOn()
            assertEquals(count, popups.size)
            closePopup()
            assertFalse(openedSettings())
        }
        compose.onNodeWithText("Notifications are off for Yard on this phone.").assertExists()
    }

    @Test fun android12GoesStraightToTheSettings() {
        refuse(times = 2)
        prefs().edit { putLong(YardPushCenter.STUDIO_ASKED_KEY, StudioNotificationsState.nowSeconds()) }
        shadowOf(app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).setNotificationsEnabled(false)
        open("owner")
        val sdk = Build.VERSION.SDK_INT
        ReflectionHelpers.setStaticField(Build.VERSION::class.java, "SDK_INT", 32)
        try {
            tapTurnOn()
        } finally {
            ReflectionHelpers.setStaticField(Build.VERSION::class.java, "SDK_INT", sdk)
        }
        assertEquals(0, popups.size)
        assertTrue(openedSettings())
    }

    @Test fun saidNoToAnotherScreensPopupStartsTheSevenDaysToo() {
        // A drop reminder asked first (its own launcher, so nothing here hears the answer).
        covered = true
        open("owner")
        awayAndBack { rationale(true) }
        change { covered = false }
        settle()
        assertAlert(false)
        assertBanner(true)
        assertTrue(askedAt > 0)
    }

    @Test fun offSinceBeforeShowsTheAlertOnceInSevenDays() {
        refuse(times = 2)
        open("owner")
        settle()
        assertEquals(0, popups.size)
        assertAlert(true)
        compose.onNodeWithText("You won't hear about new orders until they're on. It's one switch.").assertExists()
        assertTrue(askedAt > 0)

        compose.onNodeWithText("Not now").performClick()
        settle()
        assertAlert(false)
        awayAndBack {}
        settle()
        assertAlert(false)

        prefs().edit { putLong(YardPushCenter.STUDIO_ASKED_KEY, StudioNotificationsState.nowSeconds() - 8 * DAY) }
        awayAndBack {}
        settle()
        assertAlert(true)
    }

    @Test fun theAlertIsForStudioOnly() {
        refuse(times = 2)
        open("owner", inStudio = false)
        settle()
        assertAlert(false)
        change { studio.enter() }
        settle()
        assertAlert(true)
    }

    @Test fun theAlertsTurnOnOpensTheNotificationSettings() {
        refuse(times = 2)
        open("owner")
        settle()
        compose.onNode(hasText("Turn on") and hasAnyAncestor(isDialog())).performClick()
        compose.waitForIdle()
        assertAlert(false)
        systemSaysNoByItself()
        assertTrue(openedSettings())
    }

    /** The session ended under the dialog: it is gone, not waiting for whoever signs in next. */
    @Test fun theAlertClosesWhenStudioGoesAwayUnderIt() {
        refuse(times = 2)
        open("owner")
        settle()
        assertAlert(true)
        sessionBecomes("""{"shopper":null}""")
        assertAlert(false)

        sessionBecomes(signedIn("viewer", id = "u_2"))
        change { studio.enter() }
        assertAlert(false)
        // The same phone within the 7 days, so not for an owner either.
        sessionBecomes(signedIn("owner"))
        change { studio.enter() }
        settle()
        assertTrue(studio.isStudio)
        assertAlert(false)
        assertBanner(true)
    }

    @Test fun theAlertsTurnOnShowsThePopupWhileAndroidStillCan() {
        refuse(times = 1)
        open("owner")
        settle()
        compose.onNode(hasText("Turn on") and hasAnyAncestor(isDialog())).performClick()
        compose.waitForIdle()
        assertEquals(1, popups.size)
        assertFalse(openedSettings())
    }

    @Test fun aPopupTheSystemKeepsToItselfOpensTheSettingsFromTheButton() {
        // Refused twice on screens that don't record it: Yard still reads "never asked".
        prefs().edit { putLong(YardPushCenter.STUDIO_ASKED_KEY, StudioNotificationsState.nowSeconds()) }
        open("owner")
        assertBanner(true)
        tapTurnOn()
        assertEquals(1, popups.size)
        systemSaysNoByItself()
        assertTrue(openedSettings())
    }

    @Test fun closingTheBannerKeepsItAwayUntilTheAppRestarts() {
        refuse(times = 1)
        prefs().edit { putLong(YardPushCenter.STUDIO_ASKED_KEY, StudioNotificationsState.nowSeconds()) }
        open("finance")
        compose.onNodeWithText("Turn on notifications so you never miss a message or payout.").assertExists()
        compose.onNodeWithContentDescription("Dismiss for now").performClick()
        assertBanner(false)
        awayAndBack {}
        assertBanner(false)
        // Me still says so.
        compose.onNodeWithText("Notifications are off for Yard on this phone.").assertExists()
    }

    @Test fun backFromTheSettingsWithNotificationsOn() {
        refuse(times = 2)
        prefs().edit { putLong(YardPushCenter.STUDIO_ASKED_KEY, StudioNotificationsState.nowSeconds()) }
        open("owner")
        waitForRegistrations(1)
        assertBanner(true)
        compose.onNodeWithText("Notifications are off for Yard on this phone.").assertExists()
        awayAndBack { allow() }
        assertBanner(false)
        compose.onNodeWithText("Notifications are off for Yard on this phone.").assertDoesNotExist()
        waitForRegistrations(2)
        assertTrue(registered.last(), """"studio":true""" in registered.last())
    }

    // Registration

    @Test fun allowingRegistersThePhoneForStudioAtOnce() {
        open("owner")
        waitForRegistrations(1)
        settle()
        answer(allowed = true)
        waitForRegistrations(2)
        assertEquals(2, registered.size)
        for (body in registered) assertTrue(body, """"token":"fcm-1"""" in body && """"studio":true""" in body)
    }

    @Test fun aRegistrationThatFailedIsSentAgainOnTheWayBack() {
        devicesStatus = 503
        allow()
        open("owner")
        waitForRegistrations(1)
        compose.waitUntil(5_000) { YardPushCenter.studioUnregistered }
        devicesStatus = 204
        awayAndBack {}
        waitForRegistrations(2)
        compose.waitUntil(5_000) { !YardPushCenter.studioUnregistered }
        awayAndBack {}
        settle()
        assertEquals(2, registered.size)
    }

    @Test fun shoppersRegisterAsBefore() {
        open(role = null, inStudio = false)
        waitForRegistrations(1)
        awayAndBack { allow() }
        settle()
        assertEquals(1, registered.size)
        assertFalse("studio" in registered.single())
    }

    @Test fun aNewTokenWhileTheAppIsClosedStillSaysStudio() = runBlocking {
        open("owner")
        waitForRegistrations(1)
        // The next start: a push service without a screen, before anything has read the session.
        YardPushCenter.studioCapable = false
        YardPushCenter.install(app, SessionStore(APIClient.shared))
        YardPushCenter.upload("fcm-2")
        assertTrue(registered.last(), """"token":"fcm-2"""" in registered.last() && """"studio":true""" in registered.last())
    }
}

/** The same with the whole app: `RootView` composes the host, and says what is in the way. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h915dp-port-xhdpi")
class StudioNotificationsRootTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private lateinit var server: MockWebServer
    private lateinit var container: AppContainer
    private val popups = mutableListOf<Any?>()

    @Before fun setUp() {
        FakeYardBackend.sessionBrands = listOf(StudioFixtures.liveBrand)
        server = FakeYardBackend.start(RuntimeEnvironment.getApplication())
        FakeImages.install(RuntimeEnvironment.getApplication())
        container = AppContainer(RuntimeEnvironment.getApplication())
        val owner = object : ActivityResultRegistryOwner {
            override val activityResultRegistry = object : ActivityResultRegistry() {
                override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
                    popups += input
                }
            }
        }
        // Nothing is asked under the shell's own screens: the application holds it back until a test has set the scene.
        container.studio.showsApplication = true
        val window = object : WindowInfo { override val isWindowFocused = true }
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides owner, LocalWindowInfo provides window) {
                YardTheme { RootView(container) }
            }
        }
    }

    @After fun tearDown() {
        HomeSeenStore.shared.clear()
        server.shutdown()
        FakeYardBackend.sessionBrands = emptyList()
        YardPushCenter.studioCapable = false
        YardPushCenter.acceptPriming()
    }

    private fun settle() = repeat(12) {
        compose.mainClock.advanceTimeBy(250)
        compose.waitForIdle()
        Thread.sleep(20)
    }

    /** The app as [what] leaves it, with nothing asked before. */
    private fun first(what: () -> Unit) {
        compose.waitUntil(10_000) { container.studio.canOpenStudio }
        settle()
        assertAsked(false)
        compose.runOnIdle {
            what()
            container.studio.showsApplication = false
        }
        settle()
    }

    private fun assertAsked(asked: Boolean) = assertEquals(if (asked) listOf<Any?>(Manifest.permission.POST_NOTIFICATIONS) else emptyList(), popups)

    @Test fun inStudio() {
        first { container.studio.enter() }
        settle()
        assertAsked(true)
    }

    @Test fun whileShopping() {
        first { container.studio.leave() }
        settle()
        assertAsked(true)
    }

    @Test fun afterTheBrandPicker() {
        first {
            container.studio.enter()
            container.studio.showsBrandPicker = true
        }
        settle()
        assertAsked(false)
        compose.runOnIdle { container.studio.showsBrandPicker = false }
        settle()
        settle()
        assertAsked(true)
    }

    @Test fun afterCheckout() {
        first {
            container.studio.leave()
            container.router.push(Route.Checkout)
        }
        settle()
        assertAsked(false)
        compose.runOnIdle { container.router.pop() }
        settle()
        settle()
        assertAsked(true)
    }

    /** "What do you shop for?", opened from a /welcome link. */
    @Test fun afterWelcome() {
        first {
            container.studio.leave()
            container.router.push(Route.Welcome)
        }
        settle()
        assertAsked(false)
        compose.runOnIdle { container.router.pop() }
        settle()
        settle()
        assertAsked(true)
    }
}

/** What Android says, down to whether its popup can come up again. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class NotificationsStandingTest {
    private val app: Application get() = RuntimeEnvironment.getApplication()
    private val activity by lazy { Robolectric.buildActivity(ComponentActivity::class.java).setup().get() }
    private fun rationale(on: Boolean) = shadowOf(activity.packageManager).setShouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS, on)

    @Test fun fromNeverAskedToTheSettings() {
        assertEquals(NotificationsStanding.NeverAsked, NotificationsPermission.standing(activity))
        rationale(true)
        assertEquals(NotificationsStanding.CanAskAgain, NotificationsPermission.standing(activity))
        YardPushCenter.prefs(app).edit { putBoolean(YardPushCenter.REQUESTED_KEY, true) }
        assertEquals(NotificationsStanding.CanAskAgain, NotificationsPermission.standing(activity))
        rationale(false)
        assertEquals(NotificationsStanding.SettingsOnly, NotificationsPermission.standing(activity))
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        assertEquals(NotificationsStanding.Allowed, NotificationsPermission.standing(activity))
    }

    /** Android 12 has no popup: off is for the settings, and never asked can't be. */
    @Test fun android12HasNoPopup() {
        val manager = shadowOf(app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
        val sdk = Build.VERSION.SDK_INT
        ReflectionHelpers.setStaticField(Build.VERSION::class.java, "SDK_INT", 32)
        try {
            manager.setNotificationsEnabled(true)
            assertEquals(NotificationsStanding.Allowed, NotificationsPermission.standing(activity))
            manager.setNotificationsEnabled(false)
            assertEquals(NotificationsStanding.SettingsOnly, NotificationsPermission.standing(activity))
        } finally {
            ReflectionHelpers.setStaticField(Build.VERSION::class.java, "SDK_INT", sdk)
        }
    }
}
