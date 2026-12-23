import XCTest
import SwiftUI
import UIKit
@testable import Yard

/// An image's pixels as RGBA8 in sRGB, top row first.
struct SnapshotPixels {
    let width: Int
    let height: Int
    private let bytes: [UInt8]

    init?(_ image: UIImage) {
        guard let cg = image.cgImage, let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        let w = cg.width
        let h = cg.height
        var buffer = [UInt8](repeating: 0, count: w * h * 4)
        let drawn = buffer.withUnsafeMutableBytes { raw -> Bool in
            guard let context = CGContext(data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                          space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
            return true
        }
        guard drawn else { return nil }
        width = w
        height = h
        bytes = buffer
    }

    /// Red, green and blue (0-255) of the pixel at `x`, `y` (y from the top), clamped to the image.
    func rgb(_ x: Int, _ y: Int) -> (r: Int, g: Int, b: Int) {
        let i = (min(max(y, 0), height - 1) * width + min(max(x, 0), width - 1)) * 4
        return (Int(bytes[i]), Int(bytes[i + 1]), Int(bytes[i + 2]))
    }

    /// The Studio violet (#9452FF), give or take `tolerance` per channel.
    func isViolet(_ x: Int, _ y: Int, tolerance: Int = 12) -> Bool {
        let c = rgb(x, y)
        return abs(c.r - 0x94) <= tolerance && abs(c.g - 0x52) <= tolerance && abs(c.b - 0xFF) <= tolerance
    }
}

/// Draws a full screen in a real window (a scroll view and a safe area don't draw in ImageRenderer),
/// a 393x852 phone unless `size` says otherwise, at the default text size.
@MainActor
enum WindowSnapshot {
    /// Where the violet card must end, from the top of a 393x852 screen.
    nonisolated static let homeLevel: ClosedRange<CGFloat> = 396...412
    nonisolated static let size = CGSize(width: 393, height: 852)
    nonisolated static let statusBar: CGFloat = 59

    struct Frame {
        let image: UIImage
        /// The screen it was drawn on, in points.
        let size: CGSize
        /// The top safe area it was drawn with (59 pt, or more on a simulator whose status bar is taller).
        let safeTop: CGFloat

        /// The last row of the card's violet at the middle of the screen, in points from the top.
        @MainActor
        func violetLevel() throws -> CGFloat {
            let pixels = try XCTUnwrap(SnapshotPixels(image))
            let scale = CGFloat(pixels.width) / size.width
            let x = Int(size.width / 2 * scale)
            // Above the tiles: today's bar is the same violet.
            let last = (0..<Int(size.height * 0.6 * scale)).last { pixels.isViolet(x, $0) }
            let row = try XCTUnwrap(last, "no violet at the middle of the screen")
            return CGFloat(row + 1) / scale
        }

        func write(_ name: String, to dir: URL) throws {
            let png = try XCTUnwrap(image.pngData())
            XCTAssertGreaterThan(png.count, 2_000, "\(name) looks empty")
            try png.write(to: dir.appendingPathComponent("\(name).png"))
        }
    }

    /// A Home's content in the scroll view Studio and Admin give it, over the fade its shell draws.
    static func homeScreen<Content: View>(_ content: Content) -> some View {
        NavigationStack {
            StudioHomeScroll { content }
                .safeAreaPadding(.bottom, Spacing.tabPillClearance)
        }
        .overlay { YardTabBarFade() }
    }

    static func image(of window: UIWindow) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        format.preferredRange = .standard
        return UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
            _ = window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
    }

    /// The tallest vertically scrolling scroll view (skips the horizontal chip rows).
    static func mainScrollView(in view: UIView) -> UIScrollView? {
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

    /// Scrolls the screen's main scroll view to `offset` points from its top, or as far as it goes.
    static func scroll(_ view: UIView, to offset: CGFloat) {
        guard let scroll = mainScrollView(in: view) else { return }
        let top = -scroll.adjustedContentInset.top
        let bottom = max(top, scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom)
        scroll.setContentOffset(CGPoint(x: 0, y: min(top + offset, bottom)), animated: false)
    }

    /// `scrolledBy`: draws it with its main scroll view moved that many points down.
    static func frame<V: View>(_ view: V, scheme: ColorScheme, size: CGSize = WindowSnapshot.size, statusBar: CGFloat = WindowSnapshot.statusBar, scrolledBy offset: CGFloat = 0) throws -> Frame {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else {
            throw XCTSkip("No window scene in the test host")
        }
        let screen = view
            .yardPreviewEnvironment()
            .environment(\.yardIconSet, .yard)
            .environment(\.dynamicTypeSize, .large)
            .preferredColorScheme(scheme)
        let host = UIHostingController(rootView: screen)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(origin: .zero, size: size)
        window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }
        // The simulator's own insets, brought up to the phone's.
        host.additionalSafeAreaInsets = UIEdgeInsets(
            top: max(0, statusBar - window.safeAreaInsets.top), left: 0,
            bottom: max(0, 34 - window.safeAreaInsets.bottom), right: 0
        )
        window.layoutIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(1.0))
        if offset > 0 {
            scroll(host.view, to: offset)
            RunLoop.current.run(until: Date().addingTimeInterval(0.8))
        }
        return Frame(image: image(of: window), size: size, safeTop: host.view.safeAreaInsets.top)
    }
}
