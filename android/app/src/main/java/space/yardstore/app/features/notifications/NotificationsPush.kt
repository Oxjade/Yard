package space.yardstore.app.features.notifications

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.NotificationsActive
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import space.yardstore.app.core.activity.LocalActivityCenter
import space.yardstore.app.core.stores.SessionStore
import kotlin.coroutines.cancellation.CancellationException
import space.yardstore.app.app.AppTab
import space.yardstore.app.app.LocalRouter
import space.yardstore.app.app.Route
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.core.stores.LocalFollowStore
import space.yardstore.app.core.stores.LocalSessionStore
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardDisplayText
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.ToastCenter
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.YardSheet
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.studio.LocalStudioStore
import space.yardstore.app.features.you.YouOffersAPI
import space.yardstore.app.features.you.YouOffersSource

// Notifications on the device: permission (Android 13+ POST_NOTIFICATIONS), channels, the soft
// "Never miss a drop" / "Get delivery updates?" prompt, the one-time "Want offers & picks?" ask,
// tap routing. Mirrors `NotificationsPush.swift`. Sellers aren't asked here: Studio asks them by
// itself, with the system popup (features/studio/StudioNotifications.kt).
//
// Wiring (foundation, read-only for this package — the orchestrator adds these):
//
//   YardNotificationChannels.create(this)        // YardApp.onCreate (idempotent; also done by the host below)
//   YardPushNotifications()                      // inside RootView, below the store/router providers
//   YardPushCenter.handleTap(intent.getStringExtra(YardPushCenter.EXTRA_HREF))   // MainActivity, for notification taps
//
// Remote push: FCM (NotificationsRemotePush.kt). `YardPushCenter.install` (YardApp) unregisters the
// token before sign-out; `uploadTokenIfPossible` registers it on every sign-in and app start
// (POST /api/devices). See android/Docs/connect.md.

// region Permission

/** The notification permission, in iOS `UNAuthorizationStatus` terms. */
enum class NotificationsAuthorization { NotDetermined, Denied, Authorized }

/** What can still be done about notifications on this phone: [NotificationsAuthorization], with "denied" split by whether the system popup can come up again. */
enum class NotificationsStanding {
    /** On. */
    Allowed,
    /** Off, and the system popup hasn't been answered (Android 13+). */
    NeverAsked,
    /** Off: said no once. Android shows its popup one more time. */
    CanAskAgain,
    /**
     * Off, and as far as Yard can read only the system settings turn them on: said no twice, or Android
     * 12 and lower. A popup closed without an answer can read the same, so "Turn on" still tries it first.
     */
    SettingsOnly,
}

/** How the system popup (Android 13+) ended. */
internal enum class NotificationsPopupAnswer {
    Allowed,
    /** "Don't allow". */
    Refused,
    /** Closed without an answer (Back, a swipe, a tap outside it): nothing has changed, Android shows it again. */
    Closed,
    /** Nobody saw it: Android said no by itself, because it no longer shows its popup (said no twice). */
    NotShown;

    companion object {
        /**
         * Android's own "no" is back almost at once; a person has to see the popup first. Nothing but
         * the time tells the two apart.
         */
        const val AT_ONCE_MS = 1_000L

        /** [refusedBefore], [refusedNow]: [NotificationsPermission.deniedOnce] before and after, true between the first "no" and the second. */
        fun of(allowed: Boolean, refusedBefore: Boolean, refusedNow: Boolean, tookMs: Long): NotificationsPopupAnswer = when {
            allowed -> Allowed
            refusedBefore != refusedNow -> Refused
            !refusedBefore && tookMs in 0 until AT_ONCE_MS -> NotShown
            else -> Closed
        }
    }
}

/**
 * Asks shoppers for notification permission at good moments (never on launch): after the first
 * follow (automatic, via [YardPushNotifications]), after they set a drop reminder
 * ([didSetDropReminder], for the Drops screen) and after a successful order (`OrderConfirmationView`,
 * [YardPushCenter.PrimingReason.Order]). Once notifications are allowed, the same sheet asks once
 * ever about Offers & picks ([YardPushCenter.PrimingReason.Offers], after a follow that makes two or
 * more). For the You › Notifications screen: [status], [rememberNotificationsPermissionRequest] and
 * [openSystemSettings].
 *
 * Sellers get the system popup by itself, soon after the app opens, instead of that sheet
 * (`StudioNotificationsHost`): [standing] and [rememberNotificationsTurnOn] are theirs.
 */
