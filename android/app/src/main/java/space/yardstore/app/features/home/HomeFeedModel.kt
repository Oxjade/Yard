package space.yardstore.app.features.home

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import space.yardstore.app.core.models.BrandCard
import space.yardstore.app.core.models.BrandsPage
import space.yardstore.app.core.models.Drop
import space.yardstore.app.core.models.DropsPage
import space.yardstore.app.core.models.Product
import space.yardstore.app.core.models.ProductsPage
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.APIError
import kotlin.coroutines.cancellation.CancellationException

/** Load phase of one Home tab (iOS `HomeFeedModel.Phase`). */
sealed interface HomeFeedPhase {
    data object Idle : HomeFeedPhase
    data object Loading : HomeFeedPhase
    data object Loaded : HomeFeedPhase
    data class Failed(val message: String) : HomeFeedPhase
}

/**
 * Loads and pages one Home tab's feed. Mirrors `HomeFeedModel.swift`.
 *
 * - For you: GET /api/catalog/products?sort=fresh&seed=<n>&limit=24&offset= (paged by
 *   `nextOffset`), mixed with brand tiles (GET /api/catalog/brands?sort=new&limit=24, shuffled on
 *   the device with the same seed) and drop tiles (GET /api/drops?phase=live&limit=8 and
 *   ?phase=upcoming&limit=8, as the site's Discover band), plus the founding-brands row
 *   (GET /api/catalog/brands?founding=1&limit=8). Every refresh picks a new random seed (the server
 *   gives the same full order for the same seed, so paging keeps it) and reads the device's picks
 *   ([HomePicks]: `&interests=&looks=`, left out when empty; paging keeps them). A 400 to a page
 *   that carried picks asks again without them (and this feed pages without them); an older server
 *   answers 400 to `sort=fresh`: that request is retried with `sort=new`, and the rest of the
 *   session stays on `sort=new`.
 * - Following: like the site's LiveFollowingFeed: the newest 6 pieces of each followed brand
 *   (first 24 follows), newest first.
 * - Category: GET /api/catalog/products?category=<slug>&sort=new (paged).
 *
 * For you and category pages put pieces the shopper hasn't seen first ([HomeSeenStore]: tiles that
 * appeared in the last 3 days), each page on its own, so pages on screen never move. With Personal
 * picks off nothing is remembered there, and pages stay in the server's order.
 * The server decides where a page ends: only `nextOffset` says whether there is more. A page can be
 * short, or add nothing that isn't on screen already (pieces marked "Not for me" are left out), so
 * [loadMore] goes on to the next one until something new arrives. `total` is never read: it can
 * count pieces that don't come.
 *
 * [lastLoadedAt] (any network load: first page or next) lets the view refresh a feed that is 15
 * minutes old when the app comes back; [feedVersion] changes when a refresh replaces the feed, so
 * the view cross-fades the old feed ([itemsFor]) into the new one.
 *
 * Android: the model is owned by [HomeViewModel] and runs its loads in that ViewModel's scope,
 * so switching tabs never cancels (or repeats) a load.
 */
