import SwiftUI
import WebKit
import MapKit
import Observation

// The website's dark 3D globe on iOS, as on Android: MapLibre GL JS 6.16.0 (the website's own
// version) with globe projection, in a WKWebView that loads only the app bundle's `around/` folder
// through the `yard-globe://app/` scheme (AroundGlobeSchemeHandler; no remote JS, navigation away
// blocked). Swift and the page talk through the typed messages in AroundGlobeBridge.

/// The globe's space, ocean and rim colours. The globe is dark in both appearances, like the
/// website's (src/components/around/map/around-map.css: #050505 space, #060609 ocean).
enum AroundGlobeColors {
    static let space = Color(red: 5 / 255, green: 5 / 255, blue: 5 / 255)
    static let ocean = Color(red: 6 / 255, green: 6 / 255, blue: 9 / 255)
    static let rim = Color(red: 0x85 / 255, green: 0x85 / 255, blue: 0x85 / 255).opacity(0.45)
    static let spaceUI = UIColor(red: 5 / 255, green: 5 / 255, blue: 5 / 255, alpha: 1)
}

/// Where the globe was when Around was left, so coming back restores it (website `rememberedCamera`).
@MainActor
enum AroundGlobeMemory {
    static var lastCamera: AroundGlobeCamera?
}

/// Drives the globe from SwiftUI (Android `AroundMapController`). Holds the page's state and
/// replays it whenever the page (re)loads.
@Observable
@MainActor
final class AroundGlobeController {
    /// The region in view once the camera last came to rest (nil before the globe has drawn).
    /// The simplified (no-WebGL) map sets it to a tapped city's surroundings.
    var region: MKCoordinateRegion?
    /// The page shows its simplified SVG map instead of the globe (no WebGL 2, or the map failed).
    private(set) var isUnavailable = false
    /// Where the shopper is when the "you" dot is off screen (the page draws it on phones).
    private(set) var youHint: String?

    @ObservationIgnored private weak var webView: WKWebView?
    @ObservationIgnored private var ready = false
    @ObservationIgnored private var width: Double = 0
    @ObservationIgnored private var height: Double = 0
    @ObservationIgnored var wide = false

    // The page's state, replayed whenever it (re)loads.
    @ObservationIgnored private var placesMessage: String?
    @ObservationIgnored private var selectMessage: String = AroundGlobeBridge.selectMessage(nil)
    @ObservationIgnored private var you: CLLocationCoordinate2D?
    @ObservationIgnored private var chromeMessage: String?
    @ObservationIgnored private var reducedMotion = false
    /// The last camera asked for or reported: where this screen was last time, else the opening globe.
    @ObservationIgnored private var camera: AroundGlobeCamera?
    /// A region asked for before the map knew its size.
    @ObservationIgnored private var pendingRegion: MKCoordinateRegion?
    /// The sheet's height at rest (peek), in points: the camera's padding keeps the globe above it.
    @ObservationIgnored private var peek: Double = 0

    @ObservationIgnored var onPlaceTapped: @MainActor (String) -> Void = { _ in }
    @ObservationIgnored var onCityTapped: @MainActor (String) -> Void = { _ in }

    init() {
        camera = AroundGlobeMemory.lastCamera
    }

    /// The zoom the camera last rested at (or was sent to).
    var currentZoom: Double? { camera?.zoom }

    /// The part of the map a camera frames, in points: the map minus the page's padding (globe.js
    /// `padding()`: under the title on top, above the sheet's peek; wide screens a margin all round).
    func frame() -> AroundFrame? {
        guard width > 0, height > 0 else { return nil }
        if wide { return AroundFrame(width: width - 96, height: height - 96) }
        return AroundFrame(width: width - 32, height: height - 56 - peek - 16)
    }

    private func regionCamera(_ region: MKCoordinateRegion) -> AroundGlobeCamera {
        if let f = frame() { return AroundGlobeBridge.camera(for: region, frame: f, wide: wide) }
        return AroundGlobeBridge.camera(for: region, width: width, height: height, wide: wide)
    }

    /// Flies the camera to show `region` in the free part of the map (under the title, above the sheet's peek).
    func flyTo(region: MKCoordinateRegion, animated: Bool = true) {
        guard width > 0, height > 0 else {
            pendingRegion = region
            camera = nil
            return
        }
        pendingRegion = nil
        flyTo(camera: regionCamera(region), animated: animated)
    }

    /// Flies to `camera` (the website's `flyTo`: speed 1.6, curve 1.4; a jump under reduced motion).
    func flyTo(camera: AroundGlobeCamera, animated: Bool = true) {
        pendingRegion = nil
        self.camera = camera
        AroundGlobeMemory.lastCamera = camera
        send(AroundGlobeBridge.flyToMessage(camera, animate: animated))
    }