object NotificationsPermission {
    /**
     * The current status. Android 12 and lower have no runtime permission: notifications are on
     * unless the shopper turned them off in Settings, so it is never [NotificationsAuthorization.NotDetermined] there.
     * Android 13+: [NotificationsAuthorization.NotDetermined] until the system prompt has been shown once by Yard,
     * or the shopper said no to one shown elsewhere (a drop reminder, live tracking: [deniedOnce]).
     */
    fun status(context: Context): NotificationsAuthorization {
        if (NotificationManagerCompat.from(context).areNotificationsEnabled()) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
            ) {
                return NotificationsAuthorization.Authorized
            }
        }
        if (lacksPermission(context) &&
            !YardPushCenter.prefs(context).getBoolean(YardPushCenter.REQUESTED_KEY, false) &&
            !deniedOnce(context)
        ) {
            return NotificationsAuthorization.NotDetermined
        }
        return NotificationsAuthorization.Denied
    }

    /** Android 13+, and the permission isn't given: there is a system popup to ask for. Android 12 and lower: never. */
    internal fun lacksPermission(context: Context): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED

    /**
     * Android 13+: true after the shopper said no to the system prompt once (the system then offers
     * a rationale), also when a screen other than the soft prompt showed it — those don't record
     * [YardPushCenter.REQUESTED_KEY]. Needs an Activity context; false without one.
     */
    internal fun deniedOnce(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return false
        var current: Context? = context
        while (current is ContextWrapper) {
            if (current is Activity) {
                return ActivityCompat.shouldShowRequestPermissionRationale(current, Manifest.permission.POST_NOTIFICATIONS)
            }
            current = current.baseContext
        }
        return false
    }

    /** [status], and for "denied" whether the system popup can still come up. Needs an Activity context, as [deniedOnce]. */
    fun standing(context: Context): NotificationsStanding = when (status(context)) {
        NotificationsAuthorization.Authorized -> NotificationsStanding.Allowed
        NotificationsAuthorization.NotDetermined -> NotificationsStanding.NeverAsked
        NotificationsAuthorization.Denied -> if (deniedOnce(context)) NotificationsStanding.CanAskAgain else NotificationsStanding.SettingsOnly
    }

    /** True while the system prompt has never been shown. */
    fun canAsk(context: Context): Boolean = status(context) == NotificationsAuthorization.NotDetermined

    /** Call after the shopper turns on a drop reminder: offers notifications if never asked. */
    fun didSetDropReminder(context: Context, dropName: String? = null) {
        YardPushCenter.offerPermission(context, YardPushCenter.PrimingReason.DropReminder(dropName))
    }

    /** Opens Yard's notification settings in the system Settings app (for "Turn on in Settings" when denied). */
    fun openSystemSettings(context: Context) {
        val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { context.startActivity(intent) }.onFailure {
            val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.fromParts("package", context.packageName, null))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            runCatching { context.startActivity(fallback) }
        }
    }
}

/**
 * iOS `NotificationsPermission.request()`: returns a function that shows the system prompt
 * (Android 13+, only while never asked) and reports whether notifications are allowed. On older
 * Android, or once already decided, it reports the current status without a prompt.
 *
 *   val requestNotifications = rememberNotificationsPermissionRequest { allowed -> … }
 *   YardButton("Turn on notifications") { requestNotifications() }
 */
@Composable
fun rememberNotificationsPermissionRequest(onResult: (Boolean) -> Unit = {}): () -> Unit {
    val context = LocalContext.current
    val currentOnResult by rememberUpdatedState(onResult)
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) YardNotificationChannels.create(context)
        currentOnResult(granted)
    }
    return remember(launcher) {
        {
            when (NotificationsPermission.status(context)) {
                NotificationsAuthorization.Authorized -> {
                    YardNotificationChannels.create(context)
                    currentOnResult(true)
                }
                NotificationsAuthorization.Denied -> currentOnResult(false)
                NotificationsAuthorization.NotDetermined -> {
                    YardPushCenter.prefs(context).edit { putBoolean(YardPushCenter.REQUESTED_KEY, true) }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        launcher.launch(Manifest.permission.POST_NOTIFICATIONS)
                    } else {
                        currentOnResult(true)
                    }
                }
            }
        }
    }
}

/**
 * Shows the system popup (Android 13+), whether it is the first time or the second one Android
 * allows, and says how it ended. Closed without an answer, it counts as never asked.
 */
