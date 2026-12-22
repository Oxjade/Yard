package space.yardstore.app.features.admin

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import space.yardstore.app.core.Config
import space.yardstore.app.core.Formatters
import space.yardstore.app.core.WebPages
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardIcons
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.adaptiveContentWidth
import space.yardstore.app.designsystem.or
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.studio.HomeAction
import space.yardstore.app.features.studio.HomeActionCard
import space.yardstore.app.features.studio.HomeBalance
import space.yardstore.app.features.studio.HomeCardPair
import space.yardstore.app.features.studio.HomeCardSlot
import space.yardstore.app.features.studio.HomeCountCard
import space.yardstore.app.features.studio.HomeFigure
import space.yardstore.app.features.studio.HomeGroupGap
import space.yardstore.app.features.studio.HomeHeroButton
import space.yardstore.app.features.studio.HomeHeroSurface
import space.yardstore.app.features.studio.HomePage
import space.yardstore.app.features.studio.HomePersonIcon
import space.yardstore.app.features.studio.HomeQuickActions
import space.yardstore.app.features.studio.HomeRow
import space.yardstore.app.features.studio.HomeSectionTitle
import space.yardstore.app.features.studio.HomeSkeleton
import space.yardstore.app.features.studio.HomeState
import space.yardstore.app.features.studio.HomeWeekCard
import space.yardstore.app.features.studio.ordersThisWeek

// Admin Home: Studio Home's look (StudioHomeHero, StudioHomeParts) with the platform's figures and queues.

/** What Admin Home shows: the attention counts (each from the endpoint the role may read) and the overview's figures. */
class AdminHomeModel(private val store: AdminStore?, preview: AdminHomeData? = null) : ViewModel() {
    var data by mutableStateOf(preview)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    /** The opening of Admin ([AdminStore.visit]) that [data] and [error] belong to. */
    private var loadedVisit by mutableIntStateOf(store?.visit ?: 0)

    /** [data] for this opening of Admin: none (the skeleton) while it still holds an earlier opening's counts. */
    fun dataFor(visit: Int): AdminHomeData? = data?.takeIf { store == null || loadedVisit == visit }

    fun errorFor(visit: Int): String? = error?.takeIf { store == null || loadedVisit == visit }

    /** A new opening of Admin starts from nothing: no counts, no error. */
    private fun startVisit(visit: Int) {
        if (visit == loadedVisit) return
        loadedVisit = visit
        data = null
        error = null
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
            if (failed != null && loaded.isEmpty) {
                // The counts failed and nothing else came back: the page's error (the server's words),
                // unless a refresh failed over figures already showing (they stay).
                if (data == null) error = adminMessage(failed)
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
    /** Paid sales of the last 30 days per currency, largest first (zero totals left out). */
    val sales30: List<AdminOverview.Sales> = emptyList(),
    /** Orders placed in the last 30 days, and how many of them are paid. */
    val orders30: Int? = null,
    val paid30: Int? = null,
    /** Orders per day (UTC) for the last 7 days, today last; empty without the overview. */
    val week: List<Int> = emptyList(),
    /** Brands that claimed their page but haven't published. */
    val claimedNotLive: Int? = null,
) {
    /** Nothing loaded: no queue count, and nothing from the overview. */
    val isEmpty: Boolean
        get() = listOf(payoutsWaiting, brandsWaiting, supportOpen, deliveryProblems, claimedNotLive, orders30).all { it == null } && sales30.isEmpty() && week.isEmpty()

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
            sales30 = overview?.sales30.orEmpty().filter { it.minor > 0 }.sortedByDescending { it.minor },
            orders30 = overview?.orders?.last30,
            paid30 = overview?.orders?.paid30,
            week = overview?.daily?.takeLast(7)?.map { it.orders }.orEmpty(),
            claimedNotLive = counts?.golive,
        )
    }
}

/**
 * How Admin Home lays its figures into Studio Home's look (pure, unit-tested). Only what the admin
 * endpoints return, never a made-up number: a part whose data is missing is left out.
 */
object AdminHome {
    /** The balance on the violet card: its [label], and money ([HomeFigure.currency] set) or a count of orders. */
    internal data class Hero(val label: String, val figure: HomeFigure)

    /** The card under the quick actions: something real waiting, opened on its own screen (never approved from here). */
    data class Card(val id: String, val lead: String, val text: String, val cta: String, val page: AdminPage)

    /** One "needs attention" row: [page] opens in the app, else [webPath] on the website. */
    data class Attention(val id: String, val title: String, val detail: String, val count: Int, val page: AdminPage? = null, val webPath: String? = null)

    /**
     * The last 30 days' paid sales in the largest currency, with the others beside it; the orders of
     * those days when nothing sold; null without the overview (no figure on the card).
     */
    internal fun hero(d: AdminHomeData): Hero? {
        val top = d.sales30.firstOrNull()
            ?: return d.orders30?.let { Hero("Orders, past 30 days", HomeFigure(it.toLong(), null)) }
        val also = d.sales30.drop(1).map { HomeFigure(it.minor, it.currency) }
        return Hero("Platform sales, past 30 days", HomeFigure(top.minor, top.currency, also))
    }

    /**
     * The card under the quick actions: the first of payouts, brand review and support with something waiting that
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

    /** The quick actions' order before the bar is taken into account. */
    private val tileOrder = listOf(AdminPage.Onboard, AdminPage.Payouts, AdminPage.BrandReview, AdminPage.Support, AdminPage.Users)

