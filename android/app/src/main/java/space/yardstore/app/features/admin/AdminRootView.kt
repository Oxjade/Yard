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
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import space.yardstore.app.core.quality.LocalQualityPlace
import space.yardstore.app.core.quality.QualityFront
import space.yardstore.app.core.quality.QualityLayer
import space.yardstore.app.core.quality.QualityPlace
import space.yardstore.app.core.quality.rememberQualityScreen
import space.yardstore.app.core.quality.sitePath
import space.yardstore.app.core.AppLinkStatus
import space.yardstore.app.core.WebPages
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.designsystem.LocalYardGlyphs
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardGlyphs
import space.yardstore.app.designsystem.YardIcons
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardFloatingTabBar
import space.yardstore.app.designsystem.components.YardSheet
import space.yardstore.app.designsystem.components.YardSheetHeader
import space.yardstore.app.designsystem.components.adaptiveContentWidth
import space.yardstore.app.designsystem.glassBackdropSource
import space.yardstore.app.designsystem.or
import space.yardstore.app.designsystem.rememberGlassBackdrop
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.studio.HomeStatusBarIcons
import space.yardstore.app.features.studio.StudioTextField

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
        Home -> if (selected) YardIcons.HouseFill else YardIcons.House
        Payouts -> if (selected) YardIcons.WalletFill else YardIcons.Wallet
        Review -> if (selected) YardIcons.SealCheckFill else YardIcons.SealCheck
        Support -> if (selected) YardIcons.LifebuoyFill else YardIcons.Lifebuoy
        Users -> if (selected) YardIcons.UsersFill else YardIcons.Users
        Me -> if (selected) YardIcons.UserFill else YardIcons.User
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
}

/** Admin navigation: the selected tab and one stack per tab. Plain state (no NavHost), like Studio's. */
class AdminNav {
    var tab: AdminTab by mutableStateOf(AdminTab.Home)
        private set
    private val stacks: Map<AdminTab, SnapshotStateList<AdminRoute>> = AdminTab.entries.associateWith { mutableStateListOf() }
    /** Set when the last action was a pop (screens slide the other way). */
    var popping: Boolean by mutableStateOf(false)
        private set
    /** The status bar's icons sit on Home's violet card (Home sets it while it scrolls). */
    var heroUnderStatusBar: Boolean by mutableStateOf(false)

    fun stack(t: AdminTab): SnapshotStateList<AdminRoute> = stacks.getValue(t)
    /** The selected tab's stack. */
    val stack: SnapshotStateList<AdminRoute> get() = stack(tab)
    val depth: Int get() = stack(tab).size

