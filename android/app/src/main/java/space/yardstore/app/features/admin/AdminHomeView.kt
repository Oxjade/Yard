package space.yardstore.app.features.admin

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.outlined.AccountBalanceWallet
import androidx.compose.material.icons.outlined.AddBusiness
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.FactCheck
import androidx.compose.material.icons.outlined.LocalShipping
import androidx.compose.material.icons.outlined.ManageAccounts
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material.icons.outlined.SupportAgent
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import space.yardstore.app.core.Config
import space.yardstore.app.core.Formatters
import space.yardstore.app.core.WebPages
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.adaptiveContentWidth
import space.yardstore.app.designsystem.or
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.LocalYardWindow
import space.yardstore.app.designsystem.YardHeightClass
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.studio.HomeActivityTile
import space.yardstore.app.features.studio.HomeContrastTile
import space.yardstore.app.features.studio.HomeGreeting
import space.yardstore.app.features.studio.HomeGreetingDetail
import space.yardstore.app.features.studio.HomeHeroButton
import space.yardstore.app.features.studio.HomeHeroCard
import space.yardstore.app.features.studio.HomeHeroFigure
import space.yardstore.app.features.studio.HomeHeroSurface
import space.yardstore.app.features.studio.HomeQuickActions
import space.yardstore.app.features.studio.HomeRangePicker
import space.yardstore.app.features.studio.HomeRow
import space.yardstore.app.features.studio.HomeSkeleton
import space.yardstore.app.features.studio.HomeStatusBarScrim
import space.yardstore.app.features.studio.HomeTile
import space.yardstore.app.features.studio.StudioPillClearance
import space.yardstore.app.features.studio.StudioRange
import space.yardstore.app.features.studio.studioMoney
import kotlin.coroutines.cancellation.CancellationException

// Admin Home: Studio Home's look (StudioHomeParts) with the platform's figures and queues.

/** What Admin Home shows: the attention counts (each from the endpoint the role may read) and the overview's figures. */
class AdminHomeModel(private val store: AdminStore?, preview: AdminHomeData? = null) : ViewModel() {
    var data by mutableStateOf(preview)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    /** The hero's window. Month first, as in Studio (and again each time Admin opens). */
    var range by mutableStateOf(StudioRange.Month)
    /** The opening of Admin ([AdminStore.visit]) that [data] and [error] belong to. */
    private var loadedVisit by mutableIntStateOf(store?.visit ?: 0)

    /** [data] for this opening of Admin: none (the skeleton) while it still holds an earlier opening's counts. */
    fun dataFor(visit: Int): AdminHomeData? = data?.takeIf { store == null || loadedVisit == visit }

    fun errorFor(visit: Int): String? = error?.takeIf { store == null || loadedVisit == visit }

    /** A new opening of Admin starts from nothing: no counts, no error, the default window. */
    private fun startVisit(visit: Int) {
        if (visit == loadedVisit) return
        loadedVisit = visit
        data = null
        error = null
        range = StudioRange.Month
    }

    suspend fun load() {
        val store = store ?: return
        val visit = store.visit
        startVisit(visit)
        val pages = store.pages
        val readsOverview = AdminHome.showsFigure(store.profile)
        var countsFailure: Exception? = null
        try {
            // Each source alone, and only when the role may read it: a failure only hides its part.
            val loaded = coroutineScope {
                val counts = async {
                    try {
                        store.queueCounts()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        countsFailure = e
                        null
                    }
                }
                // The overview needs abuse.view (a 403 for every other role).
                val overview = async { if (readsOverview) quietly { store.overview() } else null }
                val finance = async { if (AdminPage.Payouts in pages) quietly { store.financeOverview() } else null }
                val review = async { if (AdminPage.BrandReview in pages) quietly { store.onboardings() } else null }
                AdminHomeData.from(counts.await(), overview.await(), finance.await(), review.await(), pages)
            }
            // Admin closed and opened again meanwhile: these belong to the earlier opening.
            if (store.visit != visit) return
            val failed = countsFailure
            if (failed != null && loaded.isEmpty && loaded.isBlank) {
                // The counts failed and nothing else came back: the page's error (the server's words),
                // unless a refresh failed over figures already showing (they stay).
                if (data == null) error = if (store.profile == null) "Sign in to Admin again." else adminMessage(failed)
                return
            }
            data = loaded
            store.queues = loaded.queues
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (store.visit == visit) error = adminMessage(e)
        }
    }

