package space.yardstore.app.app

import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.graphics.Color as AndroidColor
import android.os.Bundle
import android.view.MotionEvent
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import space.yardstore.app.core.AppearancePreference
import space.yardstore.app.core.WebPages
import space.yardstore.app.core.quality.QualityCenter
import space.yardstore.app.core.quality.touched
import space.yardstore.app.designsystem.YardTheme
import space.yardstore.app.features.auth.AuthAppHandoff
import space.yardstore.app.features.auth.AuthEmailLinks
import space.yardstore.app.features.auth.AuthHandoffCallback
import space.yardstore.app.features.admin.AdminHandoffCallback
import space.yardstore.app.features.notifications.YardPushCenter
import space.yardstore.app.features.notifications.YardPushMessage
import space.yardstore.app.features.studio.StudioLink
import space.yardstore.app.features.studio.StudioPushTap

/**
 * The single activity: edge-to-edge, applies the appearance choice at the root (iOS
 * `.preferredColorScheme`), hosts `RootView`, and routes incoming links (iOS `.onOpenURL` /
 * universal links): the social sign-in hand-off (`yard://auth/complete`) goes to `AuthAppHandoff`,
 * the admin sign-in callback (the verified App Link `https://<site>/app/admin/complete`) to
 * `AdminStore`,
 * notification taps go to `YardPushCenter`, email sign-in links finish sign-in
 * in the app, app destinations go through `Router.open`, anything else opens in a Custom Tab.
 */
class MainActivity : ComponentActivity() {
    private val container: AppContainer get() = (application as YardApp).container
    private val quality: QualityCenter get() = container.quality

    override fun onCreate(savedInstanceState: Bundle?) {
        quality.appOpening()
        installSplashScreen()
        super.onCreate(savedInstanceState)
        applyOrientationPolicy(resources.configuration)
        enableEdgeToEdge()
        setContent {
            val preference by container.appearance.preference.collectAsStateWithLifecycle(initialValue = AppearancePreference.SYSTEM)
            val dark = preference.isDark(isSystemInDarkTheme())
            LaunchedEffect(dark) {
                val style = if (dark) {
                    SystemBarStyle.dark(AndroidColor.TRANSPARENT)
                } else {
                    SystemBarStyle.light(AndroidColor.TRANSPARENT, AndroidColor.TRANSPARENT)
                }
                enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
            }
            YardTheme(darkTheme = dark) {
                RootView(container)
            }
        }
        if (savedInstanceState == null) {
            handleIntent(intent)
        } else {
            // Restored after process death while the sign-in Custom Tab was open: the
            // yard://auth/complete link can arrive as the (re)creating intent.
            handleIntent(intent, restored = true)
        }
    }

    /**
     * Rotation, resize and fold/unfold are handled in place (manifest `configChanges`): Compose
     * recomposes with the new size (`LocalYardWindow`), so tab back stacks, sheets, ViewModels and
     * `remember` state are all kept. Re-check the orientation policy (a foldable can change class).
     */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applyOrientationPolicy(newConfig)
    }

    /**
     * Phones (smallest width < 600dp) stay portrait like the iOS app; tablets and unfolded
     * foldables rotate freely. Multi-window ignores requested orientation, so leave it alone there.
     */
    private fun applyOrientationPolicy(config: Configuration) {
        if (isInMultiWindowMode) return
        val wanted = orientationFor(config.smallestScreenWidthDp)
        if (requestedOrientation != wanted) requestedOrientation = wanted
    }

    // What core/quality needs from the activity: when the app is in front, when something is drawn,
    // and touches. It only looks on; no touch is held back or changed.

    override fun onStart() {
        super.onStart()
        quality.appOpening()
    }

    override fun onResume() {
        super.onResume()
        quality.appShown()
    }

    override fun onPause() {
        quality.appCovered()
        super.onPause()
    }

    override fun onStop() {
        // Restarted in place (light and dark, text size): the person hasn't left.
        if (!isChangingConfigurations) quality.appLeft()
        super.onStop()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        window.decorView.viewTreeObserver.addOnDrawListener { quality.somethingDrawn() }
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        quality.touched(event, window)
        return super.dispatchTouchEvent(event)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    companion object {
        /** Portrait below 600dp smallest width (phones), unspecified (free rotation) otherwise. */
        fun orientationFor(smallestScreenWidthDp: Int): Int =
            if (smallestScreenWidthDp in 1 until 600) ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    }

    private fun handleIntent(intent: Intent?, restored: Boolean = false) {
        val extras = intent?.extras
        // A Studio push (ours, or one the system showed in the background): Studio routes it,
        // switching the brand session first when the push names another brand.
        if (!restored) {
            StudioPushTap.from { key -> extras?.getString(key) }?.let { tap ->
                container.studio.openLink(tap.link, tap.brandId)
                return
            }
        }
        val incoming = AppLinkRouting.classify(
            action = intent?.action,
            url = intent?.dataString,
            pushHref = intent?.takeIf { it.hasExtra(YardPushCenter.EXTRA_HREF) }
                ?.let { it.getStringExtra(YardPushCenter.EXTRA_HREF).orEmpty() }
                // A push shown by the system while Yard was in the background (FCM puts the data
                // keys in the launch intent's extras).
                ?: YardPushMessage.hrefFromTapExtras { key -> extras?.getString(key) },
            isEmailLink = AuthEmailLinks::canHandle,
        )
        // A restored activity's old intent: only the shopper hand-off may still be waiting (the admin
        // verifier lives in memory only, so an old admin link has nothing to finish).
        if (restored && incoming !is AppLinkRouting.Incoming.AuthHandoff) return
        when (incoming) {
            // The website admin sign-in coming back from the Custom Tab as a verified App Link
            // (ignored by the store when no sign-in is waiting; a link without a code never spends
            // the verifier).
            is AppLinkRouting.Incoming.AdminHandoff -> container.appScope.launch {
                container.admin.completeWebSignIn(incoming.url)
            }
            is AppLinkRouting.Incoming.AuthHandoff -> {
                // Show the sign-in screen to finish on (it may be gone after a process restart).
                if (AuthAppHandoff.activeScreens == 0 && (!restored || AuthAppHandoff.hasPending())) {
                    container.router.present(Route.SignIn)
                }
                container.appScope.launch {
                    AuthAppHandoff.complete(incoming.url, container.session, onlyIfPending = restored)
                }
            }
            // A brand's notification (e.g. "Yard prepared N products for you") links into Studio.
            is AppLinkRouting.Incoming.NotificationTap ->
                StudioLink.parse(incoming.href)?.let { container.studio.openLink(it) } ?: YardPushCenter.handleTap(incoming.href)
            is AppLinkRouting.Incoming.EmailLink -> container.appScope.launch {
                AuthEmailLinks.handle(incoming.url, container.session)?.let { container.toast.show(it) }
            }
            is AppLinkRouting.Incoming.AppLink -> handleLink(incoming.url)
            AppLinkRouting.Incoming.Ignore -> Unit
        }
    }

    private fun handleLink(url: String) {
        // yard://admin: Admin, or Yard's sign-in page in the browser first (there is no Studio/Admin
        // switch).
        if (AppLinkRouting.isAdminLink(url)) {
            container.admin.open()
            return
        }
        // yard://studio/… (and https://<site>/studio/…): Studio mode.
        StudioLink.parse(url)?.let { link ->
            container.studio.openLink(link)
            return
        }
        val route = Route.fromUrl(url)
        // The payment provider's redirect back to /checkout/confirmation: the bag's checkout flow
        // pushes that confirmation itself, so don't stack a second one (see Docs/bag.md).
        if (AppLinkRouting.isDuplicateConfirmation(route, container.tabTops.all)) return
        (route as? Route.Product)?.let { container.activity.trail.linkedTo(it.slug) }
        if (!container.router.open(url)) {
            val dark = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
                android.content.res.Configuration.UI_MODE_NIGHT_YES
            WebPages.open(this, url, darkTheme = dark)
        }
    }
}