class HomeFeedModel(
    val tab: HomeTab,
    private val scope: CoroutineScope,
    private val api: APIClient = APIClient.shared,
    private val seen: HomeSeenStore = HomeSeenStore.shared,
    private val makeSeed: () -> Int = HomeFeedOrder::randomSeed,
    private val clock: () -> Long = System::currentTimeMillis,
    private val readPicks: () -> HomePicks = HomePicks::stored,
) {
    var phase: HomeFeedPhase by mutableStateOf(HomeFeedPhase.Idle)
        private set
    var items: List<HomeFeedItem> by mutableStateOf(emptyList())
        private set
    var founding: List<BrandCard> by mutableStateOf(emptyList())
        private set
    var isLoadingMore: Boolean by mutableStateOf(false)
        private set
    var loadMoreFailed: Boolean by mutableStateOf(false)
        private set
    /** A pull to refresh is running over loaded content. */
    var isRefreshing: Boolean by mutableStateOf(false)
        private set
    /** Bumped each time a refresh replaces the feed (not when a page is appended). */
    var feedVersion: Int by mutableIntStateOf(0)
        private set
    /** The feed the last refresh replaced, so the cross-fade can fade it out ([itemsFor]). */
    private var replacedItems: List<HomeFeedItem> = emptyList()
    /** When the feed last loaded from the network (a refresh or a next page), ms since 1970. */
    var lastLoadedAt: Long? = null
        private set
    /** For you: the seed of the current order (new on every refresh; paging keeps it). */
    var seed: Int = 0
        private set
    /**
     * For you: the picks saved when this feed was asked for (read on every refresh). Null before the
     * first refresh. Home compares them with the saved picks to start over when they change.
     */
    var requestedPicks: HomePicks? = null
        private set
    /** For you: the picks sent while paging this feed (empty once the server refused them). */
    private var pagePicks: HomePicks = HomePicks.Empty

    private var products: List<Product> = emptyList()
    private var brands: List<BrandCard> = emptyList()
    private var drops: List<Drop> = emptyList()
    private var nextOffset: Int? by mutableStateOf(null)
    /** Following tab: every piece, revealed a page at a time. */
    private var followingPool: List<Product> = emptyList()
    private var followingShown: Int by mutableStateOf(0)
    /** Follow ids the Following feed was built from (rebuild when they change). */
    var builtForFollowIds: Set<String> = emptySet()
        private set

    private var refreshJob: Job? = null
    private var loadMoreJob: Job? = null

    val hasMore: Boolean
        get() = when (tab) {
            HomeTab.Following -> followingShown < followingPool.size
            else -> nextOffset != null
        }

    /** The tiles of feed [version]: the current feed, or the one a refresh just replaced. */
    fun itemsFor(version: Int): List<HomeFeedItem> = if (version == feedVersion) items else replacedItems

    /** For you: whether the saved picks differ from the ones this feed was asked for (start over). */
    fun picksChanged(now: HomePicks): Boolean = HomeFeedOrder.picksChanged(requestedPicks, now)

    /** Whether the feed is 15 minutes old or more (refresh it when the app comes back). */
    fun isStale(nowMs: Long = clock()): Boolean = HomeFeedOrder.isStale(lastLoadedAt, nowMs)

    /** Tiles that came on screen (grid item keys): their pieces count as seen (move down in later pages). */
    fun markSeen(keys: Collection<Any>) {
        for (key in keys) HomeFeedOrder.productId(key)?.let { seen.markSeen(it) }
    }

    /** First load (no-op when already loaded or loading). */
    fun loadIfNeeded(followIds: List<String>) {
        if (phase != HomeFeedPhase.Idle || refreshJob?.isActive == true) return
        refresh(followIds)
    }

    /**
     * Reloads from scratch (pull to refresh, retry, re-tap Home, back after 15 minutes). The feed on
     * screen stays until the new one arrives. Join the job to wait for it.
     */
    fun refresh(followIds: List<String>, pulled: Boolean = false): Job {
        refreshJob?.cancel()
        loadMoreJob?.cancel()
        val job = scope.launch {
            if (items.isEmpty()) phase = HomeFeedPhase.Loading else if (pulled) isRefreshing = true
            loadMoreFailed = false
            seen.flush()
            val seenIds = seen.seenIds()
            try {
                when (tab) {
                    HomeTab.ForYou -> {
                        seed = makeSeed()
                        val picks = readPicks()
                        requestedPicks = picks
                        loadForYou(seenIds, picks)
                    }
                    HomeTab.Following -> loadFollowing(followIds)
                    is HomeTab.Category -> {
                        val page = firstPageWithNew(0) { at -> fetchProducts(listOf("category" to tab.category.slug), at) }
                        products = HomeFeedOrder.seenFirst(page.products, seenIds) { it.id }.map(HomeShape::shaped)
                        nextOffset = page.nextOffset
                    }
                }
                val previous = items
                rebuild()
                replacedItems = previous
                feedVersion += 1
                lastLoadedAt = clock()
                phase = HomeFeedPhase.Loaded
            } catch (e: CancellationException) {
                // Leave it loadable again (unless a newer refresh already took over).
                if (refreshJob === coroutineContext.job) {
                    phase = if (items.isEmpty()) HomeFeedPhase.Idle else HomeFeedPhase.Loaded
                }
                throw e
            } catch (e: Exception) {
                if (e is APIError && e.isCancelled) {
                    phase = if (items.isEmpty()) HomeFeedPhase.Idle else HomeFeedPhase.Loaded
                } else {
                    phase = if (items.isEmpty()) HomeFeedPhase.Failed(APIError.messageFor(e)) else HomeFeedPhase.Loaded
                }
            } finally {
                if (refreshJob === coroutineContext.job) isRefreshing = false
            }
        }
        refreshJob = job
        return job
    }

    /** Next page, triggered when the last tiles come into view. Returns the network job, if any. */
    fun loadMore(): Job? {
        if (phase != HomeFeedPhase.Loaded || isLoadingMore || !hasMore) return null
        // A refresh is rebuilding the feed: a page fetched for the old offset would land on top of it.
        if (refreshJob?.isActive == true) return null
        if (tab == HomeTab.Following) {
            followingShown = minOf(followingPool.size, followingShown + PAGE_SIZE)
            products = followingPool.take(followingShown)
            rebuild()
            return null
        }
        val offset = nextOffset ?: return null
        isLoadingMore = true
        loadMoreFailed = false
        val pageSeed = seed
        val job = scope.launch {
            try {
                val known = products.mapTo(HashSet()) { it.id }
                val page = firstPageWithNew(offset, known) { at ->
                    when (tab) {
                        is HomeTab.Category -> fetchProducts(listOf("category" to tab.category.slug), at)
                        else -> fetchForYouProducts(at, pageSeed, pagePicks).also { pagePicks = it.picks }.page
                    }
                }
                val added = page.products.filter { it.id !in known }
                products = products + HomeFeedOrder.seenFirst(added, seen.seenIds()) { it.id }.map(HomeShape::shaped)
                nextOffset = page.nextOffset
                lastLoadedAt = clock()
                rebuild()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!(e is APIError && e.isCancelled)) loadMoreFailed = true
            } finally {
                isLoadingMore = false
            }
        }
        loadMoreJob = job
        return job
    }

    /** Stops any running load (the tab was dropped). */
    fun cancel() {
        refreshJob?.cancel()
        loadMoreJob?.cancel()
    }

    // region Loading

    private suspend fun fetchProducts(extra: List<Pair<String, String?>>, offset: Int): ProductsPage =
        api.get(
            "/api/catalog/products",
            listOf("sort" to "new", "limit" to PAGE_SIZE.toString(), "offset" to offset.toString()) + extra,
        )

    /**
     * The page at [offset], or when it adds nothing to [known] the next one that does. An offset that
     * doesn't move on ends the feed; after ten empty pages in a row the next scroll goes on.
     */
    private suspend fun firstPageWithNew(offset: Int, known: Set<String> = emptySet(), fetch: suspend (Int) -> ProductsPage): ProductsPage {
        var at = offset
        repeat(MAX_EMPTY_PAGES) {
            val page = fetch(at)
            val next = page.nextOffset?.takeIf { it > at }
            if (next == null || page.products.any { it.id !in known }) return page.copy(nextOffset = next)
            at = next
        }
        return ProductsPage(nextOffset = at)
    }

    /** One For you page and the picks it was fetched with. */
    private class ForYouPage(val page: ProductsPage, val picks: HomePicks)

    /**
     * One For you page in the seed's order (`sort=fresh`, with [picks] when there are any). A 400 to
     * a page with picks asks again without them; a 400 to `sort=fresh` without picks (an older
     * server) fetches the page with `sort=new`, and the session stays on `sort=new`
     * ([HomeFeedOrder.retryAfterBadRequest]). The picks actually sent come back with the page.
     */
    private suspend fun fetchForYouProducts(offset: Int, seed: Int, picks: HomePicks): ForYouPage {
        val fresh = !freshSortUnsupported
        var request = HomeForYouRequest(fresh = fresh, picks = if (fresh) picks else HomePicks.Empty)
        while (true) {
            try {
                val query = HomeFeedOrder.forYouQuery(seed, offset, PAGE_SIZE, request.fresh, request.picks)
                return ForYouPage(api.get<ProductsPage>("/api/catalog/products", query), request.picks)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!HomeFeedOrder.shouldFallBackToNew(e)) throw e
                val next = HomeFeedOrder.retryAfterBadRequest(request) ?: throw e
                if (request.fresh && !next.fresh) freshSortUnsupported = true
                request = next
            }
        }
    }

    /** A side module never fails the feed: without it the feed is just products. */
    private inline fun <T> optional(block: () -> T): T? = try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        null
    }

    private suspend fun loadForYou(seenIds: Set<String>, picks: HomePicks) = coroutineScope {
        val pageSeed = seed
        // Paging keeps the picks this page went out with (none once the server refused them).
        var sentPicks = picks
        val productsTask = async {
            firstPageWithNew(0) { at -> fetchForYouProducts(at, pageSeed, sentPicks).also { sentPicks = it.picks }.page }
        }
        val brandsTask = async { optional { api.get<BrandsPage>("/api/catalog/brands", listOf("sort" to "new", "limit" to "24")) } }
        val foundingTask = async { optional { api.get<BrandsPage>("/api/catalog/brands", listOf("founding" to "1", "limit" to "8")) } }
        val liveTask = async { optional { api.get<DropsPage>("/api/drops", listOf("phase" to "live", "limit" to "8")) } }
        val upcomingTask = async { optional { api.get<DropsPage>("/api/drops", listOf("phase" to "upcoming", "limit" to "8")) } }

        val page = productsTask.await()
        val brandsPage = brandsTask.await()
        val foundingPage = foundingTask.await()
        val livePage = liveTask.await()
        val upcomingPage = upcomingTask.await()

        pagePicks = sentPicks
        products = HomeFeedOrder.seenFirst(page.products, seenIds) { it.id }.map(HomeShape::shaped)
        nextOffset = page.nextOffset
        founding = foundingPage?.brands ?: emptyList()
        // Founding brands already have their own row; don't repeat them as tiles.
        val foundingIds = founding.mapTo(HashSet()) { it.id }
        val tiles = (brandsPage?.brands ?: emptyList()).filter { it.id !in foundingIds && it.coverSrc != null }
        // A new order with every refresh, the same while paging.
        brands = HomeFeedOrder.seededShuffle(tiles, pageSeed)
        val seen = HashSet<String>()
        drops = ((livePage?.items ?: emptyList()) + (upcomingPage?.items ?: emptyList())).filter { drop ->
            !drop.isEnded && seen.add(drop.id)
        }
    }

    private suspend fun loadFollowing(followIds: List<String>) {
        builtForFollowIds = followIds.toSet()
        val ids = followIds.take(MAX_BRANDS)
        val pages: List<List<Product>> = coroutineScope {
            ids.map { id ->
                async {
                    optional {
                        api.get<ProductsPage>(
                            "/api/catalog/products",
                            listOf("brand" to id, "sort" to "new", "limit" to PER_BRAND.toString()),
                        ).products
                    } ?: emptyList()
                }
            }.awaitAll()
        }
        val merged = pages.flatten().sortedByDescending { it.publishedAt ?: it.createdAt }
        followingPool = merged.map(HomeShape::shaped)
        followingShown = minOf(followingPool.size, PAGE_SIZE)
        products = followingPool.take(followingShown)
        nextOffset = null
        brands = emptyList()
        drops = emptyList()
    }

    // endregion

    // region Mixing

    /**
     * Products in order, with a drop or brand tile after every 5th product (drops first,
     * alternating). Prefix-stable, so appending a page never reshuffles the columns above.
     */
    private fun rebuild() {
        val out = ArrayList<HomeFeedItem>(products.size + brands.size + drops.size)
        var brandIndex = 0
        var dropIndex = 0
        var slot = 0
        products.forEachIndexed { i, product ->
            out += HomeFeedItem.ProductItem(product)
            if ((i + 1) % 5 != 0) return@forEachIndexed
            val preferDrop = slot % 2 == 0
            slot += 1
            if (preferDrop && dropIndex < drops.size) {
                out += HomeFeedItem.DropItem(drops[dropIndex++])
            } else if (brandIndex < brands.size) {
                out += HomeFeedItem.BrandItem(brands[brandIndex++])
            } else if (dropIndex < drops.size) {
                out += HomeFeedItem.DropItem(drops[dropIndex++])
            }
        }
        // A short catalogue still shows its live drops.
        if (products.size < 5 && dropIndex < drops.size) {
            drops.drop(dropIndex).take(2).forEach { out += HomeFeedItem.DropItem(it) }
        }
        items = out
    }

    // endregion

    companion object {
        private const val PAGE_SIZE = 24
        private const val PER_BRAND = 6
        private const val MAX_BRANDS = 24
        private const val MAX_EMPTY_PAGES = 10

        /**
         * Set when the server answered 400 to `sort=fresh` (an older server): For you uses
         * `sort=new` for the rest of the session (the process).
         */
        @Volatile
        var freshSortUnsupported: Boolean = false
            internal set
    }
}

