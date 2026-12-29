package space.yardstore.app.features.studio

import android.content.Context
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.core.content.edit
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.delay
import space.yardstore.app.core.models.BrandMember
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardIcons
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonSize
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.notifications.NotificationsPermission
import space.yardstore.app.features.notifications.NotificationsPopupAnswer
import space.yardstore.app.features.notifications.NotificationsStanding
import space.yardstore.app.features.notifications.YardPushCenter
import space.yardstore.app.features.notifications.rememberNotificationsPopup
import space.yardstore.app.features.notifications.rememberNotificationsTurnOn

// Sellers are asked for notifications where they are, never sent looking for a setting: the system
// popup by itself soon after the app opens (Studio and shopping), "Notifications are off" in Studio
// for someone who said no before, and a banner on Home and Orders while they stay off.
// StudioNotificationsHost is composed once, by RootView.

// region The rule

/** The Studio pushes there are (the server's `TOPIC_ROLES`, src/server/push/studio.ts). */
enum class StudioPushTopic {
    Orders, Messages, LowStock, Payouts;

    companion object {
        /** What each role may do, as far as pushes go (src/lib/permissions.ts), until the brand session says it itself. */
        private val rolePermissions = mapOf(
            "owner" to listOf("orders.fulfil", "inbox.read", "content.publish"),
            "admin" to listOf("orders.fulfil", "inbox.read", "content.publish"),
            "designer" to listOf("inbox.read", "content.publish"),
            "fulfilment" to listOf("orders.fulfil", "inbox.read"),
            "finance" to listOf("inbox.read"),
        )

        /**
         * The pushes a member with [role] gets, by the brand session's [permissions] once it is open.
         * None for a viewer, who only looks and isn't asked (their message pushes go by the switch in
         * Me), and none for Yard setup, which the server leaves out.
         */
        fun of(role: String?, permissions: List<String>? = null): Set<StudioPushTopic> {
            if (role == null || role == "viewer" || role == "yard_setup") return emptySet()
            val may = permissions?.ifEmpty { null } ?: rolePermissions[role].orEmpty()
            return buildSet {
                if ("orders.fulfil" in may) add(Orders)
                if ("inbox.read" in may) add(Messages)
                if ("content.publish" in may || "orders.fulfil" in may) add(LowStock)
                if (BrandMember.seesPayouts(role)) add(Payouts)
            }
        }
    }
}

/** When Studio asks for notifications, and how (pure, unit-tested). Times are epoch seconds, 0 = never. */
object StudioNotificationsRule {
    enum class Step {
        /** The system's own popup, with no sheet of ours before it. */
        SystemPopup,
        /** "Notifications are off". */
        Alert,
        Nothing,
    }

    /** What the top of Studio Home has room for: one banner at a time. */
    enum class Banner { Notifications, Courier, None }

    /** Asked in the last 7 days, whichever way. A time ahead of now (the clock was set back) doesn't count. */
    fun askedLately(askedAt: Long, now: Long): Boolean =
        askedAt > 0 && now - askedAt in 0 until YardPushCenter.NOT_NOW_COOLDOWN_SECONDS

    /**
     * [standing] null: not read yet. [getsPushes]: the server sends this person at least one kind.
     * [inTheWay]: a sheet, a dialog, checkout, a first-run screen, typing…; the caller asks again once it is gone.
     */
    fun step(
        standing: NotificationsStanding?,
        canOpenStudio: Boolean,
        getsPushes: Boolean,
        studioOnScreen: Boolean,
        askedAt: Long,
        now: Long,
        inTheWay: Boolean,
    ): Step {
        if (!canOpenStudio || !getsPushes || inTheWay || askedLately(askedAt, now)) return Step.Nothing
        if (standing == NotificationsStanding.NeverAsked) return Step.SystemPopup
        return if (alertHolds(standing, getsPushes, studioOnScreen)) Step.Alert else Step.Nothing
    }

