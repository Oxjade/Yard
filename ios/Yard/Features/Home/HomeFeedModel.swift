import Foundation
import Observation

/// Loads and pages one Home tab's feed.
///
/// - For you: GET /api/catalog/products?sort=fresh&seed=<n>&limit=24&offset= (paged by
///   `nextOffset`), mixed with brand tiles (GET /api/catalog/brands?sort=new&limit=24, shuffled on
///   the device with the same seed) and drop tiles (GET /api/drops?phase=live&limit=8 and
///   ?phase=upcoming&limit=8, as the site's Discover band), plus the founding-brands row
///   (GET /api/catalog/brands?founding=1&limit=8). Every refresh picks a new random seed (the
///   server gives the same full order for the same seed, so paging keeps it) and reads the
///   device's picks (`HomePicks`: `&interests=&looks=`, left out when empty; paging keeps them).
///   A 400 to a page that carried picks asks again without them (and this feed pages without
///   them); an older server answers 400 to `sort=fresh`: that request is retried with
///   `sort=new`, and the rest of the session stays on `sort=new`.
/// - Following: like the site's LiveFollowingFeed: the newest 6 pieces of each followed brand
///   (first 24 follows), newest first.
/// - Category: GET /api/catalog/products?category=<slug>&sort=new (paged).
///
/// A page can be short, or bring nothing new at all (its pieces were marked "Not for me"): paging
/// follows the server's `nextOffset` until something arrives, and `total` is never read.
/// `visibleItems` leaves out the pieces marked "Not for me" in this run (`PersonalPicks`).
///
/// For you and category pages put pieces the shopper hasn't seen first (`HomeSeenStore`: tiles
/// that appeared in the last 3 days), each page on its own, so pages on screen never move.
/// `lastLoadedAt` (any network load: first page or next) lets the view refresh a feed that is
/// 15 minutes old when the app comes back; `feedVersion` changes when a refresh replaces the
/// feed, so the view cross-fades the old feed into the new one.
@Observable
@MainActor
final class HomeFeedModel {
    enum Phase: Equatable {
        case idle
        case loading
        case loaded
        case failed(String)
    }

    let tab: HomeTab
    private(set) var phase: Phase = .idle
    private(set) var items: [HomeFeedItem] = []
    private(set) var founding: [BrandCard] = []
    private(set) var isLoadingMore: Bool = false
    private(set) var loadMoreFailed: Bool = false

    private var products: [Product] = []
    private var brands: [BrandCard] = []
    private var drops: [Drop] = []
    private var nextOffset: Int?
    /// Following tab: every piece, revealed a page at a time.
    private var followingPool: [Product] = []
    private var followingShown: Int = 0
    /// Follow ids the Following feed was built from (rebuild when they change).
    private(set) var builtForFollowIds: Set<String> = []

    /// Bumped each time a refresh replaces the feed (not when a page is appended).
    private(set) var feedVersion: Int = 0
    /// When the feed last loaded from the network (a refresh or a next page).
    @ObservationIgnored private(set) var lastLoadedAt: Date? = nil
    /// For you: the seed of the current order (new on every refresh; paging keeps it).
    @ObservationIgnored private(set) var seed: Int = 0
    /// For you: the picks saved when this feed was asked for (read on every refresh). nil before
    /// the first refresh. Home compares them with the saved picks to start over when they change.
    @ObservationIgnored private(set) var requestedPicks: HomePicks? = nil
    /// For you: the picks sent while paging this feed (empty once the server refused them).
    @ObservationIgnored private var pagePicks: HomePicks = HomePicks.empty

    /// Bumped by every refresh, so a next page fetched for the old feed is dropped (and a
    /// refresh overtaken by a newer one doesn't overwrite it).
    @ObservationIgnored private var generation: Int = 0

    private let seenStore: HomeSeenStore
    private let makeSeed: () -> Int
    private let readPicks: () -> HomePicks

    /// Set when the server answered 400 to `sort=fresh` (an older server): For you uses
    /// `sort=new` for the rest of the session.
    static var freshSortUnsupported: Bool = false

    private static let pageSize: Int = 24
    private static let perBrand: Int = 6
    private static let maxBrands: Int = 24

    init(tab: HomeTab) {
        self.tab = tab
        self.seenStore = HomeSeenStore.shared
        self.makeSeed = HomeFeedOrder.randomSeed
        self.readPicks = { HomePicks.stored() }
    }

    /// Tests: a seen record, seeds and picks of their own.
    init(tab: HomeTab, seen: HomeSeenStore, makeSeed: @escaping () -> Int, picks: @escaping () -> HomePicks = { HomePicks.stored() }) {
        self.tab = tab
        self.seenStore = seen
        self.makeSeed = makeSeed
        self.readPicks = picks
    }

