import SwiftUI
import UIKit

// How screens feed the recorder: how long a piece's screen was in front, and which cards were seen.
// A screen says where it is with `.activityScreen(.shop)`; every `ProductTile` on it then counts as
// seen by itself. Studio and the Control Center never say so, so nothing there is counted.

// MARK: - Time in front

/// The seconds a piece's screen was in front, over any number of visits. Pure, unit-tested.
struct ViewClock: Sendable {
    /// Under a second isn't a look.
    static let minimum: TimeInterval = 1
    /// The server counts up to ten minutes.
    static let maxSeconds: Int = 600

    private var total: TimeInterval = 0
    private var since: TimeInterval? = nil
    private var sent: Int = 0

    init() {}

    var isRunning: Bool { since != nil }

    mutating func start(at now: TimeInterval) {
        if since == nil { since = now }
    }

    mutating func pause(at now: TimeInterval) {
        guard let since else { return }
        total += max(0, now - since)
        self.since = nil
    }

    /// The seconds so far when they are worth sending: a second or more, and more than last time.
    mutating func secondsToSend() -> Int? {
        guard total >= ViewClock.minimum else { return nil }
        let seconds = min(ViewClock.maxSeconds, Int(total.rounded()))
        guard seconds > sent else { return nil }
        sent = seconds
        return seconds
    }
}

/// Times one product screen and records the look whenever it stops being in front.
@MainActor
final class ProductViewTimer {
    private var clock = ViewClock()
    private var isFront: Bool = false
    /// The last `PersonalPicks.feedResets` this clock started over for.
    private var followedReset: Int = 0
    private let recorder: ActivityRecorder
    private let picks: PersonalPicks
    private let uptime: () -> TimeInterval

    init(
        recorder: ActivityRecorder = .shared,
        picks: PersonalPicks? = nil,
        uptime: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
    ) {
        self.recorder = recorder
        self.picks = picks ?? PersonalPicks.shared
        self.uptime = uptime
    }

    func front(_ now: Bool, productId: String?, source: ActivitySource?) {
        isFront = now
        update(productId: productId, source: source)
    }

    /// The piece arrived (nil while the screen still loads: that isn't looking at it).
    func update(productId: String?, source: ActivitySource?) {
        startOverIfReset()
        guard let productId else { return }
        let time = uptime()
        if isFront {
            clock.start(at: time)
            return
        }
        clock.pause(at: time)
        guard let seconds = clock.secondsToSend() else { return }
        recorder.record(.productView(productId, seconds: seconds, source: source))
    }

    /// Personal picks was switched, the activity cleared or someone else signed in: the seconds before
    /// that must not go with the ones after it. Also asked on every update, because a screen under
    /// another one hears of it only when it is back.
    func startOverIfReset() {
        let reset: Int = picks.feedResets
        guard reset != followedReset else { return }
        followedReset = reset
        let isRunning: Bool = clock.isRunning
        clock = ViewClock()
        if isRunning { clock.start(at: uptime()) }
    }
}

// MARK: - Cards seen

/// Which cards of one screen were half on screen for a second, once per visit. Pure, unit-tested.
struct SeenVisit: Sendable {
    /// How long half a card must be on screen.
    static let needed: TimeInterval = 1

    /// Cards half on screen now.
    private var visible: Set<String> = []
    /// Since when, while the screen is in front.
    private var since: [String: TimeInterval] = [:]
    private var counted: Set<String> = []
    private var isFront: Bool = false

    init() {}

    /// The screen appeared: everything can be seen again.
    mutating func begin() {
        counted = []
    }

    /// The screen came to the front, or something covers it. Its cards start their second again.
    mutating func front(_ now: Bool, at time: TimeInterval) {
        guard now != isFront else { return }
        isFront = now
        since = [:]
        guard now else { return }
        for id in visible { since[id] = time }
    }

    mutating func show(_ id: String, at time: TimeInterval) {
        guard visible.insert(id).inserted, isFront else { return }
        since[id] = time
    }

    mutating func hide(_ id: String) {
        visible.remove(id)
        since[id] = nil
    }

