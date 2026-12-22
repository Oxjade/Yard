package space.yardstore.app.features.studio

import android.app.Application
import android.content.Context
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import space.yardstore.app.core.AppLinkStatus

/** Hidden amounts: the preference and the words. What the screens show is in HomeScreensUiTest. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class AmountPrivacyTest {
    @Test fun shownByDefaultAndRemembered() {
        val prefs = RuntimeEnvironment.getApplication().getSharedPreferences("privacy-test", Context.MODE_PRIVATE)
        val privacy = AmountPrivacy { prefs }
        assertFalse(privacy.hidden)
        privacy.toggle()
        assertTrue(privacy.hidden)
        assertTrue(prefs.getBoolean("yard.amountsHidden", false))
        // The next launch.
        assertTrue(AmountPrivacy { prefs }.hidden)
        privacy.toggle()
        assertFalse(AmountPrivacy { prefs }.hidden)
    }

    @Test fun worksWithoutPreferences() {
        val privacy = AmountPrivacy { null }
        privacy.toggle()
        assertTrue(privacy.hidden)
    }

    @Test fun standInHasTheCurrencyAndAFixedLength() {
        assertEquals(HiddenStandIn("₦", ""), hiddenAmount("NGN"))
        assertEquals("₦000,000", hiddenAmount("NGN").whole)
        assertEquals("£000,000", hiddenAmount("GBP").whole)
        // The symbol where that currency's amounts have it.
        assertEquals("000,000\u00a0€", hiddenAmount("EUR").whole)
    }

    @Test fun balanceIsDrawnInWholeUnitsAndReadExactly() {
        assertEquals("₦1,150,000", HomeFigure(115_000_000, "NGN").drawn)
        assertEquals("₦1,150,000", HomeFigure(115_000_000, "NGN").spoken)
        // The kobo is read, never drawn, and never rounds the amount up.
        assertEquals("₦1,150,000", HomeFigure(115_000_099, "NGN").drawn)
        assertEquals("₦1,150,000.99", HomeFigure(115_000_099, "NGN").spoken)
        assertEquals("₦0", HomeFigure(0, "NGN").drawn)
        assertEquals("₦30,000,000", HomeFigure(3_000_000_000, "NGN").drawn)
        assertEquals("1.200\u00a0€", HomeFigure(120_050, "EUR").drawn)
        assertEquals("-₦45", HomeFigure(-4_599, "NGN").drawn)
        // No minor units in this currency.
        assertEquals("1200", HomeFigure(1_200, "JPY").drawn.filter(Char::isDigit))
        // A count of orders.
        assertEquals("661", HomeFigure(661, null).drawn)
        assertEquals("661", HomeFigure(661, null).spoken)
    }

    @Test fun otherCurrenciesStayOneShortLine() {
        val gbp = HomeFigure(125_050, "GBP")
        val usd = HomeFigure(30_000, "USD")
        assertNull(HomeFigure(1, "NGN").alsoLine)
        assertEquals("Also £1,250", HomeFigure(1, "NGN", listOf(gbp)).alsoLine)
        assertEquals("Also £1,250 · $300", HomeFigure(1, "NGN", listOf(gbp, usd)).alsoLine)
        assertEquals("Also £1,250 · $300 and 2 more", HomeFigure(1, "NGN", listOf(gbp, usd, usd, usd)).alsoLine)
    }

    @Test fun cardLevelIsJustUnderHalfTheScreen() {
        assertEquals(404f, homeHeroLevel(852.dp).value, 1f)
        assertEquals(300.dp, homeHeroLevel(480.dp))
        assertEquals(440.dp, homeHeroLevel(1_280.dp))
        // Round like the phone's own corners, smaller on a screen with square ones.
        assertEquals(47.dp, homeHeroRadius(59.dp))
        assertEquals(28.dp, homeHeroRadius(24.dp))
    }

    @Test fun quickActionsStayTogetherAndFitNarrowPhones() {
        assertEquals(HomeActionGrid(3, 84.dp, 26.dp), homeActionGrid(3, 361.dp, 1f))
        // Payouts missing for the role: the other two keep their size and gap.
        assertEquals(HomeActionGrid(2, 84.dp, 26.dp), homeActionGrid(2, 361.dp, 1f))
        assertEquals(HomeActionGrid(3, 84.dp, 18.dp), homeActionGrid(3, 288.dp, 1f))
        // Admin's four: equal columns, two and two when a word would no longer fit a column.
        assertEquals(HomeActionGrid(4, 84.25.dp, 8.dp), homeActionGrid(4, 361.dp, 1f))
        assertEquals(2, homeActionGrid(4, 288.dp, 1.5f).perRow)
    }

    @Test fun splitsTheAmountFromItsWords() {
        assertEquals(MoneyWords("₦4,500", "refunded"), splitMoney("₦4,500 refunded"))
        assertEquals(MoneyWords("−₦4,500", "pending"), splitMoney("−₦4,500 pending"))
        assertEquals(MoneyWords("₦120,000", "pending"), splitMoney("₦120,000 pending"))
        // A no-break space inside the amount stays with it.
        assertEquals(MoneyWords("1.200\u00a0€", "refunded"), splitMoney("1.200\u00a0€ refunded"))
        assertEquals(MoneyWords("₦500", ""), splitMoney("₦500"))
    }

    @Test fun countsAndWordsAreNotMoney() {
        for (line in listOf("604 paid", "12 orders", "No orders this week", "")) {
            assertNull(line, splitMoney(line).money)
            assertEquals(line, splitMoney(line).words)
            assertEquals(line, splitMoney(line).label(hidden = true))
        }
    }

    @Test fun labelLeavesTheAmountOutWhileHidden() {
        val line = splitMoney("₦4,500 refunded")
        assertEquals("₦4,500 refunded", line.label(hidden = false))
        assertEquals("Amount hidden, refunded", line.label(hidden = true))
    }

    @Test fun appLinksNeedTheHostAndTheSwitch() {
        assertEquals(true, AppLinkStatus.linked(true, AppLinkStatus.STATE_VERIFIED))
        assertEquals(true, AppLinkStatus.linked(true, AppLinkStatus.STATE_SELECTED))
        assertEquals(false, AppLinkStatus.linked(true, AppLinkStatus.STATE_NONE))
        assertEquals(false, AppLinkStatus.linked(false, AppLinkStatus.STATE_VERIFIED))
        // A site the app doesn't declare: nothing is claimed.
        assertNull(AppLinkStatus.linked(true, null))
    }
}
