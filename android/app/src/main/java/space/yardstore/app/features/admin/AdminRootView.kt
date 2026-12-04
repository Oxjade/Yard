package space.yardstore.app.features.admin

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountBalanceWallet
import androidx.compose.material.icons.filled.FactCheck
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.ManageAccounts
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.SupportAgent
import androidx.compose.material.icons.outlined.AccountBalanceWallet
import androidx.compose.material.icons.outlined.FactCheck
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.ManageAccounts
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.SupportAgent
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import kotlinx.coroutines.launch
import space.yardstore.app.core.WebPages
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.glassBackdropSource
import space.yardstore.app.designsystem.or
import space.yardstore.app.designsystem.rememberGlassBackdrop
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.YardFloatingTabBar
import space.yardstore.app.designsystem.components.YardSheet
import space.yardstore.app.designsystem.components.YardSheetHeader
import space.yardstore.app.designsystem.components.adaptiveContentWidth
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.studio.StudioTextField
import kotlin.coroutines.cancellation.CancellationException

// region Navigation

/** A screen pushed on an Admin tab. */
sealed interface AdminRoute {
    data object Onboard : AdminRoute
    data object FromWebsite : AdminRoute
    data object ByHand : AdminRoute
    data object FoundingBrands : AdminRoute
    /** The claim link screen; [url] and [sentTo] when a link was just issued (the URL is shown only then). */
    data class ClaimLink(val brandId: String, val url: String? = null, val sentTo: String? = null) : AdminRoute
    data object Payouts : AdminRoute
    data class Payout(val id: String) : AdminRoute
    data object BrandReview : AdminRoute
    data object Support : AdminRoute
    data class SupportThread(val id: String) : AdminRoute
    data object Users : AdminRoute
    data class User(val id: String) : AdminRoute
}

/** Admin's tabs in the floating bar: Home, up to three of the role's queues, Me. Never a Studio or Shop item. */
enum class AdminTab(val title: String, val page: AdminPage?) {
    Home("Home", null),
    Payouts("Payouts", AdminPage.Payouts),
    Review("Brand review", AdminPage.BrandReview),
    Support("Support", AdminPage.Support),
    Users("Users", AdminPage.Users),
    Me("Me", null),
    ;

    /** Outlined, and filled when selected. */
    fun icon(selected: Boolean): ImageVector = when (this) {
        Home -> if (selected) Icons.Filled.Home else Icons.Outlined.Home
        Payouts -> if (selected) Icons.Filled.AccountBalanceWallet else Icons.Outlined.AccountBalanceWallet
        Review -> if (selected) Icons.Filled.FactCheck else Icons.Outlined.FactCheck
        Support -> if (selected) Icons.Filled.SupportAgent else Icons.Outlined.SupportAgent
        Users -> if (selected) Icons.Filled.ManageAccounts else Icons.Outlined.ManageAccounts
        Me -> if (selected) Icons.Filled.Person else Icons.Outlined.Person
    }
}

/** The pure rules behind Admin's shell (unit-tested). */
object AdminTabs {
    private val queueTabs = listOf(AdminTab.Payouts, AdminTab.Review, AdminTab.Support, AdminTab.Users)

    /** Home, the first three of Payouts, Review, Support and Users the role has, then Me (at most five). */
    fun forPages(pages: List<AdminPage>): List<AdminTab> =
        listOf(AdminTab.Home) + queueTabs.filter { it.page in pages }.take(3) + AdminTab.Me

    /** The tab that is [page]'s own root, when the role's bar has one. */
    fun tabFor(page: AdminPage, tabs: List<AdminTab>): AdminTab? = tabs.firstOrNull { it.page == page }

    /** The bar's count on [tab] (0 hides it): Payouts, Review and Support only. */
    fun badge(tab: AdminTab, queues: AdminQueueSnapshot?): Int = when (tab) {
        AdminTab.Payouts -> queues?.payoutsWaiting
        AdminTab.Review -> queues?.brandsWaiting
        AdminTab.Support -> queues?.supportUnread
        else -> null
    } ?: 0