    /**
     * Only the counts behind the bar's badges (queue counts, the payout queue, brand review), never
     * the overview: after an action on another screen, while Home itself is out of sight. Home loads
     * everything again when it is back on top. A source that fails keeps its last count.
     */
    suspend fun loadQueues() {
        val store = store ?: return
        val visit = store.visit
        if (visit != loadedVisit) return
        val pages = store.pages
        val loaded = coroutineScope {
            val counts = async { quietly { store.queueCounts() } }
            val finance = async { if (AdminPage.Payouts in pages) quietly { store.financeOverview() } else null }
            val review = async { if (AdminPage.BrandReview in pages) quietly { store.onboardings() } else null }
            AdminHomeData.from(counts.await(), null, finance.await(), review.await(), pages)
        }
        if (store.visit != visit) return
        val current = data ?: return
        val next = current.withQueues(loaded)
        data = next
        store.queues = next.queues
    }

    private suspend fun <T> quietly(block: suspend () -> T): T? = try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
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
    /** The overview's days (UTC, oldest first, today last). */
    val days: List<String> = emptyList(),
    /** Paid sales per day and currency (newer servers only; empty means the server didn't send them). */
    val salesDaily: List<AdminOverview.SalesDay> = emptyList(),
    /** Brands that claimed their page but haven't published. */
    val claimedNotLive: Int? = null,
) {
    /** No queue count and no orders figure. */
    val isEmpty: Boolean get() = listOf(payoutsWaiting, brandsWaiting, supportOpen, deliveryProblems, claimedNotLive, ordersToday).all { it == null }

    /** Nothing from the overview either. */
    internal val isBlank: Boolean get() = sales30.isEmpty() && orders30 == null && week.isEmpty()

    /** The counts behind the bar's badges. */
    val queues: AdminQueueSnapshot get() = AdminQueueSnapshot(payoutsWaiting, brandsWaiting, supportOpen, deliveryProblems, claimedNotLive)

    /** These figures with [fresh]'s queue counts; a count [fresh] doesn't have keeps its last value. */
    fun withQueues(fresh: AdminHomeData): AdminHomeData = copy(
        payoutsWaiting = fresh.payoutsWaiting ?: payoutsWaiting,
        brandsWaiting = fresh.brandsWaiting ?: brandsWaiting,
        supportOpen = fresh.supportOpen ?: supportOpen,
        deliveryProblems = fresh.deliveryProblems ?: deliveryProblems,
        claimedNotLive = fresh.claimedNotLive ?: claimedNotLive,
    )

    companion object {
        /** Statuses still waiting on an admin's approval (the website's "Awaiting first/second approval"). */
        val awaitingApproval = setOf("requested", "awaiting_second_approval")

        /**
         * Home's figures from what loaded. A queue whose page the role can't open ([pages]) has no
         * count at all: no row, no card, no badge (the rule that hides its tile). Brands waiting come
         * from the review list, else the overview.
         */
        fun from(
            counts: AdminQueueCounts?,
            overview: AdminOverview?,
            finance: AdminFinanceOverview?,
            review: AdminOnboardings?,
            pages: Collection<AdminPage> = AdminPage.entries,
        ) = AdminHomeData(
            payoutsWaiting = finance?.payoutQueue?.filter { it.status in awaitingApproval }?.sumOf { it.n }?.takeIf { AdminPage.Payouts in pages },
            brandsWaiting = if (AdminPage.BrandReview in pages) review?.onboardings?.count { it.status == "submitted" } ?: overview?.brands?.pendingReview else null,
            supportOpen = if (AdminPage.Support in pages) counts?.support else null,
            deliveryProblems = counts?.delivery,
            ordersToday = overview?.daily?.lastOrNull()?.orders,
            sales30 = overview?.sales30.orEmpty().filter { it.minor > 0 }.sortedByDescending { it.minor },
            orders30 = overview?.orders?.last30,
            paid30 = overview?.orders?.paid30,
            week = overview?.daily?.takeLast(7)?.map { it.orders }.orEmpty(),
            days = overview?.daily?.map { it.day }.orEmpty(),
            salesDaily = overview?.salesDaily.orEmpty(),
            claimedNotLive = counts?.golive,
        )
    }
}

