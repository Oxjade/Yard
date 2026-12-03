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
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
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
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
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
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.YardSheet
import space.yardstore.app.designsystem.components.YardSheetHeader
import space.yardstore.app.designsystem.components.adaptiveContentWidth
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.studio.StudioTextField
import space.yardstore.app.features.studio.studioMoney
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.runtime.saveable.rememberSaveable
import space.yardstore.app.core.Formatters
import space.yardstore.app.features.studio.HomeActivityTile
import space.yardstore.app.features.studio.HomeContrastTile
import space.yardstore.app.features.studio.HomeGreeting
import space.yardstore.app.features.studio.HomeHeroButton
import space.yardstore.app.features.studio.HomeHeroCard
import space.yardstore.app.features.studio.HomeHeroFigure
import space.yardstore.app.features.studio.HomeHeroSurface
import space.yardstore.app.features.studio.HomeQuickActions
import space.yardstore.app.features.studio.HomeRangePicker
import space.yardstore.app.features.studio.HomeRow
import space.yardstore.app.features.studio.HomeSectionTitle
import space.yardstore.app.features.studio.HomeSkeleton
import space.yardstore.app.features.studio.HomeTile
import space.yardstore.app.features.studio.StudioRange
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
            Box(Modifier.fillMaxSize().adaptiveContentWidth(maxWidth = 640.dp)) {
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


// region Home

/** What Admin Home shows: the attention counts (each from the endpoint the role may read) and the overview's figures. */
class AdminHomeModel(private val store: AdminStore?, preview: AdminHomeData? = null) : ViewModel() {
    var data by mutableStateOf(preview)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    /** The hero's window when it shows orders (sales only come as a 30-day total). Month first, as in Studio. */
    var range by mutableStateOf(StudioRange.Month)

    suspend fun load() {
        val store = store ?: return
        val pages = store.pages
        try {
            data = coroutineScope {
                // Each source alone: one the role can't read (or a failure) only hides its part.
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

/** Admin Home's figures (pure, unit-tested). Null means the role can't see that queue or figure. */
data class AdminHomeData(
    val payoutsWaiting: Int? = null,
    val brandsWaiting: Int? = null,
    val supportOpen: Int? = null,
    val deliveryProblems: Int? = null,
    val ordersToday: Int? = null,
    /** Paid sales of the last 30 days per currency, largest first (zero totals left out). */
    val sales30: List<AdminOverview.Sales> = emptyList(),
    /** Orders placed in the last 30 days, and how many of them are paid. */
    val orders30: Int? = null,
    val paid30: Int? = null,
    /** Orders per day (UTC) for the last 7 days, today last; empty without the overview. */
    val week: List<Int> = emptyList(),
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
            sales30 = overview?.sales30.orEmpty().filter { it.minor > 0 }.sortedByDescending { it.minor },
            orders30 = overview?.orders?.last30,
            paid30 = overview?.orders?.paid30,
            week = overview?.daily?.takeLast(7)?.map { it.orders }.orEmpty(),
        )
    }
}

/**
 * How Admin Home lays its figures into Studio Home's look (pure, unit-tested). Only what the admin
 * endpoints return: the overview has paid sales as one 30-day total per currency and orders per day,
 * so the sales hero has no Today/Week and no money delta; orders can be windowed.
 */
object AdminHome {
    /** The hero's figure. [currency] null means [value] is a count of orders. */
    data class Hero(val label: String, val value: Long, val currency: String?, val delta: String?, val also: List<AdminOverview.Sales> = emptyList())

    /** The hero's inset card: something real waiting, opened on its own screen (never approved from here). */
    data class Card(val id: String, val lead: String, val text: String, val cta: String, val page: AdminPage)

    /** One "needs attention" row: [page] opens in the app, else [webPath] on the website. */
    data class Attention(val id: String, val title: String, val detail: String, val count: Int, val page: AdminPage? = null, val webPath: String? = null)

    /** The quick tiles, in order, for the pages the role has (at most four). */
    private val tileOrder = listOf(AdminPage.Onboard, AdminPage.Payouts, AdminPage.BrandReview, AdminPage.Support, AdminPage.Users)

    fun tiles(pages: List<AdminPage>): List<AdminPage> = tileOrder.filter { it in pages }.take(4)

    fun tileTitle(page: AdminPage): String = if (page == AdminPage.Onboard) "Onboard brand" else page.title

    /** The windows the hero can switch between: orders by day allow all three; the sales total only the month. */
    fun ranges(d: AdminHomeData): List<StudioRange> = when {
        d.sales30.isNotEmpty() -> emptyList()
        d.week.isNotEmpty() -> StudioRange.entries.toList()
        else -> emptyList()
    }

    private fun orders(n: Int) = "$n ${if (n == 1) "order" else "orders"}"

    /** "+12 orders past week", from the orders per day (null without 7 days of them). */
    fun weekDelta(week: List<Int>): String? {
        if (week.size < 7) return null
        val n = week.sum()
        return if (n == 0) "No orders past week" else "+${orders(n)} past week"
    }

    /** Platform sales of the last 30 days; with none, orders (in [range]) are the number. */
    fun hero(d: AdminHomeData, range: StudioRange): Hero? {
        d.sales30.firstOrNull()?.let { top ->
            return Hero("Platform sales, past 30 days", top.minor, top.currency, weekDelta(d.week), d.sales30.drop(1))
        }
        val today = d.ordersToday ?: return null
        if (d.week.isEmpty()) return Hero("Orders today", today.toLong(), null, null)
        return when (range) {
            StudioRange.Today -> Hero("Orders", today.toLong(), null, null)
            StudioRange.Week -> Hero("Orders", d.week.sum().toLong(), null, if (today == 0) "No orders today" else "+${orders(today)} today")
            StudioRange.Month -> Hero("Orders", (d.orders30 ?: d.week.sum()).toLong(), null, weekDelta(d.week))
        }
    }

    fun card(d: AdminHomeData, pages: List<AdminPage>): Card? {
        val n = d.payoutsWaiting ?: return null
        if (n <= 0 || AdminPage.Payouts !in pages) return null
        return Card(
            "payouts",
            "$n ${if (n == 1) "payout" else "payouts"} waiting for approval",
            "Check each one on Payouts before you approve it.",
            "Open payouts",
            AdminPage.Payouts,
        )
    }

    /** The rows with something waiting (zero counts are left out; Payouts too while the card shows it). */
    fun attention(d: AdminHomeData, pages: List<AdminPage>, card: Card?): List<Attention> = buildList {
        d.payoutsWaiting?.takeIf { it > 0 && card?.id != "payouts" }?.let {
            add(Attention("payouts", "Payouts waiting", "Waiting for an approval", it, page = AdminPage.Payouts.takeIf { p -> p in pages }))
        }
        d.brandsWaiting?.takeIf { it > 0 }?.let {
            add(Attention("review", "Brands waiting for review", "Applications to approve or send back", it, page = AdminPage.BrandReview.takeIf { p -> p in pages }))
        }
        d.supportOpen?.takeIf { it > 0 }?.let {
            add(Attention("support", "Unread support tickets", "Shoppers and brands waiting on Yard", it, page = AdminPage.Support.takeIf { p -> p in pages }))
        }
        d.deliveryProblems?.takeIf { it > 0 }?.let {
            add(Attention("delivery", "Problem deliveries", "Opens on the Yard website", it, webPath = "/admin/delivery"))
        }
    }

    /** True when the role can read at least one queue (so "All caught up" means something). */
    fun readsAnyQueue(d: AdminHomeData): Boolean = listOf(d.payoutsWaiting, d.brandsWaiting, d.supportOpen, d.deliveryProblems).any { it != null }

    fun weekCaption(week: List<Int>): String = week.sum().let { if (it == 0) "No orders yet this week" else "${orders(it)} this week" }

    /** "Ada Obi" → "AO". */
    fun initials(name: String): String =
        name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }.take(2).joinToString("") { it.take(1).uppercase() }.ifEmpty { "A" }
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

private fun AdminPage.icon(): ImageVector = when (this) {
    AdminPage.Onboard -> Icons.Outlined.AddBusiness
    AdminPage.FoundingBrands -> Icons.Outlined.Storefront
    AdminPage.Payouts -> Icons.Outlined.AccountBalanceWallet
    AdminPage.BrandReview -> Icons.Outlined.FactCheck
    AdminPage.Support -> Icons.Outlined.SupportAgent
    AdminPage.Users -> Icons.Outlined.ManageAccounts
}

private fun AdminPage.route(): AdminRoute = when (this) {
    AdminPage.Onboard -> AdminRoute.Onboard
    AdminPage.FoundingBrands -> AdminRoute.FoundingBrands
    AdminPage.Payouts -> AdminRoute.Payouts
    AdminPage.BrandReview -> AdminRoute.BrandReview
    AdminPage.Support -> AdminRoute.Support
    AdminPage.Users -> AdminRoute.Users
}

private fun AdminPage.detail(): String = when (this) {
    AdminPage.Onboard -> "From their website, or by hand"
    AdminPage.FoundingBrands -> "Claim links: sent, claimed"
    AdminPage.Payouts -> "Approve or reject brand payouts"
    AdminPage.BrandReview -> "Applications waiting for Yard"
    AdminPage.Support -> "Read and answer Yard Support"
    AdminPage.Users -> "Search, sign-in help, password reset"
}

/**
 * Admin Home in Studio Home's look (StudioHomeParts): the violet hero (greeting, platform sales or
 * orders, a real pending item), quick tiles, the Orders and Weekly activity tiles, the rows that
 * need attention, the tools, and Sign out of Admin.
 */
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
    // The inset card the admin closed (this visit only): closing it puts Payouts back in the rows.
    var dismissed by rememberSaveable { mutableStateOf("") }
    val profile = admin.profile
    val pages = admin.pages
    val d = model.data
    val name = profile?.name?.ifBlank { null } ?: "Yard admin"
    val card = d?.let { AdminHome.card(it, pages) }?.takeIf { it.id != dismissed }
    val openWeb = { path: String -> WebPages.open(context, Config.webUrl(path), darkTheme = dark) }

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
        modifier = Modifier.fillMaxSize().background(Color.yard.studioCanvas),
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(bottom = Spacing.xxxl),
        ) {
            HomeHeroSurface {
                HomeGreeting(
                    initials = AdminHome.initials(name),
                    imageSrc = profile?.photoSrc,
                    name = name,
                    detail = profile?.role?.ifBlank { null }?.let { AdminRules.roleLabel(it) },
                ) {
                    HomeHeroButton(Icons.Filled.Close, label = "Close Admin") { admin.close() }
                }
                val hero = d?.let { AdminHome.hero(it, model.range) }
                if (d == null && model.error == null || hero != null) {
                    Spacer(Modifier.height(Spacing.xl))
                    val amount = hero?.let { if (it.currency != null) studioMoney(it.value, it.currency) else Formatters.count(it.value.toInt()) }
                    val ranges = d?.let { AdminHome.ranges(it) }.orEmpty()
                    HomeHeroFigure(
                        label = hero?.label ?: "Platform sales",
                        amount = amount,
                        amountDescription = "${hero?.label.orEmpty()}: ${amount.orEmpty()}",
                        delta = hero?.delta,
                        note = hero?.also?.takeIf { it.isNotEmpty() }?.joinToString(" · ", prefix = "Also ") { studioMoney(it.minor, it.currency) },
                        picker = if (ranges.size > 1) ({ HomeRangePicker(ranges, model.range, { it.title }) { r -> model.range = r } }) else null,
                    )
                }
                AnimatedVisibility(card != null, exit = fadeOut() + shrinkVertically()) {
                    val c = card ?: return@AnimatedVisibility
                    HomeHeroCard(
                        c.lead, c.text, c.cta,
                        onOpen = { nav.push(c.page.route()) },
                        onClose = { haptics.tick(); dismissed = c.id },
                    )
                }
            }

            Column(
                Modifier.padding(horizontal = Spacing.gutter).padding(top = Spacing.l),
                verticalArrangement = Arrangement.spacedBy(Spacing.s),
            ) {
                HomeQuickActions(AdminHome.tiles(pages).mapIndexed { i, page ->
                    HomeTile(AdminHome.tileTitle(page), page.icon(), accent = i == 0) { nav.push(page.route()) }
                })
                when {
                    d == null && model.error != null -> Box(Modifier.padding(top = Spacing.xl)) { EmptyState.Error(model.error.orEmpty()) { model.load() } }
                    d == null -> HomeSkeleton()
                    else -> AdminHomeBody(d, pages, card, onOpen = { nav.push(it.route()) }, onWeb = openWeb)
                }

                if (pages.isNotEmpty()) {
                    HomeSectionTitle("Tools")
                    pages.forEach { page -> HomeRow(page.title, page.detail(), page.icon()) { nav.push(page.route()) } }
                } else if (profile != null) {
                    Text("Your role has no admin pages in the app yet. Use the Yard website.", style = YardFonts.callout, color = Color.yard.ink3, modifier = Modifier.padding(top = Spacing.m))
                }

                Spacer(Modifier.height(Spacing.m))
                HomeRow(
                    "Sign out of Admin",
                    "Studio and shopping stay signed in",
                    Icons.AutoMirrored.Filled.Logout,
                    tint = Color.yard.danger,
                    busy = signingOut,
                ) {
                    if (signingOut) return@HomeRow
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

/** The loaded part under the tiles: Orders beside Weekly activity (when the role reads the overview), then what needs attention. */
@Composable
private fun AdminHomeBody(d: AdminHomeData, pages: List<AdminPage>, card: AdminHome.Card?, onOpen: (AdminPage) -> Unit, onWeb: (String) -> Unit) {
    if (d.orders30 != null) {
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
            HomeContrastTile(
                "Orders",
                Icons.AutoMirrored.Outlined.ReceiptLong,
                value = Formatters.count(d.orders30),
                caption = "Past 30 days",
                modifier = Modifier.weight(1f).fillMaxHeight(),
                extra = d.paid30?.let { "${Formatters.count(it)} paid" },
            )
            HomeActivityTile(
                "Weekly activity",
                AdminHome.weekCaption(d.week),
                d.week.map { it.toFloat() },
                description = "Orders each day of the last 7 days, today last",
                modifier = Modifier.weight(1f).fillMaxHeight(),
            )
        }
    }
    val items = AdminHome.attention(d, pages, card)
    if (items.isEmpty()) {
        if (AdminHome.readsAnyQueue(d)) HomeRow("All caught up", "Nothing is waiting on you right now", Icons.Outlined.CheckCircle, onClick = null)
        return
    }
    items.forEach { item ->
        val icon = when (item.id) {
            "payouts" -> Icons.Outlined.AccountBalanceWallet
            "review" -> Icons.Outlined.FactCheck
            "support" -> Icons.Outlined.SupportAgent
            else -> Icons.Outlined.LocalShipping
        }
        val open: (() -> Unit)? = item.page?.let { p -> { onOpen(p) } } ?: item.webPath?.let { path -> { onWeb(path) } }
        HomeRow(item.title, item.detail, icon, value = Formatters.count(item.count), onClick = open)
    }
}

// endregion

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
        AdminRootView()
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