    /**
     * Light status-bar icons: always in the dark theme; in the light theme only while Home's violet
     * hero is behind the status bar (dark icons once it scrolls away, on other tabs and pushed screens).
     */
    fun lightStatusIcons(dark: Boolean, homeVisible: Boolean, heroUnderStatusBar: Boolean): Boolean =
        dark || (homeVisible && heroUnderStatusBar)
}

/** Admin navigation: the selected tab and one stack per tab. Plain state (no NavHost), like Studio's. */
class AdminNav {
    var tab: AdminTab by mutableStateOf(AdminTab.Home)
        private set
    private val stacks: Map<AdminTab, SnapshotStateList<AdminRoute>> = AdminTab.entries.associateWith { mutableStateListOf() }
    /** Set when the last action was a pop (screens slide the other way). */
    var popping: Boolean by mutableStateOf(false)
        private set
    /** Home's violet hero is behind the status bar (Home sets it while it scrolls). */
    var heroUnderStatusBar: Boolean by mutableStateOf(true)

    fun stack(t: AdminTab): SnapshotStateList<AdminRoute> = stacks.getValue(t)
    /** The selected tab's stack. */
    val stack: SnapshotStateList<AdminRoute> get() = stack(tab)
    val depth: Int get() = stack(tab).size

    /** Another tab; the current one again goes back to its root. */
    fun select(t: AdminTab) {
        if (t == tab) stack(t).clear() else tab = t
    }

    fun push(route: AdminRoute, on: AdminTab = tab) {
        popping = false
        if (on != tab) tab = on
        stack(on).add(route)
    }

    /** Replaces the top screen (a finished flow opens its result in place). */
    fun replace(route: AdminRoute) {
        popping = false
        val s = stack(tab)
        if (s.isNotEmpty()) s.removeAt(s.lastIndex)
        s.add(route)
    }

    fun pop(): Boolean {
        val s = stack(tab)
        if (s.isEmpty()) return false
        popping = true
        s.removeAt(s.lastIndex)
        return true
    }

    /** Android back: the screen under this one, else Home, else false (Admin closes). */
    fun back(): Boolean = when {
        pop() -> true
        tab != AdminTab.Home -> {
            tab = AdminTab.Home
            true
        }
        else -> false
    }

    /** Opens [page]: its own tab when the bar has one, else pushed on the current tab. */
    fun open(page: AdminPage, tabs: List<AdminTab>) {
        val t = AdminTabs.tabFor(page, tabs)
        if (t != null) {
            popping = false
            if (t == tab) stack(t).clear() else tab = t
        } else {
            push(page.route())
        }
    }
}

val LocalAdminNav = staticCompositionLocalOf<AdminNav> { error("AdminNav not provided") }

/** The tab a screen is composed in (a hidden tab's screens read their own stack, not the selected one). */
val LocalAdminTab = staticCompositionLocalOf { AdminTab.Home }

/** True for a screen that is a tab's root: a big title, no back, room for the floating bar. */
val LocalAdminTabRoot = staticCompositionLocalOf { false }

/** How many screens sit on the tab this screen is in (a screen reloads when it is on top again). */
@Composable
internal fun AdminNav.depthHere(): Int = stack(LocalAdminTab.current).size

internal fun AdminPage.route(): AdminRoute = when (this) {
    AdminPage.Onboard -> AdminRoute.Onboard
    AdminPage.FoundingBrands -> AdminRoute.FoundingBrands
    AdminPage.Payouts -> AdminRoute.Payouts
    AdminPage.BrandReview -> AdminRoute.BrandReview
    AdminPage.Support -> AdminRoute.Support
    AdminPage.Users -> AdminRoute.Users
}

// endregion

/**
 * Admin mode, full screen: a stack per tab and the floating glass bar (Studio's), shown at each
 * tab's root. Home's violet runs under the status bar and edge to edge; every screen's content is
 * capped at 640dp and centred on wide windows, the violet and the bar are not.
 */