    /**
     * What "Notifications are off" says is true. It closes by itself when it stops being: turned on in
     * the settings, or Studio went away under it (the session ended), so it never waits for whoever signs in next.
     */
    fun alertHolds(standing: NotificationsStanding?, getsPushes: Boolean, studioOnScreen: Boolean): Boolean =
        getsPushes && studioOnScreen && (standing == NotificationsStanding.CanAskAgain || standing == NotificationsStanding.SettingsOnly)

    /**
     * Notifications first, courier pickup when that one is gone or [closed]. Nothing while the
     * phone's answer is being read, or while the system popup is about to come up by itself.
     */
    fun banner(standing: NotificationsStanding?, getsPushes: Boolean, closed: Boolean, askedAt: Long, now: Long): Banner = when {
        !getsPushes || closed || standing == NotificationsStanding.Allowed -> Banner.Courier
        standing == null -> Banner.None
        standing == NotificationsStanding.NeverAsked && !askedLately(askedAt, now) -> Banner.None
        else -> Banner.Notifications
    }
}

/** The words, by what the person really gets. */
object StudioNotificationsCopy {
    const val ALERT_TITLE = "Notifications are off"

    fun banner(topics: Set<StudioPushTopic>): String {
        val missed = when {
            StudioPushTopic.Orders in topics -> "an order"
            StudioPushTopic.Messages in topics && StudioPushTopic.Payouts in topics -> "a message or payout"
            StudioPushTopic.Messages in topics -> "a message"
            StudioPushTopic.Payouts in topics -> "a payout"
            else -> "a low stock alert"
        }
        return "Turn on notifications so you never miss $missed."
    }

    fun alert(topics: Set<StudioPushTopic>): String {
        val missed = when {
            StudioPushTopic.Orders in topics -> "new orders"
            StudioPushTopic.Messages in topics && StudioPushTopic.Payouts in topics -> "new messages or payouts"
            StudioPushTopic.Messages in topics -> "new messages"
            StudioPushTopic.Payouts in topics -> "payouts"
            else -> "low stock"
        }
        return "You won't hear about $missed until they're on. It's one switch."
    }
}

// endregion

// region What the phone says

/**
 * Notifications on this phone as Studio's popup, alert, banner and Me see them, so that they change
 * together (`StudioStore.notifications`). [read] runs whenever the app or its window comes back to the front.
 */
class StudioNotificationsState {
    /** null until it is read. */
    var standing: NotificationsStanding? by mutableStateOf(null)
        private set
    /** When a seller was last asked on this phone (epoch seconds, 0 = never). */
    var askedAt: Long by mutableLongStateOf(0L)
        private set
    /** The banner was closed: gone until the app starts again. */
    var bannerClosed: Boolean by mutableStateOf(false)
        private set
    /** How often notifications went from off to on while the app ran: the phone registers again (`YardPushNotifications`). */
    var turnedOn: Int by mutableIntStateOf(0)
        private set

    /** Needs an Activity context ([NotificationsPermission.standing]). */
    fun read(context: Context) {
        val before = standing
        val current = NotificationsPermission.standing(context)
        askedAt = YardPushCenter.prefs(context).getLong(YardPushCenter.STUDIO_ASKED_KEY, 0L)
        standing = current
        if (before == null || before == current) return
        // Said no just now, wherever the popup came from (a drop reminder asks too): 7 days of quiet.
        if (current == NotificationsStanding.Allowed) turnedOn += 1 else asked(context)
    }

    /** Asked now: the next time is 7 days away. */
    fun asked(context: Context, now: Long = nowSeconds()) {
        YardPushCenter.prefs(context).edit { putLong(YardPushCenter.STUDIO_ASKED_KEY, now) }
        askedAt = now
    }

    /** The system popup is about to come up: kept at once, in case the app is closed under it. What shows waits for the answer. */
    fun asking(context: Context) {
        YardPushCenter.prefs(context).edit { putLong(YardPushCenter.STUDIO_ASKED_KEY, nowSeconds()) }
    }