    /// Brings `place`'s own pin into the free part of the map (out of a cluster, above the sheet), only if it isn't already.
    func reveal(_ place: AroundPlace) {
        send(AroundGlobeBridge.revealMessage(place))
    }

    func setSize(width: Double, height: Double) {
        self.width = width
        self.height = height
        if let pending = pendingRegion { flyTo(region: pending, animated: false) }
    }

    func setChrome(wide: Bool, peek: Double, covered: Double) {
        self.wide = wide
        self.peek = peek
        let msg = AroundGlobeBridge.chromeMessage(wide: wide, peek: peek, covered: covered)
        if msg == chromeMessage { return }
        chromeMessage = msg
        send(msg)
    }

    func setReducedMotion(_ reduced: Bool) {
        if reduced == reducedMotion { return }
        reducedMotion = reduced
        send(AroundGlobeBridge.motionMessage(reduced: reduced))
    }

    func setPlaces(_ places: [AroundPlace], now: Date) {
        let msg = AroundGlobeBridge.placesMessage(places, now: now)
        if msg == placesMessage { return }
        placesMessage = msg
        send(msg)
    }

    func select(_ id: String?, area: String?) {
        let msg = AroundGlobeBridge.selectMessage(id, area: area)
        if msg == selectMessage { return }
        selectMessage = msg
        send(msg)
    }

    func setYou(_ location: CLLocationCoordinate2D?) {
        if location?.latitude == you?.latitude && location?.longitude == you?.longitude { return }
        you = location
        send(AroundGlobeBridge.youMessage(location))
    }

    func attach(_ view: WKWebView) {
        webView = view
        ready = false
    }

    func detach(_ view: WKWebView) {
        if webView === view {
            webView = nil
            ready = false
        }
    }

    /// The page's process was killed (memory pressure): reload; the page says ready again and gets replayed.
    func pageGone() {
        ready = false
    }

    /// Handles one page event (on the main thread).
    func handle(_ event: AroundGlobeEvent) {
        switch event {
        case .ready:
            ready = true
            isUnavailable = false
            youHint = nil
            // The screen around the map first (the camera's padding depends on it), then the camera
            // the page opens on, the pins, the selection and the "you" dot.
            if let chromeMessage { send(chromeMessage) }
            send(AroundGlobeBridge.motionMessage(reduced: reducedMotion))
            var cam: AroundGlobeCamera = camera ?? AroundGlobeBridge.globeCamera(wide: wide)
            if let pending = pendingRegion, width > 0, height > 0 { cam = regionCamera(pending) }
            pendingRegion = nil
            send(AroundGlobeBridge.flyToMessage(cam, animate: false))
            if let placesMessage { send(placesMessage) }
            send(selectMessage)
            send(AroundGlobeBridge.youMessage(you))
        case .placeTapped(let id):
            onPlaceTapped(id)
        case .cameraIdle(let cam, let bounds, _):
            camera = cam
            AroundGlobeMemory.lastCamera = cam
            region = AroundGlobeBridge.region(for: cam, bounds: bounds)
        case .streets:
            break
        case .fallback:
            isUnavailable = true
        case .cityTapped(let slug):
            onCityTapped(slug)
        case .youHint(let text):
            youHint = text
        }
    }

    private func send(_ message: String) {
        guard ready, let view = webView else { return }
        view.evaluateJavaScript(AroundGlobeBridge.script(message), completionHandler: nil)
    }
}

/// The website's dark globe: a brand-mark pin per place (clustered when close; purple ring when
/// selected; the kind dot acid when live), neighbourhood rings and names, city coastlines, the
/// title, credits and scale bar, and the shopper's dot. Pins and cities come back through the
/// controller's `onPlaceTapped` / `onCityTapped`.
struct AroundGlobeView: View {
    let controller: AroundGlobeController

    private var inPreview: Bool {
        ProcessInfo.processInfo.environment["XCODE_RUNNING_FOR_PREVIEWS"] == "1"
    }

    var body: some View {
        GeometryReader { proxy in
            ZStack {
                AroundGlobeColors.space
                if inPreview {
                    AroundGlobePlaceholder()
                } else {
                    AroundGlobeWebView(controller: controller)
                }
            }
            .onAppear {
                controller.setSize(width: Double(proxy.size.width), height: Double(proxy.size.height))
            }
            .onChange(of: proxy.size) { _, size in
                controller.setSize(width: Double(size.width), height: Double(size.height))
            }
        }
        .clipped()
    }
}

/// Previews have no globe page: the globe as a dark disc with its grey rim.
private struct AroundGlobePlaceholder: View {
    var body: some View {
        GeometryReader { proxy in
            let r = min(proxy.size.width, proxy.size.height) * 0.42
            Circle()
                .fill(AroundGlobeColors.ocean)
                .overlay(Circle().stroke(AroundGlobeColors.rim, lineWidth: 1))
                .frame(width: r * 2, height: r * 2)
                .position(x: proxy.size.width / 2, y: proxy.size.height * 0.4)
        }
    }
}