@Composable
fun AdminRootView(nav: AdminNav = remember { AdminNav() }) {
    val admin = LocalAdminStore.current
    val reduce = rememberReducedMotion()
    val tabs = AdminTabs.forPages(admin.pages)
    // A tab the role no longer has falls back to Home.
    LaunchedEffect(tabs) { if (nav.tab !in tabs) nav.select(AdminTab.Home) }
    BackHandler { if (!nav.back()) admin.close() }
    CompositionLocalProvider(LocalAdminNav provides nav) {
        val backdrop = rememberGlassBackdrop()
        var visited by remember { mutableStateOf(setOf(AdminTab.Home)) }
        LaunchedEffect(nav.tab) { visited = visited + nav.tab }
        Box(Modifier.fillMaxSize().background(Color.yard.bg)) {
            Box(Modifier.fillMaxSize().glassBackdropSource(backdrop).background(Color.yard.bg)) {
                for (tab in tabs) {
                    val selected = nav.tab == tab
                    // Built on first visit, kept (scroll, loaded data), placed only while selected.
                    if (!selected && tab !in visited) continue
                    Box(
                        Modifier.fillMaxSize().layout { m, c ->
                            val p = m.measure(c)
                            layout(p.width, p.height) { if (selected) p.place(0, 0) }
                        },
                    ) {
                        CompositionLocalProvider(LocalAdminTab provides tab) { AdminTabStack(tab, nav) }
                    }
                }
            }
            AnimatedVisibility(
                visible = nav.depth == 0,
                modifier = Modifier.align(Alignment.BottomCenter),
                enter = slideInVertically(Motion.or(reduce) { Motion.emphasized() }) { it } + fadeIn(),
                exit = slideOutVertically(Motion.or(reduce) { Motion.standard() }) { it } + fadeOut(),
            ) {
                val queues = admin.queues
                YardFloatingTabBar(
                    tabs = tabs,
                    selected = nav.tab,
                    onSelect = { nav.select(it) },
                    icon = { t, selected -> t.icon(selected) },
                    label = { it.title },
                    badge = { AdminTabs.badge(it, queues) },
                    backdrop = backdrop,
                    modifier = Modifier.navigationBarsPadding().padding(bottom = Spacing.s),
                )
            }
        }
        AdminStatusBarIcons(homeVisible = nav.tab == AdminTab.Home && nav.depth == 0, heroUnderStatusBar = nav.heroUnderStatusBar)
    }
}

@Composable
private fun AdminTabStack(tab: AdminTab, nav: AdminNav) {
    val stack = nav.stack(tab)
    val reduce = rememberReducedMotion()
    Box(Modifier.fillMaxSize()) {
        // The root stays composed under pushed screens (scroll position, loaded data).
        Box(
            Modifier.fillMaxSize().layout { m, c ->
                val p = m.measure(c)
                layout(p.width, p.height) { if (stack.isEmpty()) p.place(0, 0) }
            },
        ) {
            if (tab == AdminTab.Home) {
                // Home caps its own content: its violet runs the full width.
                AdminHomeView()
            } else {
                Box(Modifier.fillMaxSize().background(Color.yard.bg)) {
                    Box(Modifier.fillMaxSize().adaptiveContentWidth(maxWidth = AdminContentMaxWidth)) {
                        CompositionLocalProvider(LocalAdminTabRoot provides true) {
                            when (tab) {
                                AdminTab.Payouts -> AdminPayoutsView()
                                AdminTab.Review -> AdminBrandReviewView()
                                AdminTab.Support -> AdminSupportView()
                                AdminTab.Users -> AdminUsersView()
                                AdminTab.Me -> AdminMeView()
                                AdminTab.Home -> Unit
                            }
                        }
                    }
                }
            }
        }
        AnimatedContent(
            targetState = stack.lastOrNull(),
            transitionSpec = {
                if (reduce) {
                    fadeIn(Motion.instant()) togetherWith fadeOut(Motion.instant())
                } else if (nav.popping) {
                    (slideInHorizontally(Motion.navigation()) { -it / 4 } + fadeIn(Motion.crossfade()))
                        .togetherWith(slideOutHorizontally(Motion.navigation()) { it } + fadeOut(Motion.crossfade()))
                } else {
                    (slideInHorizontally(Motion.navigation()) { it } + fadeIn(Motion.crossfade()))
                        .togetherWith(slideOutHorizontally(Motion.navigation()) { -it / 4 } + fadeOut(Motion.crossfade()))
                }
            },
            label = "admin-stack-${tab.name}",
        ) { route ->
            if (route != null) {
                Box(Modifier.fillMaxSize().background(Color.yard.bg)) {
                    Box(Modifier.fillMaxSize().adaptiveContentWidth(maxWidth = AdminContentMaxWidth)) { AdminRouteView(route) }
                }
            }
        }
    }
}

