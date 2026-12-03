package space.yardstore.app.features.admin

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.outlined.AccountBalanceWallet
import androidx.compose.material.icons.outlined.AddBusiness
import androidx.compose.material.icons.outlined.FactCheck
import androidx.compose.material.icons.outlined.LocalShipping
import androidx.compose.material.icons.outlined.ManageAccounts
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material.icons.outlined.SupportAgent
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import space.yardstore.app.core.Config
import space.yardstore.app.core.WebPages
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardDisplayText
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.monospacedDigits
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.SegmentedPill
import space.yardstore.app.designsystem.components.Skeleton
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.YardSheet
import space.yardstore.app.designsystem.components.YardSheetHeader
import space.yardstore.app.designsystem.components.adaptiveContentWidth
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.studio.LocalStudioStore
import space.yardstore.app.features.studio.StudioGroup
import space.yardstore.app.features.studio.StudioRow
import space.yardstore.app.features.studio.StudioTextField
import space.yardstore.app.features.studio.studioMoney
import kotlin.coroutines.cancellation.CancellationException

// region Navigation

/** A screen pushed on Admin Home. */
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

/** Admin navigation: one stack over Admin Home. Plain state (no NavHost), like Studio's. */
class AdminNav {
    val stack = mutableStateListOf<AdminRoute>()
    var popping: Boolean by mutableStateOf(false)
        private set

    fun push(route: AdminRoute) {
        popping = false
        stack.add(route)
    }

    /** Replaces the top screen (a finished flow opens its result in place). */
    fun replace(route: AdminRoute) {
        popping = false
        if (stack.isNotEmpty()) stack.removeAt(stack.lastIndex)
        stack.add(route)
    }

    fun pop(): Boolean {
        if (stack.isEmpty()) return false
        popping = true
        stack.removeAt(stack.lastIndex)
        return true
    }
}

val LocalAdminNav = staticCompositionLocalOf<AdminNav> { error("AdminNav not provided") }

// endregion

/** Admin mode: Admin Home and the screens pushed on it, Studio's push/pop motion. */
@Composable
fun AdminRootView(nav: AdminNav = remember { AdminNav() }) {
    val admin = LocalAdminStore.current
    val reduce = rememberReducedMotion()
    BackHandler { if (!nav.pop()) admin.close() }
    CompositionLocalProvider(LocalAdminNav provides nav) {
        Box(Modifier.fillMaxSize().background(Color.yard.bg)) {
            Box(Modifier.fillMaxSize().adaptiveContentWidth()) {
                AdminHomeView()
                AnimatedContent(
                    targetState = nav.stack.lastOrNull(),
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
                    label = "admin-stack",
                ) { route ->
                    if (route != null) Box(Modifier.fillMaxSize().background(Color.yard.bg)) { AdminRouteView(route) }
                }
            }
        }
    }
}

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

// region The switch

/** Which side of the Admin switch is showing. */
enum class AdminSide(val title: String) { Studio("Studio"), Shopping("Shopping"), Admin("Admin") }

/**
 * The Admin switch ("Studio | Admin", or "Shopping | Admin" for an admin with no brand): Studio's
 * segmented pill. Picking Admin opens admin mode, or the Admin sign-in first.
 */
@Composable
fun AdminModeSwitch(selected: AdminSide, modifier: Modifier = Modifier) {
    val admin = LocalAdminStore.current
    val studio = LocalStudioStore.current
    val other = if (studio.canOpenStudio) AdminSide.Studio else AdminSide.Shopping
    SegmentedPill(selected, listOf(other, AdminSide.Admin), { side ->
        if (side == selected) return@SegmentedPill
        if (side == AdminSide.Admin) {
            admin.open()
        } else {
            admin.close()
            if (side == AdminSide.Studio && !studio.isStudio) studio.enter()
        }
    }, modifier) { it.title }
}

// endregion

// region Home

/** What Admin Home shows: the attention counts (each from the endpoint the role may read) and today. */
class AdminHomeModel(private val store: AdminStore?, preview: AdminHomeData? = null) : ViewModel() {
    var data by mutableStateOf(preview)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    suspend fun load() {
        val store = store ?: return
        val pages = store.pages
        try {
            data = coroutineScope {
                // Each source alone: one the role can't read (or a failure) only hides its row.
                val counts = async { runCatching { store.queueCounts() }.getOrNull() }
                val overview = async { runCatching { store.overview() }.getOrNull() }
                val finance = async { if (AdminPage.Payouts in pages) runCatching { store.financeOverview() }.getOrNull() else null }
                val review = async { if (AdminPage.BrandReview in pages) runCatching { store.onboardings() }.getOrNull() else null }
                AdminHomeData.from(counts.await(), overview.await(), finance.await(), review.await())
            }
            error = if (data?.isEmpty == true && store.profile == null) "Sign in to Admin again." else null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = adminMessage(e)
        }
    }
}

