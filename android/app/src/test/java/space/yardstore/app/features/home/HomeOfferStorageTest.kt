package space.yardstore.app.features.home

import android.app.Application
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.time.Instant
import space.yardstore.app.core.Config as YardConfig

/**
 * × on the offer strip, on a real device store (the app's SharedPreferences "yard", key
 * `yard.home.offerDismissedId`, same as iOS): the dismissed id survives a restart and an admin
 * edit (a new id) shows the strip again.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class HomeOfferStorageTest {
    private val now: Instant = Instant.ofEpochSecond(1_800_000_000)

    private fun offer(id: String) = HomeAnnouncement(id = id, message = "Your first 3 months on us.")

    @Before fun setUp() {
        YardConfig.init(RuntimeEnvironment.getApplication())
        YardConfig.preferences?.edit()?.remove(HomeOfferRules.DISMISSED_ID_KEY)?.commit()
    }

    @After fun tearDown() {
        YardConfig.preferences?.edit()?.remove(HomeOfferRules.DISMISSED_ID_KEY)?.commit()
    }

    @Test fun theDismissedIdIsStoredAndANewIdShowsAgain() {
        assertEquals("", HomeOfferDismissal.dismissedId)
        assertNotNull(HomeOfferRules.visible(offer("ann_1"), HomeOfferDismissal.dismissedId, isSeller = false, now = now))

        val changes = HomeOfferDismissal.changes
        HomeOfferDismissal.dismiss("ann_1")
        assertEquals(changes + 1, HomeOfferDismissal.changes)
        assertEquals("ann_1", YardConfig.preferences!!.getString(HomeOfferRules.DISMISSED_ID_KEY, null))
        assertNull(HomeOfferRules.visible(offer("ann_1"), HomeOfferDismissal.dismissedId, isSeller = false, now = now))
        assertNotNull(HomeOfferRules.visible(offer("ann_2"), HomeOfferDismissal.dismissedId, isSeller = false, now = now))
    }

    @Test fun theDismissedIdIsReadBackFromTheStore() {
        // As after a restart: the store already holds an id this process never set.
        YardConfig.preferences!!.edit().putString(HomeOfferRules.DISMISSED_ID_KEY, "ann_9").commit()
        assertEquals("ann_9", HomeOfferDismissal.dismissedId)
        assertNull(HomeOfferRules.visible(offer("ann_9"), HomeOfferDismissal.dismissedId, isSeller = null, now = now))
    }
}
