package space.yardstore.app.screenshots

import android.app.Application
import android.content.Context
import android.view.View
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.click
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import space.yardstore.app.features.studio.HOME_HERO_TAG

/**
 * The real Studio and Admin screens against the fake backend: the violet's level, and that hiding
 * amounts takes the money out of the semantics tree (what TalkBack and screen readers see).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, qualifiers = "w393dp-h852dp-port-xhdpi")
class HomeScreensUiTest {
    @get:Rule val compose = createComposeRule()

    /** Renders [screen] under a [statusBar] of this height (dp). */
    private fun withScreen(screen: String, statusBar: Int = 0, fontScale: Float = 1f, block: () -> Unit) {
        val context: Context = RuntimeEnvironment.getApplication()
        FakeYardBackend.sessionBrands = YardScreens.brandsFor(screen)
        FakeYardBackend.dashboardMode = FakeYardBackend.dashboardModeFor(screen)
        AdminFixtures.variant = AdminFixtures.variantFor(screen)
        val server = FakeYardBackend.start(context)
        FakeImages.install(context)
        try {
            compose.mainClock.autoAdvance = false
            var view: View? = null
            compose.setContent {
                view = LocalView.current
                CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale)) { YardScreens.Render(screen, dark = true) }
            }
            settle(4)
            if (statusBar > 0) compose.runOnIdle { AdminHomeShots.injectInsets(view!!, statusBar) }
            settle(12)
            block()
        } finally {
            server.shutdown()
            FakeYardBackend.dashboardMode = FakeYardBackend.StudioDashboardMode.Normal
            AdminFixtures.variant = AdminFixtures.Variant.Owner
        }
    }

    private fun settle(rounds: Int) = repeat(rounds) {
        compose.mainClock.advanceTimeBy(250)
        compose.waitForIdle()
        Thread.sleep(40)
    }

    /** Every word in the semantics tree: as it is read out, or [unmerged] with what is composed underneath too. */
    private fun words(unmerged: Boolean = false): List<String> {
        fun walk(node: SemanticsNode): List<String> = node.children.flatMap(::walk) +
            node.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } +
            node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() +
            listOfNotNull(node.config.getOrNull(SemanticsProperties.StateDescription))
        return compose.onAllNodes(isRoot(), useUnmergedTree = unmerged).fetchSemanticsNodes().flatMap(::walk)
    }

    /** Nothing is read out, and all that is composed is the stand-in, the same for every amount. */
    private fun assertNoMoney() {
        val money = Regex("[₦£$€]\\s?\\d")
        assertEquals(emptyList<String>(), words().filter(money::containsMatchIn))
        assertEquals(emptyList<String>(), words(unmerged = true).filter(money::containsMatchIn))
        assertTrue(words().any { "Amount hidden" in it })
    }

    /** The violet card, from 8dp under the top of the screen to [bottom] on a 59dp status bar. */
    private fun assertLevel(screen: String, bottom: Float = 404f, statusBar: Int = 59) = withScreen(screen, statusBar) {
        val card = compose.onNodeWithTag(HOME_HERO_TAG).getUnclippedBoundsInRoot()
        assertEquals(screen, bottom, card.bottom.value, 8f)
        assertEquals(8f, card.top.value, 0.5f)
        assertEquals(8f, card.left.value, 0.5f)
        assertEquals(8f, (compose.onAllNodes(isRoot())[0].getUnclippedBoundsInRoot().right - card.right).value, 0.5f)
    }

    @Test fun studioLevelWithSales() = assertLevel("studio-home")
    @Test fun studioLevelWhileLoading() = assertLevel("studio-home-loading")
    @Test fun studioLevelForANewShop() = assertLevel("studio-home-new")
    @Test fun studioLevelWhenLoadingFailed() = assertLevel("studio-home-error")
    @Test fun studioLevelWhileHidden() = assertLevel("studio-home-hidden")
    @Test fun studioLevelWithDots() = assertLevel("studio-home-hidden-dots")
    @Test fun adminLevelWithSales() = assertLevel("admin-home")
    @Test fun adminLevelWhileLoading() = assertLevel("admin-home-loading")
    @Test fun adminLevelWithNoSales() = assertLevel("admin-home-orders")
    @Test fun adminLevelWhileHidden() = assertLevel("admin-home-hidden")

    /** A small phone: the same 47% of its height. */
    @Config(qualifiers = "w360dp-h720dp-port-xhdpi")
    @Test fun studioLevelOnASmallPhone() = assertLevel("studio-home", bottom = 720 * 0.474f, statusBar = 24)

    /** A role with no figure gets the top row alone. */
    @Test fun adminCardIsCompactWithoutAFigure() = withScreen("admin-home-finance", statusBar = 59) {
        assertTrue(compose.onNodeWithTag(HOME_HERO_TAG).getUnclippedBoundsInRoot().bottom.value < 140f)
    }

    /** Very large text on a small phone: the balance stays inside the card. */
    @Config(qualifiers = "w320dp-h640dp-port-xhdpi")
    @Test fun largeTextStaysInsideTheCard() = withScreen("studio-home", statusBar = 24, fontScale = 2f) {
        val card = compose.onNodeWithTag(HOME_HERO_TAG).getUnclippedBoundsInRoot()
        val amount = compose.onNode(hasText("₦1,150,000")).getUnclippedBoundsInRoot()
        assertTrue("$amount in $card", amount.left >= card.left && amount.right <= card.right && amount.bottom <= card.bottom - 16.dp)
    }

    /** The figure lands where its bar was, and only three things are on the violet. */
    @Test fun studioHomeSaysWhatTheSpecSays() = withScreen("studio-home", statusBar = 59) {
        val said = words()
        assertTrue("$said", "30-day sales" in said && "₦1,150,000" in said)
        for (gone in listOf("Good ", "past week", "Month", "Weekly activity")) assertTrue(gone, said.none { gone in it })
        for (title in listOf("Share shop", "Add product", "Payouts")) compose.onAllNodes(hasText(title) and hasClickAction())[0].assertIsDisplayed()
        assertTrue(said.any { it.endsWith("orders this week") })
        // The refunds are only read out, with the Orders card.
        assertTrue("$said", "₦30,000 refunded" in said)
        assertTrue(compose.onAllNodes(hasText("refunded", substring = true), useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
        // The message icon is bare: 28dp with its edge 20dp from the card's, at the end of its 44dp touch area.
        val card = compose.onNodeWithTag(HOME_HERO_TAG).getUnclippedBoundsInRoot()
        val inbox = compose.onAllNodesWithContentDescription("Inbox", substring = true)[0].getUnclippedBoundsInRoot()
        assertEquals(20f, (card.right - inbox.right).value, 0.5f)
        assertEquals(44f, (inbox.right - inbox.left).value, 0.5f)
        assertEquals(63f, inbox.top.value, 0.5f)
    }

    /** Nothing loaded: the card says so, and the reason with a retry is under it. */
    @Test fun aFailedHomeSaysSo() = withScreen("studio-home-error") {
        val said = words()
        assertTrue("$said", "Sales didn't load" in said && "Something went wrong. Try again." in said && "Loading sales" !in said)
        assertTrue(said.none { "₦" in it })
    }

    /** A tap on the amount does what the eye does. */
    @Test fun tappingTheAmountHidesIt() = withScreen("studio-home") {
        compose.onAllNodes(hasText("₦1,150,000"), useUnmergedTree = true)[0].performTouchInput { click() }
        settle(6)
        assertNoMoney()
        compose.onAllNodes(hasText("Amount hidden"), useUnmergedTree = true)[0].performTouchInput { click() }
        settle(6)
        assertTrue("₦1,150,000" in words())
    }

    /** The screen on top comes first (the tabs behind it stay composed, unplaced). */
    private fun tapEye(label: String) {
        compose.onAllNodesWithContentDescription(label)[0].assertIsDisplayed().performClick()
        settle(6)
    }

    private fun assertHides(screen: String, figure: String) = withScreen(screen) {
        assertTrue("$figure shows in ${words()}", words().any { figure in it })
        tapEye("Hide amounts")
        assertNoMoney()
        tapEye("Show amounts")
        assertTrue(words().any { figure in it })
        assertFalse(words().any { "Amount hidden" in it })
    }

    // Tall windows, so the rows under the fold are there too.
    @Config(qualifiers = "w393dp-h2600dp-port-xhdpi")
    @Test fun eyeHidesStudioHome() = assertHides("studio-home", "1,150,000")

    @Config(qualifiers = "w393dp-h2600dp-port-xhdpi")
    @Test fun eyeHidesAdminHome() = assertHides("admin-home", "4,825,000")

    @Config(qualifiers = "w393dp-h2600dp-port-xhdpi")
    @Test fun eyeHidesPayouts() = assertHides("studio-payouts", "485,000")

    @Config(qualifiers = "w393dp-h2600dp-port-xhdpi")
    @Test fun eyeHidesTheBalanceOnMe() = assertHides("studio-me", "485,000")

    /** Below Android 12: dots instead of the blur, and the same silence. */
    @Test fun dotsHideTheFigureToo() = withScreen("studio-home-hidden-dots") {
        assertNoMoney()
    }
}
