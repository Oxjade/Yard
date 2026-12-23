package space.yardstore.app.features.home

import space.yardstore.app.core.activity.ActivityCenter
import space.yardstore.app.core.activity.ActivitySource
import space.yardstore.app.core.activity.LocalActivityCenter
import space.yardstore.app.core.activity.LocalActivityPlace
import space.yardstore.app.core.activity.withoutNotForMe
import space.yardstore.app.designsystem.components.YardCrossfade
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.staggeredgrid.LazyStaggeredGridState
import androidx.compose.foundation.lazy.staggeredgrid.StaggeredGridItemSpan
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.FavoriteBorder
import androidx.compose.material.icons.outlined.Forum
import androidx.compose.material.icons.outlined.GridView
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import space.yardstore.app.app.AppTab
import space.yardstore.app.app.LocalRouter
import space.yardstore.app.app.LocalTabPillClearance
import space.yardstore.app.app.Route
import space.yardstore.app.app.tabPillScrollSensor
import space.yardstore.app.core.Config
import space.yardstore.app.core.WebPages
import space.yardstore.app.core.stores.LocalFollowStore
import space.yardstore.app.core.stores.LocalSessionStore
import space.yardstore.app.designsystem.LocalYardWindow
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardLogo
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.YardTabletPreviews
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.MasonryGrid
import space.yardstore.app.designsystem.components.MasonrySkeleton
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonSize
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.adaptiveContentWidth
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.components.yardScreenBackground
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.auth.AuthOnboarding
import space.yardstore.app.features.studio.LocalStudioStore
import kotlin.math.roundToInt

/**
 * Home: Pinterest-style discovery. Yard logo + notifications/inbox at the top, tabs
 * ("For you", "Following" when signed in, then every category with pieces), and an infinite
 * two-column masonry of products mixed with brand and drop tiles. Mirrors `HomeView.swift`.
 *
 * The visible tab comes back fresh (to the top, new For you order, seen pieces lower) when Home is
 * tapped again while its feed is showing ([space.yardstore.app.app.Router.reselectCount]), and when
 * Home resumes (the app back in the foreground, or back from a pushed screen) with a feed that
 * loaded 15 minutes ago or more. For you also starts over (to the top, new seed) when the device's
 * picks change (Your interests saved, Welcome finished: [AuthOnboarding.picksVersion]), and after
 * Personal picks is switched or the activity cleared in Settings ([ActivityCenter.feedVersion]).
 *
 * Above the feed, on every tab: the offer strip Yard's admins set ([HomeOfferStrip]), when there is
 * one for this person.
 *
 * Endpoints: GET /api/catalog/categories, /api/catalog/products (For you sort=fresh&seed= plus the
 * picks as interests=&looks=, else sort=new), /api/catalog/brands (sort=new; founding=1),
 * /api/drops?phase=live|upcoming, /api/follows (via FollowStore), /api/notifications?as=shopper and
 * /api/inbox/unread (badges, signed in only), /api/announcement (the offer strip).
 */