/** Admin's readable column on wide windows (content only: never the violet or the bar). */
internal val AdminContentMaxWidth = 640.dp

@Composable
private fun AdminRouteView(route: AdminRoute) {
    when (route) {
        AdminRoute.Onboard -> AdminOnboardView()
        AdminRoute.FromWebsite -> AdminFromWebsiteView()
        AdminRoute.ByHand -> AdminByHandView()
        AdminRoute.FoundingBrands -> AdminFoundingBrandsView()
        is AdminRoute.ClaimLink -> AdminClaimLinkView(route.brandId, route.url, route.sentTo)
        AdminRoute.Payouts -> AdminPayoutsView()
        is AdminRoute.Payout -> AdminPayoutDetailView(route.id)
        AdminRoute.BrandReview -> AdminBrandReviewView()
        AdminRoute.Support -> AdminSupportView()
        is AdminRoute.SupportThread -> AdminSupportThreadView(route.id)
        AdminRoute.Users -> AdminUsersView()
        is AdminRoute.User -> AdminUserView(route.id)
    }
}

/**
 * The status-bar icons while Admin shows ([AdminTabs.lightStatusIcons]). A LaunchedEffect, so it
 * runs after MainActivity's own `LaunchedEffect(dark)` (enableEdgeToEdge) when the theme changes;
 * the theme's own icons come back when Admin closes.
 */
@Composable
internal fun AdminStatusBarIcons(homeVisible: Boolean, heroUnderStatusBar: Boolean) {
    val view = LocalView.current
    val dark = Color.yard.isDark
    val controller = remember(view) { view.context.adminActivity()?.window?.let { WindowCompat.getInsetsController(it, view) } }
    val light = AdminTabs.lightStatusIcons(dark, homeVisible, heroUnderStatusBar)
    LaunchedEffect(controller, light, dark) { controller?.isAppearanceLightStatusBars = !light }
    val darkNow by rememberUpdatedState(dark)
    DisposableEffect(controller) { onDispose { controller?.isAppearanceLightStatusBars = !darkNow } }
}

// region Sign-in

/**
 * Admin sign-in: the Control Center's own sign-in on the website (password + authenticator code),
 * opened in an ephemeral Custom Tab where the browser supports one, then back here through the
 * verified App Link `https://<site>/app/admin/complete` ([AdminStore.completeWebSignIn]). No password or code is typed in the app.
 * Neutral words, and nothing opens until "Continue on the website" is tapped (anyone can open
 * `yard://admin`); only `open(startSignIn = true)` (after "Sign in to Yard Admin") opens it straight
 * away. "Try again" starts a new sign-in.
 */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun AdminSignInSheet(onDismiss: () -> Unit) {
    val admin = LocalAdminStore.current
    val haptics = rememberYardHaptics()
    val context = LocalContext.current
    val isDark = Color.yard.isDark
    val state = admin.webSignIn

    fun openWebsite() {
        WebPages.openEphemeral(context, admin.beginWebSignIn(), darkTheme = isDark)
    }

    LaunchedEffect(admin.startRequested) {
        if (admin.startRequested) openWebsite()
    }

    YardSheet(onDismissRequest = onDismiss, skipPartiallyExpanded = true, dismissOnScrimTap = false) {
        YardSheetHeader(
            "Sign in",
            subtitle = "Continue on the Yard website to sign in.",
            onClose = onDismiss,
        )
        Column(Modifier.fillMaxWidth().padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
            when (state) {
                AdminStore.WebSignIn.Idle -> {
                    YardButton("Continue on the website") { haptics.click(); openWebsite() }
                }
                AdminStore.WebSignIn.Waiting -> {
                    Text("Finish signing in on the website. You'll come back here when you're done.", style = YardFonts.callout, color = Color.yard.ink2)
                    YardButton("Try again", style = YardButtonStyle.Secondary) { haptics.click(); openWebsite() }
                }
                AdminStore.WebSignIn.Exchanging -> {
                    YardButton("Signing in…", isLoading = true, enabled = false) {}
                }
                is AdminStore.WebSignIn.Failed -> {
                    Text(state.message, style = YardFonts.callout, color = Color.yard.danger)
                    YardButton("Try again") { haptics.click(); openWebsite() }
                }
            }
            Box(Modifier.width(1.dp).height(Spacing.s))
        }
    }
}

