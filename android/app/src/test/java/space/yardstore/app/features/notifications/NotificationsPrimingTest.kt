package space.yardstore.app.features.notifications

import android.Manifest
import android.app.Application
import androidx.activity.ComponentActivity
import androidx.core.content.edit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * `YardPushCenter.offerPermission` on a device (Robolectric, Android 15): the soft prompt for an
 * order appears only while the system has never asked, never once notifications are allowed or
 * denied, and not within 7 days of "Not now".
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class NotificationsPrimingTest {
    private val app: Application get() = RuntimeEnvironment.getApplication()
    private val order = YardPushCenter.PrimingReason.Order

    @Before fun setUp() = clearPrompt()
    @After fun tearDown() = clearPrompt()

    /** The push center is a process-wide object: close any prompt a test left up. */
    private fun clearPrompt() = YardPushCenter.acceptPriming()

    @Test fun neverAskedOffersTheOrderPrompt() {
        assertEquals(NotificationsAuthorization.NotDetermined, NotificationsPermission.status(app))
        YardPushCenter.offerPermission(app, order)
        assertEquals(order, YardPushCenter.primingReason)
    }

    @Test fun alreadyAllowedDoesNothing() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        assertEquals(NotificationsAuthorization.Authorized, NotificationsPermission.status(app))
        YardPushCenter.offerPermission(app, order)
        assertNull(YardPushCenter.primingReason)
    }

    @Test fun deniedAfterYardAskedDoesNothing() {
        // Yard's own system prompt was shown (and not allowed).
        YardPushCenter.prefs(app).edit { putBoolean(YardPushCenter.REQUESTED_KEY, true) }
        assertEquals(NotificationsAuthorization.Denied, NotificationsPermission.status(app))
        YardPushCenter.offerPermission(app, order)
        assertNull(YardPushCenter.primingReason)
    }

    @Test fun deniedFromAnotherScreenDoesNothing() {
        // A drop reminder or live tracking showed the system prompt and the shopper said no: the
        // system then offers a rationale, which counts as denied.
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        assertEquals(NotificationsAuthorization.NotDetermined, NotificationsPermission.status(activity))
        shadowOf(activity.packageManager).setShouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS, true)
        assertEquals(NotificationsAuthorization.Denied, NotificationsPermission.status(activity))
        YardPushCenter.offerPermission(activity, order)
        assertNull(YardPushCenter.primingReason)
    }

    @Test fun notNowKeepsItAwayForSevenDays() {
        YardPushCenter.offerPermission(app, order)
        YardPushCenter.declinePriming(app)
        assertNull(YardPushCenter.primingReason)
        YardPushCenter.offerPermission(app, order)
        assertNull(YardPushCenter.primingReason)

        // Eight days later it can be offered again.
        val eightDaysAgo = System.currentTimeMillis() / 1000 - 8 * 86_400
        YardPushCenter.prefs(app).edit { putLong(YardPushCenter.DECLINED_AT_KEY, eightDaysAgo) }
        YardPushCenter.offerPermission(app, order)
        assertEquals(order, YardPushCenter.primingReason)
    }
}