@Composable
fun HomeView() {
    val model: HomeViewModel = viewModel { HomeViewModel() }
    val session = LocalSessionStore.current
    val router = LocalRouter.current
    val follows = LocalFollowStore.current
    val studio = LocalStudioStore.current
    val context = LocalContext.current
    val dark = Color.yard.isDark
    val scope = rememberCoroutineScope()

    var selectedTabId by rememberSaveable { mutableStateOf(HomeTab.ForYou.id) }
    var lastSignedIn by remember { mutableStateOf(session.isSignedIn) }
    // Per-tab scroll positions (iOS resets a tab's scroll on switch; Android keeps it, like the feed).
    val gridStates = remember { HashMap<String, HomeGridStates>() }

    val tabs: List<HomeTab> = buildList {
        add(HomeTab.ForYou)
        if (session.isSignedIn) add(HomeTab.Following)
        model.categories.filter { it.productCount > 0 }.forEach { add(HomeTab.Category(it)) }
    }
    val selectedTab = tabs.firstOrNull { it.id == selectedTabId } ?: HomeTab.ForYou
    val place = LocalActivityPlace.current
    SideEffect { place?.source = if (selectedTab == HomeTab.ForYou) ActivitySource.ForYou else ActivitySource.Home }

    LaunchedEffect(Unit) { model.loadCategories() }
    LaunchedEffect(session.shopper?.id ?: "signed-out") { model.loadBadges(session.isSignedIn) }
    LaunchedEffect(session.isSignedIn) {
        if (lastSignedIn == session.isSignedIn) return@LaunchedEffect
        lastSignedIn = session.isSignedIn
        if (!session.isSignedIn && selectedTabId == HomeTab.Following.id) selectedTabId = HomeTab.ForYou.id
        model.cache.drop(HomeTab.Following.id)
        gridStates.remove(HomeTab.Following.id)
    }

    // Back to the top with a fresh feed; the feed on screen stays until the new one cross-fades in.
    fun showFreshFeed(tab: HomeTab, animated: Boolean) {
        if (tab == HomeTab.Following && !follows.hasLoaded) return
        val feed = model.cache.model(tab)
        val grid = gridStates.getOrPut(tab.id) { HomeGridStates() }.state(feed.feedVersion)
        if (feed.phase == HomeFeedPhase.Loaded) {
            scope.launch { if (animated) grid.animateScrollToItem(0) else grid.scrollToItem(0) }
        }
        feed.refresh(follows.items.map { it.brandId })
    }

    // The picks changed since For you was asked for (Your interests saved, Welcome finished): For you
    // starts over with them, new seed, at the top. Also checked when Home comes back from the editor
    // (this effect starts again as Home re-enters composition).
    val picksVersion = AuthOnboarding.picksVersion
    LaunchedEffect(picksVersion) {
        if (model.cache.model(HomeTab.ForYou).picksChanged(HomePicks.stored())) showFreshFeed(HomeTab.ForYou, animated = false)
    }

    // Personal picks was switched or the activity cleared (Settings): For you starts over too, now or
    // when Home is next opened.
    val activityVersion = LocalActivityCenter.current?.feedVersion ?: 0
    LaunchedEffect(activityVersion) {
        if (model.startsOverFor(activityVersion)) showFreshFeed(HomeTab.ForYou, animated = false)
    }

    // Home tapped again while its feed was showing (not when it only popped back to it).
    val reselects = router.reselectCount
    var handledReselects by remember { mutableIntStateOf(reselects) }
    LaunchedEffect(reselects) {
        if (reselects == handledReselects) return@LaunchedEffect
        handledReselects = reselects
        if (router.selectedTab == AppTab.Home && router.reselectedAtRoot) showFreshFeed(selectedTab, animated = true)
    }
    // Back after 15 minutes or more (iOS scenePhase .active). This is the Home root's lifecycle, so
    // coming back to Home from a pushed screen checks too.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        if (model.cache.model(selectedTab).isStale()) showFreshFeed(selectedTab, animated = false)
        // The offer strip: on first show, back in the foreground and back from a pushed screen (at
        // most once a minute; pull to refresh always asks).
        model.offer.loadIfStale()
    }
    LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) { HomeSeenStore.shared.flush() }

    // The offer strip's link. "/sell" opens the app's own seller application ("Slide to apply") when
    // signed in, and the website's page when signed out (as You's "Sell on Yard"). Any other path
    // opens the app's own screen when it has one (Router.open), else the website in a Custom Tab.
    fun openOfferLink(link: HomeAnnouncement.Link) {
        when (val action = HomeOfferRules.action(link.path, signedIn = session.isSignedIn, base = Config.baseUrl)) {
            HomeOfferLinkAction.SellerApplication -> studio.openApplication()
            is HomeOfferLinkAction.Web -> WebPages.open(context, action.url, darkTheme = dark)
            is HomeOfferLinkAction.Page -> if (!router.open(action.url)) WebPages.open(context, action.url, darkTheme = dark)
            null -> Unit
        }
    }

    Column(Modifier.fillMaxSize().yardScreenBackground()) {
        HomeHeader(unreadNotifications = model.unreadNotifications, unreadConversations = model.unreadConversations)
        HomeTabStrip(tabs = tabs, selectedId = selectedTab.id, onSelect = { selectedTabId = it })
        AnimatedContent(
            targetState = selectedTab,
            contentKey = { it.id },
            transitionSpec = { fadeIn(Motion.fade()) togetherWith fadeOut(Motion.fade()) },
            label = "home-tab",
            modifier = Modifier.fillMaxSize(),
        ) { tab ->
            HomeFeedView(
                model = model.cache.model(tab),
                gridStates = gridStates.getOrPut(tab.id) { HomeGridStates() },
                offer = model.offer,
                onOfferLink = ::openOfferLink,
            )
        }
    }
}

// region Header

