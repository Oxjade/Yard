import SwiftUI

// MARK: - Top chrome
//
// The navigation bar and anything pinned under it (a filter strip, tabs, an order context bar)
// read as ONE solid surface in the screen colour (`Color.yard.bg`). Never the system's translucent
// bar material or the iOS 26 scroll-edge blur: those let photos scrolled underneath show through
// as smudges and put a seam between the bar and an opaque strip below it.
//
// Content disappears cleanly under the bottom edge of that surface. A single hairline plus a short
// fade marks the edge, and only once something has actually scrolled under it.
//
//   ScrollView {
//       LazyVStack { … }
//           .yardScrollEdgeProbe()                      // on the scroll content's outer container
//   }
//   .yardScreenBackground()
//   .navigationTitle("Shop")
//   .yardTopChrome()                                    // every screen with a visible nav bar
//
//   Section { … } header: { FilterBar().yardPinnedSubheader() }   // a pinned strip joins the chrome
//   .safeAreaInset(edge: .top, spacing: 0) { ContextBar().yardPinnedSubheader() }
//
//   .yardTopChrome(surface: .whenScrolled)              // a violet card under the status bar
//                                                       // (Studio and Admin Home): the surface fades in
//                                                       // only once probed content has scrolled under it
//
// How it works: the system bar background is hidden, and a zero-height view at the top of the
// screen's safe area paints `Color.yard.bg` up through the nav bar and status bar, ABOVE the
// scroll view (so it also covers the iOS 26 scroll-edge effect) and below the bar's own title and
// buttons (which are UIKit chrome on top of the hosting view). Works the same on iOS 17, 18 and 26.

/// Where the chrome's bottom edge is and whether content has scrolled under it. One per screen,
/// created by `.yardTopChrome()` and handed down through the environment.
@Observable @MainActor
final class YardTopChromeState {
    /// Content is under the chrome (the edge hairline/fade shows).
    private(set) var isScrolled = false
    /// A `.yardPinnedSubheader()` is pinned right under the bar, so the edge is ITS bottom.
    private(set) var isSubheaderPinned = false

    @ObservationIgnored private var chromeBottom: CGFloat = 0
    @ObservationIgnored private var contentTop: CGFloat = .greatestFiniteMagnitude
    @ObservationIgnored private var subheaderTop: CGFloat?
    @ObservationIgnored private var subheaderBottom: CGFloat = 0

    /// Global y of the bar's bottom edge (the top of the screen's safe area).
    func setChromeBottom(_ y: CGFloat) {
        chromeBottom = y
        recompute()
    }

    /// Global y of the top of the scroll content.
    func setContentTop(_ y: CGFloat) {
        contentTop = y
        recompute()
    }

    /// Global frame of the pinnable sub-header.
    func setSubheader(top: CGFloat, bottom: CGFloat) {
        subheaderTop = top
        subheaderBottom = bottom
        recompute()
    }

    func clearSubheader() {
        subheaderTop = nil
        recompute()
    }

    private func recompute() {
        let tolerance: CGFloat = 1
        var pinned = false
        if let top = subheaderTop {
            pinned = top <= chromeBottom + tolerance
        }
        let edge: CGFloat = pinned ? subheaderBottom : chromeBottom
        let scrolled = contentTop < edge - tolerance
        if pinned != isSubheaderPinned { isSubheaderPinned = pinned }
        if scrolled != isScrolled { isScrolled = scrolled }
    }
}

/// When the chrome paints its solid surface.
enum YardChromeSurfaceMode: Sendable {
    /// Always: every screen with a visible navigation bar (the default).
    case always
    /// Only while content is scrolled under it: a screen whose own colour runs under the status bar
    /// (the violet card of Studio and Admin Home) keeps it until the probed content has passed the bar's edge.
    case whenScrolled
}

/// The bottom edge of the chrome: a hairline, then a short fade from the screen colour so a row
/// half-way under the chrome dissolves instead of showing a sliver of text.
struct YardChromeEdge: View {
    let isVisible: Bool

    @Environment(\.yard) private var yard

    /// Height of the fade under the hairline.
    static let fadeHeight: CGFloat = 24

