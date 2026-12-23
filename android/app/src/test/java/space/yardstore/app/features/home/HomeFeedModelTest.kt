package space.yardstore.app.features.home

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import okhttp3.mockwebserver.MockResponse
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class HomeFeedModelTest {
    private var fake: HomeFakeServer? = null

    @Before fun setUp() {
        HomeFeedModel.freshSortUnsupported = false
    }

    @After fun tearDown() {
        fake?.shutdown()
        Dispatchers.resetMain()
        HomeFeedModel.freshSortUnsupported = false
    }

    private fun serve(route: (String, (String) -> String?) -> MockResponse) = HomeFakeServer(route).also { fake = it }

    private val tenProducts = (1..10).map { productJson("prd_$it") }

    /** For you with every side module answering. */
    private fun forYouServer(productsResponse: MockResponse = json(productsPage(tenProducts, nextOffset = 24, total = 30))) = serve { path, q ->
        when (path) {
            "/api/catalog/products" -> if (q("offset") == "0") productsResponse
            else json(productsPage(listOf(productJson("prd_10"), productJson("prd_11")), nextOffset = null))
            "/api/catalog/brands" -> if (q("founding") == "1") json(brandsPage(listOf(brandJson("brd_f", founding = true))))
            else json(brandsPage(listOf(brandJson("brd_f", founding = true), brandJson("brd_nocover", cover = false), brandJson("brd_ok"))))
            "/api/drops" -> if (q("phase") == "live") json(dropsPage(listOf(dropJson("drp_live", "live"))))
            else json(dropsPage(listOf(dropJson("drp_live", "live"), dropJson("drp_ended", "ended"))))
            else -> errorJson(404, "Not found")
        }
    }

    @Test fun forYouMixesDropsAndBrandsAfterEveryFifthProduct() = runTest {
        val f = forYouServer()
        val model = HomeFeedModel(HomeTab.ForYou, this, f.api)
        assertEquals(HomeFeedPhase.Idle, model.phase)
        model.refresh(emptyList()).join()

        assertEquals(HomeFeedPhase.Loaded, model.phase)
        assertEquals(
            listOf("p-prd_1", "p-prd_2", "p-prd_3", "p-prd_4", "p-prd_5", "d-drp_live",
                "p-prd_6", "p-prd_7", "p-prd_8", "p-prd_9", "p-prd_10", "b-brd_ok"),
            model.items.map { it.id },
        )
        assertEquals(listOf("brd_f"), model.founding.map { it.id })
        assertTrue(model.hasMore)

        val products = f.requestsTo("/api/catalog/products").single().requestUrl!!
        assertEquals("fresh", products.queryParameter("sort"))
        assertTrue(products.queryParameter("seed")!!.toInt() >= 0)
        assertEquals("24", products.queryParameter("limit"))
        assertEquals("0", products.queryParameter("offset"))
        assertEquals(setOf("live", "upcoming"), f.requestsTo("/api/drops").map { it.requestUrl!!.queryParameter("phase") }.toSet())
        assertTrue(f.requestsTo("/api/drops").all { it.requestUrl!!.queryParameter("limit") == "8" })
    }

    @Test fun sideModulesNeverFailTheFeed() = runTest {
        val f = serve { path, _ ->
            when (path) {
                "/api/catalog/products" -> json(productsPage((1..3).map { productJson("prd_$it") }, nextOffset = null))
                else -> errorJson(500, "Boom")
            }
        }
        val model = HomeFeedModel(HomeTab.ForYou, this, f.api)
        model.refresh(emptyList()).join()
        assertEquals(HomeFeedPhase.Loaded, model.phase)
        assertEquals(3, model.items.size)
        assertTrue(model.founding.isEmpty())
        assertFalse(model.hasMore)
    }

    @Test fun shortCatalogueStillShowsLiveDrops() = runTest {
        val f = serve { path, q ->
            when (path) {
                "/api/catalog/products" -> json(productsPage(listOf(productJson("prd_1")), nextOffset = null))
                "/api/drops" -> if (q("phase") == "live") json(dropsPage(listOf(dropJson("drp_a", "live"), dropJson("drp_b", "live"), dropJson("drp_c", "live"))))
                else json(dropsPage(emptyList()))
                else -> json(brandsPage(emptyList()))
            }
        }
        val model = HomeFeedModel(HomeTab.ForYou, this, f.api)
        model.refresh(emptyList()).join()
        assertEquals(listOf("p-prd_1", "d-drp_a", "d-drp_b"), model.items.map { it.id })
    }

    @Test fun productsFailureShowsTheServerMessage() = runTest {
        val f = forYouServer(productsResponse = errorJson(503, "Yard is busy. Try again in a minute."))
        val model = HomeFeedModel(HomeTab.ForYou, this, f.api)
        model.refresh(emptyList()).join()
        assertEquals(HomeFeedPhase.Failed("Yard is busy. Try again in a minute."), model.phase)
        assertTrue(model.items.isEmpty())
    }

    @Test fun loadMoreAppendsWithoutDuplicatesAndStopsAtTheEnd() = runTest {
        val f = forYouServer()
        val model = HomeFeedModel(HomeTab.ForYou, this, f.api)
        model.refresh(emptyList()).join()
        val before = model.items.map { it.id }
        model.loadMore()!!.join()

        // prd_10 was already there; only prd_11 is new. The prefix never reshuffles.
        assertEquals(before + "p-prd_11", model.items.map { it.id })
        assertFalse(model.hasMore)
        assertFalse(model.isLoadingMore)
        assertEquals("24", f.requestsTo("/api/catalog/products").last().requestUrl!!.queryParameter("offset"))
        assertNull(model.loadMore())
    }

    @Test fun loadMoreWaitsWhileARefreshRebuildsTheFeed() = runTest {
        val f = forYouServer()
        val model = HomeFeedModel(HomeTab.ForYou, this, f.api)
        model.refresh(emptyList()).join()
        assertTrue(model.hasMore)

        val pulled = model.refresh(emptyList(), pulled = true)
        // The old offset must not be fetched on top of the feed being rebuilt.
        assertNull(model.loadMore())
        assertFalse(model.isLoadingMore)
        pulled.join()

        assertTrue(f.requestsTo("/api/catalog/products").all { it.requestUrl!!.queryParameter("offset") == "0" })
        assertFalse(model.isRefreshing)
        // Once the refresh is done, paging works again.
        model.loadMore()!!.join()
        assertEquals("24", f.requestsTo("/api/catalog/products").last().requestUrl!!.queryParameter("offset"))
    }

    @Test fun loadMoreFailureIsRetryable() = runTest {
        var failNext = true
        val f = serve { path, q ->
            when {
                path == "/api/catalog/products" && q("offset") == "0" -> json(productsPage(listOf(productJson("prd_1")), nextOffset = 24))
                path == "/api/catalog/products" -> if (failNext) errorJson(500, "Boom").also { failNext = false } else json(productsPage(listOf(productJson("prd_2")), nextOffset = null))
                else -> json("{}")
            }
        }
        val model = HomeFeedModel(HomeTab.ForYou, this, f.api)
        model.refresh(emptyList()).join()
        model.loadMore()!!.join()
        assertTrue(model.loadMoreFailed)
        assertEquals(1, model.items.size)
        model.loadMore()!!.join()
        assertFalse(model.loadMoreFailed)
        assertEquals(listOf("p-prd_1", "p-prd_2"), model.items.map { it.id })
    }

    @Test fun categoryTabFiltersByCategoryAndCanBeEmpty() = runTest {
        val f = serve { _, _ -> json(productsPage(emptyList(), nextOffset = null)) }
        val model = HomeFeedModel(HomeTab.Category(HomeCategory("bags", "Bags", 0)), this, f.api)
        model.refresh(emptyList()).join()
        assertEquals(HomeFeedPhase.Loaded, model.phase)
        assertTrue(model.items.isEmpty())
        val url = f.requests.single().requestUrl!!
        assertEquals("/api/catalog/products", url.encodedPath)
        assertEquals("bags", url.queryParameter("category"))
        assertEquals("new", url.queryParameter("sort"))
    }

    @Test fun followingMergesNewestFirstAndRevealsPages() = runTest {
        val f = serve { _, q ->
            when (q("brand")) {
                // 20 older pieces from A, 10 newer from B.
                "brd_a" -> json(productsPage((1..20).map { productJson("a$it", "brd_a", "2026-10-%02dT10:00:00.000Z".format(it)) }, nextOffset = null))
                "brd_b" -> json(productsPage((1..10).map { productJson("b$it", "brd_b", "2026-11-%02dT10:00:00.000Z".format(it)) }, nextOffset = null))
                else -> errorJson(404, "Not found")
            }
        }
        val model = HomeFeedModel(HomeTab.Following, this, f.api)
        model.refresh(listOf("brd_a", "brd_b", "brd_gone")).join()

        assertEquals(HomeFeedPhase.Loaded, model.phase)
        assertEquals(setOf("brd_a", "brd_b", "brd_gone"), model.builtForFollowIds)
        assertEquals(24, model.items.size)
        assertEquals("p-b10", model.items.first().id)
        assertTrue(model.items.all { it is HomeFeedItem.ProductItem })
        assertTrue(model.hasMore)
        assertTrue(f.requests.all { it.requestUrl!!.queryParameter("limit") == "6" && it.requestUrl!!.queryParameter("sort") == "new" })

        assertNull(model.loadMore()) // revealed locally, no request
        assertEquals(30, model.items.size)
        assertEquals("p-a1", model.items.last().id)
        assertFalse(model.hasMore)
    }

    @Test fun followingWithNoFollowsIsEmpty() = runTest {
        val f = serve { _, _ -> errorJson(500, "unused") }
        val model = HomeFeedModel(HomeTab.Following, this, f.api)
        model.refresh(emptyList()).join()
        assertEquals(HomeFeedPhase.Loaded, model.phase)
        assertTrue(model.items.isEmpty())
        assertTrue(f.requests.isEmpty())
    }

    @Test fun loadIfNeededRunsOnce() = runTest {
        val f = forYouServer()
        val model = HomeFeedModel(HomeTab.ForYou, this, f.api)
        model.loadIfNeeded(emptyList())
        model.loadIfNeeded(emptyList())
        testScheduler.advanceUntilIdle()
        while (model.phase != HomeFeedPhase.Loaded) { kotlinx.coroutines.yield(); Thread.sleep(5) }
        model.loadIfNeeded(emptyList())
        assertEquals(1, f.requestsTo("/api/catalog/products").size)
    }

    @Test fun cacheKeepsOneModelPerTab() = runTest {
        val cache = HomeFeedCache(this)
        val a = cache.model(HomeTab.ForYou)
        assertTrue(a === cache.model(HomeTab.ForYou))
        val following = cache.model(HomeTab.Following)
        cache.drop(HomeTab.Following.id)
        assertFalse(following === cache.model(HomeTab.Following))
    }

    @Test fun viewModelLoadsCategoriesAndBadges() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val f = serve { path, q ->
            when (path) {
                "/api/catalog/categories" -> json("""{"categories": [{"slug": "tops", "name": "Tops", "productCount": 4, "brandCount": 2}]}""")
                "/api/notifications" -> if (q("as") == "shopper") json("""{"items": [{"id": "1", "read": false}, {"id": "2", "read": true}, {"id": "3", "read": false}]}""") else errorJson(400, "Use as=shopper")
                "/api/inbox/unread" -> json("""{"conversations": 4}""")
                else -> errorJson(404, "Not found")
            }
        }
        val vm = HomeViewModel(f.api)
        vm.loadCategories()
        vm.loadBadges(signedIn = true)
        vm.awaitLoads()
        assertEquals(listOf("tops"), vm.categories.map { it.slug })
        assertEquals(2, vm.unreadNotifications)
        assertEquals(4, vm.unreadConversations)

        vm.loadBadges(signedIn = false)
        assertEquals(0, vm.unreadNotifications)
        assertEquals(0, vm.unreadConversations)
    }

    @Test fun viewModelIgnoresCategoryFailure() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val f = serve { _, _ -> errorJson(500, "Boom") }
        val vm = HomeViewModel(f.api)
        vm.loadCategories()
        vm.loadBadges(signedIn = true)
        vm.awaitLoads()
        assertTrue(vm.categories.isEmpty())
        assertEquals(0, vm.unreadNotifications)
    }

    // region Fresh feed (sort=fresh + seed, brand shuffle, seen first, staleness)

    /** A For you model with its own seen record and the given seeds, one per refresh. */
    private fun freshModel(
        tab: HomeTab,
        f: HomeFakeServer,
        scope: kotlinx.coroutines.CoroutineScope,
        seen: HomeSeenStore = HomeSeenStore(prefsProvider = { null }),
        seeds: List<Int> = listOf(42),
        clock: () -> Long = System::currentTimeMillis,
        picks: () -> HomePicks = { HomePicks.Empty },
    ): HomeFeedModel {
        val queue = ArrayDeque(seeds)
        return HomeFeedModel(
            tab, scope, f.api, seen = seen, makeSeed = { if (queue.size > 1) queue.removeFirst() else queue.first() }, clock = clock,
            readPicks = picks,
        )
    }

    @Test fun forYouAsksForTheSeedsOrderAndPagesWithTheSameSeed() = runTest {
        val f = forYouServer()
        val model = freshModel(HomeTab.ForYou, f, this, seeds = listOf(42, 7))
        model.refresh(emptyList()).join()
        assertEquals(42, model.seed)
        val first = f.requestsTo("/api/catalog/products").single().requestUrl!!
        assertEquals("fresh", first.queryParameter("sort"))
        assertEquals("42", first.queryParameter("seed"))
        assertEquals("0", first.queryParameter("offset"))

        model.loadMore()!!.join()
        val page2 = f.requestsTo("/api/catalog/products").last().requestUrl!!
        assertEquals("fresh", page2.queryParameter("sort"))
        assertEquals("42", page2.queryParameter("seed"))
        assertEquals("24", page2.queryParameter("offset"))

        // Every refresh starts a new order.
        model.refresh(emptyList()).join()
        val again = f.requestsTo("/api/catalog/products").last().requestUrl!!
        assertEquals("7", again.queryParameter("seed"))
        assertEquals("0", again.queryParameter("offset"))
        // Brand tiles are shuffled on the device; the brands request keeps sort=new.
        assertTrue(f.requestsTo("/api/catalog/brands").all { it.requestUrl!!.queryParameter("seed") == null })
    }

    @Test fun anOlderServersFourHundredFallsBackToNewForTheSession() = runTest {
        val f = serve { path, q ->
            when {
                path == "/api/catalog/products" && q("sort") == "fresh" -> json("""{"error":{"code":"validation","message":"Invalid option.","fields":{"sort":"Invalid option."}}}""", 400)
                path == "/api/catalog/products" && q("offset") == "0" -> json(productsPage(tenProducts, nextOffset = 24))
                path == "/api/catalog/products" -> json(productsPage(listOf(productJson("prd_11")), nextOffset = null))
                else -> errorJson(404, "Not found")
            }
        }
        val model = freshModel(HomeTab.ForYou, f, this)
        model.refresh(emptyList()).join()
        assertEquals(HomeFeedPhase.Loaded, model.phase)
        assertEquals(10, model.items.size)
        assertEquals(listOf("fresh", "new"), f.requestsTo("/api/catalog/products").map { it.requestUrl!!.queryParameter("sort") })
        assertTrue(HomeFeedModel.freshSortUnsupported)

        // The rest of the session asks for sort=new straight away (paging and other models).
        model.loadMore()!!.join()
        assertEquals("new", f.requestsTo("/api/catalog/products").last().requestUrl!!.queryParameter("sort"))
        assertEquals("p-prd_11", model.items.last().id)
        val other = freshModel(HomeTab.ForYou, f, this)
        other.refresh(emptyList()).join()
        assertEquals(listOf("fresh", "new", "new", "new"), f.requestsTo("/api/catalog/products").map { it.requestUrl!!.queryParameter("sort") })
    }

    @Test fun otherErrorsDoNotFallBack() = runTest {
        val f = forYouServer(productsResponse = errorJson(500, "Boom"))
        val model = freshModel(HomeTab.ForYou, f, this)
        model.refresh(emptyList()).join()
        assertEquals(HomeFeedPhase.Failed("Boom"), model.phase)
        assertEquals(listOf("fresh"), f.requestsTo("/api/catalog/products").map { it.requestUrl!!.queryParameter("sort") })
        assertFalse(HomeFeedModel.freshSortUnsupported)
    }

    // endregion

    // region Picks (interests=, looks=)

    private val tops = HomePicks(listOf("tops", "outerwear"), listOf("vintage"))

    /** "interests|looks" of each For you products request ("-" when left out). */
    private fun HomeFakeServer.sentPicks() = requestsTo("/api/catalog/products").map {
        val url = it.requestUrl!!
        "${url.queryParameter("sort")}:${url.queryParameter("interests") ?: "-"}|${url.queryParameter("looks") ?: "-"}"
    }

    @Test fun forYouSendsThePicksAndPagesWithThem() = runTest {
        val f = forYouServer()
        var picks = tops
        val model = freshModel(HomeTab.ForYou, f, this, seeds = listOf(42, 7), picks = { picks })
        assertNull(model.requestedPicks)
        assertFalse(model.picksChanged(tops))

        model.refresh(emptyList()).join()
        assertEquals(tops, model.requestedPicks)
        model.loadMore()!!.join()
        assertEquals(listOf("fresh:tops,outerwear|vintage", "fresh:tops,outerwear|vintage"), f.sentPicks())
        assertFalse(model.picksChanged(HomePicks(listOf("tops", "outerwear"), listOf("vintage"))))
        assertTrue(model.picksChanged(HomePicks.Empty))

        // Picks cleared: the next refresh leaves both out.
        picks = HomePicks.Empty
        model.refresh(emptyList()).join()
        assertEquals("fresh:-|-", f.sentPicks().last())
        assertEquals(HomePicks.Empty, model.requestedPicks)
        // The seed still drives the order; brands and drops never carry picks.
        assertEquals("7", f.requestsTo("/api/catalog/products").last().requestUrl!!.queryParameter("seed"))
        assertTrue((f.requestsTo("/api/catalog/brands") + f.requestsTo("/api/drops")).all { it.requestUrl!!.queryParameter("interests") == null })
    }

    @Test fun aFourHundredToThePicksAsksAgainWithoutThemBeforeSortNew() = runTest {
        val f = serve { path, q ->
            when {
                path == "/api/catalog/products" && (q("interests") != null || q("looks") != null) ->
                    json("""{"error":{"code":"validation","message":"Invalid query.","fields":{"interests":"Invalid."}}}""", 400)
                path == "/api/catalog/products" && q("offset") == "0" -> json(productsPage(tenProducts, nextOffset = 24))
                path == "/api/catalog/products" -> json(productsPage(listOf(productJson("prd_11")), nextOffset = null))
                else -> errorJson(404, "Not found")
            }
        }
        val model = freshModel(HomeTab.ForYou, f, this, seeds = listOf(42, 7), picks = { tops })
        model.refresh(emptyList()).join()
        assertEquals(HomeFeedPhase.Loaded, model.phase)
        assertEquals(10, model.items.size)
        // Same page, same seed, still sort=fresh: only the picks go.
        assertEquals(listOf("fresh:tops,outerwear|vintage", "fresh:-|-"), f.sentPicks())
        assertEquals(listOf("42", "42"), f.requestsTo("/api/catalog/products").map { it.requestUrl!!.queryParameter("seed") })
        assertFalse(HomeFeedModel.freshSortUnsupported)

        // This feed pages without them (one request, no second 400).
        model.loadMore()!!.join()
        assertEquals("fresh:-|-", f.sentPicks().last())
        assertEquals(3, f.requestsTo("/api/catalog/products").size)
        assertEquals("p-prd_11", model.items.last().id)

        // The next refresh tries the picks again.
        model.refresh(emptyList()).join()
        assertEquals(listOf("fresh:tops,outerwear|vintage", "fresh:-|-"), f.sentPicks().takeLast(2))
        // Picks were asked for even though the server refused them: no start-over loop.
        assertFalse(model.picksChanged(tops))
    }

    @Test fun aServerRefusingBothFallsBackToNewWithoutPicks() = runTest {
        val f = serve { path, q ->
            when {
                path == "/api/catalog/products" && q("sort") == "fresh" -> json("""{"error":{"code":"validation","message":"Invalid option.","fields":{"sort":"Invalid option."}}}""", 400)
                path == "/api/catalog/products" -> json(productsPage(tenProducts, nextOffset = null))
                else -> errorJson(404, "Not found")
            }
        }
        val model = freshModel(HomeTab.ForYou, f, this, picks = { tops })
        model.refresh(emptyList()).join()
        assertEquals(HomeFeedPhase.Loaded, model.phase)
        assertEquals(listOf("fresh:tops,outerwear|vintage", "fresh:-|-", "new:-|-"), f.sentPicks())
        assertTrue(HomeFeedModel.freshSortUnsupported)

        // The rest of the session: sort=new straight away, never with picks.
        freshModel(HomeTab.ForYou, f, this, picks = { tops }).refresh(emptyList()).join()
        assertEquals("new:-|-", f.sentPicks().last())
        assertEquals(4, f.requestsTo("/api/catalog/products").size)
    }

    @Test fun otherErrorsWithPicksDoNotRetry() = runTest {
        val f = forYouServer(productsResponse = errorJson(500, "Boom"))
        val model = freshModel(HomeTab.ForYou, f, this, picks = { tops })
        model.refresh(emptyList()).join()
        assertEquals(HomeFeedPhase.Failed("Boom"), model.phase)
        assertEquals(listOf("fresh:tops,outerwear|vintage"), f.sentPicks())
    }

    @Test fun otherTabsNeverReadOrSendPicks() = runTest {
        val f = serve { path, _ ->
            if (path == "/api/catalog/products") json(productsPage(tenProducts, nextOffset = null)) else errorJson(404, "Not found")
        }
        var reads = 0
        val model = freshModel(HomeTab.Category(HomeCategory("tops", "Tops", 3)), f, this, picks = { reads++; tops })
        model.refresh(emptyList()).join()
        assertEquals(0, reads)
        assertNull(model.requestedPicks)
        assertEquals(listOf("new:-|-"), f.sentPicks())
    }

    // endregion

    // region Fresh feed, continued

    @Test fun brandTilesAreShuffledWithTheFeedSeed() = runTest {
        val brandIds = (1..5).map { "brd_$it" }
        val f = serve { path, q ->
            when (path) {
                "/api/catalog/products" -> json(productsPage((1..25).map { productJson("prd_$it") }, nextOffset = null))
                "/api/catalog/brands" -> if (q("founding") == "1") json(brandsPage(emptyList())) else json(brandsPage(brandIds.map { brandJson(it) }))
                else -> errorJson(404, "Not found")
            }
        }
        val model = freshModel(HomeTab.ForYou, f, this, seeds = listOf(42, 7))
        fun brandTiles() = model.items.filterIsInstance<HomeFeedItem.BrandItem>().map { it.brand.id }

        model.refresh(emptyList()).join()
        assertEquals(HomeFeedOrder.seededShuffle(brandIds, 42), brandTiles())
        model.refresh(emptyList()).join()
        assertEquals(HomeFeedOrder.seededShuffle(brandIds, 7), brandTiles())
        assertNotEquals(HomeFeedOrder.seededShuffle(brandIds, 42), brandTiles())
    }

    @Test fun seenPiecesMoveDownWithinEachPage() = runTest {
        val f = serve { path, q ->
            when {
                path == "/api/catalog/products" && q("offset") == "0" -> json(productsPage((1..5).map { productJson("prd_$it") }, nextOffset = 5))
                path == "/api/catalog/products" -> json(productsPage((6..8).map { productJson("prd_$it") }, nextOffset = null))
                else -> errorJson(404, "Not found")
            }
        }
        val seen = HomeSeenStore(prefsProvider = { null })
        listOf("prd_1", "prd_3", "prd_6").forEach { seen.markSeen(it) }
        val model = freshModel(HomeTab.ForYou, f, this, seen = seen)
        model.refresh(emptyList()).join()
        assertEquals(listOf("p-prd_2", "p-prd_4", "p-prd_5", "p-prd_1", "p-prd_3"), model.items.map { it.id })

        // The next page is ordered on its own; the page above doesn't move.
        model.loadMore()!!.join()
        assertEquals(
            listOf("p-prd_2", "p-prd_4", "p-prd_5", "p-prd_1", "p-prd_3", "p-prd_7", "p-prd_8", "p-prd_6"),
            model.items.map { it.id },
        )
    }

    @Test fun withPersonalPicksOffPagesStayInTheServersOrder() = runTest {
        val f = serve { path, _ ->
            when (path) {
                "/api/catalog/products" -> json(productsPage((1..3).map { productJson("prd_$it") }, nextOffset = null))
                else -> errorJson(404, "Not found")
            }
        }
        val seen = HomeSeenStore(prefsProvider = { null })
        seen.markSeen("prd_1")
        seen.personalPicks(false)
        val model = freshModel(HomeTab.ForYou, f, this, seen = seen)
        model.markSeen(listOf("p-prd_2"))
        model.refresh(emptyList()).join()
        assertEquals(listOf("p-prd_1", "p-prd_2", "p-prd_3"), model.items.map { it.id })
    }

    @Test fun categoryPagesPutSeenPiecesLastAndKeepSortNew() = runTest {
        val f = serve { _, _ -> json(productsPage((1..3).map { productJson("prd_$it") }, nextOffset = null)) }
        val seen = HomeSeenStore(prefsProvider = { null })
        seen.markSeen("prd_1")
        val model = freshModel(HomeTab.Category(HomeCategory("tops", "Tops", 3)), f, this, seen = seen)
        model.refresh(emptyList()).join()
        assertEquals(listOf("p-prd_2", "p-prd_3", "p-prd_1"), model.items.map { it.id })
        val url = f.requests.single().requestUrl!!
        assertEquals("new", url.queryParameter("sort"))
        assertNull(url.queryParameter("seed"))
    }

    @Test fun followingStaysNewestFirstEvenWhenSeen() = runTest {
        val f = serve { _, q ->
            when (q("brand")) {
                "brd_a" -> json(productsPage((1..3).map { productJson("a$it", "brd_a", "2026-11-0${it}T10:00:00.000Z") }, nextOffset = null))
                else -> errorJson(404, "Not found")
            }
        }
        val seen = HomeSeenStore(prefsProvider = { null })
        seen.markSeen("a3")
        val model = freshModel(HomeTab.Following, f, this, seen = seen)
        model.refresh(listOf("brd_a")).join()
        assertEquals(listOf("p-a3", "p-a2", "p-a1"), model.items.map { it.id })
    }

    @Test fun markSeenRecordsProductTilesOnly() = runTest {
        val f = serve { _, _ -> errorJson(404, "unused") }
        val seen = HomeSeenStore(prefsProvider = { null })
        val model = freshModel(HomeTab.ForYou, f, this, seen = seen)
        model.markSeen(listOf("home-founding", "p-prd_1", "b-brd_1", "d-drp_1", "p-prd_2", "home-footer"))
        assertEquals(setOf("prd_1", "prd_2"), seen.seenIds())
    }

    @Test fun refreshReplacesTheFeedAsANewVersionAndStampsTheLoad() = runTest {
        val f = forYouServer()
        var now = 1_800_000_000_000L
        val model = freshModel(HomeTab.ForYou, f, this, clock = { now })
        assertNull(model.lastLoadedAt)
        assertFalse(model.isStale())
        assertEquals(0, model.feedVersion)

        model.refresh(emptyList()).join()
        assertEquals(1, model.feedVersion)
        assertEquals(now, model.lastLoadedAt)
        assertSame(model.items, model.itemsFor(1))

        now += 14 * 60_000
        assertFalse(model.isStale())
        now += 60_000
        assertTrue(model.isStale())

        // A next page counts as a load (an active feed isn't stale) and keeps the version.
        model.loadMore()!!.join()
        assertEquals(now, model.lastLoadedAt)
        assertFalse(model.isStale())
        assertEquals(1, model.feedVersion)
        val beforeRefresh = model.items

        model.refresh(emptyList()).join()
        assertEquals(2, model.feedVersion)
        // The cross-fade can still draw the feed it replaced.
        assertEquals(beforeRefresh, model.itemsFor(1))
        assertSame(model.items, model.itemsFor(2))
    }

    @Test fun aFailedRefreshKeepsTheFeedAndItsVersion() = runTest {
        var fail = false
        val f = serve { path, _ ->
            when {
                path == "/api/catalog/products" && fail -> errorJson(500, "Boom")
                path == "/api/catalog/products" -> json(productsPage(tenProducts, nextOffset = null))
                else -> errorJson(404, "Not found")
            }
        }
        val model = freshModel(HomeTab.ForYou, f, this)
        model.refresh(emptyList()).join()
        val items = model.items
        fail = true
        model.refresh(emptyList()).join()
        assertEquals(HomeFeedPhase.Loaded, model.phase)
        assertEquals(1, model.feedVersion)
        assertSame(items, model.items)
    }

    // endregion

    // region Seed, nextOffset, short pages (Docs/activity.md)

    @Test fun pagesKeepTheSeedAndARefreshTakesANewOne() = runTest {
        var next = 100
        val f = forYouServer()
        val model = HomeFeedModel(HomeTab.ForYou, this, f.api, makeSeed = { next++ })
        model.refresh(emptyList()).join()
        model.loadMore()!!.join()
        assertEquals(listOf("100", "100"), f.requestsTo("/api/catalog/products").map { it.requestUrl!!.queryParameter("seed") })
        model.refresh(emptyList()).join()
        assertEquals("101", f.requestsTo("/api/catalog/products").last().requestUrl!!.queryParameter("seed"))
    }

    @Test fun aPageThatAddsNothingGoesOnToTheNext() = runTest {
        // Pieces marked "Not for me" are left out: the first page is empty, the third holds only what is shown already.
        val pages = mapOf(
            "0" to productsPage(emptyList(), nextOffset = 24, total = 90),
            "24" to productsPage(listOf(productJson("prd_1")), nextOffset = 48, total = 90),
            "48" to productsPage(listOf(productJson("prd_1")), nextOffset = 72, total = 90),
            "72" to productsPage(listOf(productJson("prd_2")), nextOffset = null, total = 90),
        )
        val f = serve { path, q ->
            when (path) {
                "/api/catalog/products" -> json(pages.getValue(q("offset")!!))
                "/api/drops" -> json(dropsPage(emptyList()))
                else -> json(brandsPage(emptyList()))
            }
        }
        val model = HomeFeedModel(HomeTab.ForYou, this, f.api)
        model.refresh(emptyList()).join()
        assertEquals(HomeFeedPhase.Loaded, model.phase)
        assertEquals(listOf("p-prd_1"), model.items.map { it.id })
        assertTrue(model.hasMore)
        model.loadMore()!!.join()
        assertEquals(listOf("p-prd_1", "p-prd_2"), model.items.map { it.id })
        // The end is where nextOffset is null, however many `total` promised.
        assertFalse(model.hasMore)
        assertEquals(listOf("0", "24", "48", "72"), f.requestsTo("/api/catalog/products").map { it.requestUrl!!.queryParameter("offset") })
    }

    @Test fun emptyPagesNeverLoopForEver() = runTest {
        var asked = 0
        val f = serve { path, q ->
            when (path) {
                "/api/catalog/products" -> {
                    asked += 1
                    json(productsPage(emptyList(), nextOffset = q("offset")!!.toInt() + 24))
                }
                "/api/drops" -> json(dropsPage(emptyList()))
                else -> json(brandsPage(emptyList()))
            }
        }
        val model = HomeFeedModel(HomeTab.ForYou, this, f.api)
        model.refresh(emptyList()).join()
        assertEquals(10, asked)
        assertTrue(model.hasMore)
    }

    @Test fun anOffsetThatDoesNotMoveOnIsTheEnd() = runTest {
        val f = serve { path, _ ->
            when (path) {
                "/api/catalog/products" -> json(productsPage(emptyList(), nextOffset = 0))
                "/api/drops" -> json(dropsPage(emptyList()))
                else -> json(brandsPage(emptyList()))
            }
        }
        val model = HomeFeedModel(HomeTab.ForYou, this, f.api)
        model.refresh(emptyList()).join()
        assertFalse(model.hasMore)
        assertEquals(1, f.requestsTo("/api/catalog/products").size)
    }

    // endregion
}