/**
 * Keeps one feed model per visited tab, so switching tabs doesn't refetch (iOS `HomeFeedCache`).
 * Not observed: creating a model during composition triggers no recomposition.
 */
class HomeFeedCache(private val scope: CoroutineScope, private val api: APIClient = APIClient.shared) {
    private val models = HashMap<String, HomeFeedModel>()

    fun model(tab: HomeTab): HomeFeedModel = models.getOrPut(tab.id) { HomeFeedModel(tab, scope, api) }

    fun drop(id: String) {
        models.remove(id)?.cancel()
    }
}

/**
 * Home's screen state (the iOS `@State` of `HomeView`): the feed cache, the category tabs and the
 * unread badges. Scoped to the Home tab root's back-stack entry.
 *
 * GET /api/catalog/categories; GET /api/notifications?as=shopper and GET /api/inbox/unread (signed in).
 */
class HomeViewModel(private val api: APIClient = APIClient.shared) : ViewModel() {
    val cache = HomeFeedCache(viewModelScope, api)
    /** The offer strip above every tab's feed (GET /api/announcement). */
    val offer = HomeOfferStore(viewModelScope, api)

    var categories: List<HomeCategory> by mutableStateOf(emptyList())
        private set
    var unreadNotifications: Int by mutableStateOf(0)
        private set
    var unreadConversations: Int by mutableStateOf(0)
        private set