/**
 * How Admin Home lays its figures into Studio Home's look (pure, unit-tested). Only what the admin
 * endpoints return, never a made-up number: a part whose data is missing is left out.
 */
object AdminHome {
    /**
     * The hero's figure. [currency] null means [value] is a count of orders. [amountLabel] is what
     * TalkBack reads before the amount.
     */
    data class Hero(
        val label: String,
        val value: Long,
        val currency: String?,
        val delta: String?,
        val also: List<AdminOverview.Sales> = emptyList(),
        val amountLabel: String = label,
    )

    /** The hero's inset card: something real waiting, opened on its own screen (never approved from here). */
    data class Card(val id: String, val lead: String, val text: String, val cta: String, val page: AdminPage)

    /** One "needs attention" row: [page] opens in the app, else [webPath] on the website. */
    data class Attention(val id: String, val title: String, val detail: String, val count: Int, val page: AdminPage? = null, val webPath: String? = null)

    /** The Orders tile under the hero. */
    data class OrdersTile(val value: Int, val caption: String, val extra: String?)

    /**
     * What the hero can show, the first that holds:
     * A sales per day (salesDaily) with at least 7 days: money in every window;
     * B sales as one 30-day total (an older server): that total only;
     * C no sales but orders per day: orders in every window;
     * D no overview: no figure.
     */
    enum class Mode { MoneyWindows, MoneyTotal, Orders, None }

    fun mode(d: AdminHomeData): Mode = when {
        d.sales30.isNotEmpty() && d.salesDaily.isNotEmpty() && d.days.size >= 7 -> Mode.MoneyWindows
        d.sales30.isNotEmpty() -> Mode.MoneyTotal
        d.ordersToday != null -> Mode.Orders
        else -> Mode.None
    }

    /** The windows the hero can switch between (a picker only shows with more than one). */
    fun ranges(d: AdminHomeData): List<StudioRange> = when (mode(d)) {
        Mode.MoneyWindows -> StudioRange.entries.toList()
        Mode.Orders -> if (d.week.isNotEmpty()) StudioRange.entries.toList() else emptyList()
        Mode.MoneyTotal, Mode.None -> emptyList()
    }

    private fun orders(n: Int) = "$n ${if (n == 1) "order" else "orders"}"

    /** "+12 orders past week", from the orders per day (null without 7 days of them). */
    fun weekDelta(week: List<Int>): String? {
        if (week.size < 7) return null
        val n = week.sum()
        return if (n == 0) "No orders past week" else "+${orders(n)} past week"
    }

    /** Paid sales in [currency] on [days] (a day with no row counts as 0). */
    fun salesIn(d: AdminHomeData, currency: String, days: Collection<String>): Long {
        val set = days.toSet()
        return d.salesDaily.filter { it.currency == currency && it.day in set }.sumOf { it.minor }
    }

    /** Today (UTC) and the last 7 days, today last. */
    private fun today(d: AdminHomeData) = listOfNotNull(d.days.lastOrNull())
    private fun last7(d: AdminHomeData) = d.days.takeLast(7)

