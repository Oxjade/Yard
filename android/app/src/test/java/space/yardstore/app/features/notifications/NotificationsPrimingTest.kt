package space.yardstore.app.features.notifications

import android.Manifest
import android.app.Application
import androidx.activity.ComponentActivity
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.edit
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.ToastCenter

/**
 * `YardPushCenter.offerPermission` on a device (Robolectric, Android 15): the soft prompt for an
 * order appears only while the system has never asked, never once notifications are allowed or
 * denied, and not within 7 days of "Not now". And the one-time Offers & picks prompt
 * (`YardPushCenter.offerOffers`): only once notifications are allowed, from the second follow, once
 * ever, never while offers are on; "Yes" saves with a toast, "Not now" is final; its own channel.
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
    // region Offers & picks

    private val offers = YardPushCenter.PrimingReason.Offers
    private fun allowNotifications() = shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
    private fun stored(key: String): Long = YardPushCenter.prefs(app).getLong(key, 0L)

    @Test fun offersAskedOnceAfterTheSecondFollow() = runBlocking {
        allowNotifications()
        var reads = 0
        YardPushCenter.offerOffers(app, followedCount = 2, isSignedIn = true) { reads++; false }
        assertEquals(offers, YardPushCenter.primingReason)
        assertEquals(1, reads)
        assertTrue(stored(YardPushCenter.OFFERS_ASKED_KEY) > 0)

        // Shown once: never again, not even a server read.
        YardPushCenter.acceptPriming()
        YardPushCenter.offerOffers(app, followedCount = 3, isSignedIn = true) { reads++; false }
        assertNull(YardPushCenter.primingReason)
        assertEquals(1, reads)
    }

    @Test fun offersWaitForTheSecondFollow() = runBlocking {
        allowNotifications()
        YardPushCenter.offerOffers(app, followedCount = 1, isSignedIn = true) { error("no server read before the second follow") }
        assertNull(YardPushCenter.primingReason)
        assertEquals(0L, stored(YardPushCenter.OFFERS_ASKED_KEY))
    }

    @Test fun offersNeverBeforeNotificationsAreAllowed() = runBlocking {
        // Never asked: the notifications prompt's moment, not this one.
        assertEquals(NotificationsAuthorization.NotDetermined, NotificationsPermission.status(app))
        YardPushCenter.offerOffers(app, followedCount = 2, isSignedIn = true) { error("not asked") }
        assertNull(YardPushCenter.primingReason)
        // Denied: no nagging.
        YardPushCenter.prefs(app).edit { putBoolean(YardPushCenter.REQUESTED_KEY, true) }
        assertEquals(NotificationsAuthorization.Denied, NotificationsPermission.status(app))
        YardPushCenter.offerOffers(app, followedCount = 2, isSignedIn = true) { error("not asked") }
        assertNull(YardPushCenter.primingReason)
        assertEquals(0L, stored(YardPushCenter.OFFERS_ASKED_KEY))
    }

    @Test fun offersNeverSignedOut() = runBlocking {
        allowNotifications()
        YardPushCenter.offerOffers(app, followedCount = 2, isSignedIn = false) { error("not asked") }
        assertNull(YardPushCenter.primingReason)
    }

    @Test fun offersAlreadyOnAreNeverAskedAbout() = runBlocking {
        allowNotifications()
        YardPushCenter.offerOffers(app, followedCount = 2, isSignedIn = true) { true }
        assertNull(YardPushCenter.primingReason)
        // Switched on elsewhere (Settings, the website): settled for good on this phone.
        assertTrue(stored(YardPushCenter.OFFERS_ASKED_KEY) > 0)
        YardPushCenter.offerOffers(app, followedCount = 3, isSignedIn = true) { false }
        assertNull(YardPushCenter.primingReason)
    }

    @Test fun offersOfflineTriesAgainOnALaterFollow() = runBlocking {
        allowNotifications()
        YardPushCenter.offerOffers(app, followedCount = 2, isSignedIn = true) { null }
        assertNull(YardPushCenter.primingReason)
        assertEquals(0L, stored(YardPushCenter.OFFERS_ASKED_KEY))
        YardPushCenter.offerOffers(app, followedCount = 3, isSignedIn = true) { false }
        assertEquals(offers, YardPushCenter.primingReason)
    }

    @Test fun offersNotNowIsRecordedAndFinal() = runBlocking {
        allowNotifications()
        YardPushCenter.offerOffers(app, followedCount = 2, isSignedIn = true) { false }
        assertEquals(offers, YardPushCenter.primingReason)
        YardPushCenter.declinePriming(app)
        assertNull(YardPushCenter.primingReason)
        assertTrue(stored(YardPushCenter.OFFERS_DECLINED_KEY) > 0)
        // The notifications prompt's 7-day "Not now" is a different answer: untouched.
        assertEquals(0L, stored(YardPushCenter.DECLINED_AT_KEY))

        // Even with the "shown" record gone, the decline alone keeps it from coming back.
        YardPushCenter.prefs(app).edit { remove(YardPushCenter.OFFERS_ASKED_KEY) }
        YardPushCenter.offerOffers(app, followedCount = 5, isSignedIn = true) { false }
        assertNull(YardPushCenter.primingReason)
    }

    @Test fun notificationsNotNowLeavesOffersAlone() {
        YardPushCenter.offerPermission(app, order)
        YardPushCenter.declinePriming(app)
        assertTrue(stored(YardPushCenter.DECLINED_AT_KEY) > 0)
        assertEquals(0L, stored(YardPushCenter.OFFERS_DECLINED_KEY))
    }

    @Test fun offersYesSavesAndSaysSo() = runBlocking {
        val toast = ToastCenter()
        var saved = 0
        YardPushCenter.acceptOffers(toast) { saved++ }
        assertEquals(1, saved)
        assertEquals(Toast.Style.Success, toast.current?.style)
        assertEquals("Offers & picks on. Switch them off any time in Settings.", toast.current?.message)

        YardPushCenter.acceptOffers(toast) { throw space.yardstore.app.core.networking.APIError.network(java.io.IOException("offline")) }
        assertEquals(Toast.Style.Error, toast.current?.style)
        assertEquals("Offers & picks weren't switched on. Try again in Settings › Notifications.", toast.current?.message)
        toast.dismiss()
    }

    @Test fun offersHaveTheirOwnQuieterChannel() {
        YardNotificationChannels.create(app)
        val manager = NotificationManagerCompat.from(app)
        val offersChannel = manager.getNotificationChannelCompat(YardNotificationChannels.OFFERS)!!
        val ordersChannel = manager.getNotificationChannelCompat(YardNotificationChannels.ORDERS)!!
        assertEquals("Offers & picks", offersChannel.name.toString())
        assertEquals(NotificationManagerCompat.IMPORTANCE_LOW, offersChannel.importance)
        assertTrue(offersChannel.importance < ordersChannel.importance)
        assertFalse(offersChannel.importance >= manager.getNotificationChannelCompat(YardNotificationChannels.UPDATES)!!.importance)
    }

    // endregion
}
