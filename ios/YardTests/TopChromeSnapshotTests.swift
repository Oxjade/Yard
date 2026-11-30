import XCTest
import SwiftUI
import UIKit
@testable import Yard

/// Shop and Search results in a real window (navigation bar included), at rest and scrolled, in dark
/// and light: the bar and the pinned filter strip must read as one solid surface with content
/// disappearing cleanly under it. CI publishes the PNGs (`TEST_RUNNER_SNAPSHOT_DIR`).
@MainActor
final class TopChromeSnapshotTests: XCTestCase {
    private func outputDirectory() throws -> URL {
        let raw = ProcessInfo.processInfo.environment["SNAPSHOT_DIR"] ?? ""
        let dir = raw.isEmpty
            ? FileManager.default.temporaryDirectory.appendingPathComponent("yard-chrome", isDirectory: true)
            : URL(fileURLWithPath: raw, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func spin(_ seconds: TimeInterval) {
        RunLoop.current.run(until: Date().addingTimeInterval(seconds))
    }

    /// The tallest vertically scrolling scroll view (skips the horizontal chip rows).
    private func mainScrollView(in view: UIView) -> UIScrollView? {
        var best: UIScrollView?
        func visit(_ v: UIView) {
            if let s = v as? UIScrollView, s.contentSize.height > s.bounds.height + 1 {
                if best == nil || s.bounds.height > best!.bounds.height { best = s }
            }
            for sub in v.subviews { visit(sub) }
        }
        visit(view)
        return best
    }

    private func capture<Content: View>(_ content: Content, offsets: [CGFloat], name: String, dir: URL) throws {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else {
            throw XCTSkip("No window scene in the test host")
        }
        for scheme in [ColorScheme.dark, .light] {
            let host = UIHostingController(rootView: content.preferredColorScheme(scheme))
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
            window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
            window.rootViewController = host
            window.makeKeyAndVisible()
            spin(1.2)
            for offset in offsets {
                if let scroll = mainScrollView(in: host.view) {
                    let top = -scroll.adjustedContentInset.top
                    let maxY = max(top, scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom)
                    scroll.setContentOffset(CGPoint(x: 0, y: min(top + offset, maxY)), animated: false)
                }
                spin(0.8)
                let format = UIGraphicsImageRendererFormat()
                format.scale = 2
                let image = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
                    _ = window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
                }
                let png = try XCTUnwrap(image.pngData())
                XCTAssertGreaterThan(png.count, 2_000)
                let label = scheme == .dark ? "dark" : "light"
                try png.write(to: dir.appendingPathComponent("chrome-\(name)-\(label)-\(Int(offset)).png"))
            }
            window.isHidden = true
            window.rootViewController = nil
        }
    }

    func testShopChromeAtRestAndScrolled() throws {
        let categories: [ShopCategory] = [
            ShopCategory(slug: "fashion", name: "Fashion", description: "Tailoring and knitwear.", subcategories: [], productCount: 42, brandCount: 9),
            ShopCategory(slug: "streetwear", name: "Streetwear", subcategories: [], productCount: 18, brandCount: 4),
            ShopCategory(slug: "sneakers", name: "Sneakers", productCount: 0, brandCount: 0),
        ]
        let screen = NavigationStack {
            ShopView(previewCategory: nil, categories: categories, products: PreviewFixtures.products)
        }
        .yardPreviewEnvironment()
        try capture(screen, offsets: [0, 70, 420], name: "shop", dir: try outputDirectory())
    }

    func testSearchResultsChromeScrolled() throws {
        let screen = NavigationStack {
            SearchResultsView(model: SearchResultsModel.preview(
                query: "hoodie",
                products: PreviewFixtures.products,
                brands: SearchPreviewData.brands,
                facets: [SearchCategoryFacet(value: "tops", label: "Tops", count: 8)]
            ))
        }
        .yardPreviewEnvironment()
        try capture(screen, offsets: [0, 300], name: "search", dir: try outputDirectory())
    }
}