    /** The other currencies with sales in [days], largest first (the "Also" line). */
    private fun alsoIn(d: AdminHomeData, primary: String, days: List<String>): List<AdminOverview.Sales> =
        d.sales30.map { it.currency }.filter { it != primary }
            .map { AdminOverview.Sales(it, salesIn(d, it, days)) }
            .filter { it.minor > 0 }
            .sortedByDescending { it.minor }

    /** The hero for [range]. Money in the largest currency (the same one in every window); else orders. */
    fun hero(d: AdminHomeData, range: StudioRange): Hero? {
        when (mode(d)) {
            Mode.MoneyWindows -> {
                val primary = d.sales30.first().currency
                val today = today(d)
                val week = last7(d)
                return when (range) {
                    StudioRange.Today -> Hero(
                        "Platform sales", salesIn(d, primary, today), primary,
                        d.ordersToday?.let { if (it == 0) "No orders yet" else orders(it) },
                        alsoIn(d, primary, today), "Platform sales today",
                    )
                    StudioRange.Week -> Hero(
                        "Platform sales", salesIn(d, primary, week), primary,
                        salesIn(d, primary, today).let { t -> if (t > 0) "+${studioMoney(t, primary)} today" else "No sales today" },
                        alsoIn(d, primary, week), "Platform sales, past 7 days",
                    )
                    StudioRange.Month -> Hero(
                        "Platform sales", d.sales30.first().minor, primary,
                        salesIn(d, primary, week).let { w -> if (w > 0) "+${studioMoney(w, primary)} past week" else "No sales past week" },
                        d.sales30.drop(1), "Platform sales, past 30 days",
                    )
                }
            }
            Mode.MoneyTotal -> {
                val top = d.sales30.first()
                return Hero("Platform sales, past 30 days", top.minor, top.currency, weekDelta(d.week), d.sales30.drop(1))
            }
            Mode.Orders -> {
                val today = d.ordersToday ?: return null
                if (d.week.isEmpty()) return Hero("Orders today", today.toLong(), null, null)
                return when (range) {
                    StudioRange.Today -> Hero("Orders", today.toLong(), null, null)
                    StudioRange.Week -> Hero("Orders", d.week.sum().toLong(), null, if (today == 0) "No orders today" else "+${orders(today)} today")
                    StudioRange.Month -> Hero("Orders", (d.orders30 ?: d.week.sum()).toLong(), null, weekDelta(d.week))
                }
            }
            Mode.None -> return null
        }
    }

    /** The Orders tile: it follows the hero's window when the hero shows money by window, else the 30 days. */
    fun ordersTile(d: AdminHomeData, range: StudioRange): OrdersTile? {
        val month = d.orders30?.let { OrdersTile(it, "Past 30 days", d.paid30?.let { p -> "${Formatters.count(p)} paid" }) } ?: return null
        if (mode(d) != Mode.MoneyWindows) return month
        return when (range) {
            StudioRange.Today -> d.ordersToday?.let { OrdersTile(it, "Today", null) } ?: month
            StudioRange.Week -> if (d.week.isNotEmpty()) OrdersTile(d.week.sum(), "Past 7 days", null) else month
            StudioRange.Month -> month
        }
    }