@Composable
private fun HomeHeader(unreadNotifications: Int, unreadConversations: Int) {
    val router = LocalRouter.current
    Row(
        Modifier
            .fillMaxWidth()
            .background(Color.yard.bg)
            .windowInsetsPadding(WindowInsets.statusBars)
            .padding(horizontal = Spacing.gutter)
            // No bottom padding: the tab strip's taps start that Spacing.s higher (48dp targets).
            .padding(top = Spacing.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Spacing.m),
    ) {
        YardLogo(Modifier.height(26.dp), color = Color.yard.ink)
        Spacer(Modifier.weight(1f))
        HomeHeaderButton(Icons.Outlined.Notifications, "Notifications", unreadNotifications) { router.push(Route.Notifications) }
        HomeHeaderButton(Icons.Outlined.Forum, "Inbox", unreadConversations) { router.push(Route.Inbox) }
    }
}

@Composable
private fun HomeHeaderButton(icon: ImageVector, label: String, badge: Int, onClick: () -> Unit) {
    val description = if (badge > 0) "$label, $badge unread" else label
    Box(
        Modifier
            .size(48.dp)
            .semantics { contentDescription = description }
            .pressableClick(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = null, tint = Color.yard.ink, modifier = Modifier.size(24.dp))
        if (badge > 0) {
            Box(
                Modifier
                    .align(Alignment.TopEnd)
                    .offset(x = (-11).dp, y = 11.dp)
                    .size(9.dp)
                    .background(Color.yard.danger, CircleShape)
                    .border(BorderStroke(1.5.dp, Color.yard.bg), CircleShape),
            )
        }
    }
}

// endregion

// region Tab strip

/** "For you · Following · Tops · …": text tabs with a sliding underline. */
@Composable
fun HomeTabStrip(tabs: List<HomeTab>, selectedId: String, onSelect: (String) -> Unit, modifier: Modifier = Modifier) {
    val haptics = LocalHapticFeedback.current
    val density = LocalDensity.current
    val scroll = rememberScrollState()
    /** Each tab's x and width (px) inside the row. */
    val frames = remember { mutableStateMapOf<String, Pair<Float, Int>>() }
    var viewportWidth by remember { mutableStateOf(0) }
    val gutterPx = with(density) { Spacing.gutter.toPx() }

    val selectedFrame = frames[selectedId]
    val underlineX by animateFloatAsState(selectedFrame?.first ?: 0f, Motion.spring(), label = "home-underline-x")
    val underlineW by animateFloatAsState((selectedFrame?.second ?: 0).toFloat(), Motion.spring(), label = "home-underline-w")

    // Keep the selected tab in view, centred.
    LaunchedEffect(selectedId, selectedFrame, viewportWidth) {
        val frame = selectedFrame ?: return@LaunchedEffect
        if (viewportWidth == 0) return@LaunchedEffect
        val target = gutterPx + frame.first + frame.second / 2f - viewportWidth / 2f
        scroll.animateScrollTo(target.roundToInt().coerceIn(0, scroll.maxValue), Motion.spring())
    }

    Box(
        modifier
            .fillMaxWidth()
            .background(Color.yard.bg)
            .padding(bottom = Spacing.s)
            .onSizeChanged { viewportWidth = it.width }
            .horizontalScroll(scroll),
    ) {
        Box(Modifier.padding(horizontal = Spacing.gutter)) {
            Row(horizontalArrangement = Arrangement.spacedBy(Spacing.xl)) {
                for (tab in tabs) {
                    val isSelected = tab.id == selectedId
                    val color by animateColorAsState(
                        if (isSelected) Color.yard.ink else Color.yard.ink2,
                        Motion.snappy(),
                        label = "home-tab-color",
                    )
                    Text(
                        tab.title,
                        style = YardFonts.headline,
                        color = color,
                        maxLines = 1,
                        modifier = Modifier
                            .onPlaced { frames[tab.id] = it.positionInParent().x to it.size.width }
                            .selectable(
                                selected = isSelected,
                                interactionSource = null,
                                indication = null,
                                role = Role.Tab,
                            ) {
                                if (!isSelected) {
                                    haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    onSelect(tab.id)
                                }
                            }
                            // Spacing.s on top (taken from the header's bottom padding) keeps the
                            // layout as iOS while the tap target reaches the 48dp minimum.
                            .padding(top = Spacing.s, bottom = 9.dp),
                    )
                }
            }
            if (selectedFrame != null) {
                Box(
                    Modifier
                        .align(Alignment.BottomStart)
                        .offset { IntOffset(underlineX.roundToInt(), 0) }
                        .width(with(density) { underlineW.toDp() })
                        .height(3.dp)
                        .background(Color.yard.ink, YardShapes.pill),
                )
            }
        }
    }
}

