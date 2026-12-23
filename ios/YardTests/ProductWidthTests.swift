import XCTest
import SwiftUI
import UIKit
@testable import Yard

/// A product's screen is never wider than the phone: nothing on it may push the page (and with it the
/// bar at the bottom) past the edges. The preview product's related pieces never arrive, so this is the
/// screen while they load: their placeholder row once made it 506 pt wide. Each part is measured on its
/// own too, so a failure names the one that is too wide.
@MainActor
final class ProductWidthTests: XCTestCase {
    private func product(images: Int = 1, description: String = "Soft heavyweight jersey with a relaxed, boxy cut.",
                         details: [String] = ["100% cotton, 280 gsm"], brand: BrandSummary? = PreviewFixtures.brand) -> Product {
        Product(
            id: "prd_width",
            slug: "width-tee",
            brandId: PreviewFixtures.brand.id,
            title: "Boxy heavyweight tee",
            description: description,
            details: details,
            category: "tops",
            priceMinor: 1_850_000,
            currency: "NGN",
            images: (0..<images).map { ProductImage(id: "img_\($0)", src: "/media/missing.svg", alt: "", width: 800, height: 1000) },
            variants: [ProductVariant(id: "var_width", label: "Size M", priceMinor: 1_850_000, available: 5, inStock: true)],
            available: 5,
            brand: brand
        )
    }

    /// How wide the page's content is laid out in a window `width` points wide.
    private func laidOutWidth<V: View>(_ view: V, width: CGFloat) throws -> CGFloat {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else {
            throw XCTSkip("No window scene in the test host")
        }
        let host = UIHostingController(rootView: view.yardPreviewEnvironment().environment(\.dynamicTypeSize, .large))
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: width, height: 852)
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }
        window.layoutIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.8))
        let scroll = try XCTUnwrap(WindowSnapshot.mainScrollView(in: host.view), "no scroll view")
        return max(scroll.frame.width, scroll.contentSize.width)
    }

    private func screen(_ product: Product) -> some View {
        NavigationStack { ProductDetailView(previewProduct: product) }
    }

    /// One part in the page a product's screen gives it, tall enough to scroll.
    private func part<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.xl) {
                content()
                Color.clear.frame(height: 1200)
            }
        }
    }

    private func gallery(_ count: Int) -> some View {
        ProductGallery(images: product(images: count).images, index: .constant(0), onOpen: { _ in }) { EmptyView() }
    }

    func testAProductIsAsWideAsThePhone() throws {
        for width: CGFloat in [375, 393, 440] {
            let long = String(repeating: "Soft heavyweight jersey with a relaxed, boxy cut. ", count: 12)
            let measured: [(String, CGFloat)] = [
                ("whole screen", try laidOutWidth(screen(product()), width: width)),
                ("whole screen, long page", try laidOutWidth(screen(product(images: 4, description: long)), width: width)),
                ("no photo", try laidOutWidth(screen(product(images: 0, description: long)), width: width)),
                ("no brand", try laidOutWidth(screen(product(description: long, brand: nil)), width: width)),
                ("gallery alone", try laidOutWidth(part { gallery(1) }, width: width)),
                ("empty gallery alone", try laidOutWidth(part { gallery(0) }, width: width)),
                ("opinion alone", try laidOutWidth(part { PieceOpinion(productId: "p_1").padding(.horizontal, Spacing.gutter) }, width: width)),
                ("a product still loading", try laidOutWidth(part { ProductDetailSkeleton().frame(height: 700) }, width: width)),
                ("Following still loading", try laidOutWidth(part { FollowingAvatarSkeleton() }, width: width)),
            ]
            let wide = measured.filter { $0.1 > width + 0.5 }
            XCTAssertTrue(wide.isEmpty, "at \(Int(width)) pt: " + measured.map { "\($0.0) \(Int($0.1.rounded()))" }.joined(separator: ", "))
        }
    }
}