@Composable
internal fun rememberNotificationsPopup(onAnswer: (NotificationsPopupAnswer) -> Unit): () -> Unit {
    val context = LocalContext.current
    val currentOnAnswer by rememberUpdatedState(onAnswer)
    // Kept while the popup is up, also when the activity is made again under it.
    var refusedBefore by rememberSaveable { mutableStateOf(false) }
    var shownAt by rememberSaveable { mutableLongStateOf(0L) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) YardNotificationChannels.create(context)
        val answer = NotificationsPopupAnswer.of(
            granted, refusedBefore, NotificationsPermission.deniedOnce(context), SystemClock.elapsedRealtime() - shownAt,
        )
        // Only now, not when it comes up: the app may be closed under the popup, with nothing answered.
        YardPushCenter.prefs(context).edit {
            putBoolean(YardPushCenter.REQUESTED_KEY, refusedBefore || answer != NotificationsPopupAnswer.Closed)
        }
        currentOnAnswer(answer)
    }
    return remember(launcher, context) {
        {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                refusedBefore = NotificationsPermission.deniedOnce(context)
                shownAt = SystemClock.elapsedRealtime()
                launcher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }
}

/**
 * "Turn on": the system popup while Android can still show it, else Yard's notification page in the
 * system settings. Android 13+ always tries the popup, because a popup that was only closed can't be
 * told from two refusals beforehand; the settings open when Android answers it by itself. [onAnswer]
 * runs after the popup; back from the settings, read [NotificationsPermission.standing] again.
 */
@Composable
fun rememberNotificationsTurnOn(onAnswer: (allowed: Boolean) -> Unit): () -> Unit {
    val context = LocalContext.current
    val currentOnAnswer by rememberUpdatedState(onAnswer)
    val popup = rememberNotificationsPopup { answer ->
        currentOnAnswer(answer == NotificationsPopupAnswer.Allowed)
        if (answer == NotificationsPopupAnswer.NotShown) NotificationsPermission.openSystemSettings(context)
    }
    return remember(popup, context) {
        {
            when {
                NotificationsPermission.standing(context) == NotificationsStanding.Allowed -> currentOnAnswer(true)
                NotificationsPermission.lacksPermission(context) -> popup()
                else -> NotificationsPermission.openSystemSettings(context)
            }
        }
    }
}

// endregion

// region Channels

/**
 * Yard's notification channels (Android 8+). Create once at launch with [create] (idempotent; cheap).
 * Other features post to these ids, e.g. the live-activity agent's ongoing order notification uses [ORDERS]:
 *
 *   NotificationCompat.Builder(context, YardNotificationChannels.ORDERS)
 *   NotificationCompat.Builder(context, YardNotificationChannels.idFor(category))   // server category
 */
object YardNotificationChannels {
    const val DROPS = "drops"
    const val ORDERS = "orders"
    const val MESSAGES = "messages"
    const val FOLLOWING = "following"
    const val WISHLIST = "wishlist"
    const val ACCOUNT = "account"
    const val GENERAL = "general"
    /**
     * Offers & picks: promotional pushes the shopper opted into (FCM `data.kind == "offers"`). Its own
     * channel, quieter than orders, so promos can be silenced apart from order updates.
     */
    const val OFFERS = "offers"
    /** Remote pushes from the website (FCM `android.notification.channel_id`). */
    const val UPDATES = "yard_updates"

    private data class Spec(val id: String, val name: String, val description: String, val importance: Int)

    private val specs = listOf(
        Spec(DROPS, "Drops", "When a drop from a brand you follow goes live, and your drop reminders.", NotificationManagerCompat.IMPORTANCE_HIGH),
        Spec(ORDERS, "Orders and delivery", "Order confirmations, shipping and delivery updates.", NotificationManagerCompat.IMPORTANCE_DEFAULT),
        Spec(MESSAGES, "Messages", "Replies from brands in your inbox.", NotificationManagerCompat.IMPORTANCE_HIGH),
        Spec(FOLLOWING, "Brands you follow", "News and chart moves from the brands you follow.", NotificationManagerCompat.IMPORTANCE_DEFAULT),
        Spec(WISHLIST, "Wishlist", "Price drops and restocks on pieces you saved.", NotificationManagerCompat.IMPORTANCE_DEFAULT),
        Spec(ACCOUNT, "Account", "Updates about your Yard account.", NotificationManagerCompat.IMPORTANCE_DEFAULT),
        Spec(
            OFFERS, "Offers & picks",
            "New from brands you follow, drops, price and stock alerts, weekly picks. At most 1 a day, only if you switched them on.",
            NotificationManagerCompat.IMPORTANCE_LOW,
        ),
        Spec(GENERAL, "Yard", "Everything else from Yard.", NotificationManagerCompat.IMPORTANCE_LOW),
        Spec(UPDATES, "Updates", "Order updates, replies from brands and drops, sent by Yard.", NotificationManagerCompat.IMPORTANCE_HIGH),
    )