    /// The cards that have now been on screen long enough, each once.
    mutating func seen(at time: TimeInterval) -> [String] {
        let ids: [String] = since
            .filter { !counted.contains($0.key) && time - $0.value >= SeenVisit.needed }
            .map { $0.key }
            .sorted()
        counted.formUnion(ids)
        return ids
    }

    /// When the next card will have been on screen long enough; nil when none is waiting.
    func nextDue() -> TimeInterval? {
        let earliest: TimeInterval? = since.filter { !counted.contains($0.key) }.values.min()
        return earliest.map { $0 + SeenVisit.needed }
    }

    /// Whether at least half of a card is inside the screen.
    static func isHalfOnScreen(_ card: CGRect, screen: CGRect) -> Bool {
        guard card.width > 0, card.height > 0 else { return false }
        let part = card.intersection(screen)
        guard !part.isNull else { return false }
        return part.width * part.height >= card.width * card.height / 2
    }
}

/// One screen's cards, with one timer for all of them.
@MainActor
final class SeenTracker {
    let source: ActivitySource
    private var visit = SeenVisit()
    private var timer: Task<Void, Never>?
    private var screen: CGRect = .null
    private let recorder: ActivityRecorder

    init(source: ActivitySource, recorder: ActivityRecorder = .shared) {
        self.source = source
        self.recorder = recorder
    }

    func begin() {
        visit.begin()
    }

    func front(_ now: Bool) {
        visit.front(now, at: SeenTracker.now)
        schedule()
    }

    func card(_ productId: String, isVisible: Bool) {
        if isVisible {
            visit.show(productId, at: SeenTracker.now)
        } else {
            visit.hide(productId)
        }
        schedule()
    }

    func isHalfOnScreen(_ card: CGRect) -> Bool {
        if screen.isNull { screen = SeenTracker.windowBounds() }
        return SeenVisit.isHalfOnScreen(card, screen: screen)
    }

    /// One wait until the next card is due; a card that leaves first simply isn't due then.
    private func schedule() {
        guard timer == nil, let due = visit.nextDue() else { return }
        let wait = max(0.05, due - SeenTracker.now)
        timer = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            self?.collect()
        }
    }

    private func collect() {
        timer = nil
        for id in visit.seen(at: SeenTracker.now) {
            recorder.record(.seen(id, source: source))
        }
        schedule()
    }

    private static var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    /// The app is portrait and full screen on iPhone: its window is the screen.
    private static func windowBounds() -> CGRect {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.first?.coordinateSpace.bounds ?? .null
    }
}

// MARK: - Environment

private struct SeenTrackerKey: EnvironmentKey {
    static let defaultValue: SeenTracker? = nil
}

private struct IsFrontTabKey: EnvironmentKey {
    static let defaultValue: Bool = true
}

extension EnvironmentValues {
    /// The shopper screen whose cards count as seen; nil everywhere else (Studio, Control Center).
    var seenTracker: SeenTracker? {
        get { self[SeenTrackerKey.self] }
        set { self[SeenTrackerKey.self] = newValue }
    }

    /// Whether this tab is the one showing: every visited tab stays alive (`RootView`).
    var isFrontTab: Bool {
        get { self[IsFrontTabKey.self] }
        set { self[IsFrontTabKey.self] = newValue }
    }
}

// MARK: - Modifiers

/// What the root puts over every screen: its sheet, the notifications prompt, Yard Admin and "What
/// brings you to Yard?". The screen under them isn't told that it is covered, so it asks.
@MainActor
enum RootCover {
    static func isUp(router: Router?, session: SessionStore?, studio: StudioStore?) -> Bool {
        if router?.sheet != nil || AdminStore.shared.isPresented { return true }
        if YardPushCenter.shared.primingReason != nil { return true }
        guard let session, let studio else { return false }
        return studio.showsRoleChoice(session)
    }
}