/** Pure decisions behind [MainActivity]'s intent handling (unit-tested). */
internal object AppLinkRouting {
    sealed interface Incoming {
        /** `yard://auth/complete?…` from the social sign-in Custom Tab ([AuthAppHandoff]); never a route. */
        data class AuthHandoff(val url: String) : Incoming
        /** `https://<site>/app/admin/complete?…`, the verified App Link the admin sign-in Custom Tab hands back ([AdminStore.completeWebSignIn]); never a route. */
        data class AdminHandoff(val url: String) : Incoming
        /** A tapped notification carrying `YardPushCenter.EXTRA_HREF` (empty → the notifications list). */
        data class NotificationTap(val href: String) : Incoming
        /** An email sign-in / verification link (`AuthEmailLinks`): finish it in the app, then toast. */
        data class EmailLink(val url: String) : Incoming
        /** Any other link: an app route (`Router.open`) or else a Custom Tab. */
        data class AppLink(val url: String) : Incoming
        data object Ignore : Incoming
    }

    /**
     * [pushHref] is the notification extra when the intent has it (possibly empty), else null.
     * Notification taps win over the intent's data; other links must be ACTION_VIEW with a URL.
     */
    fun classify(
        action: String?,
        url: String?,
        pushHref: String?,
        isEmailLink: (String) -> Boolean,
        isAuthHandoff: (String) -> Boolean = AuthHandoffCallback::matches,
        isAdminHandoff: (String) -> Boolean = { AdminHandoffCallback.matches(it) },
    ): Incoming = when {
        action == Intent.ACTION_VIEW && !url.isNullOrEmpty() && isAuthHandoff(url) -> Incoming.AuthHandoff(url)
        action == Intent.ACTION_VIEW && !url.isNullOrEmpty() && isAdminHandoff(url) -> Incoming.AdminHandoff(url)
        // The retired custom-scheme admin callback: never accepted, never routed.
        action == Intent.ACTION_VIEW && !url.isNullOrEmpty() && AdminHandoffCallback.isRetired(url) -> Incoming.Ignore
        pushHref != null -> Incoming.NotificationTap(pushHref)
        action != Intent.ACTION_VIEW || url.isNullOrEmpty() -> Incoming.Ignore
        isEmailLink(url) -> Incoming.EmailLink(url)
        else -> Incoming.AppLink(url)
    }

    /**
     * True when an incoming confirmation link should be dropped: that same confirmation is already
     * on top of a tab, or a checkout is on top of a tab (its model verifies on return from the
     * payment page and pushes the confirmation itself).
     */
    /**
     * `yard://admin` (with or without a path or query): open Yard Admin, or its sign-in. Never the
     * retired hand-off `yard://admin/complete` (ignored).
     */
    fun isAdminLink(url: String): Boolean {
        if (AdminHandoffCallback.isRetired(url)) return false
        val u = url.trim().lowercase()
        return u == "yard://admin" || u.startsWith("yard://admin/") || u.startsWith("yard://admin?")
    }

    fun isDuplicateConfirmation(link: Route?, tabTops: Collection<Route?>): Boolean {
        if (link !is Route.OrderConfirmation) return false
        return link in tabTops || Route.Checkout in tabTops
    }
}