    /** Creates (or updates the names of) every channel. Safe to call any number of times. */
    fun create(context: Context) {
        val channels = specs.map { spec ->
            NotificationChannelCompat.Builder(spec.id, spec.importance)
                .setName(spec.name)
                .setDescription(spec.description)
                .build()
        }
        NotificationManagerCompat.from(context).createNotificationChannelsCompat(channels)
    }

    /** The channel for a notification kind. */
    fun idFor(kind: ShopperNotificationKind): String = when (kind) {
        ShopperNotificationKind.Drop -> DROPS
        ShopperNotificationKind.Order -> ORDERS
        ShopperNotificationKind.Message -> MESSAGES
        ShopperNotificationKind.Follow -> FOLLOWING
        ShopperNotificationKind.Wishlist -> WISHLIST
        ShopperNotificationKind.Account -> ACCOUNT
        ShopperNotificationKind.Offers -> OFFERS
        ShopperNotificationKind.Other -> GENERAL
    }

    /** The channel for a server notification `category` ("drop_update", "new_message", …). */
    fun idFor(category: String): String = idFor(ShopperNotificationKind.from(category))
}

// endregion

// region Push center

/** Shared state between the system (taps, tokens) and Compose. Mirrors `YardPushCenter`. */
object YardPushCenter {
    /** Intent extra a notification's tap intent carries: the same-origin `href` to open. */
    const val EXTRA_HREF = "space.yardstore.app.push.href"

    internal const val PREFS = "yard.push"
    /** The FCM token. */
    internal const val TOKEN_KEY = "yard.push.token"
    /** Whether the signed-in account is a brand member ([studioCapable]), for a token that comes while the app is closed. */
    internal const val STUDIO_KEY = "yard.push.studio"
    /** When a seller was last asked for notifications: the system popup, or Studio's "Notifications are off" (epoch seconds). */
    internal const val STUDIO_ASKED_KEY = "yard.push.studioAskedAt"
    /** When the soft prompt was last dismissed with "Not now" (epoch seconds). */
    internal const val DECLINED_AT_KEY = "yard.push.softPromptDeclinedAt"
    /** How long "Not now" keeps the soft prompt away: 7 days, in seconds. */
    const val NOT_NOW_COOLDOWN_SECONDS: Long = 7 * 86_400
    /**
     * Whether Yard has shown the Android 13+ system prompt (Android can't tell "never asked" from
     * "denied"). Sellers' popup leaves it off when it is closed without an answer.
     */
    internal const val REQUESTED_KEY = "yard.push.permissionRequested"
    /** When the one-time Offers & picks prompt was shown (epoch seconds). It is never shown again. */
    internal const val OFFERS_ASKED_KEY = "yard.push.offersPromptAskedAt"
    /** When the Offers & picks prompt was answered "Not now" (epoch seconds): offers stay off, never asked again. */
    internal const val OFFERS_DECLINED_KEY = "yard.push.offersPromptDeclinedAt"
    /**
     * The Offers & picks prompt waits for a follow that leaves the shopper following this many brands
     * (their second follow), so it never comes with the first session's first tap.
     */
    const val OFFERS_MIN_FOLLOWS = 2

    sealed interface PrimingReason {
        data object Follow : PrimingReason
        data class DropReminder(val dropName: String?) : PrimingReason
        /** After a successful order (the order confirmation screen). */
        data object Order : PrimingReason
        /**
         * The one-time Offers & picks opt-in. Notifications are already allowed: "Yes" switches
         * `inApp.offers` on (`offersSource: "prompt"`), it never shows the system prompt.
         */
        data object Offers : PrimingReason

        /** The soft prompt's headline for this moment. */
        val title: String
            get() = when (this) {
                Follow -> "Never miss a drop"
                is DropReminder -> "Get your reminder"
                Order -> "Get delivery updates?"
                Offers -> "Want offers & picks?"
            }

