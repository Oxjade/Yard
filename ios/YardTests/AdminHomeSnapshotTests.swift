import XCTest
import SwiftUI
@testable import Yard

/// Renders Admin Home (Studio Home's look) with fixtures to PNGs: an owner with sales and work
/// waiting, and the loading state, each in dark and light. CI publishes the frames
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

    private func overview() throws -> AdminOverview {
        let orders = [19, 22, 17, 25, 21, 18, 24, 20, 23, 19, 26, 22, 18, 21, 25, 20, 17, 23, 24, 19, 22, 21, 26, 24, 18, 27, 22, 29, 31, 18]
        let daily = orders.enumerated().map { i, n in #"{ "day": "2026-11-\#(String(format: "%02d", i + 1))", "signups": 3, "orders": \#(n) }"# }
            .joined(separator: ",")
        let json = """
        { "accounts": { "total": 5120, "today": 14 },
          "brands": { "listed": 112, "pendingReview": 3, "total": 140 },
          "orders": { "total": 4210, "last30": 661, "paid30": 604 },
          "sales30": [ { "currency": "NGN", "minor": 482500000 }, { "currency": "GBP", "minor": 1250000 } ],
          "daily": [\(daily)] }
        """
        return try JSONDecoder().decode(AdminOverview.self, from: Data(json.utf8))
    }

    private func screen(loaded: Bool, overview: AdminOverview?) -> some View {
        let pages = AdminPage.visible(role: "owner", permissions: ["brands.founding", "brands.restrict", "support.manage", "abuse.view", "catalog.propose"])
        let attention = AdminAttention.items(payoutsWaiting: 4, brandsWaiting: 3, supportOpen: 4, deliveryProblems: 2, claimedNotLive: nil)
        return AdminHomeContent(
            name: "Ada Obi", role: "Owner", pages: pages,
            loaded: loaded, error: nil, overview: overview,
            attention: loaded ? attention : [], payoutsWaiting: loaded ? 4 : nil, readsAnyQueue: loaded,
            signingOut: false,
            range: .constant(.month), dismissedCard: .constant(""),
            onAction: { _ in }, onRetry: {}, animated: false
        )
        .fixedSize(horizontal: false, vertical: true)
        .frame(width: 390, height: 1400, alignment: .top)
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

    func testAdminHomeFrames() throws {
        let dir = try outputDirectory()
        let o = try overview()
        for scheme in [ColorScheme.dark, .light] {
            try write(screen(loaded: true, overview: o), name: "admin-home", scheme: scheme, to: dir)
            try write(screen(loaded: false, overview: nil), name: "admin-home-loading", scheme: scheme, to: dir)
        }
    }
}