    var hasMore: Bool {
        switch tab {
        case .following: return followingShown < followingPool.count
        case .forYou, .category: return nextOffset != nil
        }
    }

    /// The feed as it shows: a piece marked "Not for me" leaves its place at once. The brand and
    /// drop tiles stay where they are.
    var visibleItems: [HomeFeedItem] {
        let picks = PersonalPicks.shared
        guard !picks.hidden.isEmpty else { return items }
        return items.filter { item in
            guard case .product(let product) = item else { return true }
            return !picks.isHidden(product.id)
        }
    }

    /// Whether the feed is 15 minutes old or more (refresh it when the app comes back).
    func isStale(now: Date) -> Bool {
        HomeFeedOrder.isStale(loadedAt: lastLoadedAt, now: now)
    }

    /// For you: whether the saved picks differ from the ones this feed was asked for (start over).
    func picksChanged(now picks: HomePicks) -> Bool {
        HomeFeedOrder.picksChanged(loadedWith: requestedPicks, now: picks)
    }

    /// A tile appeared on screen: its piece counts as seen (moves down in later pages).
    func markSeen(_ item: HomeFeedItem) {
        if case .product(let product) = item {
            seenStore.markSeen(product.id)
        }
    }

    /// First load (no-op when already loaded).
    func loadIfNeeded(followIds: [String]) async {
        guard phase == .idle else { return }
        await refresh(followIds: followIds)
    }

    /// Reloads from scratch (pull to refresh, retry, re-tap Home, back after 15 minutes). The
    /// feed on screen stays until the new one arrives.
    func refresh(followIds: [String]) async {
        // Fence any in-flight loadMore(): its page belongs to the feed being replaced.
        generation += 1
        let gen: Int = generation
        isLoadingMore = false
        if items.isEmpty { phase = .loading }
        loadMoreFailed = false
        seenStore.flush()
        let seenIds: Set<String> = seenStore.seenIds()
        do {
            switch tab {
            case .forYou:
                seed = makeSeed()
                let picks: HomePicks = readPicks()
                requestedPicks = picks
                try await loadForYou(generation: gen, seenIds: seenIds, picks: picks)
            case .following:
                try await loadFollowing(followIds: followIds, generation: gen)
            case .category(let category):
                let page = try await fetchProducts(extra: [URLQueryItem(name: "category", value: category.slug)], offset: 0)
                try ensureCurrent(gen)
                products = HomeFeedOrder.seenFirst(page.products, seen: seenIds, id: { $0.id }).map(HomeShape.shaped)
                nextOffset = HomeFeedOrder.nextOffset(page.nextOffset, after: 0)
            }
            rebuild()
            feedVersion += 1
            lastLoadedAt = Date()
            phase = .loaded
        } catch {
            // A newer refresh took over: it owns the phase now.
            guard gen == generation else { return }
            if HomeFeedModel.isCancellation(error) {
                // Leave it loadable again (the view's task was cancelled, e.g. a tab switch).
                phase = items.isEmpty ? .idle : .loaded
                return
            }
            if items.isEmpty {
                phase = .failed(APIError.message(for: error))
            } else {
                phase = .loaded
            }
        }
    }

    /// Next page, triggered when the last tile appears.
    func loadMore() async {
        guard phase == .loaded, !isLoadingMore, hasMore else { return }
        if case .following = tab {
            followingShown = min(followingPool.count, followingShown + HomeFeedModel.pageSize)
            products = Array(followingPool.prefix(followingShown))
            rebuild()
            return
        }
        guard var offset = nextOffset else { return }
        let gen = generation
        isLoadingMore = true
        loadMoreFailed = false
        defer { if gen == generation { isLoadingMore = false } }
        do {
            // Only a new last tile asks for the next page, so a page that brings nothing new is
            // followed by the one after it here.
            for _ in 0..<HomeFeedOrder.maxEmptyPages {
                guard let result = try await fetchPage(offset: offset) else { return }
                // A refresh started meanwhile rebuilt the feed: this page is stale.
                guard gen == generation else { return }
                pagePicks = result.picks
                nextOffset = HomeFeedOrder.nextOffset(result.page.nextOffset, after: offset)
                lastLoadedAt = Date()
                if append(result.page.products) { return }
                guard let next = nextOffset else { return }
                offset = next
            }
            loadMoreFailed = true
        } catch {
            if HomeFeedModel.isCancellation(error) { return }
            guard gen == generation else { return }
            loadMoreFailed = true
        }
    }