// endregion

// region Feed

/**
 * One Home tab's grid scroll positions, one per feed version: when a refresh replaces the feed,
 * the old grid fades out where it was while the new one fades in at the top. Keeps the last few
 * versions only. [HomeView] keeps one per tab, so switching tabs keeps each tab's position.
 */
class HomeGridStates {
    private val byVersion = HashMap<Int, LazyStaggeredGridState>()

    fun state(version: Int): LazyStaggeredGridState = byVersion.getOrPut(version) {
        byVersion.keys.removeAll { it < version - 2 }
        LazyStaggeredGridState()
    }
}

/** What the feed's cross-fade keys on: the phase, and which load of the feed is on screen. */
private data class HomeFeedFrame(val phase: HomeFeedPhase, val version: Int)

/**
 * One tab's feed: skeleton, error, empty, or the masonry with infinite scroll and pull to refresh.
 * Home's offer strip ([offer], link handled by [onOfferLink]) is the first thing in the scroll, in
 * every state: it scrolls with the feed under the fixed header and tabs.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeFeedView(
    model: HomeFeedModel,
    gridStates: HomeGridStates,
    modifier: Modifier = Modifier,
    offer: HomeOfferStore? = null,
    onOfferLink: (HomeAnnouncement.Link) -> Unit = {},
) {
    val visibleOffer = visibleHomeOffer(offer)
    val offerStrip: (@Composable () -> Unit)? = visibleOffer?.let { o -> { HomeOfferStrip(o, onOfferLink) } }
    val follows = LocalFollowStore.current
    val followIds = follows.items.map { it.brandId }
    val isFollowingTab = model.tab == HomeTab.Following
    val bottomClearance = LocalTabPillClearance.current
    val window = LocalYardWindow.current

    // Only the Following tab reloads when follows change.
    val followKey = if (!isFollowingTab) "static" else (if (follows.hasLoaded) "loaded:" else "loading:") + followIds.sorted().joinToString(",")
    LaunchedEffect(model, followKey) {
        if (isFollowingTab) {
            if (!follows.hasLoaded) return@LaunchedEffect
            if (model.phase == HomeFeedPhase.Idle) {
                model.loadIfNeeded(followIds)
            } else if (model.builtForFollowIds != followIds.toSet()) {
                model.refresh(followIds)
            }
        } else {
            model.loadIfNeeded(followIds)
        }
    }

    val pullState = rememberPullToRefreshState()
    PullToRefreshBox(
        isRefreshing = model.isRefreshing,
        onRefresh = {
            offer?.load()
            model.refresh(followIds, pulled = true)
        },
        modifier = modifier.fillMaxSize(),
        state = pullState,
        indicator = {
            PullToRefreshDefaults.Indicator(
                state = pullState,
                isRefreshing = model.isRefreshing,
                modifier = Modifier.align(Alignment.TopCenter),
                containerColor = Color.yard.surface,
                color = Color.yard.ink,
            )
        },
    ) {
        // Skeleton → feed (or → error / empty) crossfades, and so does a refreshed feed over the one it
        // replaces (each with its own grid position); instant under reduced motion.
        YardCrossfade(HomeFeedFrame(model.phase, model.feedVersion), label = "home-phase") { frame ->
        when (val phase = frame.phase) {
            HomeFeedPhase.Idle, HomeFeedPhase.Loading -> HomeScrollColumn(bottomClearance, offerStrip) {
                // Five rows at any column count (10 tiles on a phone, as iOS).
                MasonrySkeleton(
                    Modifier.padding(horizontal = Spacing.gridGap).padding(top = Spacing.xs),
                    count = window.gridColumns * 5,
                    columns = window.gridColumns,
                )
            }
            is HomeFeedPhase.Failed -> HomeScrollColumn(bottomClearance, offerStrip) {
                EmptyState.Error(message = phase.message, modifier = Modifier.adaptiveContentWidth().padding(top = Spacing.xxl)) {
                    model.refresh(followIds).join()
                }
            }
            HomeFeedPhase.Loaded -> {
                if (model.itemsFor(frame.version).isEmpty() && model.founding.isEmpty()) {
                    HomeScrollColumn(bottomClearance, offerStrip) {
                        HomeFeedEmptyState(
                            model.tab,
                            hasFollows = followIds.isNotEmpty(),
                            modifier = Modifier.adaptiveContentWidth().padding(top = Spacing.xxl),
                        )
                    }
                } else {
                    HomeFeedGrid(model, frame.version, gridStates.state(frame.version), bottomClearance, visibleOffer, onOfferLink)
                }
            }
        }
        }
    }
}

@Composable
private fun HomeScrollColumn(
    bottomClearance: androidx.compose.ui.unit.Dp,
    offerStrip: (@Composable () -> Unit)?,
    content: @Composable () -> Unit,
) {
    Column(
        Modifier
            .fillMaxSize()
            .tabPillScrollSensor()
            .verticalScroll(rememberScrollState())
            .padding(bottom = bottomClearance),
    ) {
        offerStrip?.invoke()
        content()
    }
}

@Composable
private fun HomeFeedGrid(
    model: HomeFeedModel,
    version: Int,
    gridState: LazyStaggeredGridState,
    bottomClearance: androidx.compose.ui.unit.Dp,
    offer: HomeAnnouncement?,
    onOfferLink: (HomeAnnouncement.Link) -> Unit,
) {
    val router = LocalRouter.current
    val showFounding = model.tab == HomeTab.ForYou && model.founding.isNotEmpty()
    // "Make For You yours": For you only, signed in or out, while there are no picks and no "Not now"
    // in the last 14 days (follows a save and a "Not now" through their snapshot counters).
    val picksVersion = AuthOnboarding.picksVersion
    val dismissals = HomeInterestsPrompt.dismissals
    val showInterests = model.tab == HomeTab.ForYou && remember(picksVersion, dismissals) { HomeInterestsPrompt.showsNow() }
    // Tiles that come on screen count as seen (they move down in later pages).
    LaunchedEffect(gridState, model) {
        snapshotFlow { gridState.layoutInfo.visibleItemsInfo.map { it.key } }
            .distinctUntilChanged()
            .collect { keys -> model.markSeen(keys) }
    }
    MasonryGrid(
        items = withoutNotForMe(model.itemsFor(version)) { (it as? HomeFeedItem.ProductItem)?.product?.id },
        key = { it.id },
        modifier = Modifier.fillMaxSize().tabPillScrollSensor(),
        spacing = Spacing.gridGap,
        state = gridState,
        contentPadding = PaddingValues(
            start = Spacing.gridGap,
            end = Spacing.gridGap,
            // The offer strip sits flush under the tabs.
            top = if (offer != null) 0.dp else Spacing.xs,
            bottom = bottomClearance + Spacing.l,
        ),
        header = if (!showFounding && !showInterests && offer == null) null else {
            {
                if (offer != null) {
                    item(key = "home-offer", span = StaggeredGridItemSpan.FullLine) {
                        // Edge to edge (cancels the grid's side padding), above everything else; × fades it out.
                        HomeOfferStrip(
                            offer,
                            onOfferLink,
                            Modifier
                                .animateItem()
                                .padding(bottom = Spacing.s)
                                .layoutBleed(Spacing.gridGap),
                        )
                    }
                }
                if (showInterests) {
                    item(key = "home-interests", span = StaggeredGridItemSpan.FullLine) {
                        // On the page's gutters, like the founding row's header.
                        HomeInterestsCard(
                            onPick = { router.push(Route.Interests) },
                            onNotNow = { HomeInterestsPrompt.notNow() },
                            modifier = Modifier
                                .animateItem()
                                .padding(horizontal = Spacing.gutter - Spacing.gridGap)
                                .padding(bottom = Spacing.l),
                        )
                    }
                }
                if (showFounding) {
                    item(key = "home-founding", span = StaggeredGridItemSpan.FullLine) {
                        // Cancel the grid's side padding so the rail runs edge to edge with gutters.
                        HomeFoundingRow(
                            model.founding,
                            Modifier
                                .padding(bottom = Spacing.l)
                                .layoutBleed(Spacing.gridGap),
                        )
                    }
                }
            }
        },
        footer = {
            item(key = "home-footer", span = StaggeredGridItemSpan.FullLine) { HomeFeedFooter(model) }
        },
        // Only the current feed pages (not the one fading out after a refresh).
        onLoadMore = { if (version == model.feedVersion) model.loadMore() },
    ) { item ->
        when (item) {
            is HomeFeedItem.ProductItem -> HomeProductTile(item.product)
            is HomeFeedItem.BrandItem -> HomeBrandTile(item.brand)
            is HomeFeedItem.DropItem -> HomeDropTile(item.drop)
        }
    }
}

/** Widens a full-line item by [bleed] on each side (undoes the grid's horizontal content padding). */
private fun Modifier.layoutBleed(bleed: androidx.compose.ui.unit.Dp): Modifier = this.then(
    Modifier.layout { measurable, constraints ->
        val extra = (bleed * 2).roundToPx()
        val wide = constraints.copy(
            minWidth = constraints.minWidth + extra,
            maxWidth = if (constraints.hasBoundedWidth) constraints.maxWidth + extra else constraints.maxWidth,
        )
        val placeable = measurable.measure(wide)
        layout(placeable.width - extra, placeable.height) { placeable.place(-extra / 2, 0) }
    },
)