    /**
     * The hero card: the first of payouts, brand review and support with something waiting that
     * the role can open. Closed this visit: no card (no falling through to the next, as in Studio).
     */
    fun card(d: AdminHomeData, pages: List<AdminPage>, dismissed: Set<String> = emptySet()): Card? {
        val card = listOfNotNull(
            d.payoutsWaiting?.takeIf { it > 0 && AdminPage.Payouts in pages }?.let { n ->
                Card(
                    "payouts",
                    "$n ${if (n == 1) "payout" else "payouts"} waiting for approval",
                    "Check each one on Payouts before you approve it.",
                    "Open payouts",
                    AdminPage.Payouts,
                )
            },
            d.brandsWaiting?.takeIf { it > 0 && AdminPage.BrandReview in pages }?.let { n ->
                Card(
                    "review",
                    "$n ${if (n == 1) "brand" else "brands"} waiting for review",
                    "Read each application, then approve it or send it back.",
                    "Open brand review",
                    AdminPage.BrandReview,
                )
            },
            d.supportOpen?.takeIf { it > 0 && AdminPage.Support in pages }?.let { n ->
                Card(
                    "support",
                    "$n unread support ${if (n == 1) "ticket" else "tickets"}",
                    "Shoppers and brands are waiting on Yard.",
                    "Open support",
                    AdminPage.Support,
                )
            },
        ).firstOrNull() ?: return null
        return card.takeIf { it.id !in dismissed }
    }

    /**
     * The rows with something waiting (zero counts are left out, and the card's queue while it shows).
     * A queue whose page the role can't open has no row (no dead end), as it has no tile.
     */
    fun attention(d: AdminHomeData, pages: List<AdminPage>, card: Card?): List<Attention> = buildList {
        d.payoutsWaiting?.takeIf { it > 0 && AdminPage.Payouts in pages }?.let {
            add(Attention("payouts", "Payouts waiting", "Waiting for an approval", it, page = AdminPage.Payouts))
        }
        d.brandsWaiting?.takeIf { it > 0 && AdminPage.BrandReview in pages }?.let {
            add(Attention("review", "Brands waiting for review", "Applications to approve or send back", it, page = AdminPage.BrandReview))
        }
        d.supportOpen?.takeIf { it > 0 && AdminPage.Support in pages }?.let {
            add(Attention("support", "Unread support tickets", "Shoppers and brands waiting on Yard", it, page = AdminPage.Support))
        }
        d.deliveryProblems?.takeIf { it > 0 }?.let {
            add(Attention("delivery", "Problem deliveries", "Opens on the Yard website", it, webPath = "/admin/delivery"))
        }
        d.claimedNotLive?.takeIf { it > 0 }?.let {
            add(Attention("golive", "Claimed, not live yet", "Brands that claimed but haven't published", it, webPath = "/admin/brands"))
        }
    }.filter { it.id != card?.id }

    /** True when the role can read at least one queue (so "All caught up" means something). */
    fun readsAnyQueue(d: AdminHomeData): Boolean = listOf(d.payoutsWaiting, d.brandsWaiting, d.supportOpen, d.deliveryProblems, d.claimedNotLive).any { it != null }

    /**
     * "All caught up": no row, no card showing something waiting, and a queue the role reads.
     * (With the card up, its queue's row is hidden, but it is not caught up.)
     */
    fun caughtUp(d: AdminHomeData, pages: List<AdminPage>, card: Card?): Boolean =
        card == null && attention(d, pages, card).isEmpty() && readsAnyQueue(d)

    fun weekCaption(week: List<Int>): String = week.sum().let { if (it == 0) "No orders yet this week" else "${orders(it)} this week" }

    /** The quick tiles' order before the bar is taken into account. */
    private val tileOrder = listOf(AdminPage.Onboard, AdminPage.Payouts, AdminPage.BrandReview, AdminPage.Support, AdminPage.Users)

    /**
     * The quick tiles: the role's pages in [tileOrder], those without a tab in the bar first, at
     * most four. None at all below two (a lone tile is hidden).
     */
    fun tiles(pages: List<AdminPage>, tabs: List<AdminTab> = AdminTabs.forPages(pages)): List<AdminPage> {
        val tabbed = tabs.mapNotNull { it.page }.toSet()
        val mine = tileOrder.filter { it in pages }
        val tiles = (mine.filter { it !in tabbed } + mine.filter { it in tabbed }).take(4)
        return if (tiles.size < 2) emptyList() else tiles
    }