    /// The next page of For you or a category; nil on Following, which has no pages of its own.
    private func fetchPage(offset: Int) async throws -> HomeForYouPage? {
        switch tab {
        case .forYou:
            return try await fetchForYouProducts(offset: offset, seed: seed, picks: pagePicks)
        case .category(let category):
            let page = try await fetchProducts(extra: [URLQueryItem(name: "category", value: category.slug)], offset: offset)
            return HomeForYouPage(page: page, picks: pagePicks)
        case .following:
            return nil
        }
    }

    /// Adds a page's pieces to the feed. False when none of them shows (all here already, or marked
    /// "Not for me").
    private func append(_ page: [Product]) -> Bool {
        let known = Set(products.map(\.id))
        let added: [Product] = page.filter { !known.contains($0.id) }
        guard !added.isEmpty else { return false }
        products.append(contentsOf: HomeFeedOrder.seenFirst(added, seen: seenStore.seenIds(), id: { $0.id }).map(HomeShape.shaped))
        rebuild()
        return !PersonalPicks.shared.visible(added).isEmpty
    }

    // MARK: - Loading

    private static func isCancellation(_ error: Error) -> Bool {
        if error is CancellationError { return true }
        if let apiError = error as? APIError, apiError.isCancelled { return true }
        if let urlError = error as? URLError, urlError.code == .cancelled { return true }
        return false
    }

    /// Throws when a newer refresh started while this one was loading (its result is dropped).
    private func ensureCurrent(_ gen: Int) throws {
        if gen != generation { throw CancellationError() }
    }

    private func fetchProducts(extra: [URLQueryItem], offset: Int) async throws -> ProductsPage {
        var query: [URLQueryItem] = [
            URLQueryItem(name: "sort", value: "new"),
            URLQueryItem(name: "limit", value: String(HomeFeedModel.pageSize)),
            URLQueryItem(name: "offset", value: String(offset)),
        ]
        query.append(contentsOf: extra)
        return try await APIClient.shared.get("/api/catalog/products", query: query, as: ProductsPage.self)
    }

    /// One For you page and the picks it was fetched with.
    private struct HomeForYouPage {
        let page: ProductsPage
        let picks: HomePicks
    }

    /// One For you page in the seed's order (`sort=fresh`, with `picks` when there are any). A 400
    /// to a page with picks asks again without them; a 400 to `sort=fresh` without picks (an older
    /// server) fetches the page with `sort=new`, and the session stays on `sort=new`
    /// (`HomeFeedOrder.retryAfterBadRequest`). The picks actually sent come back with the page.
    private func fetchForYouProducts(offset: Int, seed: Int, picks: HomePicks) async throws -> HomeForYouPage {
        let fresh: Bool = !HomeFeedModel.freshSortUnsupported
        let request: HomeForYouRequest = HomeForYouRequest(fresh: fresh, picks: fresh ? picks : HomePicks.empty)
        return try await fetchForYouProducts(offset: offset, seed: seed, request: request)
    }

    private func fetchForYouProducts(offset: Int, seed: Int, request: HomeForYouRequest) async throws -> HomeForYouPage {
        do {
            let query: [URLQueryItem] = HomeFeedOrder.forYouQuery(seed: seed, offset: offset, limit: HomeFeedModel.pageSize, fresh: request.fresh, picks: request.picks)
            let page: ProductsPage = try await APIClient.shared.get("/api/catalog/products", query: query, as: ProductsPage.self)
            return HomeForYouPage(page: page, picks: request.picks)
        } catch {
            guard HomeFeedOrder.shouldFallBackToNew(error), let next = HomeFeedOrder.retryAfterBadRequest(request) else { throw error }
            if request.fresh && !next.fresh {
                HomeFeedModel.freshSortUnsupported = true
            }
            return try await fetchForYouProducts(offset: offset, seed: seed, request: next)
        }
    }