        /** The soft prompt's message for this moment. */
        val message: String
            get() = when (this) {
                Follow ->
                    "Turn on notifications for drops from the brands you follow, order updates and replies from brands."
                is DropReminder ->
                    if (!dropName.isNullOrEmpty()) {
                        "Turn on notifications so we can tell you the moment $dropName drops, plus order updates and replies from brands."
                    } else {
                        "Turn on notifications so we can tell you the moment it drops, plus order updates and replies from brands."
                    }
                Order -> "We'll tell you when your order ships, when it's close, and when it arrives."
                // The server's rules (src/server/promos/rules.ts), stated plainly: opt-in, 1 a day and
                // 3 a week at most, quiet 22:00–08:00 Africa/Lagos, off again any time.
                Offers ->
                    "New from brands you follow, drops, price and stock alerts, weekly picks. At most 1 a day and 3 a week, never 10pm–8am Lagos time. Off unless you say yes; switch off any time in Settings."
            }

        /** The primary button. */
        val acceptTitle: String
            get() = when (this) {
                Follow, is DropReminder, Order -> "Turn on notifications"
                Offers -> "Yes, send them"
            }
    }

    /** This install's FCM token (null until Firebase gives one, or without Firebase). */
    var deviceToken: String? by mutableStateOf(null)
        internal set
    /** A notification href the user tapped, waiting for the UI to route it. */
    var pendingHref: String? by mutableStateOf(null)
    /** The soft prompt shown before the system one. */
    var primingReason: PrimingReason? by mutableStateOf(null)
        private set

    internal fun prefs(context: Context): SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    // Tokens

    /** Keeps a new FCM token (`YardMessagingService.onNewToken`). */
    fun didRegister(context: Context, token: String) {
        if (token != deviceToken) {
            deviceToken = token
            prefs(context).edit { putString(TOKEN_KEY, token) }
        }
    }

    internal fun restoreToken(context: Context) {
        deviceToken = prefs(context).getString(TOKEN_KEY, null)
    }

    /** Whether the signed-in account is a brand member, kept for the next start ([studioCapable]). */
    fun setStudioCapable(context: Context, capable: Boolean) {
        studioCapable = capable
        val p = prefs(context)
        if (p.getBoolean(STUDIO_KEY, false) != capable) p.edit { putBoolean(STUDIO_KEY, capable) }
    }

    /**
     * Registers this device for push with the signed-in account (POST /api/devices). Runs on every
     * sign-in and on app start while signed in. Asks Firebase for the token when none is stored;
     * no Firebase → nothing to do. Never throws.
     */
    suspend fun uploadTokenIfPossible(context: Context) {
        val token = deviceToken
            ?: YardFirebase.currentToken(context)?.also { didRegister(context, it) }
        if (token == null) {
            studioUnregistered = studioCapable
            return
        }
        upload(token)
    }

    /**
     * True while the signed-in account is a brand member: registrations send `studio: true` so this
     * device also gets Studio pushes (set by the root from `shopper.brands`, [setStudioCapable]). Kept
     * across starts: Firebase can hand over a new token while the app is closed, and a new token
     * registered without `studio` gets no Studio pushes until the app is opened again.
     */
    @Volatile
    var studioCapable: Boolean = false
        internal set

    /** True after a seller's phone couldn't be registered (no token yet, offline): tried again when the app comes back to the front. */
    @Volatile
    internal var studioUnregistered: Boolean = false
        private set

    /** True while the signed-in account is a seller Studio asks with the system popup: no soft prompt then. */
    var studioAsks: Boolean = false
        internal set

    /** POST /api/devices; failures (signed out → 401, offline) are ignored and retried next time. */
    internal suspend fun upload(token: String) {
        val studio = studioCapable
        try {
            PushDevicesAPI.register(token, studio = if (studio) true else null)
            studioUnregistered = false
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            studioUnregistered = studio
        }
    }

