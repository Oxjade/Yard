package space.yardstore.app.app

import android.app.Application
import androidx.activity.OnBackPressedDispatcher
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import space.yardstore.app.designsystem.YardTheme
import space.yardstore.app.features.home.HomeSeenStore
import space.yardstore.app.screenshots.FakeImages
import space.yardstore.app.screenshots.FakeYardBackend
import space.yardstore.app.screenshots.StudioFixtures

/**
 * How deep a tab is, with the whole app and the navigation library's own stacks: the tab bar shows
 * on a tab's root and nowhere else, and every way back works. The library tells its listeners about
 * a move before it hands out the new stack, so a depth counted there is one step behind.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h915dp-port-xhdpi")
class RouterStackTest {
    @get:Rule val compose = createComposeRule()

    private lateinit var server: MockWebServer
    private lateinit var container: AppContainer
    private lateinit var back: OnBackPressedDispatcher
    private val router get() = container.router
    private val app = StateRestorationTester(compose)
    private var window by mutableStateOf(DpSize(412.dp, 915.dp))

    @Before fun setUp() {
        // Somebody with a shop isn't asked what brings them to Yard.
        FakeYardBackend.sessionBrands = listOf(StudioFixtures.liveBrand)
        server = FakeYardBackend.start(RuntimeEnvironment.getApplication())
        FakeImages.install(RuntimeEnvironment.getApplication())
        container = AppContainer(RuntimeEnvironment.getApplication())
        app.setContent {
            back = LocalOnBackPressedDispatcherOwner.current!!.onBackPressedDispatcher
            YardTheme { Box(Modifier.requiredSize(window)) { RootView(container) } }
        }
        settle()
        compose.runOnIdle { container.studio.leave() }
        assertDepth(0)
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

    private val tabBar = SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab) and hasContentDescription(AppTab.You.title)
    /** On the page of a piece that is gone: `router.pop()`. */
    private val goBack = hasText("Go back") and hasClickAction()
    /** The top bar's: the NavHost's own. */
    private val backButton = hasContentDescription("Back")

    /** What the router says at this moment. */
    private fun says(depth: Int) {
        assertEquals(depth, router.depth)
        assertEquals(depth == 0, router.isTabPillVisible)
    }

    /** What it says once all is still, and whether the tab bar is really there. */
    private fun assertDepth(depth: Int) {
        settle()
        compose.runOnIdle { says(depth) }
        assertEquals("tab bar", if (depth == 0) 1 else 0, compose.onAllNodes(tabBar).fetchSemanticsNodes().size)
    }

    /** Does [step]; the router is right in the same call, and stays so. */
    private fun then(depth: Int, step: () -> Unit) {
        compose.runOnIdle { step(); says(depth) }
        assertDepth(depth)
    }

    private fun press(button: SemanticsMatcher, depth: Int) {
        compose.onNode(button).performClick()
        assertDepth(depth)
    }

    @Test fun everyWayBackWorksOnEachTab() {
        for (tab in listOf(AppTab.Home, AppTab.You)) {
            then(0) { router.select(tab) }
            then(1) { router.push(Route.Product("gone")) }
            press(goBack, 0)
            then(1) { router.push(Route.Orders) }
            press(backButton, 0)
            then(1) { router.push(Route.Orders) }
            then(0) { back.onBackPressed() }
            // Two deep.
            then(1) { router.push(Route.Orders) }
            then(2) { router.push(Route.Product("gone")) }
            press(goBack, 1)
            then(2) { router.push(Route.Product("gone")) }
            press(backButton, 1)
            then(2) { router.push(Route.Product("gone")) }
            then(1) { back.onBackPressed() }
            then(0) { back.onBackPressed() }
            assertEquals(tab, router.selectedTab)
        }
        // Back on a tab's root goes to Home.
        then(0) { back.onBackPressed() }
        assertEquals(AppTab.Home, router.selectedTab)
    }

    @Test fun eachTabKeepsItsOwnDepth() {
        then(1) { router.push(Route.Orders) }
        then(0) { router.select(AppTab.Bag) }
        // A tab that wasn't built yet, and one that was.
        then(1) { router.show(Route.Drop("gone"), AppTab.You) }
        then(2) { router.push(Route.Orders) }
        then(1) { router.show(Route.Drop("gone"), AppTab.You) }
        then(1) { router.select(AppTab.Home) }
        then(0) { router.popToRoot() }
        compose.runOnIdle { assertEquals(1, router.depth(AppTab.You)) }
        then(1) { router.select(AppTab.You) }
        // Tapped again: to its root first, and only then is it there already (Home gets a fresh feed).
        then(0) { router.select(AppTab.You); assertFalse(router.reselectedAtRoot) }
        then(0) { router.select(AppTab.You); assertTrue(router.reselectedAtRoot) }
    }

    @Test fun severalMovesInOneCall() {
        then(0) { router.push(Route.Orders); says(1); router.pop() }
        then(1) { router.push(Route.Orders); router.push(Route.Saved); says(2); router.pop() }
        // The root itself never goes.
        then(0) { repeat(3) { router.pop() } }
        then(1) { router.push(Route.Orders) }
    }

    /** A second tap lands while the screen is still sliding away: the tab's root stays. */
    @Test fun twoQuickTapsOnBackLeaveTheRoot() {
        then(1) { router.push(Route.Orders) }
        compose.mainClock.autoAdvance = false
        val button = compose.onNode(backButton)
        button.performClick()
        compose.mainClock.advanceTimeBy(64)
        button.performClick()
        compose.mainClock.autoAdvance = true
        assertDepth(0)
        // An empty tab would take no screen on top of its root, and have no root to go back to.
        then(1) { router.push(Route.Orders) }
        press(backButton, 0)
    }

    /** A foldable is folded: the room for the side rail springs away, and must not go below nothing. */
    @Test fun foldingKeepsTheAppUp() {
        for (depth in listOf(0, 2)) {
            window = DpSize(673.dp, 841.dp)
            settle()
            if (depth == 2) compose.runOnIdle { router.push(Route.Orders); router.push(Route.Saved) }
            settle()
            window = DpSize(360.dp, 800.dp)
            assertDepth(depth)
        }
    }

    /** Another appearance builds the activity anew (turning the phone doesn't): same stacks, other controllers. */
    @Test fun theDepthOutlivesTheActivity() {
        then(1) { router.push(Route.Orders) }
        then(1) { router.show(Route.Orders, AppTab.You) }
        then(2) { router.push(Route.Product("gone")) }
        app.emulateSavedInstanceStateRestore()
        assertDepth(2)
        press(goBack, 1)
        then(0) { router.pop() }
        then(1) { router.select(AppTab.Home) }
        then(0) { back.onBackPressed() }
    }
}