/** Admin Home's figures (pure, unit-tested). Null means the role can't see that queue. */
data class AdminHomeData(
    val payoutsWaiting: Int? = null,
    val brandsWaiting: Int? = null,
    val supportOpen: Int? = null,
    val deliveryProblems: Int? = null,
    val ordersToday: Int? = null,
    val sales30: List<AdminOverview.Sales> = emptyList(),
) {
    val isEmpty: Boolean get() = listOf(payoutsWaiting, brandsWaiting, supportOpen, deliveryProblems, ordersToday).all { it == null }

    companion object {
        /** Statuses still waiting on an admin's approval (the website's "Awaiting first/second approval"). */
        val awaitingApproval = setOf("requested", "awaiting_second_approval")

        fun from(counts: AdminQueueCounts?, overview: AdminOverview?, finance: AdminFinanceOverview?, review: AdminOnboardings?) = AdminHomeData(
            payoutsWaiting = finance?.payoutQueue?.filter { it.status in awaitingApproval }?.sumOf { it.n },
            brandsWaiting = review?.onboardings?.count { it.status == "submitted" } ?: overview?.brands?.pendingReview,
            supportOpen = counts?.support,
            deliveryProblems = counts?.delivery,
            ordersToday = overview?.daily?.lastOrNull()?.orders,
            sales30 = overview?.sales30.orEmpty().filter { it.minor > 0 },
        )
    }
}

/** Screenshots only: a model to show instead of loading. */
val LocalAdminHomePreview = staticCompositionLocalOf<AdminHomeModel?> { null }

@Composable
fun AdminHomeView() {
    LocalAdminHomePreview.current?.let { AdminHomeScreen(it); return }
    val admin = LocalAdminStore.current
    val model: AdminHomeModel = viewModel(key = "admin-home-${admin.profile?.id}") { AdminHomeModel(admin) }
    val depth = LocalAdminNav.current.stack.size
    // Back on Home after an approval or a reply: the counts may have moved.
    LaunchedEffect(model, depth) { if (depth == 0) model.load() }
    AdminHomeScreen(model)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AdminHomeScreen(model: AdminHomeModel) {
    val admin = LocalAdminStore.current
    val nav = LocalAdminNav.current
    val context = LocalContext.current
    val toast = LocalToastCenter.current
    val haptics = rememberYardHaptics()
    val scope = rememberCoroutineScope()
    val dark = Color.yard.isDark
    var refreshing by remember { mutableStateOf(false) }
    var signingOut by remember { mutableStateOf(false) }
    val profile = admin.profile
    val pages = admin.pages

    PullToRefreshBox(
        isRefreshing = refreshing,
        onRefresh = {
            refreshing = true
            haptics.tick()
            model.viewModelScope.launch {
                model.load()
                refreshing = false
            }
        },
        modifier = Modifier.fillMaxSize().background(Color.yard.bg),
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .statusBarsPadding()
                .navigationBarsPadding()
                .padding(horizontal = Spacing.gutter)
                .padding(top = Spacing.m, bottom = Spacing.xxxl),
            verticalArrangement = Arrangement.spacedBy(Spacing.xl),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(Spacing.xs)) {
                YardDisplayText("Admin", size = 40.sp, modifier = Modifier.semantics { heading() })
                Text(
                    listOfNotNull(profile?.name?.ifBlank { null }, profile?.role?.let { AdminRules.roleLabel(it) }).joinToString(" · ").ifEmpty { "Yard admin" },
                    style = YardFonts.caption,
                    color = Color.yard.ink3,
                )
            }
            AdminModeSwitch(AdminSide.Admin)

            val d = model.data
            when {
                d == null && model.error != null -> EmptyState.Error(model.error.orEmpty()) { model.load() }
                d == null -> Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                    Skeleton(Modifier.fillMaxWidth().height(120.dp))
                    Skeleton(Modifier.fillMaxWidth().height(220.dp))
                }
                else -> {
                    TodayCard(d)
                    AttentionGroup(d, pages, onDelivery = { WebPages.open(context, Config.webUrl("/admin/delivery"), darkTheme = dark) })
                }
            }

            if (pages.isNotEmpty()) {
                StudioGroup("Tools") {
                    if (AdminPage.Onboard in pages) StudioRow("Onboard a brand", "From their website, or by hand", Icons.Outlined.AddBusiness) { nav.push(AdminRoute.Onboard) }
                    if (AdminPage.FoundingBrands in pages) StudioRow("Founding brands", "Claim links: sent, claimed", Icons.Outlined.Storefront) { nav.push(AdminRoute.FoundingBrands) }
                    if (AdminPage.Payouts in pages) StudioRow("Payouts", "Approve or reject brand payouts", Icons.Outlined.AccountBalanceWallet) { nav.push(AdminRoute.Payouts) }
                    if (AdminPage.BrandReview in pages) StudioRow("Brand review", "Applications waiting for Yard", Icons.Outlined.FactCheck) { nav.push(AdminRoute.BrandReview) }
                    if (AdminPage.Support in pages) StudioRow("Support", "Read and answer Yard Support", Icons.Outlined.SupportAgent) { nav.push(AdminRoute.Support) }
                    if (AdminPage.Users in pages) StudioRow("Users", "Search, sign-in help, password reset", Icons.Outlined.ManageAccounts) { nav.push(AdminRoute.Users) }
                }
            } else if (profile != null) {
                Text("Your role has no admin pages in the app yet. Use the Yard website.", style = YardFonts.callout, color = Color.yard.ink3)
            }

            StudioGroup(null) {
                StudioRow(
                    "Sign out of Admin",
                    "Studio and shopping stay signed in",
                    Icons.AutoMirrored.Filled.Logout,
                    tint = Color.yard.danger,
                    trailing = if (signingOut) ({ CircularProgressIndicator(color = Color.yard.danger, strokeWidth = 2.dp, modifier = Modifier.size(18.dp)) }) else null,
                ) {
                    if (signingOut) return@StudioRow
                    signingOut = true
                    scope.launch {
                        admin.signOut()
                        signingOut = false
                        toast.show("Signed out of Admin", Toast.Style.Info)
                    }
                }
            }
        }
    }
}