    /** DELETE /api/devices { token } — called before sign-out (best effort, never throws). */
    suspend fun unregisterBeforeSignOut() {
        studioUnregistered = false
        val token = deviceToken ?: return
        try {
            PushDevicesAPI.unregister(token)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }

    /** App start (YardApp): restores the token and unregisters it before every sign-out. */
    fun install(context: Context, session: SessionStore) {
        restoreToken(context)
        studioCapable = prefs(context).getBoolean(STUDIO_KEY, false)
        hookSignOut(session)
    }

    internal fun hookSignOut(session: SessionStore) {
        session.addBeforeSignOutListener { unregisterBeforeSignOut() }
    }

    // Soft prompt

    /**
     * Offers notifications (soft prompt, then the system one) if the system has never asked and the
     * shopper didn't say "Not now" in the last 7 days. Never to a seller: they get the system popup
     * by itself ([studioAsks]).
     */
    fun offerPermission(context: Context, reason: PrimingReason) {
        if (studioAsks) return
        val declinedAt = prefs(context).getLong(DECLINED_AT_KEY, 0L)
        val now = System.currentTimeMillis() / 1000
        if (!shouldOffer(NotificationsPermission.status(context), declinedAt, now)) return
        primingReason = reason
    }

    /**
     * The soft prompt's rule, for every reason: only while the system prompt has never been shown
     * (allowed or denied → never), and not within 7 days of "Not now". Times are epoch seconds;
     * [declinedAtSeconds] is 0 when never declined.
     */
    fun shouldOffer(status: NotificationsAuthorization, declinedAtSeconds: Long, nowSeconds: Long): Boolean {
        if (status != NotificationsAuthorization.NotDetermined) return false
        if (declinedAtSeconds > 0 && nowSeconds - declinedAtSeconds < NOT_NOW_COOLDOWN_SECONDS) return false
        return true
    }

    /**
     * "Turn on" / "Yes": closes the soft prompt. The caller shows the system prompt, or for
     * [PrimingReason.Offers] switches offers on ([acceptOffers]).
     */
    fun acceptPriming() {
        primingReason = null
    }

    /**
     * "Not now" (or the sheet dismissed). Notifications: asked again after 7 days at the next moment.
     * Offers & picks: the decline is recorded and it is never asked again.
     */
    fun declinePriming(context: Context) {
        val reason = primingReason
        primingReason = null
        val now = System.currentTimeMillis() / 1000
        if (reason == PrimingReason.Offers) {
            prefs(context).edit { putLong(OFFERS_DECLINED_KEY, now) }
            return
        }
        prefs(context).edit { putLong(DECLINED_AT_KEY, now) }
    }

    // Offers & picks prompt

    /**
     * The Offers & picks prompt's rule (pure): once ever, never while offers are already on, only after
     * a follow that leaves [OFFERS_MIN_FOLLOWS] or more followed brands, and only when notifications
     * are allowed. Never asked, or denied → nothing: that's the notifications prompt's job
     * ([shouldOffer]), and a "no" there is final.
     */
    fun shouldOfferOffers(status: NotificationsAuthorization, followedCount: Int, alreadyAsked: Boolean, offersOn: Boolean): Boolean {
        if (alreadyAsked || offersOn) return false
        if (followedCount < OFFERS_MIN_FOLLOWS) return false
        return status == NotificationsAuthorization.Authorized
    }

    /** True once this install has shown the Offers & picks prompt (or recorded a "Not now"). */
    internal fun offersAsked(context: Context): Boolean {
        val p = prefs(context)
        return p.getLong(OFFERS_ASKED_KEY, 0L) > 0 || p.getLong(OFFERS_DECLINED_KEY, 0L) > 0
    }

    /** The server's `inApp.offers`, or null when it can't be read (offline, signed out). */
    private suspend fun serverOffersOn(): Boolean? = try {
        YouOffersAPI.preferences().inApp.offers == true
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    /**
     * After a follow tap: asks once ever whether to switch on Offers & picks, when notifications are
     * already allowed (the system prompt was answered yes, by the first follow's soft prompt or any
     * other moment), the shopper now follows [followedCount] ≥ [OFFERS_MIN_FOLLOWS] brands, and offers
     * are still off on the server ([offersOn]; on from Settings, the website or another phone →
     * nothing to ask, and it is never asked). Offline or signed out: nothing happens and a later
     * follow tries again. Call on the main thread.
     */
    suspend fun offerOffers(
        context: Context,
        followedCount: Int,
        isSignedIn: Boolean,
        offersOn: suspend () -> Boolean? = { serverOffersOn() },
    ) {
        if (!isSignedIn) return
        val status = NotificationsPermission.status(context)
        if (!shouldOfferOffers(status, followedCount, offersAsked(context), offersOn = false)) return
        val on = offersOn() ?: return
        val now = System.currentTimeMillis() / 1000
        if (on) {
            prefs(context).edit { putLong(OFFERS_ASKED_KEY, now) }
            return
        }
        // Re-checked after the request: another follow may have asked in the meantime.
        if (primingReason != null || !shouldOfferOffers(status, followedCount, offersAsked(context), on)) return
        prefs(context).edit { putLong(OFFERS_ASKED_KEY, now) }
        primingReason = PrimingReason.Offers
    }

    /**
     * "Yes" on Offers & picks: `PATCH { inApp: { offers: true }, offersSource: "prompt" }`, then a toast
     * saying how it went. [switchOn] is the request (tests replace it).
     */
    suspend fun acceptOffers(
        toast: ToastCenter,
        switchOn: suspend () -> Unit = { YouOffersAPI.set(true, YouOffersSource.Prompt) },
    ) {
        try {
            switchOn()
            toast.show("Offers & picks on. Switch them off any time in Settings.", Toast.Style.Success)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e is APIError && e.isCancelled) return
            toast.show("Offers & picks weren't switched on. Try again in Settings › Notifications.", Toast.Style.Error)
        }
    }

    // Taps

    /**
     * Records a tapped notification's destination (from its tap intent's [EXTRA_HREF]). No href →
     * the notifications list. Pushes carry it as FCM `data.url` (see [YardPushMessage]).
     */
    fun handleTap(href: String?) {
        pendingHref = if (!href.isNullOrEmpty()) href else "/notifications"
    }
}

// endregion

// region Root host

/**
 * Notification wiring for the root (iOS `.yardPushNotifications()`): creates the channels, uploads
 * the token on sign-in (and for a seller again once notifications are turned on, or when that failed),
 * offers notifications after the first follow, routes tapped notifications, and hosts the soft prompt.
 * Compose it once, inside `RootView` below the store/router providers.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun YardPushNotifications() {
    val context = LocalContext.current
    val router = LocalRouter.current
    val follows = LocalFollowStore.current
    val session = LocalSessionStore.current
    val toast = LocalToastCenter.current
    val center = YardPushCenter
    // Outlives the prompt sheet: "Yes" on Offers & picks saves after the sheet has gone.
    val hostScope = rememberCoroutineScope()

    LaunchedEffect(Unit) {
        withContext(Dispatchers.IO) {
            YardNotificationChannels.create(context)
            center.restoreToken(context)
        }
    }

    // Re-register when the account changes, and when it becomes a brand member (studio: true).
    // A seller's phone registers once more when notifications go on: right then, not at the next start.
    val isBrandMember = session.shopper?.brands?.isNotEmpty() == true
    val turnedOn = LocalStudioStore.current.notifications.turnedOn
    LaunchedEffect(session.shopper?.id ?: "signed-out", isBrandMember, if (isBrandMember) turnedOn else 0) {
        // Not before the session is known: "signed out" while connecting would forget the kept answer.
        if (session.hasLoaded || session.isSignedIn) center.setStudioCapable(context, isBrandMember)
        if (session.isSignedIn) center.uploadTokenIfPossible(context)
    }
    // Back in the app after that failed (no network): a seller's phone tries again.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        if (session.isSignedIn && center.studioUnregistered) hostScope.launch { center.uploadTokenIfPossible(context) }
    }

    // A tap on Follow inserts exactly one id after the list has loaded; a load happens while
    // `isLoading` is true (the previous emission), so it never counts as a follow.
    LaunchedEffect(follows) {
        data class FollowSnapshot(val ids: Set<String>, val isLoading: Boolean, val hasLoaded: Boolean)
        var previous: FollowSnapshot? = null
        snapshotFlow { FollowSnapshot(follows.followedIds, follows.isLoading, follows.hasLoaded) }.collect { current ->
            val old = previous
            previous = current
            if (old == null || !old.hasLoaded || old.isLoading || current.isLoading) return@collect
            if (current.ids.size == old.ids.size + 1 && current.ids.containsAll(old.ids)) {
                center.offerPermission(context, YardPushCenter.PrimingReason.Follow)
                // Notifications already allowed: the one-time Offers & picks ask (two or more
                // follows). The two never both show: one needs "never asked", the other "allowed".
                launch { center.offerOffers(context, current.ids.size, session.isSignedIn) }
            }
        }
    }

    val activity = LocalActivityCenter.current
    val pendingHref = center.pendingHref
    LaunchedEffect(pendingHref) {
        val href = pendingHref ?: return@LaunchedEffect
        center.pendingHref = null
        if (href == "/notifications") {
            router.show(Route.Notifications, AppTab.You)
            return@LaunchedEffect
        }
        val route = NotificationsRouting.route(href)
        (route as? Route.Product)?.let { activity?.trail?.linkedTo(it.slug) }
        when (route) {
            null -> router.show(Route.Notifications, AppTab.You)
            is Route.Order, Route.Orders, is Route.Conversation, is Route.YardSupport, Route.Inbox, Route.MyDrops, Route.Notifications ->
                router.show(route, AppTab.You)
            else -> router.show(route, AppTab.Home)
        }
    }

    val requestPermission = rememberNotificationsPermissionRequest()
    val reason = center.primingReason
    if (reason != null && router.sheet == null) {
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        val scope = rememberCoroutineScope()
        fun close(then: () -> Unit) {
            scope.launch { sheetState.hide() }.invokeOnCompletion { then() }
        }
        YardSheet(
            onDismissRequest = { center.declinePriming(context) },
            sheetState = sheetState,
        ) {
            NotificationsPrimingSheet(
                reason = reason,
                onAccept = {
                    close {
                        center.acceptPriming()
                        if (reason == YardPushCenter.PrimingReason.Offers) {
                            hostScope.launch { center.acceptOffers(toast) }
                        } else {
                            requestPermission()
                        }
                    }
                },
                onDecline = { close { center.declinePriming(context) } },
            )
        }
    }
}

// endregion

// region Soft prompt

/**
 * "Never miss a drop" / "Get delivery updates?" — shown right after the first follow, a drop
 * reminder or a successful order, before the system prompt, so the one-time system dialog appears
 * when it makes sense. Also the one-time "Want offers & picks?" ask ([YardPushCenter.PrimingReason.Offers]).
 */
@Composable
private fun NotificationsPrimingSheet(
    reason: YardPushCenter.PrimingReason,
    onAccept: () -> Unit,
    onDecline: () -> Unit,
) {
    val title = reason.title
    val message = reason.message
    val isOffers = reason == YardPushCenter.PrimingReason.Offers

    Column(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = Spacing.gutter)
            .padding(bottom = Spacing.l),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Spacing.l),
    ) {
        Box(
            Modifier
                .padding(top = Spacing.xl)
                .size(72.dp)
                .background(Color.yard.acid, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                if (isOffers) Icons.Outlined.AutoAwesome else Icons.Outlined.NotificationsActive,
                contentDescription = null,
                tint = Color.yard.onAcid,
                modifier = Modifier.size(32.dp),
            )
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
            YardDisplayText(title, size = 34.sp, color = Color.yard.ink, textAlign = TextAlign.Center)
            Text(message, style = YardFonts.body, color = Color.yard.ink2, textAlign = TextAlign.Center)
        }
        Spacer(Modifier.height(Spacing.s))
        Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
            YardButton(
                reason.acceptTitle,
                icon = if (isOffers) Icons.Outlined.Check else Icons.Outlined.Notifications,
                style = YardButtonStyle.Primary,
                onClick = onAccept,
            )
            YardButton("Not now", style = YardButtonStyle.Ghost, onClick = onDecline)
        }
    }
}

