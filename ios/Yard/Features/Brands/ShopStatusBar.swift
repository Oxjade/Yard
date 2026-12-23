import SwiftUI
import UIKit

// The clock and battery over a shop that has its own colours. iOS draws them for the whole app's
// light or dark mode, and SwiftUI has no per-screen setting without a navigation bar. So, only while
// a shop whose page needs the other one is on screen, an empty, untouchable window above the app asks
// for it; it is gone the moment the page is left, covered by a sheet or hidden behind another tab.

@MainActor
private struct ShopStatusBarModifier: ViewModifier {
    let palette: ShopPalette?

    /// The app's own mode: this sits outside `.shopColours`.
    @Environment(\.colorScheme) private var appScheme
    @Environment(Router.self) private var router
    @State private var bar = ShopStatusBarWindow()
    @State private var isOnScreen = false
    /// The tab this page was opened on (tabs stay alive, only faded out).
    @State private var tab: AppTab?

    private var style: UIStatusBarStyle? {
        guard isOnScreen, let palette, palette.colorScheme != appScheme else { return nil }
        guard router.sheet == nil, router.selectedTab == tab else { return nil }
        return palette.tone == .light ? .darkContent : .lightContent
    }

    func body(content: Content) -> some View {
        content
            .onAppear {
                if tab == nil { tab = router.selectedTab }
                isOnScreen = true
            }
            .onDisappear {
                isOnScreen = false
                bar.show(nil)
            }
            .onChange(of: style, initial: true) { _, newStyle in
                bar.show(newStyle)
            }
    }
}

extension View {
    /// The status bar follows the shop's page while this screen shows. Put it outside `.shopColours`.
    /// Without a palette it does nothing.
    @MainActor
    func shopStatusBar(_ palette: ShopPalette?) -> some View {
        modifier(ShopStatusBarModifier(palette: palette))
    }
}

/// Holds the empty window; `nil` takes it away.
@MainActor
final class ShopStatusBarWindow {
    private var window: UIWindow?

    var isShowing: Bool { window != nil }

    func show(_ style: UIStatusBarStyle?) {
        guard let style else {
            window?.isHidden = true
            window = nil
            return
        }
        if let controller = window?.rootViewController as? ShopStatusBarController {
            controller.style = style
            return
        }
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first else { return }
        let controller = ShopStatusBarController()
        controller.style = style
        let overlay = UIWindow(windowScene: scene)
        overlay.windowLevel = UIWindow.Level(rawValue: UIWindow.Level.normal.rawValue + 1)
        overlay.backgroundColor = .clear
        overlay.isUserInteractionEnabled = false
        overlay.accessibilityElementsHidden = true
        overlay.rootViewController = controller
        // Shown without becoming key: typing and touches stay with the app's window.
        overlay.isHidden = false
        window = overlay
    }
}

private final class ShopStatusBarController: UIViewController {
    var style: UIStatusBarStyle = .default {
        didSet { setNeedsStatusBarAppearanceUpdate() }
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { style }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        view.isUserInteractionEnabled = false
    }
}