/** Today at a glance: orders today and the last 30 days' sales per currency. */
@Composable
private fun TodayCard(d: AdminHomeData) {
    if (d.ordersToday == null && d.sales30.isEmpty()) return
    Column(
        Modifier.fillMaxWidth().background(Color.yard.surface, YardShapes.card).padding(Spacing.l),
        verticalArrangement = Arrangement.spacedBy(Spacing.xs),
    ) {
        Text("Today", style = YardFonts.headline, color = Color.yard.ink)
        d.ordersToday?.let { n ->
            Text(n.toString(), style = YardFonts.number(36.sp), color = Color.yard.ink)
            Text(if (n == 1) "order so far (UTC)" else "orders so far (UTC)", style = YardFonts.caption, color = Color.yard.ink3)
        }
        d.sales30.forEach { s ->
            Text("${studioMoney(s.minor, s.currency)} sales, last 30 days", style = YardFonts.callout.monospacedDigits(), color = Color.yard.ink2)
        }
    }
}

@Composable
private fun AttentionGroup(d: AdminHomeData, pages: List<AdminPage>, onDelivery: () -> Unit) {
    val nav = LocalAdminNav.current
    data class Item(val title: String, val zero: String, val count: Int, val icon: ImageVector, val open: (() -> Unit)?)
    val items = listOfNotNull(
        d.payoutsWaiting?.let { Item("Payouts waiting", "No payouts waiting", it, Icons.Outlined.AccountBalanceWallet, if (AdminPage.Payouts in pages) ({ nav.push(AdminRoute.Payouts) }) else null) },
        d.brandsWaiting?.let { Item("Brands waiting for review", "No brands waiting", it, Icons.Outlined.FactCheck, if (AdminPage.BrandReview in pages) ({ nav.push(AdminRoute.BrandReview) }) else null) },
        d.supportOpen?.let { Item("Unread support tickets", "Support is all read", it, Icons.Outlined.SupportAgent, if (AdminPage.Support in pages) ({ nav.push(AdminRoute.Support) }) else null) },
        d.deliveryProblems?.let { Item("Problem deliveries", "No delivery problems", it, Icons.Outlined.LocalShipping, onDelivery) },
    )
    if (items.isEmpty()) return
    StudioGroup("Needs attention") {
        items.forEach { item ->
            StudioRow(
                if (item.count == 0) item.zero else item.title,
                if (item.title == "Problem deliveries" && item.count > 0) "Opens on the Yard website" else null,
                item.icon,
                count = item.count,
                tint = if (item.count == 0) Color.yard.ink3 else Color.yard.ink,
                onClick = item.open,
            )
        }
    }
}

// endregion

// region Sign-in

/** The Admin sign-in steps (pure; the sheet's state). */
enum class AdminSignInStep { Password, Code, Enrol, VerifyEmail }