    fun closeBanner() {
        bannerClosed = true
    }

    companion object {
        fun nowSeconds(): Long = System.currentTimeMillis() / 1000
    }
}

/** The open store's notifications, read again each time the app comes back to the front (from the popup, from the settings). */
@Composable
internal fun studioNotifications(): StudioNotificationsState {
    val context = LocalContext.current
    val state = LocalStudioStore.current.notifications
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { state.read(context) }
    return state
}

/** "Turn on", for the banner, the alert and Me: the system popup while it can come up, else the system settings. */
@Composable
internal fun rememberStudioTurnOn(): () -> Unit {
    val context = LocalContext.current
    val state = LocalStudioStore.current.notifications
    return rememberNotificationsTurnOn { allowed ->
        state.read(context)
        if (!allowed) state.asked(context)
    }
}

// endregion

// region The ask

/** How long the screen in front must have been left alone before anything is asked. */
internal const val STUDIO_ASK_SETTLE_MS = 1_500L

/**
 * Asks a seller for notifications by itself ([StudioNotificationsRule]): the system popup when it has
 * never been answered, in Studio and while shopping; "Notifications are off" in Studio when it has.
 * [covered]: the shell shows something over the screen. Sheets, dialogs and system prompts are seen
 * here (they take the window's focus), and so is the keyboard. [place]: the screen in front; moving
 * on starts the wait again. Compose it once, in the root, below the stores.
 */
@Composable
fun StudioNotificationsHost(covered: () -> Boolean, place: () -> Any?) {
    val context = LocalContext.current
    val studio = LocalStudioStore.current
    val state = studioNotifications()
    val center = YardPushCenter
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val window = LocalWindowInfo.current
    val focused = window.isWindowFocused
    // Settings beside the app (split screen) never pause it: a tap back into it does this.
    LaunchedEffect(focused) { if (focused) state.read(context) }
    var returns by remember { mutableIntStateOf(0) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { returns += 1 }

    val canOpen = studio.canOpenStudio
    val asksAnywhere = canOpen && studio.anyPushTopics.isNotEmpty()
    // The shopper sheet ("Never miss a drop") leaves these accounts to the system popup.
    DisposableEffect(asksAnywhere) {
        center.studioAsks = asksAnywhere
        onDispose { center.studioAsks = false }
    }

    val onScreen = studio.isStudio
    val topics = if (onScreen) studio.pushTopics else studio.anyPushTopics
    val ime = WindowInsets.ime
    val density = LocalDensity.current
    val typing by remember(ime, density) { derivedStateOf { ime.getBottom(density) > 0 } }
    val isCovered = covered()
    val inTheWay = isCovered || typing || !focused || center.primingReason != null

    var showsAlert by rememberSaveable { mutableStateOf(false) }
    val popup = rememberNotificationsPopup { answer ->
        state.read(context)
        if (answer != NotificationsPopupAnswer.Allowed) state.asked(context)
    }
    val turnOn = rememberStudioTurnOn()

    fun step() = StudioNotificationsRule.step(
        state.standing, canOpen, topics.isNotEmpty(), onScreen, state.askedAt, StudioNotificationsState.nowSeconds(), inTheWay,
    )
    LaunchedEffect(state.standing, state.askedAt, canOpen, topics.isNotEmpty(), onScreen, inTheWay, place(), returns) {
        if (step() == StudioNotificationsRule.Step.Nothing) return@LaunchedEffect
        delay(STUDIO_ASK_SETTLE_MS)
        // Left meanwhile, or something just opened: coming back starts this again.
        if (!lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) || !window.isWindowFocused) return@LaunchedEffect
        when (step()) {
            StudioNotificationsRule.Step.SystemPopup -> {
                state.asking(context)
                popup()
            }
            StudioNotificationsRule.Step.Alert -> {
                showsAlert = true
                state.asked(context)
            }
            StudioNotificationsRule.Step.Nothing -> Unit
        }
    }

    val alertHolds = StudioNotificationsRule.alertHolds(state.standing, topics.isNotEmpty(), onScreen)
    LaunchedEffect(alertHolds) { if (!alertHolds) showsAlert = false }
    if (showsAlert && alertHolds && !isCovered) {
        StudioNotificationsAlert(
            topics,
            onTurnOn = {
                showsAlert = false
                turnOn()
            },
            onNotNow = { showsAlert = false },
        )
    }
}

