import XCTest
import SwiftUI
import UIKit
@testable import Yard

/// Renders Admin Home (Studio Home's look) and Admin › Me with fixtures to PNGs, in dark and light, at
/// 375, 390 and 430 points wide: an owner with platform sales and work waiting, the same with the card
/// closed, finance, support, a role with no pages, loading, an error, and Me. Each frame is one phone
/// screen under an emulated status bar with the floating tab bar; a second, full length frame at 390
/// shows everything below the fold. `testCardInARealWindow` then draws the real construction in a
/// window with a real safe area, at rest, scrolled and pulled down. CI publishes the frames
/// (`TEST_RUNNER_SNAPSHOT_DIR`); locally they go to the temporary directory.
@MainActor
final class AdminHomeSnapshotTests: XCTestCase {
    private func outputDirectory() throws -> URL {
        let raw = ProcessInfo.processInfo.environment["SNAPSHOT_DIR"] ?? ""
        let dir = raw.isEmpty
            ? FileManager.default.temporaryDirectory.appendingPathComponent("yard-admin-home", isDirectory: true)
            : URL(fileURLWithPath: raw, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    // MARK: Fixtures

    /// 30 UTC days of orders, sales in NGN and a little GBP.
    private func overview() throws -> AdminOverview {
        let orders = [19, 22, 17, 25, 21, 18, 24, 20, 23, 19, 26, 22, 18, 21, 25, 20, 17, 23, 24, 19, 22, 21, 26, 24, 18, 27, 22, 29, 31, 18]
        let days = (1...30).map { String(format: "2026-11-%02d", $0) }
        let daily = zip(days, orders).map { #"{ "day": "\#($0)", "signups": 3, "orders": \#($1) }"# }.joined(separator: ",")
        let json = """
        { "accounts": { "total": 5120, "today": 14 },
          "brands": { "listed": 112, "pendingReview": 3, "total": 140 },
          "orders": { "total": 4210, "last30": 661, "paid30": 604 },
          "sales30": [ { "currency": "NGN", "minor": 478500000 }, { "currency": "GBP", "minor": 125000 } ],
          "daily": [\(daily)] }
        """
        return try JSONDecoder().decode(AdminOverview.self, from: Data(json.utf8))
    }

    private static let ownerPages = AdminPage.visible(role: "owner", permissions: ["brands.founding", "brands.restrict", "support.manage", "abuse.view", "catalog.propose"])

    /// One state of Home for one role.
    private struct Variant {
        let name: String
        var person: String = "Jade Okafor"
        let pages: [AdminPage]
        var readsOverview: Bool = true
        var loaded: Bool = true
        var error: String? = nil
        var overview: AdminOverview? = nil
        var queues: AdminQueueSnapshot? = nil
        var dismissed: Set<String> = []
        var amountsHidden: Bool = false

        var tabs: [AdminTab] { AdminTab.tabs(for: pages) }
    }

    private func variants() throws -> [Variant] {
        let overview = try self.overview()
        let busy = AdminQueueSnapshot(payoutsWaiting: 4, brandsWaiting: 3, supportUnread: 5, deliveryProblems: 2, claimedNotLive: 1)
        return [
            // The payouts card, the other queues as rows.
            Variant(name: "admin-home", pages: Self.ownerPages, overview: overview, queues: busy),
            // Amounts hidden: the sales and "Also £…" blur; counts stay.
            Variant(name: "admin-home-hidden", pages: Self.ownerPages, overview: overview, queues: busy, amountsHidden: true),
            // The card closed, so payouts is a row.
            Variant(name: "admin-home-card-closed", pages: Self.ownerPages, overview: overview, queues: busy, dismissed: ["payouts"]),
            // Finance: no figure (no abuse.view) so a compact card, one page so no quick actions, the payouts card.
            Variant(name: "admin-home-finance", person: "Ife Adeyemi", pages: [.home, .payouts], readsOverview: false,
                    queues: AdminQueueSnapshot(payoutsWaiting: 2)),
            // Support: Support and Users as quick actions, the support card, problem deliveries as a row (no brands
            // count: the role has no Brand review page).
            Variant(name: "admin-home-support", person: "Tobi Bello", pages: [.home, .support, .users], overview: overview,
                    queues: AdminQueueSnapshot(supportUnread: 5, deliveryProblems: 2, claimedNotLive: 0)),
            // A role with no pages in the app: the top row, nothing invented, the website line.
            Variant(name: "admin-home-no-pages", person: "Kemi Ade", pages: [.home], readsOverview: false,
                    queues: AdminQueueSnapshot()),
            Variant(name: "admin-home-loading", pages: Self.ownerPages, loaded: false),
            Variant(name: "admin-home-error", pages: Self.ownerPages, error: "Couldn't reach Yard. Check your connection and try again."),
        ]
    }

    private func content(_ v: Variant) -> AdminHomeContent {
        AdminHomeContent(
            name: v.person, pages: v.pages, tabs: v.tabs, readsOverview: v.readsOverview,
            loaded: v.loaded, error: v.error, overview: v.overview, queues: v.loaded ? v.queues : nil, dismissedCards: v.dismissed,
            amountsHidden: .constant(v.amountsHidden),
            onAction: { _ in }, onRetry: {}, animated: false
        )
    }

    // MARK: Frames

    /// The phone's height and its status-bar inset at each width (SE-style mini, 15, 15 Pro Max).
    private func phone(_ width: CGFloat) -> (height: CGFloat, top: CGFloat) {
        switch width {
        case ..<380: return (812, 50)
        case ..<400: return (844, 59)
        default: return (932, 59)
        }
    }

    private func bar(_ tabs: [AdminTab], selected: AdminTab, queues: AdminQueueSnapshot?) -> some View {
        YardFloatingTabBar(
            tabs: tabs, selected: selected,
            title: { $0.title }, icon: { $0.icon }, selectedIcon: { $0.selectedIcon },
            badge: { queues?.badge(for: $0) ?? 0 }
        )
    }

    /// Home without a scroll view (ImageRenderer draws no UIKit and no safe area): the content under the
    /// status-bar inset on the canvas, the bar floating over the bottom. `fullLength` drops the phone's
    /// height to show everything.
    private func home(_ v: Variant, width: CGFloat, fullLength: Bool = false) -> some View {
        let (height, top) = phone(width)
        return content(v)
            .fixedSize(horizontal: false, vertical: true)
            .environment(\.studioHomeScreen, StudioHomeScreen(safeTop: top, height: height))
            .padding(.top, top)
            .frame(width: width, height: fullLength ? nil : height, alignment: .top)
            .overlay(alignment: .bottom) {
                if !fullLength {
                    ZStack(alignment: .bottom) {
                        YardTabBarFade()
                        bar(v.tabs, selected: .home, queues: v.loaded ? v.queues : nil)
                            .padding(.bottom, 20)
                    }
                }
            }
            .background { Color.yard.studioCanvas }
            .clipped()
    }

    /// Me as `AdminMeView` builds it: the content on the screen colour under the solid chrome.
    private func me(width: CGFloat) -> some View {
        let (height, top) = phone(width)
        let tabs = AdminTab.tabs(for: Self.ownerPages)
        return AdminMeContent(
            name: "Jade Okafor", role: "Owner",
            tools: AdminTab.meTools(pages: Self.ownerPages, tabs: tabs),
            signingOut: false, onAction: { _ in }
        )
        .padding(.horizontal, Spacing.gutter)
        .padding(.top, Spacing.s)
        .padding(.bottom, Spacing.xl)
        .frame(width: width)
        .padding(.top, top)
        .frame(width: width, height: height, alignment: .top)
        .background(Color.yard.bg)
        .overlay(alignment: .bottom) {
            bar(tabs, selected: .me, queues: AdminQueueSnapshot(payoutsWaiting: 4, brandsWaiting: 3, supportUnread: 120))
                .padding(.bottom, 20)
        }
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

    func testAdminHomeFrames() throws {
        let dir = try outputDirectory()
        let all = try variants()
        for scheme in [ColorScheme.dark, .light] {
            for width: CGFloat in [375, 390, 430] {
                for v in all {
                    try write(home(v, width: width), name: "\(v.name)-\(Int(width))", scheme: scheme, to: dir)
                }
                try write(me(width: width), name: "admin-me-\(Int(width))", scheme: scheme, to: dir)
            }
            for v in all {
                try write(home(v, width: 390, fullLength: true), name: "\(v.name)-390-full", scheme: scheme, to: dir)
            }
        }
    }

    /// What the frames above show, as rules: nothing is drawn from numbers that aren't there.
    func testFramesShowOnlyRealData() throws {
        let all = try variants()
        let owner = try XCTUnwrap(all.first)
        XCTAssertEqual(AdminHomeFigures.card(queues: owner.queues, pages: owner.pages, dismissed: owner.dismissed)?.id, "payouts")
        XCTAssertEqual(AdminHomeFigures.hero(owner.overview)?.value, 478_500_000)
        let closed = try XCTUnwrap(all.first { $0.name == "admin-home-card-closed" })
        XCTAssertNil(AdminHomeFigures.card(queues: closed.queues, pages: closed.pages, dismissed: closed.dismissed))
        let finance = try XCTUnwrap(all.first { $0.name == "admin-home-finance" })
        XCTAssertTrue(AdminHomeFigures.tileRow(finance.pages, tabs: finance.tabs).isEmpty)
        let support = try XCTUnwrap(all.first { $0.name == "admin-home-support" })
        XCTAssertEqual(AdminHomeFigures.card(queues: support.queues, pages: support.pages, dismissed: [])?.id, "support")
        XCTAssertEqual(AdminAttention.rows(support.queues, card: AdminHomeFigures.card(queues: support.queues, pages: support.pages, dismissed: []), pages: support.pages).map(\.id), ["delivery"])
        let none = try XCTUnwrap(all.first { $0.name == "admin-home-no-pages" })
        XCTAssertFalse(AdminAttention.allCaughtUp(none.queues))
        XCTAssertEqual(none.tabs, [.home, .me])
    }

    // MARK: Real window

    private func spin(_ seconds: TimeInterval) {
        RunLoop.current.run(until: Date().addingTimeInterval(seconds))
    }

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

    /// The card's top edge stays 8 pt under the top of the screen, under the status bar, with the canvas
    /// around it: no band of another colour above it, at rest or pulled down.
    private func assertCardTopEdge(_ image: UIImage, window: UIWindow, label: String) throws {
        let pixels = try XCTUnwrap(SnapshotPixels(image))
        let scale = CGFloat(pixels.width) / window.bounds.width
        func isViolet(_ x: CGFloat, _ y: CGFloat) -> Bool { pixels.isViolet(Int(x * scale), Int(y * scale)) }
        let safeTop = window.safeAreaInsets.top
        XCTAssertFalse(isViolet(100, 5), "\(label): violet above the card")
        // Clear of the card's corner, down to the top row.
        for y in stride(from: CGFloat(11), to: max(safeTop, 20), by: 2) {
            XCTAssertTrue(isViolet(80, y), "\(label): a band at \(y) pt")
            XCTAssertFalse(isViolet(4, y), "\(label): violet at the screen's left edge")
        }
        XCTAssertTrue(isViolet(100, safeTop + 2), "\(label): not violet under the safe area")
    }

    /// At rest (0), with the tiles under the status bar (700: the canvas strip has faded in), and
    /// pulled down (-80: the card stretches, its top edge where it was). The screen is built exactly as
    /// `AdminHomeView` builds it, from fixtures instead of the store.
    func testCardInARealWindow() throws {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else {
            throw XCTSkip("No window scene in the test host")
        }
        let dir = try outputDirectory()
        let owner = try XCTUnwrap(try variants().first)
        for scheme in [ColorScheme.dark, .light] {
            let screen = WindowSnapshot.homeScreen(content(owner))
                .overlay(alignment: .bottom) {
                    bar(owner.tabs, selected: .home, queues: owner.queues).padding(.bottom, Spacing.s)
                }
                .yardPreviewEnvironment()
                .preferredColorScheme(scheme)
            let host = UIHostingController(rootView: screen)
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(origin: .zero, size: WindowSnapshot.size)
            window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
            window.rootViewController = host
            window.makeKeyAndVisible()
            spin(1.2)
            for offset: CGFloat in [0, 700, -80] {
                if let scroll = mainScrollView(in: host.view) {
                    let top = -scroll.adjustedContentInset.top
                    let maxY = max(top, scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom)
                    scroll.setContentOffset(CGPoint(x: 0, y: min(top + offset, maxY)), animated: false)
                }
                spin(0.8)
                let image = WindowSnapshot.image(of: window)
                let png = try XCTUnwrap(image.pngData())
                XCTAssertGreaterThan(png.count, 2_000)
                let label = scheme == .dark ? "dark" : "light"
                try png.write(to: dir.appendingPathComponent("admin-home-window-\(label)-\(Int(offset)).png"))
                if offset <= 0 {
                    try assertCardTopEdge(image, window: window, label: "\(label) at \(Int(offset))")
                }
            }
            window.isHidden = true
            window.rootViewController = nil
        }
    }

    /// The pull to refresh spinner over the card is white.
    func testRefreshSpinnerIsWhite() throws {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else {
            throw XCTSkip("No window scene in the test host")
        }
        let owner = try XCTUnwrap(try variants().first)
        let screen = NavigationStack {
            StudioHomeScroll { self.content(owner) }.refreshable {}
        }
        .yardPreviewEnvironment()
        let host = UIHostingController(rootView: screen)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(origin: .zero, size: WindowSnapshot.size)
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }
        spin(0.8)
        let scroll = try XCTUnwrap(mainScrollView(in: host.view))
        scroll.setContentOffset(CGPoint(x: 0, y: scroll.contentOffset.y - 30), animated: false)
        spin(0.3)
        guard let control = scroll.refreshControl else { throw XCTSkip("SwiftUI didn't use a UIRefreshControl") }
        var (red, green, blue, alpha): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        XCTAssertTrue(control.tintColor.getRed(&red, green: &green, blue: &blue, alpha: &alpha))
        for channel in [red, green, blue, alpha] {
            XCTAssertEqual(channel, 1, accuracy: 0.01)
        }
    }

    /// A platform with no sales yet: orders are the figure.
    private func overviewWithoutSales() throws -> AdminOverview {
        let days = (1...30).map { String(format: "2026-11-%02d", $0) }
        let daily = days.map { #"{ "day": "\#($0)", "signups": 1, "orders": 2 }"# }.joined(separator: ",")
        let json = """
        { "accounts": { "total": 12, "today": 1 },
          "brands": { "listed": 2, "pendingReview": 0, "total": 3 },
          "orders": { "total": 60, "last30": 60, "paid30": 0 },
          "sales30": [], "daily": [\(daily)] }
        """
        return try JSONDecoder().decode(AdminOverview.self, from: Data(json.utf8))
    }

    /// Admin Home's violet ends at Studio Home's level for an owner: loading, loaded, hidden, and with no
    /// sales. Without a figure the card holds the top row only.
    func testCardEndsAtHomesLevel() throws {
        let overview = try self.overview()
        let states: [Variant] = [
            Variant(name: "loaded", pages: Self.ownerPages, overview: overview, queues: AdminQueueSnapshot(payoutsWaiting: 4)),
            Variant(name: "loading", pages: Self.ownerPages, loaded: false),
            Variant(name: "hidden", pages: Self.ownerPages, overview: overview, amountsHidden: true),
            Variant(name: "no sales", pages: Self.ownerPages, overview: try overviewWithoutSales()),
        ]
        for state in states {
            let frame = try WindowSnapshot.frame(WindowSnapshot.homeScreen(content(state)), scheme: .dark)
            let level = try frame.violetLevel()
            XCTAssertTrue(WindowSnapshot.homeLevel.contains(level), "admin \(state.name): the violet ends at \(level) pt")
        }
        let compact = Variant(name: "no figure", pages: [.home, .payouts], readsOverview: false)
        let frame = try WindowSnapshot.frame(WindowSnapshot.homeScreen(content(compact)), scheme: .dark)
        let level = try frame.violetLevel()
        XCTAssertEqual(level, frame.safeTop + 4 + 44 + Spacing.l, accuracy: 2)
    }
}