/// Tells whether a screen is the one in front: on screen, in the tab showing, with the app active
/// and nothing of the root's over it (`RootCover`). The screen's own sheets count as the screen.
@MainActor
private struct FrontScreen: ViewModifier {
    let onAppear: () -> Void
    let onFront: (Bool) -> Void

    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isFrontTab) private var isFrontTab
    @Environment(Router.self) private var router: Router?
    @Environment(SessionStore.self) private var session: SessionStore?
    @Environment(StudioStore.self) private var studio: StudioStore?
    @State private var isOnScreen: Bool = false

    init(onAppear: @escaping () -> Void, onFront: @escaping (Bool) -> Void) {
        self.onAppear = onAppear
        self.onFront = onFront
    }

    private var isFront: Bool {
        guard isOnScreen, isFrontTab, scenePhase == .active else { return false }
        return !RootCover.isUp(router: router, session: session, studio: studio)
    }

    func body(content: Content) -> some View {
        content
            .onAppear {
                onAppear()
                isOnScreen = true
            }
            .onDisappear {
                isOnScreen = false
                onFront(false)
            }
            .onChange(of: isFront) { _, now in
                onFront(now)
            }
    }
}

@MainActor
private struct ActivityScreenModifier: ViewModifier {
    @State private var tracker: SeenTracker

    init(source: ActivitySource) {
        _tracker = State(initialValue: SeenTracker(source: source))
    }

    func body(content: Content) -> some View {
        content
            .environment(\.seenTracker, tracker)
            .modifier(FrontScreen(
                onAppear: { tracker.begin() },
                onFront: { now in tracker.front(now) }
            ))
    }
}

@MainActor
private struct ProductViewModifier: ViewModifier {
    let productId: String?
    let source: ActivitySource?
    @State private var timer = ProductViewTimer()

    init(productId: String?, source: ActivitySource?) {
        self.productId = productId
        self.source = source
    }

    func body(content: Content) -> some View {
        content
            .modifier(FrontScreen(
                onAppear: {},
                onFront: { now in timer.front(now, productId: productId, source: source) }
            ))
            .onChange(of: productId) { _, id in
                timer.update(productId: id, source: source)
            }
            .onChange(of: PersonalPicks.shared.feedResets) { _, _ in
                timer.startOverIfReset()
            }
    }
}

@MainActor
private struct SeenCardModifier: ViewModifier {
    let productId: String
    @Environment(\.seenTracker) private var tracker: SeenTracker?

    func body(content: Content) -> some View {
        content
            .background {
                if let tracker {
                    SeenCardProbe(productId: productId, tracker: tracker)
                }
            }
    }
}

/// Follows the card while the page scrolls and speaks up only when half of it comes or goes.
@MainActor
private struct SeenCardProbe: View {
    let productId: String
    let tracker: SeenTracker

    var body: some View {
        GeometryReader { geo in
            let isVisible = tracker.isHalfOnScreen(geo.frame(in: .global))
            Color.clear
                .onAppear { tracker.card(productId, isVisible: isVisible) }
                .onChange(of: isVisible) { _, now in
                    tracker.card(productId, isVisible: now)
                }
                .onDisappear { tracker.card(productId, isVisible: false) }
        }
        .allowsHitTesting(false)
    }
}

extension View {
    /// The shopper is on this screen: its product cards count as seen from here.
    @MainActor
    func activityScreen(_ source: ActivitySource) -> some View {
        modifier(ActivityScreenModifier(source: source))
    }

    /// Times how long this piece's screen is in front. `productId` is nil until it has loaded;
    /// `source` is where the piece was opened from.
    @MainActor
    func countsProductView(_ productId: String?, source: ActivitySource?) -> some View {
        modifier(ProductViewModifier(productId: productId, source: source))
    }

    /// Says when this screen comes to the front and when it stops being there (see `FrontScreen`).
    @MainActor
    func onFrontScreen(_ action: @escaping (Bool) -> Void) -> some View {
        modifier(FrontScreen(onAppear: {}, onFront: action))
    }

    /// A product card that counts as seen on the screens that ask for it (`activityScreen`).
    @MainActor
    func countsAsSeen(_ productId: String) -> some View {
        modifier(SeenCardModifier(productId: productId))
    }
}