@Preview(name = "Push soft prompt — dark")
@Composable
private fun PrimingDarkPreview() = YardPreview(darkTheme = true) {
    NotificationsPrimingSheet(reason = YardPushCenter.PrimingReason.Follow, onAccept = {}, onDecline = {})
}

@Preview(name = "Push soft prompt — light")
@Composable
private fun PrimingLightPreview() = YardPreview(darkTheme = false) {
    NotificationsPrimingSheet(reason = YardPushCenter.PrimingReason.DropReminder("Night Shift"), onAccept = {}, onDecline = {})
}

@Preview(name = "Push soft prompt, order — dark")
@Composable
private fun PrimingOrderDarkPreview() = YardPreview(darkTheme = true) {
    NotificationsPrimingSheet(reason = YardPushCenter.PrimingReason.Order, onAccept = {}, onDecline = {})
}

@Preview(name = "Offers & picks prompt — dark")
@Composable
private fun PrimingOffersDarkPreview() = YardPreview(darkTheme = true) {
    NotificationsPrimingSheet(reason = YardPushCenter.PrimingReason.Offers, onAccept = {}, onDecline = {})
}

@Preview(name = "Offers & picks prompt — light")
@Composable
private fun PrimingOffersLightPreview() = YardPreview(darkTheme = false) {
    NotificationsPrimingSheet(reason = YardPushCenter.PrimingReason.Offers, onAccept = {}, onDecline = {})
}

// endregion