// endregion

// region Re-confirm (authenticator code)

/** A sensitive admin action answered 403 `fields.reauth = "required"`: true for that answer. */
fun adminNeedsCode(e: Throwable): Boolean = e is APIError && e.status == 403 && e.fields["reauth"] == "required"

/** An admin action waiting for the authenticator code, then retried. */
class AdminCodeRequest(val reason: String, val retry: suspend () -> Unit)

/** "Confirm it's you" for admins: the authenticator code (POST /api/auth/reauth?as=admin), then the action again. */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun AdminCodeSheet(request: AdminCodeRequest, onDone: (Boolean) -> Unit) {
    val admin = LocalAdminStore.current
    val haptics = rememberYardHaptics()
    val scope = rememberCoroutineScope()
    var code by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    fun confirm() {
        val c = AdminRules.totp(code) ?: run { haptics.reject(); problem = "Enter the 6-digit code from your authenticator app."; return }
        if (busy) return
        busy = true
        scope.launch {
            try {
                admin.reauth(c)
                request.retry()
                haptics.success()
                onDone(true)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                haptics.reject()
                code = ""
                problem = (e as? APIError)?.fields?.get("code") ?: adminMessage(e)
            } finally {
                busy = false
            }
        }
    }
    YardSheet(onDismissRequest = { onDone(false) }, skipPartiallyExpanded = true, dismissOnScrimTap = false) {
        YardSheetHeader("Confirm it's you", subtitle = request.reason.ifBlank { null }, onClose = { onDone(false) })
        Column(Modifier.fillMaxWidth().padding(Spacing.gutter).imePadding(), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
            StudioTextField(code, { code = it.filter(Char::isDigit).take(6); problem = null }, "6-digit code", label = "Authenticator code", large = true, keyboardType = KeyboardType.NumberPassword, error = problem, onImeAction = { confirm() })
            YardButton("Confirm", isLoading = busy, enabled = AdminRules.totp(code) != null) { haptics.click(); confirm() }
            Box(Modifier.width(1.dp).height(Spacing.s))
        }
    }
}

// endregion

/** The admin layer over the app: admin mode when showing, and the sign-in sheet when asked for. */
@Composable
fun AdminOverlay() {
    val admin = LocalAdminStore.current
    val reduce = rememberReducedMotion()
    AnimatedVisibility(
        visible = admin.showing,
        enter = fadeIn(if (reduce) Motion.instant() else Motion.crossfade()),
        exit = fadeOut(if (reduce) Motion.instant() else Motion.crossfade()),
    ) {
        // Forgets the visit's counts and closed cards once Admin has left the screen (after its fade).
        DisposableEffect(admin) { onDispose { admin.endVisit() } }
        // A fresh shell (Home selected, every stack empty) for each opening.
        key(admin.visit) { AdminRootView() }
    }
    AdminSecureWindow(secure = admin.showing)
    if (admin.showsSignIn) AdminSignInSheet(onDismiss = { admin.cancelWebSignIn() })
}

/**
 * While Admin is open the window is FLAG_SECURE: no screenshots or screen recording, and a blank
 * card in Recents (payouts, users, claim links). Cleared as soon as Admin closes. Admin's sheets
 * and dialogs inherit it (Compose's default SecureFlagPolicy.Inherit).
 */
@Composable
private fun AdminSecureWindow(secure: Boolean) {
    val context = LocalContext.current
    DisposableEffect(secure, context) {
        val window = if (secure) context.adminActivity()?.window else null
        window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        onDispose { window?.clearFlags(WindowManager.LayoutParams.FLAG_SECURE) }
    }
}

private tailrec fun Context.adminActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.adminActivity()
    else -> null
}
