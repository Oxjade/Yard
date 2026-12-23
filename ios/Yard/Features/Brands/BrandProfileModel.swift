import Foundation
import Observation

// Data for BrandProfileView.
//
//   GET /api/catalog/storefronts/{handle}                    → PublicStorefront (+ brand.story)
//   GET /api/catalog/products?brand={brandId}&sort=new&limit=24&offset=  → ProductsPage
//   GET /api/drops?phase=all&brandId={brandId}&limit=50      → DropsPage
//   GET /api/follows/counts?brandIds={brandId}               → real follower count (via FollowStore)

enum BrandProfileTab: String, CaseIterable, Hashable, Sendable {
    case products
    case collections
    case drops

    var title: String {
        switch self {
        case .products: return "Products"
        case .collections: return "Collections"
        case .drops: return "Drops"
        }
    }
}

@Observable
@MainActor
final class BrandProfileModel {
    enum Phase: Equatable {
        case loading
        case loaded
        case notFound(String)
        case failed(String)
    }

    static let productPageSize = 24
    static let dropsLimit = 50

    let handle: String

    private(set) var phase: Phase = .loading
    private(set) var storefront: PublicStorefront?
    /// The brand's story (brands.story), else the storefront intro.
    private(set) var story: String?

    private(set) var products: [Product] = []
    private(set) var productsTotal: Int?
    private(set) var productsNextOffset: Int?
    private(set) var productsLoading: Bool = false
    private(set) var productsLoadingMore: Bool = false
    /// The last next-page fetch failed: the view shows a "Load more" button to retry.
    private(set) var productsLoadMoreFailed: Bool = false
    private(set) var productsError: String?
    /// When the first page arrived: a piece marked "Not for me" after that leaves this list at once.
    @ObservationIgnored private(set) var loadedAt: Date = .distantPast

    private(set) var drops: [Drop] = []
    private(set) var dropsHasMore: Bool = false
    private(set) var dropsLoading: Bool = false
    private(set) var dropsError: String?

    /// Real follower count from the API; nil until known (then the stat is omitted).
    private(set) var followers: Int?

    /// The shop's own colours, or Yard's when it has none. A shop seen before opens in them.
    private(set) var theme: ShopTheme = ShopTheme()

    init(handle: String) {
        self.handle = handle
        self.theme = ShopTheme(ShopPaletteMemory.palette(for: handle))
    }

    /// Preview-only initializer with already-loaded values.
    init(previewStorefront: PublicStorefront, story: String?, products: [Product], followers: Int?, drops: [Drop] = []) {
        self.handle = previewStorefront.brand.handle
        self.theme = ShopTheme(previewStorefront.storefront?.config.shopPalette)
        self.storefront = previewStorefront
        self.story = story
        self.products = products
        self.productsTotal = products.count
        self.followers = followers
        self.drops = drops
        self.phase = .loaded
    }

    var brand: StorefrontBrand? { storefront?.brand }

    /// The pieces as they show: without the ones just marked "Not for me".
    var visibleProducts: [Product] { PersonalPicks.shared.visible(products, loadedAt: loadedAt) }
    var collections: [StorefrontCollection] { storefront?.collections ?? [] }

    /// The hero: the storefront cover, else the first product photo.
    var heroURL: URL? {
        if let url = storefront?.storefront?.config.coverURL { return url }
        for product in products {
            if let url = product.coverURL { return url }
        }
        return nil
    }

    /// No photo yet, but the products (which may bring one) haven't answered.
    var heroPending: Bool {
        heroURL == nil && productsTotal == nil && productsError == nil
    }

    /// Drops worth showing (drafts and cancelled ones are left out).
    var visibleDrops: [Drop] {
        drops.filter { $0.phase != "draft" && $0.phase != "cancelled" }
    }

    /// The drops count only when the list is complete (never a guess).
    var dropsCount: Int? {
        guard storefront != nil, !dropsLoading, dropsError == nil, !dropsHasMore else { return nil }
        return visibleDrops.count
    }

    // MARK: Loading