@Composable
private fun HomeFeedFooter(model: HomeFeedModel) {
    Box(Modifier.fillMaxWidth().padding(vertical = Spacing.l), contentAlignment = Alignment.Center) {
        when {
            model.isLoadingMore -> CircularProgressIndicator(
                color = Color.yard.ink2,
                strokeWidth = 2.dp,
                modifier = Modifier.size(22.dp),
            )
            model.loadMoreFailed -> YardButton(
                "Couldn't load more. Try again",
                icon = Icons.Outlined.Refresh,
                style = YardButtonStyle.Secondary,
                size = YardButtonSize.Small,
                fullWidth = false,
            ) { model.loadMore() }
            !model.hasMore && model.items.isNotEmpty() -> Text(
                "You're all caught up",
                style = YardFonts.caption,
                color = Color.yard.ink3,
            )
        }
    }
}

@Composable
private fun HomeFeedEmptyState(tab: HomeTab, hasFollows: Boolean, modifier: Modifier = Modifier) {
    val router = LocalRouter.current
    when (tab) {
        HomeTab.Following -> if (!hasFollows) {
            EmptyState(
                title = "Follow brands you like",
                modifier = modifier,
                message = "New pieces from the brands you follow arrive here, newest first.",
                icon = Icons.Outlined.FavoriteBorder,
                actionTitle = "Browse brands",
            ) { router.push(Route.BrandsDirectory) }
        } else {
            EmptyState(
                title = "Nothing new yet",
                modifier = modifier,
                message = "The brands you follow haven't published pieces yet. They'll show up here as soon as they do.",
                icon = Icons.Outlined.Schedule,
                actionTitle = "Find more brands",
            ) { router.push(Route.BrandsDirectory) }
        }
        HomeTab.ForYou -> EmptyState(
            title = "Nothing here yet",
            modifier = modifier,
            message = "Pieces from independent brands show up here as soon as they're published.",
            icon = Icons.Outlined.GridView,
        )
        is HomeTab.Category -> EmptyState(
            title = "No ${tab.category.name.lowercase()} yet",
            modifier = modifier,
            message = "Nothing has been published in this category yet.",
            icon = Icons.Outlined.GridView,
            actionTitle = "Shop everything",
        ) { router.push(Route.Shop) }
    }
}