    /** The screen on top of [t]'s stack, or [depth] deep in it: one name for each spot, and the website's page for it. */
    internal fun place(t: AdminTab, visit: Int, depth: Int = stack(t).size): QualityPlace {
        val route = stack(t).getOrNull(depth - 1) ?: return QualityPlace("admin $visit $t", t.sitePath)
        return QualityPlace("admin $visit $t $depth $route", route.sitePath)
    }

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
 * tab's root. Home's violet card runs under the status bar; every screen's content is capped at
 * 640dp and centred on wide windows, the bar is not.
 */
@Composable
fun AdminRootView(nav: AdminNav = remember { AdminNav() }) {
    val admin = LocalAdminStore.current
    val reduce = rememberReducedMotion()
    val tabs = AdminTabs.forPages(admin.pages)
    // A tab the role no longer has falls back to Home.
    LaunchedEffect(tabs) { if (nav.tab !in tabs) nav.select(AdminTab.Home) }
    BackHandler { if (!nav.back()) admin.close() }
    val quality = rememberQualityScreen(nav.place(nav.tab, admin.visit))
    QualityFront(QualityLayer.Admin, quality.takeIf { admin.showing })
    CompositionLocalProvider(LocalAdminNav provides nav, LocalYardGlyphs provides YardGlyphs.Studio) {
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
        HomeStatusBarIcons(homeVisible = nav.tab == AdminTab.Home && nav.depth == 0, onViolet = nav.heroUnderStatusBar)
    }
}

@Composable
private fun AdminTabStack(tab: AdminTab, nav: AdminNav) {
    val stack = nav.stack(tab)
    val visit = LocalAdminStore.current.visit
    val reduce = rememberReducedMotion()
    Box(Modifier.fillMaxSize()) {
        // The root stays composed under pushed screens (scroll position, loaded data).
        Box(
            Modifier.fillMaxSize().layout { m, c ->
                val p = m.measure(c)
                layout(p.width, p.height) { if (stack.isEmpty()) p.place(0, 0) }
            },
        ) {
            CompositionLocalProvider(LocalQualityPlace provides nav.place(tab, visit, depth = 0)) {
                if (tab == AdminTab.Home) {
                    // Home caps its own content: its page scrolls and refreshes across the full width.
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
                CompositionLocalProvider(LocalQualityPlace provides remember { nav.place(tab, visit) }) {
                    Box(Modifier.fillMaxSize().background(Color.yard.bg)) {
                        Box(Modifier.fillMaxSize().adaptiveContentWidth(maxWidth = AdminContentMaxWidth)) { AdminRouteView(route) }
                    }
                }
            }
        }
    }
}

/** Admin's readable column on wide windows (never the bar). */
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

/** The admin layer over the app: admin mode when showing, and the website sign-in that comes before it. */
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
    AdminWebSignIn()
}

/**
 * Signing in to Admin: Yard's own sign-in on the website (password + authenticator code), opened in
 * an ephemeral Custom Tab where the browser supports one, then back here through the verified App
 * Link `https://<site>/app/admin/complete` ([AdminStore.completeWebSignIn]). No password or code is
 * typed in the app, and there is no screen for it: the page opens at once over whatever is showing,
 * and everything worth saying is a toast, in words that never name Admin.
 *
 * When Android hasn't linked Yard to the site ([AppLinkStatus]) the callback would stay in the
 * browser, so the page doesn't open and the toast says what to do.
 */
@Composable
private fun AdminWebSignIn() {
    val admin = LocalAdminStore.current
    val toast = LocalToastCenter.current
    val context = LocalContext.current
    val dark = Color.yard.isDark
    var resumed by remember { mutableStateOf(false) }
    // Saved: Android can rebuild the activity (or end the app) while the page is open.
    var left by rememberSaveable { mutableStateOf(false) }
    var pageOpen by rememberSaveable { mutableStateOf(false) }
    var visits by remember { mutableIntStateOf(0) }

    LaunchedEffect(Unit) { if (pageOpen) admin.webSignInLost() }
    LaunchedEffect(admin.startRequested) {
        if (!admin.startRequested) return@LaunchedEffect
        left = false
        if (AppLinkStatus.isLinked(context, admin.signInHost) == false) {
            admin.webSignInNotLinked()
        } else if (!WebPages.openEphemeral(context, admin.beginWebSignIn(), darkTheme = dark)) {
            admin.webSignInCouldNotOpen()
        }
    }

    // Back in Yard while still waiting: a callback arrives with the app's return, so after a short
    // moment without one the page was closed. If Yard never left (the page opened beside it), later.
    // Counted, not only on or off: leaving and coming back can both happen before the next frame.
    LifecycleResumeEffect(Unit) {
        resumed = true
        visits++
        onPauseOrDispose {
            resumed = false
            left = true
        }
    }
    val waiting = admin.webSignIn == AdminStore.WebSignIn.Waiting
    LaunchedEffect(waiting) { pageOpen = waiting }
    LaunchedEffect(waiting, visits) {
        if (!waiting) return@LaunchedEffect
        delay(if (left) SIGN_IN_RETURN_MS else SIGN_IN_OPEN_MS)
        // Still in the browser: the next return decides.
        if (resumed) admin.webSignInUnfinished(left)
    }

    val exchanging = admin.webSignIn == AdminStore.WebSignIn.Exchanging
    LaunchedEffect(exchanging) {
        if (!exchanging) return@LaunchedEffect
        val signingIn = Toast("Signing you in…")
        toast.show(signingIn, durationMillis = SIGNING_IN_TOAST_MS)
        try {
            awaitCancellation()
        } finally {
            if (toast.current?.id == signingIn.id) toast.dismiss()
        }
    }
    val notice = admin.notice
    LaunchedEffect(notice) {
        if (notice == null) return@LaunchedEffect
        toast.show(notice.message, if (notice.isError) Toast.Style.Error else Toast.Style.Info, durationMillis = if (notice.isError) ERROR_TOAST_MS else 2600)
        admin.noticeShown()
    }
}

/** How long after coming back to Yard a missing callback means the page was closed. */
private const val SIGN_IN_RETURN_MS = 700L

/** The same when Yard never left the screen (the page opened in another window). */
private const val SIGN_IN_OPEN_MS = 8_000L

/** Longer than an exchange takes: the toast leaves when it is done. */
private const val SIGNING_IN_TOAST_MS = 30_000L

/** A failed sign-in's words are a sentence or two: time to read them. */
private const val ERROR_TOAST_MS = 5_000L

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