/** "Notifications are off", in the app's own dialog. */
@Composable
internal fun StudioNotificationsAlert(topics: Set<StudioPushTopic>, onTurnOn: () -> Unit, onNotNow: () -> Unit) {
    AlertDialog(
        onDismissRequest = onNotNow,
        containerColor = Color.yard.surface,
        titleContentColor = Color.yard.ink,
        textContentColor = Color.yard.ink2,
        title = { Text(StudioNotificationsCopy.ALERT_TITLE, style = YardFonts.headline) },
        text = { Text(StudioNotificationsCopy.alert(topics), style = YardFonts.callout) },
        confirmButton = {
            TextButton(onClick = onTurnOn) { Text("Turn on", style = YardFonts.bodyEmphasis, color = Color.yard.ink) }
        },
        dismissButton = {
            TextButton(onClick = onNotNow) { Text("Not now", style = YardFonts.body, color = Color.yard.ink) }
        },
    )
}

// endregion

// region Banner and card

/** Which banner Studio has room for now ([StudioNotificationsRule.banner]). */
@Composable
private fun studioBanner(): StudioNotificationsRule.Banner {
    val studio = LocalStudioStore.current
    val state = studioNotifications()
    return StudioNotificationsRule.banner(
        state.standing, studio.pushTopics.isNotEmpty(), state.bannerClosed, state.askedAt, StudioNotificationsState.nowSeconds(),
    )
}

/** The top of Studio Home: "Turn on notifications…" while they're off, else courier pickup ([StudioCourierReadyBanner]). */
@Composable
internal fun StudioHomeBanner(modifier: Modifier = Modifier, onCourierPickup: () -> Unit) {
    when (studioBanner()) {
        StudioNotificationsRule.Banner.Notifications -> StudioNotificationsBannerCard(modifier)
        StudioNotificationsRule.Banner.Courier -> StudioCourierReadyBanner(modifier, onOpen = onCourierPickup)
        StudioNotificationsRule.Banner.None -> Unit
    }
}

/** The top of Studio Orders: the notifications banner, while they're off. */
@Composable
internal fun StudioNotificationsBanner(modifier: Modifier = Modifier) {
    if (studioBanner() == StudioNotificationsRule.Banner.Notifications) StudioNotificationsBannerCard(modifier)
}

@Composable
private fun StudioNotificationsBannerCard(modifier: Modifier) {
    val studio = LocalStudioStore.current
    StudioBannerCard(
        icon = YardIcons.Bell,
        title = StudioNotificationsCopy.banner(studio.pushTopics),
        action = "Turn on",
        modifier = modifier,
        onOpen = rememberStudioTurnOn(),
        onDismiss = { studio.notifications.closeBanner() },
    )
}

/** Me › Notifications while they're off for the app: says so, with the same "Turn on" as the banner. */
@Composable
internal fun StudioNotificationsOffCard() {
    val standing = studioNotifications().standing
    if (standing == null || standing == NotificationsStanding.Allowed) return
    val turnOn = rememberStudioTurnOn()
    Column(Modifier.fillMaxWidth().padding(Spacing.l), verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
        Text("Notifications are off for Yard on this phone.", style = YardFonts.bodyEmphasis, color = Color.yard.ink)
        YardButton("Turn on", icon = YardIcons.BellRinging, style = YardButtonStyle.Primary, size = YardButtonSize.Medium, onClick = turnOn)
    }
}

// endregion
