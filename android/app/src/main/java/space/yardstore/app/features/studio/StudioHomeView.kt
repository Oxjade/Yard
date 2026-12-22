package space.yardstore.app.features.studio

import android.content.Context
import android.content.Intent
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.launch
import space.yardstore.app.core.Config
import space.yardstore.app.core.Formatters
import space.yardstore.app.core.models.ShopperBrand
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardIcons
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.RemoteImage
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.monospacedDigits
import space.yardstore.app.designsystem.or
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.yard
import kotlin.coroutines.cancellation.CancellationException

/** Studio Home's data: the 7-day dashboard (its `sales` also carries the last 30 days). */
class StudioHomeModel(private val store: StudioStore?, preview: StudioDashboard? = null, previewSuggestions: List<StudioProposal> = emptyList()) : ViewModel() {
    /** The last dashboard: it stays on screen while a newer one loads, and when that fails. */
    var dashboard by mutableStateOf(preview)
        private set
    /** Suggestions from Yard still waiting (the to-do "Yard prepared N products for you"). */
    var suggestions by mutableStateOf(previewSuggestions)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    suspend fun load() {
        val store = store ?: return
        try {
            val d = store.dashboard(7)
            dashboard = d
            store.brandCurrency = d.brand.currency
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = APIError.messageFor(if (e is APIError) e else APIError.network(e))
        }
        // Not on the dashboard: a failure only hides the to-do row.
        try {
            suggestions = store.proposals("pending").items.filter { it.isPending }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }
}

/** Opens the system share sheet for a brand's shop page. */
internal fun shareShop(context: Context, handle: String, name: String) {
    val url = Config.webUrl("/brands/$handle")
    val send = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_SUBJECT, name)
        putExtra(Intent.EXTRA_TEXT, "$name on Yard: $url")
    }
    runCatching { context.startActivity(Intent.createChooser(send, "Share $name").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}

/** Screenshots only: a model to show instead of loading (e.g. `StudioHomeModel(null)` = loading). */
val LocalStudioHomePreview = staticCompositionLocalOf<StudioHomeModel?> { null }

@Composable
fun StudioHomeView() {
    LocalStudioHomePreview.current?.let { StudioHomeScreen(it); return }
    val studio = LocalStudioStore.current
    val nav = LocalStudioNav.current
    // Kept per brand for as long as the app runs: coming back to Home (its tab, nothing pushed) or to
    // Studio shows the last figures at once and reads them again behind them.
    val model: StudioHomeModel = viewModel(key = "studio-home-${studio.generation}") { StudioHomeModel(studio) }
    val onTop = nav.tab == StudioTab.Home && nav.stack(StudioTab.Home).isEmpty()
    LaunchedEffect(model, onTop) { if (onTop) model.load() }
    StudioHomeScreen(model)
}

/**
 * Studio Home: the violet card with the shop's icon, messages and the last 30 days' sales (the eye
 * hides every amount), three round actions, the one card worth acting on, Orders beside This week,
 * then what to do and the shop's numbers as plain rows.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun StudioHomeScreen(model: StudioHomeModel) {
    val studio = LocalStudioStore.current
    val nav = LocalStudioNav.current
    val context = LocalContext.current
    val haptics = rememberYardHaptics()
    val reduce = rememberReducedMotion()
    var refreshing by remember { mutableStateOf(false) }
    val brand = studio.activeBrand
    val d = model.dashboard
    val brandName = d?.brand?.name?.ifBlank { null } ?: brand?.name ?: "your shop"
    val handle = d?.brand?.handle?.ifBlank { null } ?: brand?.handle.orEmpty()
    // The card the seller closed (this visit only): closing it moves the to-do into the rows.
    var dismissed by rememberSaveable { mutableStateOf("") }

    val onSuggestions = { nav.push(StudioRoute.Suggestions(focusAcceptAll = true), StudioTab.Products) }
    val onShare = { shareShop(context, handle, brandName) }
    val card = homeCard(brand, d, model.suggestions, brandName).takeIf { it?.id != dismissed }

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
        hero = { pull ->
            HomeHeroSurface(
                pull,
                refreshing,
                leading = {
                    val switches = studio.studioBrands.size > 1
                    HomeShopIcon(brandName, brand?.mark ?: brandName.take(1).uppercase(), brand?.logoSrc, clickLabel = if (switches) "Switch brand" else "Me") {
                        haptics.tick()
                        if (switches) studio.showsBrandPicker = true else nav.select(StudioTab.Me)
                    }
                },
                trailing = {
                    val unread = d?.unreadMessages ?: 0
                    HomeHeroButton(
                        YardIcons.ChatCircleDots,
                        label = "Inbox",
                        description = if (unread > 0) "Inbox, $unread unread" else "Inbox",
                        dot = unread > 0,
                    ) { nav.push(StudioRoute.Inbox, StudioTab.Me) }
                },
                figure = {
                    // Failed with nothing to show yet: the bars stay, still; the error is under the card.
                    val failed = d == null && model.error != null
                    HomeBalance(
                        "30-day sales",
                        d?.let { HomeFigure(it.sales.month.netMinor, it.brand.currency) },
                        loadingLabel = if (failed) "Sales didn't load" else "Loading sales",
                        still = failed,
                    )
                },
            )
        },
    ) {
        StudioCourierReadyBanner(Modifier.padding(bottom = HomeGroupGap)) { nav.push(StudioRoute.CourierPickup, StudioTab.Me) }
        HomeQuickActions(
            listOfNotNull(
                HomeAction("Share shop", YardIcons.Export, onClick = onShare).takeIf { handle.isNotBlank() },
                HomeAction("Add product", YardIcons.PlusBold, main = true) { nav.select(StudioTab.Add) },
                HomeAction("Payouts", YardIcons.Wallet) { nav.push(StudioRoute.Payouts, StudioTab.Me) }.takeIf { studio.seesPayouts },
            ),
        )
        HomeCardSlot(card) { c ->
            HomeActionCard(
                c.lead,
                c.text,
                c.cta,
                c.action.icon,
                slide = c.action == HomeCardAction.Suggestions,
                onOpen = {
                    when (c.action) {
                        HomeCardAction.Suggestions -> onSuggestions()
                        HomeCardAction.Add -> nav.select(StudioTab.Add)
                        HomeCardAction.Share -> onShare()
                        HomeCardAction.Support -> nav.push(StudioRoute.Support, StudioTab.Me)
                    }
                },
                onClose = { haptics.tick(); dismissed = c.id },
            )
        }
        AnimatedContent(
            targetState = when {
                d != null -> HomeState.Data
                model.error != null -> HomeState.Error
                else -> HomeState.Loading
            },
            modifier = Modifier.padding(top = HomeGroupGap),
            transitionSpec = { fadeIn(Motion.or(reduce) { Motion.crossfade() }) togetherWith fadeOut(Motion.or(reduce) { Motion.crossfade() }) },
            label = "studio-home",
        ) { state ->
            when (state) {
                HomeState.Loading -> HomeSkeleton()
                HomeState.Error -> Box(Modifier.fillMaxWidth()) { EmptyState.Error(model.error.orEmpty()) { model.load() } }
                HomeState.Data -> Column {
                    val data = model.dashboard ?: return@Column
                    HomeCardPair {
                        val month = data.sales.month
                        HomeCountCard(
                            "Orders",
                            YardIcons.Package,
                            value = Formatters.count(month.orders),
                            caption = "Past 30 days",
                            detail = if (month.refundedMinor > 0) "${studioMoney(month.refundedMinor, data.brand.currency)} refunded" else null,
                        ) { nav.select(StudioTab.Orders) }
                        HomeWeekCard(
                            data.series.points.takeLast(7).map { it.netMinor.coerceAtLeast(0L).toFloat() },
                            description = "Net sales each day of the last 7 days, today last",
                            count = ordersThisWeek(data.sales.week.orders),
                        )
                    }
                    TodoRows(
                        d = data,
                        suggestions = if (card?.action == HomeCardAction.Suggestions) emptyList() else model.suggestions,
                        onSuggestions = onSuggestions,
                        onShip = { nav.ordersTab = StudioOrdersTab.New; nav.select(StudioTab.Orders) },
                        onLowStock = { nav.productsFilter = StudioProductFilter.LowStock; nav.select(StudioTab.Products) },
                        onMessages = { nav.push(StudioRoute.Inbox, StudioTab.Me) },
                        onWebsite = { nav.push(StudioRoute.WebsitePieces, StudioTab.Products) },
                    )
                    YourShop(data) { id -> nav.push(StudioRoute.Product(id), StudioTab.Products) }
                }
            }
        }
    }
}

/** What a Home shows under its quick actions. */
internal enum class HomeState { Loading, Error, Data }

// region The card worth acting on

private enum class HomeCardAction(val icon: ImageVector) {
    Suggestions(YardIcons.Sparkle),
    Add(YardIcons.Storefront),
    Share(YardIcons.Export),
    Support(YardIcons.Warning),
}

/** The card under the quick actions: one thing worth doing now. */
private data class HomeCard(val id: String, val lead: String, val text: String, val cta: String, val action: HomeCardAction)

private fun homeCard(brand: ShopperBrand?, d: StudioDashboard?, suggestions: List<StudioProposal>, brandName: String): HomeCard? = when {
    brand?.isRestricted == true -> HomeCard(
        "restricted", "Publishing is paused", "Yard paused publishing and replies for $brandName. Ask Yard Support what to change.",
        "Message Yard Support", HomeCardAction.Support,
    )
    suggestions.isNotEmpty() -> {
        val (title, _) = StudioBatch.preparedLine(suggestions)
        HomeCard("suggestions", title, "Nothing goes live until you accept.", if (suggestions.size == 1) "Accept it" else "Accept all", HomeCardAction.Suggestions)
    }
    brand?.isPendingReview == true -> HomeCard(
        "review", "Your shop is in review", "Add products now. They go live once Yard approves $brandName.",
        "Add a product", HomeCardAction.Add,
    )
    d != null && d.sales.month.orders == 0 -> HomeCard(
        "first-order", "Get your first order", "Share your shop link so people can find you on Yard.",
        "Share shop", HomeCardAction.Share,
    )
    else -> null
}

// endregion

// region Rows

@Composable
private fun TodoRows(d: StudioDashboard, suggestions: List<StudioProposal>, onSuggestions: () -> Unit, onShip: () -> Unit, onLowStock: () -> Unit, onMessages: () -> Unit, onWebsite: () -> Unit) {
    data class Todo(val title: String, val detail: String, val count: Int, val icon: ImageVector, val action: () -> Unit)
    val items = buildList {
        if (suggestions.isNotEmpty()) {
            val (title, detail) = StudioBatch.preparedLine(suggestions)
            add(Todo(title, detail, suggestions.size, YardIcons.Sparkle, onSuggestions))
        }
        if (d.toShip.total > 0) add(Todo("Orders to ship", "${d.toShip.paid} new · ${d.toShip.processing} preparing", d.toShip.total, YardIcons.Truck, onShip))
        if (d.lowStock.variants > 0) add(Todo("Low stock", "${d.lowStock.products} ${if (d.lowStock.products == 1) "product" else "products"} at ${d.lowStock.threshold} or fewer", d.lowStock.variants, YardIcons.Warning, onLowStock))
        d.unreadMessages?.takeIf { it > 0 }?.let { add(Todo("Unread messages", "Customers waiting for a reply", it, YardIcons.ChatCircleDots, onMessages)) }
        if (d.websitePieces > 0) add(Todo("New from your website", "Ready to add to Yard", d.websitePieces, YardIcons.GlobeSimple, onWebsite))
    }
    Column {
        HomeSectionTitle("To do")
        if (items.isEmpty()) {
            HomeRow("All caught up", "Nothing is waiting on you right now", YardIcons.CheckCircle, onClick = null)
        } else {
            items.forEach { t -> HomeRow(t.title, t.detail, t.icon, value = Formatters.count(t.count), onClick = t.action) }
        }
    }
}

/** "Your shop": store views and the best sellers, as the same rows. */
@Composable
private fun YourShop(d: StudioDashboard, onOpen: (String) -> Unit) {
    Column {
        HomeSectionTitle("Your shop")
        HomeRow(
            "Shop views",
            "${Formatters.count(d.storeViews.today)} today · ${Formatters.count(d.storeViews.month)} in 30 days",
            YardIcons.Storefront,
            value = Formatters.count(d.storeViews.week),
            valueCaption = "7 days",
            onClick = null,
        )
        if (d.topProducts.isEmpty()) {
            HomeRow("Best sellers", "Your top products of the last ${d.series.days} days show here after your first sales", YardIcons.Package, onClick = null)
        } else {
            d.topProducts.forEach { p ->
                HomeRow(
                    p.title,
                    "${p.units} sold",
                    value = studioMoney(p.revenueMinor, p.currency),
                    valueCurrency = p.currency,
                    image = { disc -> RemoteImage(Config.url(p.image?.src), disc, maxPixelSize = 160) },
                    onClick = { onOpen(p.productId) },
                )
            }
        }
    }
}

// endregion

/** A list row: icon disc, title + detail, optional count badge, chevron (Studio Me and lists). */
@Composable
fun StudioRow(
    title: String,
    detail: String?,
    icon: ImageVector,
    modifier: Modifier = Modifier,
    count: Int? = null,
    tint: Color = Color.yard.ink,
    titleLines: Int = 1,
    trailing: (@Composable () -> Unit)? = null,
    onClick: (() -> Unit)?,
) {
    val haptics = rememberYardHaptics()
    Row(
        modifier
            .fillMaxWidth()
            .then(if (onClick != null) Modifier.pressableClick(onClickLabel = title) { haptics.click(); onClick() } else Modifier)
            .padding(horizontal = Spacing.l, vertical = Spacing.m),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Spacing.m),
    ) {
        Box(Modifier.size(40.dp).background(Color.yard.surface2, CircleShape), contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(20.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(title, style = YardFonts.headline, color = tint, maxLines = titleLines, overflow = TextOverflow.Ellipsis)
            if (!detail.isNullOrBlank()) Text(detail, style = YardFonts.caption, color = Color.yard.ink3, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        if (count != null && count > 0) {
            Text(
                Formatters.count(count),
                style = YardFonts.captionEmphasis.monospacedDigits(),
                color = Color.yard.onAcid,
                modifier = Modifier.background(Color.yard.acid, YardShapes.pill).padding(horizontal = 9.dp, vertical = 3.dp),
            )
        }
        if (trailing != null) trailing()
        if (onClick != null && trailing == null) Icon(YardIcons.CaretRightBold, contentDescription = null, tint = Color.yard.ink3, modifier = Modifier.size(16.dp))
    }
}

