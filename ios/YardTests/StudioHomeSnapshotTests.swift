import XCTest
import SwiftUI
@testable import Yard

/// Renders Studio Home (the wallet look) with fixtures to PNGs: a selling shop, the loading state and
/// a brand-new shop in review, each in dark and light, with the tab bar on top; then in a real window,
/// with amounts shown, hidden and loading and with the notifications banner, checking where the violet
/// card ends and what draws on it. CI publishes the frames (`TEST_RUNNER_SNAPSHOT_DIR`); locally they go
/// to the temporary directory. Also checks the copy rules.
@MainActor
final class StudioHomeSnapshotTests: XCTestCase {
    private func outputDirectory() throws -> URL {
        let raw = ProcessInfo.processInfo.environment["SNAPSHOT_DIR"] ?? ""
        let dir = raw.isEmpty
            ? FileManager.default.temporaryDirectory.appendingPathComponent("yard-studio-home", isDirectory: true)
            : URL(fileURLWithPath: raw, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func dashboard(newShop: Bool) throws -> StudioDashboard {
        let shape = [3, 5, 4, 6, 9, 5, 7]
        let points = (0..<7).map { i -> String in
            let net = newShop ? 0 : shape[i] * 1_500_000
            return #"{ "date": "2026-11-\#(15 + i)", "orders": \#(net / 3_000_000), "grossMinor": \#(net), "netMinor": \#(net) }"#
        }.joined(separator: ",")
        let json: String
        if newShop {
            json = """
            { "brand": { "id": "b_new", "handle": "ember-goods", "name": "Ember Goods", "currency": "NGN", "timeZone": "Africa/Lagos" },
              "sales": { "today": { "orders": 0, "grossMinor": 0, "refundedMinor": 0, "netMinor": 0 },
                         "week": { "orders": 0, "grossMinor": 0, "refundedMinor": 0, "netMinor": 0 },
                         "month": { "orders": 0, "grossMinor": 0, "refundedMinor": 0, "netMinor": 0 } },
              "series": { "days": 7, "points": [\(points)] },
              "toShip": { "total": 0, "paid": 0, "processing": 0 },
              "lowStock": { "variants": 0, "products": 0, "threshold": 3 },
              "unreadMessages": 0, "websitePieces": 0, "topProducts": [],
              "storeViews": { "today": 0, "week": 6, "month": 6 } }
            """
        } else {
            json = """
            { "brand": { "id": "b_kachi", "handle": "kachi-studio", "name": "Kachi Studio", "currency": "NGN", "timeZone": "Africa/Lagos" },
              "sales": { "today": { "orders": 3, "grossMinor": 4500000, "refundedMinor": 0, "netMinor": 4500000 },
                         "week": { "orders": 14, "grossMinor": 31500000, "refundedMinor": 1500000, "netMinor": 30000000 },
                         "month": { "orders": 52, "grossMinor": 118000000, "refundedMinor": 3000000, "netMinor": 115000000 } },
              "series": { "days": 7, "points": [\(points)] },
              "toShip": { "total": 3, "paid": 2, "processing": 1 },
              "lowStock": { "variants": 2, "products": 1, "threshold": 3 },
              "unreadMessages": 2, "websitePieces": 3,
              "topProducts": [ { "productId": "p_1", "title": "Cedar candle", "currency": "NGN", "units": 9, "revenueMinor": 13500000, "image": null } ],
              "storeViews": { "today": 48, "week": 412, "month": 1630 } }
            """
        }
        return try JSONDecoder().decode(StudioDashboard.self, from: Data(json.utf8))
    }

    private func content(_ d: StudioDashboard?, name: String, initials: String, status: StudioHomeBrandStatus, suggestions: Int, hidden: Bool = false, banner: AnyView? = nil) -> StudioHomeContent {
        StudioHomeContent(
            brandName: name, initials: initials, logoURL: nil, status: status,
            dashboard: d, error: nil, suggestions: suggestions, suggestionsAllNew: true,
            showsPayouts: true, shareURL: URL(string: "https://yardstore.space/brands/kachi-studio"),
            dismissedCard: .constant(""), amountsHidden: .constant(hidden),
            onAction: { _ in }, onRetry: {}, animated: false, banner: banner
        )
    }

    private func screen(_ d: StudioDashboard?, name: String, initials: String, status: StudioHomeBrandStatus, suggestions: Int) -> some View {
        content(d, name: name, initials: initials, status: status, suggestions: suggestions)
            .fixedSize(horizontal: false, vertical: true)
            // One phone screen: the top of Home under a 59pt status bar, the tab bar floating over the bottom.
            .environment(\.studioHomeScreen, StudioHomeScreen(safeTop: 59, height: 844))
            .padding(.top, 59)
            .frame(width: 390, height: 844, alignment: .top)
            .overlay { YardTabBarFade() }
            .overlay(alignment: .bottom) {
                StudioTabBar(selected: .home, badge: { $0 == .orders ? 3 : 0 })
                    .padding(.bottom, 20)
            }
            .background(Color.yard.studioCanvas)
            .clipped()
    }

    private func write<V: View>(_ view: V, name: String, scheme: ColorScheme, to dir: URL) throws {
        let renderer = ImageRenderer(content: view.environment(\.colorScheme, scheme))
        renderer.scale = 2
        let image = try XCTUnwrap(renderer.uiImage, "nothing rendered for \(name)")
        let png = try XCTUnwrap(image.pngData())
        XCTAssertGreaterThan(png.count, 2_000, "\(name) looks empty")
        try png.write(to: dir.appendingPathComponent("\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    func testStudioHomeFrames() throws {
        let dir = try outputDirectory()
        let selling = try dashboard(newShop: false)
        let fresh = try dashboard(newShop: true)
        for scheme in [ColorScheme.dark, .light] {
            try write(screen(selling, name: "Kachi Studio", initials: "KS", status: .live, suggestions: 5), name: "studio-home", scheme: scheme, to: dir)
            try write(screen(nil, name: "Kachi Studio", initials: "KS", status: .live, suggestions: 0), name: "studio-home-loading", scheme: scheme, to: dir)
            try write(screen(fresh, name: "Ember Goods", initials: "EG", status: .inReview, suggestions: 0), name: "studio-home-new", scheme: scheme, to: dir)
        }
        // Large text: for the eye, no word may break or run off the screen.
        let large = screen(selling, name: "Kachi Studio", initials: "KS", status: .live, suggestions: 0)
        try write(large.environment(\.dynamicTypeSize, .accessibility3), name: "studio-home-large-text", scheme: .dark, to: dir)
        try write(large.environment(\.dynamicTypeSize, .accessibility5), name: "studio-home-largest-text", scheme: .dark, to: dir)
    }

    /// The screen as `StudioHomeView` builds it, with the bar over it, in a real window.
    private func window(_ content: StudioHomeContent) -> some View {
        WindowSnapshot.homeScreen(content)
            .overlay(alignment: .bottom) {
                StudioTabBar(selected: .home, badge: { $0 == .orders ? 3 : 0 }).padding(.bottom, Spacing.s)
            }
    }

    func testWindowFrames() throws {
        let dir = try outputDirectory()
        let selling = try dashboard(newShop: false)
        for scheme in [ColorScheme.dark, .light] {
            let suffix = scheme == .dark ? "dark" : "light"
            for hidden in [false, true] {
                let view = window(content(selling, name: "Kachi Studio", initials: "KS", status: .live, suggestions: 0, hidden: hidden))
                try WindowSnapshot.frame(view, scheme: scheme).write("studio-home-\(hidden ? "hidden" : "window")-\(suffix)", to: dir)
            }
        }
        // Notifications are off: the banner first under the card.
        let banner = AnyView(StudioNotificationsBannerCard(topics: StudioPushTopic.of(role: "owner"), onOpen: {}, onDismiss: {}))
        for scheme in [ColorScheme.dark, .light] {
            let view = window(content(selling, name: "Kachi Studio", initials: "KS", status: .live, suggestions: 0, banner: banner))
            try WindowSnapshot.frame(view, scheme: scheme).write("studio-home-notifications-\(scheme == .dark ? "dark" : "light")", to: dir)
        }
        let loading = window(content(nil, name: "Kachi Studio", initials: "KS", status: .live, suggestions: 0))
        try WindowSnapshot.frame(loading, scheme: .dark).write("studio-home-window-loading-dark", to: dir)
    }

    private func states() throws -> [(name: String, content: StudioHomeContent)] {
        let selling = try dashboard(newShop: false)
        let fresh = try dashboard(newShop: true)
        return [
            ("loaded", content(selling, name: "Kachi Studio", initials: "KS", status: .live, suggestions: 0)),
            ("with the prompt", content(selling, name: "Kachi Studio", initials: "KS", status: .live, suggestions: 5)),
            ("loading", content(nil, name: "Kachi Studio", initials: "KS", status: .live, suggestions: 0)),
            ("no sales", content(fresh, name: "Ember Goods", initials: "EG", status: .live, suggestions: 0)),
            ("hidden", content(selling, name: "Kachi Studio", initials: "KS", status: .live, suggestions: 0, hidden: true)),
        ]
    }

    /// The violet ends at the same level at rest whatever the card shows.
    func testCardEndsAtOneLevel() throws {
        var levels: [CGFloat] = []
        for state in try states() {
            let level = try WindowSnapshot.frame(WindowSnapshot.homeScreen(state.content), scheme: .dark).violetLevel()
            XCTAssertTrue(WindowSnapshot.homeLevel.contains(level), "\(state.name): the violet ends at \(level) pt")
            levels.append(level)
        }
        let spread = (levels.max() ?? 0) - (levels.min() ?? 0)
        XCTAssertLessThanOrEqual(spread, 2, "the violet moves between states: \(levels)")
    }

    /// A small phone keeps the same share of its screen: 404 of 852 is 316 of 667.
    func testCardTakesTheSameShareOfASmallScreen() throws {
        let screen = WindowSnapshot.homeScreen(content(try dashboard(newShop: false), name: "Kachi Studio", initials: "KS", status: .live, suggestions: 0))
        let level = try WindowSnapshot.frame(screen, scheme: .dark, size: CGSize(width: 375, height: 667), statusBar: 20).violetLevel()
        XCTAssertTrue((308...324).contains(level), "the violet ends at \(level) pt of 667")
    }

    func testCardMeasures() {
        XCTAssertEqual(StudioHomeScreen(safeTop: 59, height: 852).cardBottom, 404)
        XCTAssertEqual(StudioHomeScreen(safeTop: 20, height: 667).cardBottom, 316)
        XCTAssertEqual(StudioHomeScreen(safeTop: 20, height: 568).cardBottom, 300)
        XCTAssertEqual(StudioHomeScreen(safeTop: 59, height: 1_100).cardBottom, 440)
        XCTAssertEqual(StudioHomeScreen(safeTop: 59, height: 852).cardRadius, 47)
        XCTAssertEqual(StudioHomeScreen(safeTop: 20, height: 667).cardRadius, 28)
    }

    /// Only the shop's icon, the message icon and the balance draw on the violet.
    func testOnlyThreeThingsDrawOnTheCard() throws {
        for state in try states() {
            let frame = try WindowSnapshot.frame(WindowSnapshot.homeScreen(state.content), scheme: .dark)
            let pixels = try XCTUnwrap(SnapshotPixels(frame.image))
            let scale = CGFloat(pixels.width) / frame.size.width
            let topRow = frame.safeTop + 4
            let middle = frame.size.width / 2
            let allowed: [CGRect] = [
                // The simulator's own status bar, when it draws one.
                CGRect(x: 0, y: 0, width: frame.size.width, height: frame.safeTop),
                CGRect(x: 23, y: topRow - 1, width: 46, height: 46),
                CGRect(x: frame.size.width - 8 - 20 - 30, y: topRow + 6, width: 32, height: 32),
                // The label with its eye over the amount (the blur of a hidden one spreads).
                CGRect(x: middle - 80, y: 196, width: 160, height: 20),
                CGRect(x: middle - 170, y: 208, width: 340, height: 104),
            ]
            var strays: [CGPoint] = []
            for y in stride(from: CGFloat(12), to: 400, by: 2) {
                for x in stride(from: CGFloat(12), to: frame.size.width - 11, by: 2) {
                    let nearCorner = min(x - 8, frame.size.width - 8 - x) < 50 && (y < 60 || y > 352)
                    if nearCorner || allowed.contains(where: { $0.contains(CGPoint(x: x, y: y)) }) { continue }
                    if !pixels.isViolet(Int(x * scale), Int(y * scale)) { strays.append(CGPoint(x: x, y: y)) }
                }
            }
            XCTAssertTrue(strays.isEmpty, "\(state.name): something else draws on the violet at \(strays.prefix(5))")
        }
    }

    /// The canvas shows left, right and above the card.
    func testCardIsInset() throws {
        let frame = try WindowSnapshot.frame(WindowSnapshot.homeScreen(try states()[0].content), scheme: .light)
        let pixels = try XCTUnwrap(SnapshotPixels(frame.image))
        let scale = CGFloat(pixels.width) / frame.size.width
        func isViolet(_ x: CGFloat, _ y: CGFloat) -> Bool { pixels.isViolet(Int(x * scale), Int(y * scale)) }
        XCTAssertFalse(isViolet(5, 200))
        XCTAssertTrue(isViolet(11, 200))
        XCTAssertTrue(isViolet(frame.size.width - 11, 200))
        XCTAssertFalse(isViolet(frame.size.width - 5, 200))
        XCTAssertFalse(isViolet(100, 5))
        XCTAssertTrue(isViolet(100, 11))
    }

    /// Me's balance card and the Payouts screen's, amounts shown and hidden.
    func testPayoutsBalanceFrames() throws {
        let dir = try outputDirectory()
        let json = #"{ "currency": "NGN", "pendingMinor": 24500000, "availableMinor": 86250000, "reserveMinor": 0, "inPayoutMinor": 12000000 }"#
        let balance = try JSONDecoder().decode(StudioBalance.self, from: Data(json.utf8))
        for hidden in [false, true] {
            let view = VStack(spacing: Spacing.l) {
                StudioBalanceCard(balance: balance, emptyCurrency: "NGN", error: nil, amountsHidden: .constant(hidden), onPayouts: {}) { EmptyView() }
                StudioPayoutsBalanceCard(balance: balance, amountsHidden: .constant(hidden))
            }
            .padding(Spacing.gutter)
            .frame(width: 393)
            .background(Color.yard.bg)
            try write(view, name: hidden ? "studio-payouts-balance-hidden" : "studio-payouts-balance", scheme: .dark, to: dir)
        }
    }

    func testPromptCopy() throws {
        let selling = try dashboard(newShop: false)
        let fresh = try dashboard(newShop: true)
        XCTAssertEqual(StudioHomeCard.pick(status: .live, dashboard: selling, suggestions: 5, allNew: true, brandName: "Kachi Studio")?.cta, "Accept all")
        XCTAssertEqual(StudioHomeCard.pick(status: .inReview, dashboard: fresh, suggestions: 0, allNew: true, brandName: "Ember Goods")?.id, "review")
        XCTAssertEqual(StudioHomeCard.pick(status: .live, dashboard: fresh, suggestions: 0, allNew: true, brandName: "Ember Goods")?.id, "first-order")
        XCTAssertNil(StudioHomeCard.pick(status: .live, dashboard: selling, suggestions: 0, allNew: true, brandName: "Kachi Studio"))
        XCTAssertEqual(StudioHomeWeekTile.spokenOrders(0), "No orders yet this week")
        XCTAssertEqual(StudioHomeWeekTile.spokenOrders(1), "1 order this week")
        XCTAssertEqual(StudioHomeWeekTile.spokenOrders(14), "14 orders this week")
        XCTAssertEqual(StudioBatchCopy.preparedTitle(1, allNew: true), "Yard prepared 1 product for you")
    }
}