    private var categoriesJob: Job? = null
    private var badgesJob: Job? = null
    private var activityVersion: Int? = null

    /** Whether For you must start over: Personal picks was switched or the activity cleared since the last look at [version]. */
    fun startsOverFor(version: Int): Boolean {
        val before = activityVersion
        activityVersion = version
        return before != null && before != version
    }

    /** For tests: wait for the running category / badge loads. */
    internal suspend fun awaitLoads() {
        categoriesJob?.join()
        badgesJob?.join()
    }

    fun loadCategories() {
        if (categories.isNotEmpty() || categoriesJob?.isActive == true) return
        categoriesJob = viewModelScope.launch {
            try {
                categories = api.get<HomeCategoriesResponse>("/api/catalog/categories").categories
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The category tabs are optional; For you still works without them.
            }
        }
    }

    fun loadBadges(signedIn: Boolean) {
        badgesJob?.cancel()
        if (!signedIn) {
            unreadNotifications = 0
            unreadConversations = 0
            return
        }
        badgesJob = viewModelScope.launch {
            coroutineScope {
                val notes = async {
                    try { api.get<HomeNotificationsResponse>("/api/notifications", listOf("as" to "shopper")) }
                    catch (e: CancellationException) { throw e }
                    catch (e: Exception) { null }
                }
                val inbox = async {
                    try { api.get<HomeInboxUnread>("/api/inbox/unread") }
                    catch (e: CancellationException) { throw e }
                    catch (e: Exception) { null }
                }
                val n = notes.await()
                val i = inbox.await()
                unreadNotifications = n?.items?.count { it.read == false } ?: 0
                unreadConversations = i?.conversations ?: 0
            }
        }
    }
}
