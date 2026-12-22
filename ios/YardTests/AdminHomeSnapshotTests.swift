import XCTest
import SwiftUI
import UIKit
@testable import Yard

/// Renders Admin Home (Studio Home's look) and Admin › Me with fixtures to PNGs, in dark and light, at
/// 375, 390 and 430 points wide: an owner with platform sales by day (mode A) and work waiting, an
/// owner on an older server (mode B, card closed), finance, support, a role with no pages, loading,
/// an error, and Me. Each frame is one phone screen with an emulated status bar (the top inset a
/// scroll view adds, over the scroll backdrop's violet) and the floating tab bar; a second, full
/// length frame at 390 shows everything below the fold. `testFullBleedInARealWindow` then draws the
/// real construction in a window with a real safe area, at rest, scrolled and pulled down. CI
/// publishes the frames (`TEST_RUNNER_SNAPSHOT_DIR`); locally they go to the temporary directory.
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

    /// 30 UTC days of orders; with `salesDaily`, paid sales per day in NGN (11-28 has none) and a
    /// little GBP, and `sales30` as their totals.
    private func overview(salesDaily: Bool) throws -> AdminOverview {
        let orders = [19, 22, 17, 25, 21, 18, 24, 20, 23, 19, 26, 22, 18, 21, 25, 20, 17, 23, 24, 19, 22, 21, 26, 24, 18, 27, 22, 29, 31, 18]
        let days = (1...30).map { String(format: "2026-11-%02d", $0) }
        let daily = zip(days, orders).map { #"{ "day": "\#($0)", "signups": 3, "orders": \#($1) }"# }.joined(separator: ",")
        var ngn: [(String, Int)] = []
        for (i, day) in days.enumerated() where day != "2026-11-28" {
            ngn.append((day, 14_000_000 + (i % 5) * 1_250_000))
        }
        let gbp: [(String, Int)] = [("2026-11-25", 75_000), ("2026-11-30", 50_000)]
        let ngnTotal = ngn.reduce(0) { $0 + $1.1 }
        let gbpTotal = gbp.reduce(0) { $0 + $1.1 }
        var json = """
        { "accounts": { "total": 5120, "today": 14 },
          "brands": { "listed": 112, "pendingReview": 3, "total": 140 },
          "orders": { "total": 4210, "last30": 661, "paid30": 604 },
          "sales30": [ { "currency": "NGN", "minor": \(ngnTotal) }, { "currency": "GBP", "minor": \(gbpTotal) } ],
          "daily": [\(daily)]
        """
        if salesDaily {
            let rows = (ngn.map { ($0.0, "NGN", $0.1) } + gbp.map { ($0.0, "GBP", $0.1) })
                .map { #"{ "day": "\#($0.0)", "currency": "\#($0.1)", "minor": \#($0.2) }"# }
                .joined(separator: ",")
            json += #", "salesDaily": [\#(rows)]"#
        }
        json += " }"
        return try JSONDecoder().decode(AdminOverview.self, from: Data(json.utf8))
    }

    private static let ownerPages = AdminPage.visible(role: "owner", permissions: ["brands.founding", "brands.restrict", "support.manage", "abuse.view", "catalog.propose"])

    /// One state of Home for one role.
    private struct Variant {
        let name: String
        var person: String = "Jade Okafor"
        let role: String
        let pages: [AdminPage]
        var readsOverview: Bool = true
        var loaded: Bool = true
        var error: String? = nil
        var overview: AdminOverview? = nil
        var queues: AdminQueueSnapshot? = nil
        var dismissed: Set<String> = []
        var range: StudioSalesRange = AdminHomeFigures.defaultRange
        var amountsHidden: Bool = false

        var tabs: [AdminTab] { AdminTab.tabs(for: pages) }
    }

    private func variants() throws -> [Variant] {
        let withDays = try overview(salesDaily: true)
        let old = try overview(salesDaily: false)
        let busy = AdminQueueSnapshot(payoutsWaiting: 4, brandsWaiting: 3, supportUnread: 5, deliveryProblems: 2, claimedNotLive: 1)
        return [
            // Mode A: Month (the default), the payouts card, the other queues as rows.
            Variant(name: "admin-home", role: "Owner", pages: Self.ownerPages, overview: withDays, queues: busy),
            Variant(name: "admin-home-week", role: "Owner", pages: Self.ownerPages, overview: withDays, queues: busy, range: .week),
            // Amounts hidden: the sales, the money in the pill and "Also £…" blur; counts stay.
            Variant(name: "admin-home-hidden", role: "Owner", pages: Self.ownerPages, overview: withDays, queues: busy, amountsHidden: true),
            // Mode B (older server): the 30-day total, no picker; the card closed, so payouts is a row.
            Variant(name: "admin-home-older-server", role: "Owner", pages: Self.ownerPages, overview: old, queues: busy, dismissed: ["payouts"]),
            // Finance: no figure (no abuse.view), one page so no quick actions (a shorter hero), the payouts card.
            Variant(name: "admin-home-finance", person: "Ife Adeyemi", role: "Finance", pages: [.home, .payouts], readsOverview: false,
                    queues: AdminQueueSnapshot(payoutsWaiting: 2)),
            // Support: Support and Users as quick actions, the support card, problem deliveries as a row (no brands
            // count: the role has no Brand review page).
            Variant(name: "admin-home-support", person: "Tobi Bello", role: "Support", pages: [.home, .support, .users], overview: withDays,
                    queues: AdminQueueSnapshot(supportUnread: 5, deliveryProblems: 2, claimedNotLive: 0)),
            // A role with no pages in the app: the greeting, nothing invented, the website line.
            Variant(name: "admin-home-no-pages", person: "Kemi Ade", role: "Engineering", pages: [.home], readsOverview: false,
                    queues: AdminQueueSnapshot()),
            Variant(name: "admin-home-loading", role: "Owner", pages: Self.ownerPages, loaded: false),
            Variant(name: "admin-home-error", role: "Owner", pages: Self.ownerPages, error: "Couldn't reach Yard. Check your connection and try again."),
        ]
    }

    private func content(_ v: Variant) -> AdminHomeContent {
        AdminHomeContent(
            name: v.person, role: v.role, pages: v.pages, tabs: v.tabs, readsOverview: v.readsOverview,
            loaded: v.loaded, error: v.error, overview: v.overview, queues: v.loaded ? v.queues : nil, dismissedCards: v.dismissed,
            range: .constant(v.range), amountsHidden: .constant(v.amountsHidden), hour: 19,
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

    /// Home as `AdminHomeView` builds it, without a scroll view (ImageRenderer draws no UIKit and no
    /// safe area): the content at least a screen tall on its canvas, the status-bar inset above it
    /// over the backdrop's violet, the bar floating over the bottom. `fullLength` drops the phone's
    /// height to show everything.
    private func home(_ v: Variant, width: CGFloat, fullLength: Bool = false) -> some View {
        let (height, top) = phone(width)
        return content(v)
            .fixedSize(horizontal: false, vertical: true)
            .frame(width: width)
            .frame(minHeight: height - top, alignment: .top)
            .background { Color.yard.studioCanvas }
            .padding(.top, top)
            .frame(width: width, height: fullLength ? nil : height, alignment: .top)
            .studioHomeScrollBackdrop()
            .overlay(alignment: .bottom) {
                if !fullLength {
                    bar(v.tabs, selected: .home, queues: v.loaded ? v.queues : nil)
                        .padding(.bottom, 20)
                }
            }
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
        XCTAssertEqual(AdminHomeFigures.ranges(owner.overview).count, 3)
        let older = try XCTUnwrap(all.first { $0.name == "admin-home-older-server" })
        XCTAssertTrue(AdminHomeFigures.ranges(older.overview).isEmpty)
        XCTAssertNil(AdminHomeFigures.card(queues: older.queues, pages: older.pages, dismissed: older.dismissed))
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

    /// No band under the status bar: every row from the physical top edge down through the top safe
    /// area (at least 20 pt), at the left edge, the middle and the right edge, is the violet the hero
    /// shows just under the safe area (not black, not the canvas).
    private func assertVioletToTheTopEdge(_ image: UIImage, window: UIWindow, label: String) throws {
        let pixels = try XCTUnwrap(SnapshotPixels(image))
        let scale = CGFloat(pixels.width) / window.bounds.width
        func px(_ pt: CGFloat) -> Int { Int((pt * scale).rounded(.down)) }
        let safeTop = max(window.safeAreaInsets.top, 20)
        // The reference: the hero's violet in its left gutter, 4 pt under the safe area (no words there).
        let reference = pixels.rgb(px(4), px(safeTop + 4))
        XCTAssertGreaterThan(reference.b - reference.g, 60, "\(label): not violet under the safe area: \(reference)")
        var y: CGFloat = 1
        while y < safeTop {
            for x in [4, window.bounds.width / 2, window.bounds.width - 4] {
                let c = pixels.rgb(px(x), px(y))
                let same = abs(c.r - reference.r) <= 12 && abs(c.g - reference.g) <= 12 && abs(c.b - reference.b) <= 12
                XCTAssertTrue(same, "\(label): (\(Int(x)), \(Int(y))) pt is \(c), not the hero's violet \(reference): a band under the status bar")
            }
            y += 2
        }
    }

    /// The violet must reach the physical top edge, under the status bar, with no band of canvas:
    /// at rest (0), with the tiles under the status bar (700: the canvas strip has faded in), and
    /// pulled down (-80: violet above the hero, as pull to refresh shows it). The screen is built
    /// exactly as `AdminHomeView` builds it, from fixtures instead of the store. At rest and pulled
    /// down, the pixels under the status bar are checked, not only written.
    func testFullBleedInARealWindow() throws {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else {
            throw XCTSkip("No window scene in the test host")
        }
        let dir = try outputDirectory()
        let owner = try XCTUnwrap(try variants().first)
        for scheme in [ColorScheme.dark, .light] {
            let screen = NavigationStack {
                GeometryReader { geo in
                    ScrollView {
                        self.content(owner)
                            .frame(minHeight: geo.size.height, alignment: .top)
                            .background { Color.yard.studioCanvas }
                    }
                    .scrollIndicators(.hidden)
                    .studioHomeScrollBackdrop()
                    .yardTopChrome(surface: .whenScrolled)
                    .toolbar(.hidden, for: .navigationBar)
                }
                .safeAreaPadding(.bottom, Spacing.tabPillClearance)
            }
            .overlay(alignment: .bottom) {
                bar(owner.tabs, selected: .home, queues: owner.queues).padding(.bottom, Spacing.s)
            }
            .yardPreviewEnvironment()
            .preferredColorScheme(scheme)
            let host = UIHostingController(rootView: screen)
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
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
                let format = UIGraphicsImageRendererFormat()
                format.scale = 2
                format.preferredRange = .standard
                let image = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
                    _ = window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
                }
                let png = try XCTUnwrap(image.pngData())
                XCTAssertGreaterThan(png.count, 2_000)
                let label = scheme == .dark ? "dark" : "light"
                try png.write(to: dir.appendingPathComponent("admin-home-window-\(label)-\(Int(offset)).png"))
                if offset <= 0 {
                    try assertVioletToTheTopEdge(image, window: window, label: "\(label) at \(Int(offset))")
                }
            }
            window.isHidden = true
            window.rootViewController = nil
        }
    }

    /// A platform with no sales yet: orders are the number, and Today has no pill.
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

    /// Admin Home's violet ends at Studio Home's level for an owner: loading, loaded, hidden, and with
    /// no sales in any window.
    func testHeroEndsAtHomesLevel() throws {
        let withDays = try overview(salesDaily: true)
        let noSales = try overviewWithoutSales()
        let states: [Variant] = [
            Variant(name: "loaded", role: "Owner", pages: Self.ownerPages, overview: withDays, queues: AdminQueueSnapshot(payoutsWaiting: 4)),
            Variant(name: "loading", role: "Owner", pages: Self.ownerPages, loaded: false),
            Variant(name: "hidden", role: "Owner", pages: Self.ownerPages, overview: withDays, amountsHidden: true),
            Variant(name: "no sales, month", role: "Owner", pages: Self.ownerPages, overview: noSales),
            Variant(name: "no sales, today", role: "Owner", pages: Self.ownerPages, overview: noSales, range: .today),
        ]
        for state in states {
            let frame = try WindowSnapshot.frame(WindowSnapshot.homeScreen(content(state)), scheme: .dark)
            let level = try frame.violetLevel()
            XCTAssertTrue(WindowSnapshot.homeLevel.contains(level), "admin \(state.name): the violet ends at \(level) pt")
        }
    }
}