private struct AroundGlobeWebView: UIViewRepresentable {
    let controller: AroundGlobeController

    func makeCoordinator() -> AroundGlobeCoordinator {
        AroundGlobeCoordinator(controller: controller)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        if let root = AroundGazetteer.bundleFolder {
            config.setURLSchemeHandler(AroundGlobeSchemeHandler(root: root), forURLScheme: AroundGlobeBridge.scheme)
        }
        config.userContentController.add(context.coordinator, name: AroundGlobeBridge.messageHandler)

        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.isOpaque = false
        view.backgroundColor = AroundGlobeColors.spaceUI
        view.underPageBackgroundColor = AroundGlobeColors.spaceUI
        view.allowsBackForwardNavigationGestures = false
        view.allowsLinkPreview = false
        view.scrollView.backgroundColor = AroundGlobeColors.spaceUI
        view.scrollView.isScrollEnabled = false
        view.scrollView.bounces = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.showsVerticalScrollIndicator = false
        view.scrollView.showsHorizontalScrollIndicator = false
        #if DEBUG
        view.isInspectable = true
        #endif
        controller.attach(view)
        view.load(URLRequest(url: AroundGlobeBridge.pageURL))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.controller = controller
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: AroundGlobeCoordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: AroundGlobeBridge.messageHandler)
        view.navigationDelegate = nil
        view.uiDelegate = nil
        let controller = coordinator.controller
        MainActor.assumeIsolated {
            controller?.detach(view)
        }
    }
}

/// The page's only way back (`webkit.messageHandlers.yardGlobe`), and the navigation guard.
final class AroundGlobeCoordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    weak var controller: AroundGlobeController?

    init(controller: AroundGlobeController) {
        self.controller = controller
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == AroundGlobeBridge.messageHandler,
              let raw = message.body as? String,
              let event = AroundGlobeBridge.parse(raw) else { return }
        let controller = self.controller
        MainActor.assumeIsolated {
            controller?.handle(event)
        }
    }

    /// The globe never navigates: only its own page loads; links and redirects go nowhere.
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        let url = navigationAction.request.url
        if url?.scheme?.lowercased() == AroundGlobeBridge.scheme, url?.host?.lowercased() == AroundGlobeBridge.host {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
        }
    }

    /// No pop-up windows.
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        let controller = self.controller
        MainActor.assumeIsolated {
            controller?.pageGone()
        }
        webView.load(URLRequest(url: AroundGlobeBridge.pageURL))
    }
}

/// Serves `yard-globe://app/<path>` from the bundle's `around/` folder, and nothing outside it.
final class AroundGlobeSchemeHandler: NSObject, WKURLSchemeHandler {
    private let root: URL

    init(root: URL) {
        self.root = root.standardizedFileURL
    }

    /// The bundled file for a page URL, or nil when it is outside the folder, missing or a folder.
    static func file(for url: URL, root: URL) -> URL? {
        var path = url.path
        if path.isEmpty || path == "/" { path = "/index.html" }
        let relative = String(path.drop(while: { $0 == "/" }))
        guard !relative.isEmpty else { return nil }
        let file = root.appendingPathComponent(relative).standardizedFileURL
        let base = root.standardizedFileURL.path.hasSuffix("/") ? root.standardizedFileURL.path : root.standardizedFileURL.path + "/"
        guard file.path.hasPrefix(base) else { return nil }
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: file.path, isDirectory: &isDirectory), !isDirectory.boolValue else { return nil }
        return file
    }

    static func mimeType(for file: URL) -> String {
        switch file.pathExtension.lowercased() {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json"
        case "woff2": return "font/woff2"
        case "woff": return "font/woff"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "txt", "md": return "text/plain; charset=utf-8"
        default: return "application/octet-stream"
        }
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        // Read synchronously (small local files), so the task is finished before it can be stopped.
        guard let file = AroundGlobeSchemeHandler.file(for: url, root: root),
              let data = try? Data(contentsOf: file) else {
            let missing = HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: [
                "Content-Type": "text/plain",
                "Content-Length": "0",
            ])
            if let missing { urlSchemeTask.didReceive(missing) }
            urlSchemeTask.didFinish()
            return
        }
        let headers: [String: String] = [
            "Content-Type": AroundGlobeSchemeHandler.mimeType(for: file),
            "Content-Length": String(data.count),
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-cache",
        ]
        guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers) else {
            urlSchemeTask.didFailWithError(URLError(.cannotParseResponse))
            return
        }
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        // Every task finishes inside start(_:), so there is nothing left to cancel.
    }
}