/**
 * Admin sign-in: email (the account's, prefilled) and password, then the 6-digit code from the
 * authenticator app (POST /api/auth/sign-in actor=admin → /api/auth/mfa/verify). The admin session
 * is separate from shopping and Studio.
 */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun AdminSignInSheet(onDismiss: () -> Unit) {
    val admin = LocalAdminStore.current
    val toast = LocalToastCenter.current
    val haptics = rememberYardHaptics()
    val scope = rememberCoroutineScope()
    var email by remember { mutableStateOf(admin.email) }
    var password by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var challenge by remember { mutableStateOf<String?>(null) }
    var step by remember { mutableStateOf(AdminSignInStep.Password) }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }

    fun signedIn(r: AdminSignInResult) {
        haptics.success()
        admin.didSignIn(r.profile)
        toast.show("Signed in to Admin", Toast.Style.Success)
        if (r.profile == null) scope.launch { admin.refresh(); admin.open() }
    }

    fun submitPassword() {
        if (busy) return
        if (email.isBlank() || password.isEmpty()) { haptics.reject(); problem = "Enter your email and password."; return }
        busy = true
        scope.launch {
            try {
                val r = admin.signIn(email, password)
                when (r.status) {
                    "mfa_required" -> { haptics.confirm(); challenge = r.challenge; step = AdminSignInStep.Code; problem = null }
                    "mfa_enrol_required" -> { haptics.reject(); step = AdminSignInStep.Enrol }
                    "verify_email" -> { haptics.reject(); step = AdminSignInStep.VerifyEmail }
                    "signed_in" -> signedIn(r)
                    else -> { haptics.reject(); problem = "Something went wrong. Try again." }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                haptics.reject()
                problem = adminMessage(e)
            } finally {
                busy = false
            }
        }
    }

    fun submitCode() {
        val c = AdminRules.totp(code)
        val ch = challenge
        if (busy) return
        if (c == null || ch == null) { haptics.reject(); problem = "Enter the 6-digit code from your authenticator app."; return }
        busy = true
        scope.launch {
            try {
                signedIn(admin.verify(ch, c))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                haptics.reject()
                code = ""
                // Five wrong codes end the challenge: start again from the password.
                if (e is APIError && (e.status == 401 || e.status == 410 || e.isConflict)) { step = AdminSignInStep.Password; password = "" }
                problem = adminMessage(e)
            } finally {
                busy = false
            }
        }
    }

    YardSheet(onDismissRequest = onDismiss, skipPartiallyExpanded = true, dismissOnScrimTap = false) {
        YardSheetHeader(
            "Admin sign-in",
            subtitle = when (step) {
                AdminSignInStep.Code -> "Enter the 6-digit code from your authenticator app."
                else -> "Your Yard admin account. Admin has its own sign-in, separate from Studio."
            },
            onClose = onDismiss,
        )
        Column(Modifier.fillMaxWidth().padding(Spacing.gutter).imePadding(), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
            when (step) {
                AdminSignInStep.Password -> {
                    StudioTextField(email, { email = it.take(254); problem = null }, "Email", keyboardType = KeyboardType.Email, capitalization = KeyboardCapitalization.None, imeAction = ImeAction.Next)
                    StudioTextField(password, { password = it.take(200); problem = null }, "Password", keyboardType = KeyboardType.Password, capitalization = KeyboardCapitalization.None, password = true, error = problem, onImeAction = { submitPassword() })
                    YardButton("Continue", isLoading = busy, enabled = email.isNotBlank() && password.isNotEmpty()) { haptics.click(); submitPassword() }
                }
                AdminSignInStep.Code -> {
                    StudioTextField(code, { code = it.filter(Char::isDigit).take(6); problem = null }, "6-digit code", label = "Authenticator code", large = true, keyboardType = KeyboardType.NumberPassword, error = problem, onImeAction = { submitCode() })
                    YardButton("Verify", isLoading = busy, enabled = AdminRules.totp(code) != null) { haptics.click(); submitCode() }
                    YardButton("Use a different account", style = YardButtonStyle.Ghost) { haptics.click(); step = AdminSignInStep.Password; code = ""; problem = null }
                }
                AdminSignInStep.Enrol -> {
                    Text("Set up two-step verification first. Sign in to Admin on the Yard website once, add Yard to your authenticator app, then come back here.", style = YardFonts.callout, color = Color.yard.ink2)
                    YardButton("Done", style = YardButtonStyle.Secondary) { haptics.click(); onDismiss() }
                }
                AdminSignInStep.VerifyEmail -> {
                    Text("Verify your email first. We sent you a new link.", style = YardFonts.callout, color = Color.yard.ink2)
                    YardButton("Done", style = YardButtonStyle.Secondary) { haptics.click(); onDismiss() }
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
        AdminRootView()
    }
    if (admin.showsSignIn) AdminSignInSheet(onDismiss = { admin.showsSignIn = false })
}
