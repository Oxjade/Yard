package space.yardstore.app.screenshots

import android.Manifest
import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.dp
import androidx.core.content.edit
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardIcons
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.features.notifications.YardPushCenter
import space.yardstore.app.features.studio.StudioBannerCard
import space.yardstore.app.features.studio.StudioNav
import space.yardstore.app.features.studio.StudioNotificationsAlert
import space.yardstore.app.features.studio.StudioNotificationsCopy
import space.yardstore.app.features.studio.StudioPushTopic
import space.yardstore.app.features.studio.StudioRootView
import space.yardstore.app.features.studio.StudioTab

/**
 * Notifications off, in Studio against the fake backend (Yard was refused before):
 * `build/outputs/roborazzi/studio-notifications-<home|orders|me|banners|alert>-<dark|light>.png`.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h915dp-port-xhdpi")
class StudioNotificationsScreenshotTest(private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun params(): List<Array<Any>> = listOf(arrayOf<Any>(true), arrayOf<Any>(false))
    }

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val mode get() = if (dark) "dark" else "light"
    private lateinit var server: okhttp3.mockwebserver.MockWebServer

    @Before fun setUp() {
        val app = RuntimeEnvironment.getApplication()
        FakeYardBackend.sessionBrands = listOf(StudioFixtures.liveBrand)
        server = FakeYardBackend.start(app)
        FakeImages.install(app)
        YardPushCenter.prefs(app).edit { putBoolean(YardPushCenter.REQUESTED_KEY, true) }
        shadowOf(app.packageManager).setShouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS, true)
    }

    @After fun tearDown() {
        server.shutdown()
        FakeYardBackend.sessionBrands = emptyList()
    }

    private fun show(content: @Composable () -> Unit) {
        compose.setContent { YardPreview(darkTheme = dark) { content() } }
        repeat(12) {
            compose.mainClock.advanceTimeBy(250)
            compose.waitForIdle()
            Thread.sleep(20)
        }
    }

    private fun shoot(name: String) = compose.onRoot().captureRoboImage("build/outputs/roborazzi/studio-notifications-$name-$mode.png")
    private fun studio(tab: StudioTab) = show { StudioHarness(enter = true) { StudioRootView(remember { StudioNav().also { it.select(tab) } }) } }

    @Test fun home() {
        studio(StudioTab.Home)
        compose.onNodeWithText("Turn on notifications so you never miss an order.").assertExists()
        assertEquals("one banner at a time", 1, compose.onAllNodes(hasContentDescription("Dismiss for now")).fetchSemanticsNodes().size)
        shoot("home")
    }

    @Test fun orders() {
        studio(StudioTab.Orders)
        shoot("orders")
    }

    @Test fun me() {
        studio(StudioTab.Me)
        compose.onNodeWithText("Send a test notification").performScrollTo()
        compose.waitForIdle()
        compose.onNodeWithText("Notifications are off for Yard on this phone.").assertExists()
        shoot("me")
    }

    @Test fun banners() {
        show {
            Column(Modifier.fillMaxSize().padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.l)) {
                for (role in listOf("owner", "finance", "designer")) {
                    StudioBannerCard(YardIcons.Bell, StudioNotificationsCopy.banner(StudioPushTopic.of(role)), "Turn on", onOpen = {}, onDismiss = {})
                }
            }
        }
        compose.onAllNodes(hasText("Turn on"))[0].assertHeightIsAtLeast(32.dp)
        shoot("banners")
    }

    @Test fun alert() {
        show { StudioNotificationsAlert(StudioPushTopic.of("owner"), onTurnOn = {}, onNotNow = {}) }
        compose.onNode(isDialog()).captureRoboImage("build/outputs/roborazzi/studio-notifications-alert-$mode.png")
    }
}