    func load(follows: FollowStore) async {
        if storefront == nil { phase = .loading }
        let escaped = handle.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? handle
        do {
            let data = try await APIClient.shared.data(.get, "/api/catalog/storefronts/\(escaped)")
            let decoder = JSONDecoder()
            let decoded: PublicStorefront
            do {
                decoded = try decoder.decode(PublicStorefront.self, from: data)
            } catch {
                throw APIError.decoding(error)
            }
            let extras = try? decoder.decode(BrandsStorefrontExtras.self, from: data)
            storefront = decoded
            setPalette(decoded.storefront?.config.shopPalette)
            let rawStory = extras?.brand?.story?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let intro = decoded.storefront?.config.intro.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            story = !rawStory.isEmpty ? rawStory : (!intro.isEmpty ? intro : nil)
            phase = .loaded
        } catch {
            if let apiError = error as? APIError {
                if apiError.isCancelled { return }
                if apiError.isNotFound {
                    // No shop to dress: Yard's own look, even just after a save.
                    _ = ShopPaletteMemory.answered(nil, for: handle)
                    theme = ShopTheme()
                    phase = .notFound(apiError.message)
                    return
                }
            }
            if storefront == nil { phase = .failed(APIError.message(for: error)) }
            return
        }

        guard let brandId = storefront?.brand.id else { return }
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await self.loadProducts(brandId: brandId) }
            group.addTask { await self.loadDrops(brandId: brandId) }
            group.addTask { await self.loadFollowers(brandId: brandId, follows: follows) }
        }
    }

    func loadProducts(brandId: String) async {
        productsLoading = true
        productsError = nil
        productsLoadMoreFailed = false
        do {
            let page = try await APIClient.shared.get("/api/catalog/products", query: productQuery(brandId: brandId, offset: 0), as: ProductsPage.self)
            loadedAt = Date()
            products = page.products
            productsTotal = page.total
            productsNextOffset = page.nextOffset
        } catch {
            if let apiError = error as? APIError, apiError.isCancelled {
                productsLoading = false
                return
            }
            productsError = APIError.message(for: error)
        }
        productsLoading = false
    }

    func loadMoreProducts() async {
        guard let brandId = brand?.id, let offset = productsNextOffset, !productsLoadingMore, !productsLoading else { return }
        productsLoadingMore = true
        productsLoadMoreFailed = false
        do {
            let page = try await APIClient.shared.get("/api/catalog/products", query: productQuery(brandId: brandId, offset: offset), as: ProductsPage.self)
            let known = Set(products.map(\.id))
            products.append(contentsOf: page.products.filter { !known.contains($0.id) })
            productsTotal = page.total
            productsNextOffset = page.nextOffset
        } catch {
            // Keep what is shown; the view offers "Load more" to retry (the last tile's
            // onAppear won't fire again while it stays on screen).
            if let apiError = error as? APIError, apiError.isCancelled {
                // Cancelled: no retry prompt; the next scroll to the end retries.
            } else {
                productsLoadMoreFailed = true
            }
        }
        productsLoadingMore = false
    }

    func loadDrops(brandId: String) async {
        dropsLoading = true
        dropsError = nil
        do {
            let query: [URLQueryItem] = [
                URLQueryItem(name: "phase", value: "all"),
                URLQueryItem(name: "brandId", value: brandId),
                URLQueryItem(name: "limit", value: String(Self.dropsLimit)),
            ]
            let page = try await APIClient.shared.get("/api/drops", query: query, as: DropsPage.self)
            drops = page.items.filter { $0.brand.id.isEmpty || $0.brand.id == brandId }
            dropsHasMore = page.nextCursor != nil
        } catch {
            if let apiError = error as? APIError, apiError.isCancelled {
                dropsLoading = false
                return
            }
            dropsError = APIError.message(for: error)
        }
        dropsLoading = false
    }

    func loadFollowers(brandId: String, follows: FollowStore) async {
        if let cached = follows.followerCountCache[brandId] { followers = cached }
        if let counts = try? await follows.followerCounts(for: [brandId]), let n = counts[brandId] {
            followers = n
        }
    }

    /// The colours the storefront came with (nil: the classic look), remembered for the next visit. Just
    /// after the seller saved new ones on this phone, those: the answer can be a little old.
    private func setPalette(_ answer: ShopPalette?) {
        let palette = ShopPaletteMemory.answered(answer, for: handle)
        if palette != theme.palette { theme = ShopTheme(palette) }
    }

    /// After a follow/unfollow the server returns the new count.
    func apply(_ result: FollowResult) {
        followers = result.followers
    }

    private func productQuery(brandId: String, offset: Int) -> [URLQueryItem] {
        [
            URLQueryItem(name: "brand", value: brandId),
            URLQueryItem(name: "sort", value: "new"),
            URLQueryItem(name: "limit", value: String(Self.productPageSize)),
            URLQueryItem(name: "offset", value: String(offset)),
        ]
    }
}
