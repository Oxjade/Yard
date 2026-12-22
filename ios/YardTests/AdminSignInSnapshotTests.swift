import XCTest
import SwiftUI
@testable import Yard

/// Renders the Admin sign-in screen in a real 393x852 window (ready, working, the page closed, the app
/// not linked) to PNGs, and checks its violet ends at Home's level. CI publishes the frames
/// (`TEST_RUNNER_SNAPSHOT_DIR`); locally they go to the temporary directory.
@MainActor
final class AdminSignInSnapshotTests: XCTestCase {
    private func outputDirectory() throws -> URL {
        let raw = ProcessInfo.processInfo.environment["SNAPSHOT_DIR"] ?? ""
        let dir = raw.isEmpty
            ? FileManager.default.temporaryDirectory.appendingPathComponent("yard-admin-sign-in", isDirectory: true)
            : URL(fileURLWithPath: raw, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    func testSignInFrames() throws {
        let dir = try outputDirectory()
        let frames: [(name: String, status: AdminSignInStatus, scheme: ColorScheme)] = [
            ("admin-sign-in-ready-dark", .ready, .dark),
            ("admin-sign-in-ready-light", .ready, .light),
            ("admin-sign-in-working-dark", .working, .dark),
            ("admin-sign-in-closed-dark", .closed, .dark),
            ("admin-sign-in-not-linked-dark", .notLinked, .dark),
        ]
        for f in frames {
            let frame = try WindowSnapshot.frame(AdminSignInContent(status: f.status, host: "yardstore.space"), scheme: f.scheme)
            try frame.write(f.name, to: dir)
            let level = try frame.violetLevel()
            XCTAssertTrue(WindowSnapshot.homeLevel.contains(level), "\(f.name): the violet ends at \(level) pt")
        }
    }
}
