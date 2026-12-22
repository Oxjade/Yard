package space.yardstore.app.features.admin

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.Lifecycle
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.PersistentCookieJar
import space.yardstore.app.core.stores.SessionStore
import space.yardstore.app.designsystem.YardTheme
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.ToastCenter
import space.yardstore.app.designsystem.components.YardToastHost

/** Opening Admin without a session: the website's sign-in page opens at once, and Yard only ever shows a toast. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class AdminOpeningUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val api = APIClient(APIClient.buildHttpClient(PersistentCookieJar(null)))
    private val admin = AdminStore(api, SessionStore(api), AdminPrefs { null })
    private val toast = ToastCenter()

    private fun show() {
        compose.setContent {
            YardTheme(darkTheme = true) {
                CompositionLocalProvider(LocalAdminStore provides admin, LocalToastCenter provides toast) {
                    YardToastHost(toast, Modifier.fillMaxSize()) { AdminOverlay() }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun nextPage() = shadowOf(compose.activity).nextStartedActivity

    @Test fun theSignInPageOpensAtOnceAndOnlyOnce() {
        show()
        assertNull(nextPage())
        compose.runOnIdle { admin.open() }
        compose.waitForIdle()
        val url = nextPage()!!.dataString!!.toHttpUrl()
        assertEquals("/api/auth/admin/app-start", url.encodedPath)
        assertEquals(AdminStore.WebSignIn.Waiting, admin.webSignIn)
        // yard://admin again while it is open: nothing.
        compose.runOnIdle { admin.open() }
        compose.waitForIdle()
        assertNull(nextPage())
        assertNull(toast.current)
        assertFalse(admin.showing)
    }

    @Test fun openedBeforeTheScreenIsThereItStillOpens() {
        admin.open()
        show()
        assertNotNull(nextPage())
    }

    @Test fun closingThePageSaysSoAndOpensNothing() {
        show()
        compose.runOnIdle { admin.open() }
        compose.waitForIdle()
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
        assertEquals("Sign-in wasn't finished.", toast.current?.message)
        assertEquals(Toast.Style.Info, toast.current?.style)
        assertEquals(AdminStore.WebSignIn.Idle, admin.webSignIn)
        assertFalse(admin.showing)
    }

    /** Android ended Yard while the page was open: the verifier is gone, so whatever comes back can't finish. */
    @Test fun aSignInLostWithTheProcessSaysSo() {
        val restore = StateRestorationTester(compose)
        var current = admin
        restore.setContent {
            YardTheme(darkTheme = true) {
                CompositionLocalProvider(LocalAdminStore provides current, LocalToastCenter provides toast) {
                    YardToastHost(toast, Modifier.fillMaxSize()) { AdminOverlay() }
                }
            }
        }
        compose.runOnIdle { admin.open() }
        compose.waitForIdle()
        assertNotNull(nextPage())
        current = AdminStore(api, SessionStore(api), AdminPrefs { null })
        restore.emulateSavedInstanceStateRestore()
        compose.waitForIdle()
        assertEquals("Sign-in wasn't finished.", toast.current?.message)
        assertFalse(current.showing)
        assertNull(nextPage())
    }

    @Test fun aRefusalIsAnErrorToast() {
        show()
        compose.runOnIdle { admin.webSignInNotLinked() }
        compose.waitForIdle()
        assertEquals("Your phone hasn't linked Yard to ${admin.signInHost} yet. Update or reinstall the app, then try again.", toast.current?.message)
        assertEquals(Toast.Style.Error, toast.current?.style)
        assertNull(admin.notice)
        assertNull(nextPage())
    }
}
