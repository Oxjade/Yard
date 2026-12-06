package space.yardstore.app.features.home

import android.app.Application
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import space.yardstore.app.features.auth.AuthOnboarding
import space.yardstore.app.core.Config as YardConfig

/**
 * The picks and the card's "Not now" on a real device store (the app's SharedPreferences "yard"):
 * Welcome / Your interests write the `AuthOnboarding` keys For you reads, a change bumps
 * [AuthOnboarding.picksVersion] (Home starts over) and "Not now" keeps the card away.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class HomeInterestsStorageTest {
    @Before fun setUp() {
        YardConfig.init(RuntimeEnvironment.getApplication())
        AuthOnboarding.savePicks(emptyList(), emptyList())
    }

    @After fun tearDown() {
        AuthOnboarding.savePicks(emptyList(), emptyList())
        YardConfig.preferences?.edit()?.remove(HomeInterestsPrompt.DISMISSED_AT_KEY)?.commit()
    }

    @Test fun savedPicksAreWhatForYouSends() {
        assertEquals(HomePicks.Empty, HomePicks.stored())
        AuthOnboarding.savePicks(listOf("tops", "outerwear"), listOf("vintage"))
        assertEquals("tops,outerwear", YardConfig.preferences!!.getString(AuthOnboarding.INTERESTS_KEY, null))
        assertEquals("vintage", YardConfig.preferences!!.getString(AuthOnboarding.AESTHETICS_KEY, null))
        assertEquals(HomePicks(listOf("tops", "outerwear"), listOf("vintage")), HomePicks.stored())
    }

    @Test fun onlyARealChangeBumpsThePicksVersion() {
        val start = AuthOnboarding.picksVersion
        AuthOnboarding.savePicks(listOf("tops"), emptyList())
        assertEquals(start + 1, AuthOnboarding.picksVersion)
        // Saving the same picks again (Save with nothing changed, Welcome finished unchanged).
        AuthOnboarding.savePicks(listOf("tops"), emptyList())
        assertEquals(start + 1, AuthOnboarding.picksVersion)
        AuthOnboarding.savePicks(listOf("tops"), listOf("luxury"))
        assertEquals(start + 2, AuthOnboarding.picksVersion)
    }

    @Test fun notNowKeepsTheCardAwayAndPicksHideIt() {
        val now = HomeInterestsPrompt.nowSeconds()
        assertTrue(HomeInterestsPrompt.showsNow(now))

        val dismissals = HomeInterestsPrompt.dismissals
        HomeInterestsPrompt.notNow(now)
        assertEquals(now, YardConfig.preferences!!.getLong(HomeInterestsPrompt.DISMISSED_AT_KEY, 0))
        assertEquals(dismissals + 1, HomeInterestsPrompt.dismissals)
        assertFalse(HomeInterestsPrompt.showsNow(now + 13 * 86_400))
        assertTrue(HomeInterestsPrompt.showsNow(now + 14 * 86_400))

        AuthOnboarding.savePicks(emptyList(), listOf("minimalist"))
        assertFalse(HomeInterestsPrompt.showsNow(now + 30 * 86_400))
    }
}