// endregion

// region Previews (network screens preview their loading state)

@Preview(name = "HomeView — dark")
@Composable
private fun HomeViewDarkPreview() = YardPreview(darkTheme = true) { HomeView() }

@Preview(name = "HomeView — light")
@Composable
private fun HomeViewLightPreview() = YardPreview(darkTheme = false, signedIn = false) { HomeView() }

@YardTabletPreviews
@Composable
private fun HomeViewTabletPreview() = YardPreview(darkTheme = true) { HomeView() }

@Preview(name = "Home tab strip — dark")
@Composable
private fun HomeTabStripDarkPreview() = YardPreview(darkTheme = true) {
    HomeTabStrip(
        tabs = listOf(HomeTab.ForYou, HomeTab.Following, HomeTab.Category(HomeCategory("tops", "Tops", 12))),
        selectedId = HomeTab.ForYou.id,
        onSelect = {},
    )
}

@Preview(name = "Home tab strip — light")
@Composable
private fun HomeTabStripLightPreview() = YardPreview(darkTheme = false) {
    HomeTabStrip(
        tabs = listOf(HomeTab.ForYou, HomeTab.Following, HomeTab.Category(HomeCategory("tops", "Tops", 12))),
        selectedId = HomeTab.Following.id,
        onSelect = {},
    )
}

// endregion