    fun tileTitle(page: AdminPage): String = if (page == AdminPage.Onboard) "Onboard brand" else page.title

    /** A Tools row's title on Me ("Onboard brands", as on iOS). */
    fun toolTitle(page: AdminPage): String = if (page == AdminPage.Onboard) "Onboard brands" else page.title

    /** The money figure shows only for roles that read the platform's figures. */
    fun showsFigure(profile: AdminProfile?): Boolean = profile?.permissions?.contains("abuse.view") == true

    /** "Ada Obi" → "AO". */
    fun initials(name: String): String =
        name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }.take(2).joinToString("") { it.take(1).uppercase() }.ifEmpty { "A" }
}

internal fun AdminPage.icon(): ImageVector = when (this) {
    AdminPage.Onboard -> Icons.Outlined.AddBusiness
    AdminPage.FoundingBrands -> Icons.Outlined.Storefront
    AdminPage.Payouts -> Icons.Outlined.AccountBalanceWallet
    AdminPage.BrandReview -> Icons.Outlined.FactCheck
    AdminPage.Support -> Icons.Outlined.SupportAgent
    AdminPage.Users -> Icons.Outlined.ManageAccounts
}

internal fun AdminPage.detail(): String = when (this) {
    AdminPage.Onboard -> "From their website, or by hand"
    AdminPage.FoundingBrands -> "Claim links: sent, claimed"
    AdminPage.Payouts -> "Approve or reject brand payouts"
    AdminPage.BrandReview -> "Applications waiting for Yard"
    AdminPage.Support -> "Read and answer Yard Support"
    AdminPage.Users -> "Search, sign-in help, password reset"
}

/** Screenshots only: a model to show instead of loading. */
val LocalAdminHomePreview = staticCompositionLocalOf<AdminHomeModel?> { null }

@Composable
fun AdminHomeView() {
    LocalAdminHomePreview.current?.let { AdminHomeScreen(it); return }
    val admin = LocalAdminStore.current
    val nav = LocalAdminNav.current
    val model: AdminHomeModel = viewModel(key = "admin-home-${admin.profile?.id}") { AdminHomeModel(admin) }
    // Back on Home (its tab, nothing pushed), or a change while it shows: everything again. An
    // approval, a review, a reply or a status change on another screen only marks Home stale: the
    // bar's badges are read again (the counts alone, never the overview) and Home reloads in full
    // when it is back on top.
    val onTop = nav.tab == AdminTab.Home && nav.depthHere() == 0
    val version = admin.dataVersion
    var seen by remember { mutableIntStateOf(version) }
    LaunchedEffect(model, onTop, version) {
        val changed = version != seen
        seen = version
        when {
            onTop -> model.load()
            changed -> model.loadQueues()
        }
    }
    AdminHomeScreen(model)
}