    private func loadForYou(generation gen: Int, seenIds: Set<String>, picks: HomePicks) async throws {
        let seed: Int = self.seed
        // The side modules never fail the feed: without them it is just products. They load
        // while the products page (below) does.
        async let brandsTask: BrandsPage? = try? await APIClient.shared.get(
            "/api/catalog/brands",
            query: [URLQueryItem(name: "sort", value: "new"), URLQueryItem(name: "limit", value: "24")],
            as: BrandsPage.self
        )
        async let foundingTask: BrandsPage? = try? await APIClient.shared.get(
            "/api/catalog/brands",
            query: [URLQueryItem(name: "founding", value: "1"), URLQueryItem(name: "limit", value: "8")],
            as: BrandsPage.self
        )
        async let liveTask: DropsPage? = try? await APIClient.shared.get(
            "/api/drops",
            query: [URLQueryItem(name: "phase", value: "live"), URLQueryItem(name: "limit", value: "8")],
            as: DropsPage.self
        )
        async let upcomingTask: DropsPage? = try? await APIClient.shared.get(
            "/api/drops",
            query: [URLQueryItem(name: "phase", value: "upcoming"), URLQueryItem(name: "limit", value: "8")],
            as: DropsPage.self
        )

        var result: HomeForYouPage = try await fetchForYouProducts(offset: 0, seed: seed, picks: picks)
        var next: Int? = HomeFeedOrder.nextOffset(result.page.nextOffset, after: 0)
        // An empty first page isn't an empty shop while there is a next one.
        var emptyPages: Int = 1
        while result.page.products.isEmpty, let offset = next, emptyPages < HomeFeedOrder.maxEmptyPages {
            result = try await fetchForYouProducts(offset: offset, seed: seed, picks: result.picks)
            next = HomeFeedOrder.nextOffset(result.page.nextOffset, after: offset)
            emptyPages += 1
        }
        let page: ProductsPage = result.page
        let brandsPage = await brandsTask
        let foundingPage = await foundingTask
        let livePage = await liveTask
        let upcomingPage = await upcomingTask
        try ensureCurrent(gen)

        // Paging keeps the picks this page went out with (none once the server refused them).
        pagePicks = result.picks
        products = HomeFeedOrder.seenFirst(page.products, seen: seenIds, id: { $0.id }).map(HomeShape.shaped)
        nextOffset = next
        founding = foundingPage?.brands ?? []
        // Founding brands already have their own row; don't repeat them as tiles.
        let foundingIds = Set(founding.map(\.id))
        let tiles: [BrandCard] = (brandsPage?.brands ?? []).filter { !foundingIds.contains($0.id) && $0.coverSrc != nil }
        // A new order with every refresh, the same while paging.
        brands = HomeFeedOrder.seededShuffle(tiles, seed: seed)
        var seen = Set<String>()
        drops = ((livePage?.items ?? []) + (upcomingPage?.items ?? [])).filter { drop in
            guard !drop.isEnded, !seen.contains(drop.id) else { return false }
            seen.insert(drop.id)
            return true
        }
    }

    private func loadFollowing(followIds: [String], generation gen: Int) async throws {
        builtForFollowIds = Set(followIds)
        let ids = Array(followIds.prefix(HomeFeedModel.maxBrands))
        let limit: String = String(HomeFeedModel.perBrand)
        let pages: [[Product]] = await withTaskGroup(of: [Product].self) { group in
            for id in ids {
                group.addTask {
                    let query: [URLQueryItem] = [
                        URLQueryItem(name: "brand", value: id),
                        URLQueryItem(name: "sort", value: "new"),
                        URLQueryItem(name: "limit", value: limit),
                    ]
                    let page: ProductsPage? = try? await APIClient.shared.get("/api/catalog/products", query: query, as: ProductsPage.self)
                    return page?.products ?? []
                }
            }
            var all: [[Product]] = []
            for await list in group { all.append(list) }
            return all
        }
        try ensureCurrent(gen)
        let merged = pages.flatMap { $0 }.sorted { a, b in
            (a.publishedAt ?? a.createdAt) > (b.publishedAt ?? b.createdAt)
        }
        followingPool = merged.map(HomeShape.shaped)
        followingShown = min(followingPool.count, HomeFeedModel.pageSize)
        products = Array(followingPool.prefix(followingShown))
        nextOffset = nil
        brands = []
        drops = []
    }

    // MARK: - Mixing

    /// Products in order, with a drop or brand tile after every 5th product (drops first,
    /// alternating). Prefix-stable, so appending a page never reshuffles the columns above.
    private func rebuild() {
        var out: [HomeFeedItem] = []
        out.reserveCapacity(products.count + brands.count + drops.count)
        var brandIndex = 0
        var dropIndex = 0
        var slot = 0
        for (i, product) in products.enumerated() {
            out.append(.product(product))
            guard (i + 1) % 5 == 0 else { continue }
            let preferDrop = slot % 2 == 0
            slot += 1
            if preferDrop, dropIndex < drops.count {
                out.append(.drop(drops[dropIndex]))
                dropIndex += 1
            } else if brandIndex < brands.count {
                out.append(.brand(brands[brandIndex]))
                brandIndex += 1
            } else if dropIndex < drops.count {
                out.append(.drop(drops[dropIndex]))
                dropIndex += 1
            }
        }
        // A short catalogue still shows its live drops.
        if products.count < 5, dropIndex < drops.count {
            for drop in drops[dropIndex...].prefix(2) { out.append(.drop(drop)) }
        }
        items = out
    }
}