    var body: some View {
        VStack(spacing: 0) {
            Rectangle()
                .fill(yard.line)
                .frame(height: 0.5)
            // Solid for the first third (swallows the tail of a half-hidden text line), then fades.
            LinearGradient(
                stops: [
                    .init(color: yard.bg, location: 0),
                    .init(color: yard.bg, location: 0.35),
                    .init(color: yard.bg.opacity(0), location: 1),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: YardChromeEdge.fadeHeight)
        }
        .frame(maxWidth: .infinity)
        .opacity(isVisible ? 1 : 0)
        .animation(Motion.fade, value: isVisible)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

@MainActor
private struct YardChromeSurface: View {
    let state: YardTopChromeState
    var mode: YardChromeSurfaceMode = .always
    @Environment(\.yard) private var yard

    /// 1 always paints the surface; `.whenScrolled` paints it only while content is under it.
    private var surfaceOpacity: Double {
        switch mode {
        case .always: return 1
        case .whenScrolled: return state.isScrolled ? 1 : 0
        }
    }

    var body: some View {
        GeometryReader { geo in
            let y = geo.frame(in: .global).minY
            Color.clear
                .onAppear { state.setChromeBottom(y) }
                .onChange(of: y) { _, newValue in
                    state.setChromeBottom(newValue)
                }
        }
        .frame(height: 0)
        .frame(maxWidth: .infinity)
        // Paints from the top of the safe area up through the nav bar and the status bar.
        .background(yard.bg.opacity(surfaceOpacity), ignoresSafeAreaEdges: .top)
        .animation(Motion.fade, value: surfaceOpacity)
        .overlay(alignment: .top) {
            YardChromeEdge(isVisible: state.isScrolled && !state.isSubheaderPinned)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

@MainActor
private struct YardTopChromeModifier: ViewModifier {
    var surface: YardChromeSurfaceMode = .always
    @State private var state = YardTopChromeState()
    @Environment(\.yard) private var yard
    @Environment(\.shopPalette) private var shop

    @ViewBuilder
    func body(content: Content) -> some View {
        if let shop {
            // A shop's own colours: the bar's title and buttons are UIKit's and follow the app's
            // light/dark mode unless the bar has its own background, so here it gets one (the page's).
            content
                .environment(state)
                .toolbarBackground(yard.bg, for: .navigationBar)
                .toolbarBackground(.visible, for: .navigationBar)
                .toolbarColorScheme(shop.colorScheme, for: .navigationBar)
                .overlay(alignment: .top) {
                    YardChromeSurface(state: state, mode: surface)
                }
        } else {
            content
                .environment(state)
                .toolbarBackground(.hidden, for: .navigationBar)
                .overlay(alignment: .top) {
                    YardChromeSurface(state: state, mode: surface)
                }
        }
    }
}

/// Reports the top of the scroll content to the screen's chrome.
@MainActor
struct YardScrollEdgeProbe: View {
    @Environment(YardTopChromeState.self) private var chrome: YardTopChromeState?

    var body: some View {
        GeometryReader { geo in
            let y = geo.frame(in: .global).minY
            Color.clear
                .onAppear { chrome?.setContentTop(y) }
                .onChange(of: y) { _, newValue in
                    chrome?.setContentTop(newValue)
                }
        }
        .frame(height: 0)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

@MainActor
private struct YardPinnedSubheaderModifier: ViewModifier {
    @Environment(YardTopChromeState.self) private var chrome: YardTopChromeState?
    @Environment(\.yard) private var yard

    func body(content: Content) -> some View {
        content
            .background(yard.bg)
            .background {
                GeometryReader { geo in
                    let frame = geo.frame(in: .global)
                    Color.clear
                        .onAppear { chrome?.setSubheader(top: frame.minY, bottom: frame.maxY) }
                        .onChange(of: frame) { _, newValue in
                            chrome?.setSubheader(top: newValue.minY, bottom: newValue.maxY)
                        }
                }
            }
            .onDisappear { chrome?.clearSubheader() }
            .overlay(alignment: .bottom) {
                // Hangs below the strip: its top sits on the strip's bottom edge.
                YardChromeEdge(isVisible: edgeVisible)
                    .alignmentGuide(.bottom) { d in d[.top] }
            }
    }

    private var edgeVisible: Bool {
        guard let chrome else { return true }
        return chrome.isScrolled && chrome.isSubheaderPinned
    }
}

extension View {
    /// The solid top chrome for a screen with a visible navigation bar (see the file header).
    /// `surface: .whenScrolled` keeps the status bar clear until content scrolls under it.
    func yardTopChrome(surface: YardChromeSurfaceMode = .always) -> some View {
        modifier(YardTopChromeModifier(surface: surface))
    }

    /// Put on the outer container of a ScrollView's content so the chrome knows when content is
    /// under it (shows its hairline). Lists and screens without it simply never show the hairline.
    func yardScrollEdgeProbe() -> some View {
        background(alignment: .top) { YardScrollEdgeProbe() }
    }

    /// A strip pinned under the nav bar (pinned section header or a top safe-area inset): same
    /// surface as the bar, no seam; carries the chrome's edge while it is pinned.
    func yardPinnedSubheader() -> some View {
        modifier(YardPinnedSubheaderModifier())
    }
}