/**
 * Admin Home in Studio Home's look (StudioHomeParts): the violet hero from the top edge of the
 * screen (greeting with the role, platform sales by window, the one real thing waiting), quick
 * tiles, the Orders and Weekly activity tiles, and the rows that need attention. Tools and Sign
 * out are on Me.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AdminHomeScreen(model: AdminHomeModel) {
    val admin = LocalAdminStore.current
    val nav = LocalAdminNav.current
    val context = LocalContext.current
    val haptics = rememberYardHaptics()
    val reduce = rememberReducedMotion()
    val dark = Color.yard.isDark
    var refreshing by remember { mutableStateOf(false) }
    val profile = admin.profile
    val pages = admin.pages
    val tabs = AdminTabs.forPages(pages)
    // Only this opening of Admin's figures (an earlier opening's counts never flash up).
    val d = model.dataFor(admin.visit)
    val error = model.errorFor(admin.visit)
    val name = profile?.name?.ifBlank { null } ?: "Yard admin"
    val card = d?.let { AdminHome.card(it, pages, admin.dismissedCards) }
    val openWeb = { path: String -> WebPages.open(context, Config.webUrl(path), darkTheme = dark) }
    val open = { page: AdminPage -> nav.open(page, tabs) }

    val window = LocalYardWindow.current
    val shortAndWide = window.heightClass == YardHeightClass.Compact && window.width >= 600.dp
    val scroll = rememberScrollState()
    var heroPx by remember { mutableIntStateOf(0) }
    val statusPx = WindowInsets.statusBars.getTop(LocalDensity.current)
    // The violet is still behind the status bar (light icons, no canvas strip).
    val heroBehind by remember(statusPx) { derivedStateOf { heroPx == 0 || scroll.value < heroPx - statusPx } }
    LaunchedEffect(nav, heroBehind) { nav.heroUnderStatusBar = heroBehind }

    val refreshState = rememberPullToRefreshState()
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
        state = refreshState,
        indicator = { PullToRefreshDefaults.Indicator(refreshState, refreshing, Modifier.align(Alignment.TopCenter).statusBarsPadding()) },
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(scroll)
                .padding(bottom = StudioPillClearance + Spacing.l),
        ) {
            // The words clear a side cutout, as the body below does (the two line up).
            HomeHeroSurface(contentMaxWidth = AdminContentMaxWidth, clearSideCutout = true, modifier = Modifier.onSizeChanged { heroPx = it.height }) {
                HomeGreeting(
                    initials = AdminHome.initials(name),
                    imageSrc = profile?.photoSrc,
                    name = name,
                    detail = profile?.role?.ifBlank { null }?.let { AdminRules.roleLabel(it) },
                    detailStyle = HomeGreetingDetail.Chip,
                    avatarLabel = "$name, open Me",
                    onAvatar = { haptics.tick(); nav.select(AdminTab.Me) },
                ) {
                    HomeHeroButton(Icons.Filled.Close, label = "Close Admin") { admin.close() }
                }
                val hero = d?.let { AdminHome.hero(it, model.range) }
                if (AdminHome.showsFigure(profile) && (d == null && error == null || hero != null)) {
                    Spacer(Modifier.height(Spacing.xl))
                    val amount = hero?.let { if (it.currency != null) studioMoney(it.value, it.currency) else Formatters.count(it.value.toInt()) }
                    val ranges = d?.let { AdminHome.ranges(it) }.orEmpty()
                    HomeHeroFigure(
                        label = hero?.label ?: "Platform sales",
                        amount = amount,
                        amountDescription = "${hero?.amountLabel.orEmpty()}: ${amount.orEmpty()}",
                        delta = hero?.delta,
                        note = hero?.also?.takeIf { it.isNotEmpty() }?.joinToString(" · ", prefix = "Also ") { studioMoney(it.minor, it.currency) },
                        loadingLabel = "Loading figures",
                        picker = if (ranges.size > 1) ({ HomeRangePicker(ranges, model.range, { it.title }) { r -> model.range = r } }) else null,
                    )
                }
                AnimatedVisibility(
                    visible = card != null,
                    enter = fadeIn(Motion.or(reduce) { Motion.spring() }) + expandVertically(Motion.or(reduce) { Motion.spring() }),
                    exit = fadeOut(Motion.or(reduce) { Motion.fade() }) + shrinkVertically(Motion.or(reduce) { Motion.standard() }),
                ) {
                    // The last card while it leaves (so its words don't change on the way out).
                    var shown by remember { mutableStateOf(card) }
                    if (card != null) shown = card
                    val c = shown ?: return@AnimatedVisibility
                    HomeHeroCard(
                        c.lead, c.text, c.cta,
                        slide = false,
                        // A phone on its side: the button beside the words, above the floating bar at rest.
                        ctaBeside = shortAndWide,
                        onOpen = { open(c.page) },
                        onClose = { haptics.tick(); admin.dismissCard(c.id) },
                    )
                }
            }

            Column(
                Modifier
                    // The hero's words clear a side cutout the same way, so the two line up.
                    .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal))
                    .adaptiveContentWidth(maxWidth = AdminContentMaxWidth)
                    .padding(horizontal = Spacing.gutter)
                    .padding(top = Spacing.l),
                verticalArrangement = Arrangement.spacedBy(Spacing.s),
            ) {
                val tiles = AdminHome.tiles(pages, tabs)
                if (tiles.isNotEmpty()) {
                    HomeQuickActions(tiles.mapIndexed { i, page ->
                        HomeTile(AdminHome.tileTitle(page), page.icon(), accent = i == 0) { open(page) }
                    })
                } else if (profile != null && pages.isEmpty()) {
                    Text(
                        "Your role has no admin pages in the app yet. Use the Yard website.",
                        style = YardFonts.callout,
                        color = Color.yard.ink3,
                        modifier = Modifier.padding(vertical = Spacing.s),
                    )
                }
                val state = when {
                    d == null && error != null -> HomeState.Error
                    d == null -> HomeState.Loading
                    else -> HomeState.Data
                }
                AnimatedContent(
                    targetState = state,
                    transitionSpec = { fadeIn(Motion.or(reduce) { Motion.crossfade() }) togetherWith fadeOut(Motion.or(reduce) { Motion.crossfade() }) },
                    label = "admin-home-body",
                ) { s ->
                    when (s) {
                        HomeState.Loading -> HomeSkeleton()
                        HomeState.Error -> Box(Modifier.fillMaxWidth().padding(top = Spacing.xl)) { EmptyState.Error(error.orEmpty()) { model.load() } }
                        HomeState.Data -> {
                            val data = d ?: return@AnimatedContent
                            Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                                AdminHomeBody(data, model.range, pages, card, onOpen = open, onWeb = openWeb)
                            }
                        }
                    }
                }
            }
        }
        HomeStatusBarScrim(visible = !heroBehind)
    }
}

private enum class HomeState { Loading, Error, Data }

/** The loaded part under the tiles: Orders beside Weekly activity (when the overview loaded), then what needs attention. */
@Composable
private fun AdminHomeBody(d: AdminHomeData, range: StudioRange, pages: List<AdminPage>, card: AdminHome.Card?, onOpen: (AdminPage) -> Unit, onWeb: (String) -> Unit) {
    AdminHome.ordersTile(d, range)?.let { orders ->
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
            HomeContrastTile(
                "Orders",
                Icons.AutoMirrored.Outlined.ReceiptLong,
                value = Formatters.count(orders.value),
                caption = orders.caption,
                modifier = Modifier.weight(1f).fillMaxHeight(),
                extra = orders.extra,
            )
            HomeActivityTile(
                "Weekly activity",
                AdminHome.weekCaption(d.week),
                d.week.map { it.toFloat() },
                description = "Orders each day of the last 7 days, today last",
                modifier = Modifier.weight(1f).fillMaxHeight(),
                // "169 orders this week" wraps on a narrow phone instead of being cut off.
                captionMaxLines = 2,
            )
        }
    }
    if (AdminHome.caughtUp(d, pages, card)) {
        HomeRow("All caught up", "Nothing is waiting on you right now", Icons.Outlined.CheckCircle, onClick = null)
        return
    }
    val items = AdminHome.attention(d, pages, card)
    items.forEach { item ->
        val icon = when (item.id) {
            "payouts" -> Icons.Outlined.AccountBalanceWallet
            "review" -> Icons.Outlined.FactCheck
            "support" -> Icons.Outlined.SupportAgent
            "golive" -> Icons.Outlined.Storefront
            else -> Icons.Outlined.LocalShipping
        }
        val open: (() -> Unit)? = item.page?.let { p -> { onOpen(p) } } ?: item.webPath?.let { path -> { onWeb(path) } }
        HomeRow(item.title, item.detail, icon, value = Formatters.count(item.count), onClick = open)
    }
}
