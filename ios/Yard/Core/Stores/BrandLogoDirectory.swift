import Foundation
import Observation

/// Brand logos by brand id, for the places whose data carries a brand id but no logo (bag and
/// checkout parcels, drops). Read once per launch from the public brand directory
/// (GET /api/catalog/brands, up to five pages of 60), best effort: a brand it doesn't find keeps
/// its initials. `BrandLogo(name:logoURL:brandId:)` asks it only when it has no `logoURL`.
@Observable
@MainActor
final class BrandLogoDirectory {
    static let shared = BrandLogoDirectory()

    private(set) var logos: [String: URL] = [:]

    @ObservationIgnored private var loaded = false
    @ObservationIgnored private var loading: Task<Void, Never>?

    init() {}

    func logoURL(for brandId: String?) -> URL? {
        guard let brandId, !brandId.isEmpty else { return nil }
        return logos[brandId]
    }

    /// Loads the directory once (concurrent callers share one read). A failed read is retried by
    /// the next caller.
    func want(_ brandId: String?) async {
        guard let brandId, !brandId.isEmpty, logos[brandId] == nil, !loaded else { return }
        if loading == nil {
            loading = Task { [weak self] in
                await self?.fetch()
            }
        }
        await loading?.value
    }

    private func fetch() async {
        var found: [String: URL] = [:]
        var offset: Int? = 0
        var pages = 0
        var anyPage = false
        while let current = offset, pages < 5 {
            pages += 1
            guard let page = try? await APIClient.shared.get(
                "/api/catalog/brands",
                query: [
                    URLQueryItem(name: "limit", value: "60"),
                    URLQueryItem(name: "offset", value: String(current)),
                ],
                as: BrandsPage.self
            ) else { break }
            anyPage = true
            for brand in page.brands {
                if let url = brand.logoURL { found[brand.id] = url }
            }
            offset = page.nextOffset
        }
        if !found.isEmpty {
            logos.merge(found) { current, _ in current }
        }
        loaded = anyPage
        loading = nil
    }
}
