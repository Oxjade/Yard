import XCTest
import SwiftUI
import UIKit
@testable import Yard

/// A shop's own colours in a real window: the brand page in acid with violet, white with violet and a
/// dark green (top, and scrolled to the pieces), without a photo, the same page without colours, a
/// collection page, and Studio › Shop colours. Each coloured shop is drawn in the app mode that suits it
/// least. Checks that the page really is the colour the shop picked, and that a shop without colours is
/// on Yard's own. CI publishes the frames (`TEST_RUNNER_SNAPSHOT_DIR`); locally they go to the temporary directory.
@MainActor
final class ShopColoursSnapshotTests: XCTestCase {
    private func outputDirectory() throws -> URL {
        let raw = ProcessInfo.processInfo.environment["SNAPSHOT_DIR"] ?? ""
        let dir = raw.isEmpty
            ? FileManager.default.temporaryDirectory.appendingPathComponent("yard-shop-colours", isDirectory: true)
            : URL(fileURLWithPath: raw, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    // MARK: A shop to draw

    private static let coverPath = "/media/colour-test-cover.jpg"

    /// Someone in a long coat in front of a plain wall: enough of a photo to judge the page around it.
    private func photo(_ size: CGSize, wall: UInt32, coat: UInt32) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { context in
            let w = size.width
            let h = size.height
            UIColor(yardHex: wall).setFill()
            context.fill(CGRect(origin: .zero, size: size))
            UIColor(yardHex: 0x000000, alpha: 0.12).setFill()
            context.fill(CGRect(x: 0, y: h * 0.86, width: w, height: h * 0.14))
            UIColor(yardHex: 0x6B4430).setFill()
            context.cgContext.fillEllipse(in: CGRect(x: w * 0.42, y: h * 0.12, width: w * 0.16, height: h * 0.15))
            context.fill(CGRect(x: w * 0.4, y: h * 0.8, width: w * 0.06, height: h * 0.14))
            context.fill(CGRect(x: w * 0.54, y: h * 0.8, width: w * 0.06, height: h * 0.14))
            UIColor(yardHex: coat).setFill()
            let shape = UIBezierPath()
            shape.move(to: CGPoint(x: w * 0.4, y: h * 0.27))
            shape.addLine(to: CGPoint(x: w * 0.6, y: h * 0.27))
            shape.addLine(to: CGPoint(x: w * 0.74, y: h * 0.82))
            shape.addLine(to: CGPoint(x: w * 0.26, y: h * 0.82))
            shape.close()
            shape.fill()
        }
    }

    /// Puts a photo where `RemoteImage` looks first, at the sizes the pages ask for.
    private func store(_ image: UIImage, path: String, sizes: [CGFloat]) throws {
        let url = try XCTUnwrap(Config.url(for: path))
        for size in sizes { ImagePipeline.shared.store(image, for: url, maxPixelSize: size) }
    }

    private func storePhotos(_ products: [Product]) throws {
        try store(photo(CGSize(width: 900, height: 1200), wall: 0xB9B2A6, coat: 0x2B2B2F), path: Self.coverPath, sizes: [1600, 1400, 1000, 300])
        let looks: [(wall: UInt32, coat: UInt32)] = [
            (wall: 0xD8D2C6, coat: 0x31463A), (wall: 0x8E9AA6, coat: 0xC9B48A),
            (wall: 0xC4B9B0, coat: 0x7A2E2A), (wall: 0xE4E1DA, coat: 0x1E2740),
        ]
        for (index, product) in products.enumerated() {
            let look = looks[index % looks.count]
            let image = photo(CGSize(width: 600, height: 780), wall: look.wall, coat: look.coat)
            try store(image, path: product.images[0].src, sizes: [700, 500])
        }
    }

    private func products() -> [Product] {
        let titles = ["Market tote", "Field jacket", "Boxy tee", "Rain coat", "Cargo pant", "Washed hoodie", "Track jacket", "Bucket hat"]
        let ratios: [(Int, Int)] = [(600, 780), (600, 680), (600, 840), (600, 740)]
        let brand = BrandSummary(id: "brd_colour", handle: "kachi", name: "Kachi Studio", verified: true, city: "Lagos", country: "NG", currency: "NGN", foundingBadge: false)
        return titles.enumerated().map { (index: Int, title: String) -> Product in
            let ratio = ratios[index % ratios.count]
            return Product(
                id: "prd_colour_\(index)",
                slug: "colour-\(index)",
                brandId: brand.id,
                title: title,
                priceMinor: 1_850_000 + index * 450_000,
                compareAtMinor: index == 2 ? 3_200_000 : nil,
                currency: "NGN",
                images: [ProductImage(id: "img_colour_\(index)", src: "/media/colour-test-\(index).jpg", alt: "", width: ratio.0, height: ratio.1)],
                variants: [ProductVariant(id: "var_colour_\(index)", label: "Size M", priceMinor: 1_850_000, available: index == 3 ? 0 : 5, inStock: index != 3)],
                available: index == 3 ? 0 : 5,
                brand: brand
            )
        }
    }

    private func collection(_ id: String, _ name: String, _ description: String) -> StorefrontCollection {
        StorefrontCollection(id: id, handle: id, name: name, description: description, imageSrc: Self.coverPath, productIds: ["prd_colour_0", "prd_colour_1"])
    }

    private func brandPage(_ colours: ShopColours?, _ palette: ShopPalette?, photos: Bool = true) -> some View {
        let brand = StorefrontBrand(id: "brd_colour", handle: "kachi", name: "Kachi Studio", city: "Lagos", country: "NG", currency: "NGN", categories: ["streetwear"], verified: true, forSale: true)
        let config = StorefrontConfig(
            template: "street",
            intro: "Heavyweight basics cut in Lagos.",
            announcement: StorefrontConfig.Announcement(text: "The rain collection is here", href: "/brands/kachi"),
            coverPath: photos ? Self.coverPath : nil,
            colours: colours,
            palette: palette
        )
        let storefront = PublicStorefront(
            brand: brand,
            storefront: StorefrontVersion(version: 1, publishedAt: "2026-12-01T00:00:00Z", config: config),
            collections: [collection("rain", "Rain", "Coats for July.")]
        )
        let model = BrandProfileModel(previewStorefront: storefront, story: "Heavyweight basics cut and sewn in Lagos, in small runs.", products: photos ? products() : [], followers: 1240)
        return NavigationStack { BrandProfileView(previewModel: model) }
            .environment(\.yardIconSet, .symbols)
    }

    private func collectionPage(_ palette: ShopPalette?) -> some View {
        let model = CollectionModel(
            previewCollection: collection("rain", "Rain", "Coats for July."),
            brand: ShopCollectionResponse.Brand(id: "brd_colour", handle: "kachi", name: "Kachi Studio"),
            products: products(),
            others: [collection("core", "Core", "The pieces we always make.")],
            palette: palette
        )
        return NavigationStack { CollectionView(previewModel: model) }
            .environment(\.yardIconSet, .symbols)
    }

    // MARK: Checks

    private func isNear(_ c: (r: Int, g: Int, b: Int), _ hex: UInt32, tolerance: Int = 4) -> Bool {
        let r = Int((hex >> 16) & 0xFF)
        let g = Int((hex >> 8) & 0xFF)
        let b = Int(hex & 0xFF)
        return abs(c.r - r) <= tolerance && abs(c.g - g) <= tolerance && abs(c.b - b) <= tolerance
    }

    /// The page beside the pieces, in the very edge of the screen, is `hex`.
    private func assertPage(_ frame: WindowSnapshot.Frame, is hex: UInt32, _ name: String) throws {
        let pixels = try XCTUnwrap(SnapshotPixels(frame.image))
        let scale = CGFloat(pixels.width) / frame.size.width
        let colour = pixels.rgb(Int(2 * scale), Int(560 * scale))
        XCTAssertTrue(isNear(colour, hex), "\(name): the page is \(colour), not \(String(format: "#%06x", hex))")
    }

    /// Some of the screen, left to right at `x` points, is `hex`.
    private func assertShows(_ frame: WindowSnapshot.Frame, _ hex: UInt32, atX x: CGFloat, _ name: String) throws {
        let pixels = try XCTUnwrap(SnapshotPixels(frame.image))
        let scale = CGFloat(pixels.width) / frame.size.width
        let column = Int(x * scale)
        let found = (0..<pixels.height).contains { isNear(pixels.rgb(column, $0), hex) }
        XCTAssertTrue(found, "\(name): nothing is \(String(format: "#%06x", hex)) at x \(x)")
    }

    // MARK: Brand page

    func testBrandPageInAShopsColours() throws {
        let dir = try outputDirectory()
        try storePhotos(products())
        let shops: [(name: String, colours: ShopColours, palette: String, app: ColorScheme)] = [
            (name: "acid", colours: ShopColoursFixtures.pair(0xF5FF00, 0x6D19D9), palette: ShopColoursFixtures.acid, app: .dark),
            (name: "white-violet", colours: ShopColoursFixtures.pair(0xFFFFFF, 0x9452FF), palette: ShopColoursFixtures.whiteViolet, app: .dark),
            (name: "forest", colours: ShopColoursFixtures.pair(0x10291F, 0xC8FF3D), palette: ShopColoursFixtures.forest, app: .light),
        ]
        for shop in shops {
            let palette = try ShopColoursFixtures.palette(shop.palette)
            let top = try WindowSnapshot.frame(brandPage(shop.colours, palette), scheme: shop.app)
            try top.write("shop-colours-brand-\(shop.name)", to: dir)
            let pieces = try WindowSnapshot.frame(brandPage(shop.colours, palette), scheme: shop.app, scrolledBy: 560)
            try pieces.write("shop-colours-brand-\(shop.name)-pieces", to: dir)
            try assertPage(pieces, is: shop.colours.page.rgb, shop.name)
        }
    }

    /// No cover and no pieces: a flat block of the button colour with a straight edge, then the page.
    func testBrandPageWithoutAPhoto() throws {
        let dir = try outputDirectory()
        let palette = try ShopColoursFixtures.palette(ShopColoursFixtures.acid)
        let frame = try WindowSnapshot.frame(brandPage(ShopColoursFixtures.pair(0xF5FF00, 0x6D19D9), palette, photos: false), scheme: .dark)
        try frame.write("shop-colours-brand-acid-no-photo", to: dir)
        let pixels = try XCTUnwrap(SnapshotPixels(frame.image))
        let scale = CGFloat(pixels.width) / frame.size.width
        let edge = Int(BrandHeroBackdrop.blockHeight * scale)
        /// The very side of the screen, `row` pixels down.
        func side(_ row: Int) -> (r: Int, g: Int, b: Int) { pixels.rgb(Int(2 * scale), row) }
        for row in [1, edge / 4, edge / 2, edge - 3] {
            XCTAssertTrue(isNear(side(row), 0x6D19D9), "row \(row) of the block is \(side(row))")
        }
        for row in [edge + 3, edge + 60] {
            XCTAssertTrue(isNear(side(row), 0xF5FF00), "row \(row), under the block, is \(side(row))")
        }
    }

    func testBrandPageWithoutColoursStaysYard() throws {
        let dir = try outputDirectory()
        try storePhotos(products())
        for (name, scheme, page) in [("dark", ColorScheme.dark, UInt32(0x080808)), ("light", ColorScheme.light, UInt32(0xF6F5F1))] {
            let top = try WindowSnapshot.frame(brandPage(nil, nil), scheme: scheme)
            try top.write("shop-colours-brand-none-\(name)", to: dir)
            let pieces = try WindowSnapshot.frame(brandPage(nil, nil), scheme: scheme, scrolledBy: 560)
            try pieces.write("shop-colours-brand-none-\(name)-pieces", to: dir)
            try assertPage(pieces, is: page, name)
        }
        // A palette without the two colours it came from is not a coloured shop.
        let half = try WindowSnapshot.frame(brandPage(nil, try ShopColoursFixtures.palette(ShopColoursFixtures.acid)), scheme: .dark, scrolledBy: 560)
        try assertPage(half, is: 0x080808, "a palette alone")
    }

    // MARK: Collection page

    func testCollectionPage() throws {
        let dir = try outputDirectory()
        try storePhotos(products())
        let acid = try WindowSnapshot.frame(collectionPage(try ShopColoursFixtures.palette(ShopColoursFixtures.acid)), scheme: .dark)
        try acid.write("shop-colours-collection-acid", to: dir)
        try assertPage(acid, is: 0xF5FF00, "acid")
        let scrolled = try WindowSnapshot.frame(collectionPage(try ShopColoursFixtures.palette(ShopColoursFixtures.acid)), scheme: .dark, scrolledBy: 360)
        try scrolled.write("shop-colours-collection-acid-pieces", to: dir)
        try assertPage(scrolled, is: 0xF5FF00, "acid, scrolled")
        let none = try WindowSnapshot.frame(collectionPage(nil), scheme: .dark)
        try none.write("shop-colours-collection-none", to: dir)
        try assertPage(none, is: 0x080808, "none")
    }

    // MARK: Studio

    /// Yard's looks as the server lists them.
    private func looks() throws -> [StudioShopLook] {
        let classic: [(String, String, UInt32)] = [
            ("violet", "Violet", 0x9452FF), ("acid", "Acid", 0xF5FF00), ("ink", "Ink", 0xF5F5F5),
            ("ember", "Ember", 0xFF8A4C), ("aqua", "Aqua", 0x4FE3C9), ("rose", "Rose", 0xFF8DBE),
        ]
        let pairs: [(String, String, UInt32, UInt32)] = [
            ("loud", "Loud", 0xF5FF00, 0x6D19D9), ("paper", "Paper", 0xFFFFFF, 0x080808), ("grape", "Grape", 0xFFFFFF, 0x9452FF),
            ("neon", "Neon", 0x6D19D9, 0xF5FF00), ("danfo", "Danfo", 0xFFC414, 0x080808), ("forest", "Forest", 0x10291F, 0xC8FF3D),
            ("navy", "Navy", 0x0B1A3D, 0xFF7A1A), ("cherry", "Cherry", 0xCF1020, 0xFFFFFF), ("cobalt", "Cobalt", 0x1A3CFF, 0xFFFFFF),
            ("pink", "Pink", 0xFF3D9A, 0x080808), ("cream", "Cream", 0xF3E9D6, 0x2E1A10), ("sand", "Sand", 0xDFC7A0, 0x9C3413),
        ]
        let served: [String: String] = ["loud": ShopColoursFixtures.acid, "grape": ShopColoursFixtures.whiteViolet, "forest": ShopColoursFixtures.forest, "violet": ShopColoursFixtures.classicViolet]
        var all: [StudioShopLook] = []
        for (id, name, main) in classic {
            let palette = try served[id].map { try ShopColoursFixtures.palette($0) } ?? ShopPalette.guess(ShopColoursFixtures.pair(0x080808, main))
            all.append(StudioShopLook(id: id, name: name, accent: id, colours: nil, palette: palette))
        }
        for (id, name, page, main) in pairs {
            let colours = ShopColoursFixtures.pair(page, main)
            let palette = try served[id].map { try ShopColoursFixtures.palette($0) } ?? ShopPalette.guess(colours)
            all.append(StudioShopLook(id: id, name: name, accent: "violet", colours: colours, palette: palette))
        }
        return all
    }

    private func pieces() throws -> [StudioProduct] {
        try ShopColoursFixtures.decode([StudioProduct].self, """
        [ { "id": "p_0", "title": "Market tote", "priceMinor": 1850000, "currency": "NGN", "status": "published", "images": [ { "id": "i_0", "src": "/media/colour-test-0.jpg" } ] },
          { "id": "p_1", "title": "Field jacket", "priceMinor": 8200000, "currency": "NGN", "status": "published", "images": [ { "id": "i_1", "src": "/media/colour-test-1.jpg" } ] } ]
        """)
    }

    private func studioScreen(_ current: StudioShopColoursNow) throws -> some View {
        let model = StudioShopColoursModel(
            preview: StudioShopColours(current: current, live: true, looks: try looks()),
            cover: Config.url(for: Self.coverPath),
            pieces: try pieces()
        )
        return NavigationStack { StudioShopColoursView(previewModel: model) }
            .environment(StudioStore.preview())
    }

    func testStudioShopColours() throws {
        let dir = try outputDirectory()
        try storePhotos(products())
        /// Just inside the picture of the shop, where only its page shows.
        let inside = Spacing.gutter + 4

        let loud = StudioShopColoursNow(accent: "violet", colours: ShopColoursFixtures.pair(0xF5FF00, 0x6D19D9), palette: try ShopColoursFixtures.palette(ShopColoursFixtures.acid))
        for (name, scheme) in [("dark", ColorScheme.dark), ("light", ColorScheme.light)] {
            let frame = try WindowSnapshot.frame(try studioScreen(loud), scheme: scheme)
            try frame.write("shop-colours-studio-\(name)", to: dir)
            try assertShows(frame, 0xF5FF00, atX: inside, name)
        }

        let classic = StudioShopColoursNow(accent: "violet", colours: nil, palette: try ShopColoursFixtures.palette(ShopColoursFixtures.classicViolet))
        try WindowSnapshot.frame(try studioScreen(classic), scheme: .light).write("shop-colours-studio-classic", to: dir)

        // Buttons the colour of the page: a mix of their own, with the outline and the line about it.
        let outlined = StudioShopColoursNow(accent: "violet", colours: ShopColoursFixtures.pair(0xFFFFFF, 0xFFFFFF), palette: try ShopColoursFixtures.palette(ShopColoursFixtures.whiteWhite))
        let frame = try WindowSnapshot.frame(try studioScreen(outlined), scheme: .dark)
        try frame.write("shop-colours-studio-own", to: dir)
        try assertShows(frame, 0xFFFFFF, atX: inside, "their own")
    }
}
