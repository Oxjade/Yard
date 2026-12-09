package space.yardstore.app.features.studio

import android.content.Context
import android.content.Intent
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardDoubleArrowRight
import androidx.compose.material.icons.outlined.AccountBalanceWallet
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.outlined.IosShare
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.LocalShipping
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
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
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.RemoteImage
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.components.shimmering
import space.yardstore.app.designsystem.monospacedDigits
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.yard
import kotlin.coroutines.cancellation.CancellationException

/** Studio Home's data: the 7-day dashboard (its `sales` already carries today / week / month). */
class StudioHomeModel(private val store: StudioStore?, preview: StudioDashboard? = null, previewSuggestions: List<StudioProposal> = emptyList()) : ViewModel() {
    var week by mutableStateOf(preview)
        private set
    /** Suggestions from Yard still waiting (the to-do "Yard prepared N products for you"). */
    var suggestions by mutableStateOf(previewSuggestions)
        private set
    /** The hero's window. Month first, so "+₦… past week" reads like a wallet's balance and delta. */
    var range by mutableStateOf(StudioRange.Month)
    var isLoading by mutableStateOf(preview == null)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    suspend fun load(force: Boolean = false) {
        val store = store ?: return
        if (!force && week != null) return
        isLoading = week == null
        try {
            val d = store.dashboard(7)
            week = d
            store.brandCurrency = d.brand.currency
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = APIError.messageFor(if (e is APIError) e else APIError.network(e))
        } finally {
            isLoading = false
        }
        // Not on the dashboard: a failure only hides the to-do row.
        try {
            suggestions = store.proposals("pending").items.filter { it.isPending }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }

    fun pick(r: StudioRange) {
        range = r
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

/** Screenshots only: a model to show instead of loading (e.g. `StudioHomeModel(null)` = the skeleton). */
val LocalStudioHomePreview = staticCompositionLocalOf<StudioHomeModel?> { null }

@Composable
fun StudioHomeView() {
    LocalStudioHomePreview.current?.let { StudioHomeScreen(it); return }
    val studio = LocalStudioStore.current
    val model: StudioHomeModel = viewModel(key = "studio-home-${studio.generation}") { StudioHomeModel(studio) }
    LaunchedEffect(model) { model.load() }
    StudioHomeScreen(model)
}

/**
 * Studio Home, a wallet: the violet hero (greeting, sales for the picked window, the "+… past week"
 * pill and one inset action card), four action tiles, the contrast Orders tile beside Weekly
 * activity, then the to-do rows and the shop's numbers, on pure black (off-white in light).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun StudioHomeScreen(model: StudioHomeModel) {
    val studio = LocalStudioStore.current
    val nav = LocalStudioNav.current
    val context = LocalContext.current
    val haptics = rememberYardHaptics()
    var refreshing by remember { mutableStateOf(false) }
    val brand = studio.activeBrand
    val d = model.week
    val brandName = d?.brand?.name?.ifBlank { null } ?: brand?.name ?: "your shop"
    val handle = d?.brand?.handle?.ifBlank { null } ?: brand?.handle.orEmpty()
    // The inset card the seller closed (this visit only): closing it moves the to-do into the rows.
    var dismissed by rememberSaveable { mutableStateOf("") }

    val onSuggestions = { nav.push(StudioRoute.Suggestions(focusAcceptAll = true), StudioTab.Products) }
    val onShare = { shareShop(context, handle, brandName) }
    val card = homeCard(brand, d, model.suggestions, brandName).takeIf { it?.id != dismissed }
    val refreshState = rememberPullToRefreshState()

    PullToRefreshBox(
        isRefreshing = refreshing,
        onRefresh = {
            refreshing = true
            haptics.tick()
            model.viewModelScope.launch {
                model.load(force = true)
                refreshing = false
            }
        },
        modifier = Modifier.fillMaxSize().background(Color.yard.studioCanvas),
        state = refreshState,
        // The spinner comes down below the status bar, not under it (the hero runs under it).
        indicator = { PullToRefreshDefaults.Indicator(refreshState, refreshing, Modifier.align(Alignment.TopCenter).statusBarsPadding()) },
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(bottom = StudioPillClearance + Spacing.l),
        ) {
            HomeHero(
                model = model,
                brand = brand,
                brandName = brandName,
                card = card,
                onAvatar = {
                    haptics.tick()
                    if (studio.studioBrands.size > 1) studio.showsBrandPicker = true else nav.select(StudioTab.Me)
                },
                onInbox = { nav.push(StudioRoute.Inbox, StudioTab.Me) },
                onCard = { c ->
                    when (c.action) {
                        HomeCardAction.Suggestions -> onSuggestions()
                        HomeCardAction.Add -> nav.select(StudioTab.Add)
                        HomeCardAction.Share -> onShare()
                        HomeCardAction.Support -> nav.push(StudioRoute.Support, StudioTab.Me)
                    }
                },
                onDismissCard = { c -> haptics.tick(); dismissed = c.id },
            )
            Column(
                Modifier.padding(horizontal = Spacing.gutter).padding(top = Spacing.l),
                verticalArrangement = Arrangement.spacedBy(Spacing.s),
            ) {
                StudioCourierReadyBanner(Modifier.padding(bottom = Spacing.xs)) { nav.push(StudioRoute.CourierPickup, StudioTab.Me) }
                QuickActions(
                    onAdd = { nav.select(StudioTab.Add) },
                    onOrders = { nav.select(StudioTab.Orders) },
                    onPayouts = { nav.push(StudioRoute.Payouts, StudioTab.Me) },
                    onShare = onShare,
                )
                AnimatedContent(
                    targetState = when {
                        d != null -> "data"
                        model.error != null -> "error"
                        else -> "loading"
                    },
                    transitionSpec = { fadeIn(Motion.crossfade()) togetherWith fadeOut(Motion.crossfade()) },
                    label = "studio-home",
                ) { state ->
                    when (state) {
                        "loading" -> HomeSkeleton()
                        "error" -> Box(Modifier.padding(top = Spacing.xl)) { EmptyState.Error(model.error.orEmpty()) { model.load(force = true) } }
                        else -> Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                            val data = model.week ?: return@Column
                            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
                                OrdersTile(data, model.range, Modifier.weight(1f).fillMaxHeight()) {
                                    nav.select(StudioTab.Orders)
                                }
                                WeeklyActivityTile(data, Modifier.weight(1f).fillMaxHeight())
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
    }
}

// region Hero

private enum class HomeCardAction { Suggestions, Add, Share, Support }

/** The hero's inset card: one thing worth doing now ("Get set up" in the wallet inspo). */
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

/** The pill beside the amount: what the latest days added ("+₦300,000 past week"). */
internal fun heroDelta(d: StudioDashboard, range: StudioRange): String {
    val currency = d.brand.currency
    fun signed(minor: Long) = (if (minor < 0) "−" else "+") + studioMoney(kotlin.math.abs(minor), currency)
    return when (range) {
        StudioRange.Month -> if (d.sales.week.orders == 0) "No orders past week" else "${signed(d.sales.week.netMinor)} past week"
        StudioRange.Week -> if (d.sales.today.orders == 0) "No orders today" else "${signed(d.sales.today.netMinor)} today"
        StudioRange.Today -> d.sales.today.orders.let { if (it == 0) "No orders yet" else "$it ${if (it == 1) "order" else "orders"}" }
    }
}



@Composable
private fun HomeHero(
    model: StudioHomeModel,
    brand: ShopperBrand?,
    brandName: String,
    card: HomeCard?,
    onAvatar: () -> Unit,
    onInbox: () -> Unit,
    onCard: (HomeCard) -> Unit,
    onDismissCard: (HomeCard) -> Unit,
) {
    val d = model.week
    val switches = brand != null && LocalStudioStore.current.studioBrands.size > 1
    HomeHeroSurface {
        // Avatar, "Hello 👋 / Shop name", inbox.
        HomeGreeting(
            initials = brand?.mark ?: brandName.take(1).uppercase(),
            imageSrc = brand?.logoSrc,
            name = brandName,
            brandName = brandName,
            avatarLabel = if (switches) "Switch brand" else "Me",
            onAvatar = onAvatar,
        ) {
            val unread = d?.unreadMessages ?: 0
            HomeHeroButton(
                Icons.Outlined.ChatBubbleOutline,
                label = "Inbox",
                description = if (unread > 0) "Inbox, $unread unread" else "Inbox",
                dot = unread > 0,
                onClick = onInbox,
            )
        }

        Spacer(Modifier.height(Spacing.xl))
        val amount = d?.let { studioMoney(it.window(model.range).netMinor, it.brand.currency) }
        HomeHeroFigure(
            label = "Your sales",
            amount = amount,
            amountDescription = "Net sales, ${model.range.title.lowercase()}: ${amount.orEmpty()}",
            delta = d?.let { heroDelta(it, model.range) },
            picker = { HomeRangePicker(StudioRange.entries, model.range, { it.title }, model::pick) },
        )

        AnimatedVisibility(card != null, exit = fadeOut() + shrinkVertically()) {
            val c = card ?: return@AnimatedVisibility
            HomeHeroCard(c.lead, c.text, c.cta, slide = c.action == HomeCardAction.Suggestions, onOpen = { onCard(c) }, onClose = { onDismissCard(c) })
        }
    }
}

// endregion

// region Tiles


private fun rangeCaption(r: StudioRange) = when (r) {
    StudioRange.Today -> "Today"
    StudioRange.Week -> "Past 7 days"
    StudioRange.Month -> "Past 30 days"
}

@Composable
private fun QuickActions(onAdd: () -> Unit, onOrders: () -> Unit, onPayouts: () -> Unit, onShare: () -> Unit) {
    HomeQuickActions(listOf(
        HomeTile("Add product", Icons.Filled.Add, accent = true, onClick = onAdd),
        HomeTile("Orders", Icons.AutoMirrored.Outlined.ReceiptLong, onClick = onOrders),
        HomeTile("Payouts", Icons.Outlined.AccountBalanceWallet, onClick = onPayouts),
        HomeTile("Share shop", Icons.Outlined.IosShare, onClick = onShare),
    ))
}

/** The white contrast tile (black in light): orders in the picked window. */
@Composable
private fun OrdersTile(d: StudioDashboard, range: StudioRange, modifier: Modifier, onClick: () -> Unit) {
    val w = d.window(range)
    HomeContrastTile(
        "Orders",
        Icons.AutoMirrored.Outlined.ReceiptLong,
        value = Formatters.count(w.orders),
        caption = rangeCaption(range),
        modifier = modifier,
        extra = if (w.refundedMinor > 0) "${studioMoney(w.refundedMinor, d.brand.currency)} refunded" else null,
        onClick = onClick,
    )
}

/** "Weekly activity": seven thin rounded bars, today in violet. */
@Composable
private fun WeeklyActivityTile(d: StudioDashboard, modifier: Modifier) {
    HomeActivityTile(
        "Weekly activity",
        d.sales.week.orders.let { if (it == 0) "No sales yet this week" else "$it ${if (it == 1) "order" else "orders"} this week" },
        d.series.points.takeLast(7).map { it.netMinor.coerceAtLeast(0L).toFloat() },
        description = "Net sales each day of the last 7 days, today last",
        modifier = modifier,
    )
}

// endregion

// region Rows

@Composable
private fun TodoRows(d: StudioDashboard, suggestions: List<StudioProposal>, onSuggestions: () -> Unit, onShip: () -> Unit, onLowStock: () -> Unit, onMessages: () -> Unit, onWebsite: () -> Unit) {
    data class Todo(val title: String, val detail: String, val count: Int, val icon: ImageVector, val action: () -> Unit)
    val items = buildList {
        if (suggestions.isNotEmpty()) {
            val (title, detail) = StudioBatch.preparedLine(suggestions)
            add(Todo(title, detail, suggestions.size, Icons.Outlined.AutoAwesome, onSuggestions))
        }
        if (d.toShip.total > 0) add(Todo("Orders to ship", "${d.toShip.paid} new · ${d.toShip.processing} preparing", d.toShip.total, Icons.Outlined.LocalShipping, onShip))
        if (d.lowStock.variants > 0) add(Todo("Low stock", "${d.lowStock.products} ${if (d.lowStock.products == 1) "product" else "products"} at ${d.lowStock.threshold} or fewer", d.lowStock.variants, Icons.Outlined.WarningAmber, onLowStock))
        d.unreadMessages?.takeIf { it > 0 }?.let { add(Todo("Unread messages", "Customers waiting for a reply", it, Icons.Outlined.ChatBubbleOutline, onMessages)) }
        if (d.websitePieces > 0) add(Todo("New from your website", "Ready to add to Yard", d.websitePieces, Icons.Outlined.Language, onWebsite))
    }
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
        if (items.isEmpty()) {
            HomeRow("All caught up", "Nothing is waiting on you right now", Icons.Outlined.CheckCircle, onClick = null)
        } else {
            items.forEach { t -> HomeRow(t.title, t.detail, t.icon, value = Formatters.count(t.count), onClick = t.action) }
        }
    }
}

/** "Your shop": store views and the best sellers, as the same rows. */
@Composable
private fun YourShop(d: StudioDashboard, onOpen: (String) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
        HomeSectionTitle("Your shop")
        HomeRow(
            "Shop views",
            "${Formatters.count(d.storeViews.today)} today · ${Formatters.count(d.storeViews.month)} in 30 days",
            Icons.Outlined.Visibility,
            value = Formatters.count(d.storeViews.week),
            valueCaption = "7 days",
            onClick = null,
        )
        if (d.topProducts.isEmpty()) {
            HomeRow("Best sellers", "Your top products of the last ${d.series.days} days show here after your first sales", Icons.Outlined.Inventory2, onClick = null)
        } else {
            d.topProducts.forEach { p ->
                HomeRow(
                    p.title,
                    "${p.units} sold",
                    value = studioMoney(p.revenueMinor, p.currency),
                    leading = {
                        RemoteImage(
                            Config.url(p.image?.src),
                            Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)).background(Color.yard.studioTile2),
                            maxPixelSize = 160,
                            contentDescription = p.image?.alt,
                        )
                    },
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
        if (onClick != null && trailing == null) Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = Color.yard.ink3)
    }
}