    /**
     * The quick actions: the role's pages in [tileOrder], those without a tab in the bar first, at
     * most four. None at all below two (a lone action is hidden).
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
    AdminPage.Onboard -> YardIcons.Storefront
    AdminPage.FoundingBrands -> YardIcons.Storefront
    AdminPage.Payouts -> YardIcons.Wallet
    AdminPage.BrandReview -> YardIcons.SealCheck
    AdminPage.Support -> YardIcons.Lifebuoy
    AdminPage.Users -> YardIcons.Users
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
 * Admin Home in Studio Home's look (StudioHomeHero, StudioHomeParts): the violet card with the
 * person's icon, the way out and the platform's sales of the last 30 days (the eye hides them), the
 * round quick actions, the one real thing waiting, Orders beside This week, and the rows that need
 * attention. Tools and Sign out are on Me.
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
    val hero = d?.let { AdminHome.hero(it) }
    val openWeb = { path: String -> WebPages.open(context, Config.webUrl(path), darkTheme = dark) }
    val open = { page: AdminPage -> nav.open(page, tabs) }

    HomePage(
        refreshing = refreshing,
        onRefresh = {
            refreshing = true
            haptics.tick()
            model.viewModelScope.launch {
                model.load()
                refreshing = false
            }
        },
        onHeroUnderStatusBar = { nav.heroUnderStatusBar = it },
        // Clear of a side cutout, and one readable column on a wide window.
        column = Modifier
            .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal))
            .adaptiveContentWidth(maxWidth = AdminContentMaxWidth),
        hero = { pull ->
            HomeHeroSurface(
                pull,
                refreshing,
                leading = {
                    HomePersonIcon(name, AdminHome.initials(name), profile?.photoSrc, clickLabel = "Me") { haptics.tick(); nav.select(AdminTab.Me) }
                },
                trailing = { HomeHeroButton(YardIcons.XBold, label = "Close Admin") { admin.close() } },
                // While loading only for a role that will get one: the card never changes height for nothing.
                figure = if (AdminHome.showsFigure(profile) && (d == null && error == null || hero != null)) {
                    { HomeBalance(hero?.label.orEmpty(), hero?.figure, loadingLabel = "Loading figures") }
                } else {
                    null
                },
            )
        },
    ) {
        if (profile != null && pages.isEmpty()) {
            Text("Your role has no admin pages in the app yet. Use the Yard website.", style = YardFonts.callout, color = Color.yard.ink3)
        }
        val tiles = AdminHome.tiles(pages, tabs)
        HomeQuickActions(tiles.mapIndexed { i, page -> HomeAction(AdminHome.tileTitle(page), page.icon(), main = i == 0) { open(page) } })
        // A role with no quick actions: what comes first keeps the page's own distance from the violet.
        HomeCardSlot(card, top = if (tiles.isEmpty() && pages.isNotEmpty()) 0.dp else HomeGroupGap) { c ->
            HomeActionCard(c.lead, c.text, c.cta, c.page.icon(), onOpen = { open(c.page) }, onClose = { haptics.tick(); admin.dismissCard(c.id) })
        }
        AnimatedContent(
            targetState = when {
                d != null -> HomeState.Data
                error != null -> HomeState.Error
                else -> HomeState.Loading
            },
            modifier = Modifier.padding(top = if (tiles.isEmpty() && pages.isNotEmpty() && card == null) 0.dp else HomeGroupGap),
            transitionSpec = { fadeIn(Motion.or(reduce) { Motion.crossfade() }) togetherWith fadeOut(Motion.or(reduce) { Motion.crossfade() }) },
            label = "admin-home-body",
        ) { state ->
            when (state) {
                HomeState.Loading -> HomeSkeleton()
                HomeState.Error -> Box(Modifier.fillMaxWidth()) { EmptyState.Error(error.orEmpty()) { model.load() } }
                HomeState.Data -> Column { AdminHomeBody(d ?: return@Column, pages, card, onOpen = open, onWeb = openWeb) }
            }
        }
    }
}

/** The loaded part: Orders beside This week (when the overview loaded), then what needs attention. */
@Composable
private fun AdminHomeBody(d: AdminHomeData, pages: List<AdminPage>, card: AdminHome.Card?, onOpen: (AdminPage) -> Unit, onWeb: (String) -> Unit) {
    if (d.orders30 != null) {
        HomeCardPair {
            HomeCountCard("Orders", YardIcons.Package, value = Formatters.count(d.orders30), caption = "Past 30 days", extra = d.paid30?.let { "${Formatters.count(it)} paid" })
            HomeWeekCard(d.week.map { it.toFloat() }, description = "Orders each day of the last 7 days, today last", count = ordersThisWeek(d.week.sum()))
        }
    }
    val items = AdminHome.attention(d, pages, card)
    val caughtUp = AdminHome.caughtUp(d, pages, card)
    if (items.isEmpty() && !caughtUp) return
    HomeSectionTitle("To do")
    if (caughtUp) HomeRow("All caught up", "Nothing is waiting on you right now", YardIcons.CheckCircle, onClick = null)
    items.forEach { item ->
        val icon = when (item.id) {
            "payouts" -> YardIcons.Wallet
            "review" -> YardIcons.SealCheck
            "support" -> YardIcons.Lifebuoy
            "golive" -> YardIcons.Storefront
            else -> YardIcons.Truck
        }
        val open: (() -> Unit)? = item.page?.let { p -> { onOpen(p) } } ?: item.webPath?.let { path -> { onWeb(path) } }
        HomeRow(item.title, item.detail, icon, value = Formatters.count(item.count), onClick = open)
    }
}
