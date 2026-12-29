import SwiftUI
import UIKit

// Which screen is in front. Every screen the app opens by a route, a tab or one of its full-screen
// flows says when it appears and goes (`watchedScreen`, in the few places that build them all); the
// root says which part of the app is showing (`watchesScreens`). Views only report here: nothing is
// drawn and nothing is asked of a touch.

// MARK: - Where a screen is

/// The part of the app a screen is in. One of them is in front at a time.
enum ScreenPlace: Hashable, Sendable {
    case shop(AppTab)
    case studio(StudioTab)
    case admin(AdminTab)
    /// The root's sheet (sign-in…).
    case sheet
    /// A full-screen flow over a tab: Quick add, the payout account, the seller application, "What brings
    /// you to Yard?".
    case cover

    /// A higher one covers a lower one without ending the visit under it.
    var level: Int {
        switch self {
        case .shop, .studio: return 0
        case .cover: return 1
        case .sheet: return 2
        case .admin: return 3
        }
    }
}

/// What the root knows: the part of the app showing, how many screens are pushed there, and whether
/// the app itself is in front.
struct ScreenStage: Equatable, Sendable {
    enum Phase: Equatable, Sendable {
        case front
        /// Control Centre, a call, the app switcher: the visit goes on after it.
        case paused
        case away
    }

    /// Nil while something that isn't a screen covers it all (the notifications prompt).
    var place: ScreenPlace?
    var depth: Int
    var phase: Phase
}

/// One screen for as long as it exists.
@MainActor
final class ScreenSlot {
    let screen: QualityScreen
    let isRoot: Bool
    fileprivate(set) var place: ScreenPlace?
    fileprivate(set) var isOnScreen: Bool = false
    /// It was popped and only slides away.
    fileprivate var isLeaving: Bool = false
    fileprivate var placeholders: Set<UUID> = []

    private static var last: Int = 0

    init(path: String, isRoot: Bool) {
        ScreenSlot.last += 1
        self.screen = QualityScreen(id: ScreenSlot.last, path: path)
        self.isRoot = isRoot
    }
}

// MARK: - The watch

@MainActor
final class ScreenWatch {
    static let shared = ScreenWatch()

    private let recorder: QualityRecorder
    private let uptime: () -> TimeInterval
    private var stage = ScreenStage(place: nil, depth: 0, phase: .away)
    private(set) var shown: [ScreenSlot] = []
    /// What the recorder was told last.
    private var told: Told = .away
    private var height: CGFloat = 0

    private enum Told: Equatable {
        case front(Int)
        case nothing
        case away
    }

    init(recorder: QualityRecorder = .shared, uptime: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }) {
        self.recorder = recorder
        self.uptime = uptime
    }

    // MARK: Screens

    func appeared(_ slot: ScreenSlot, in place: ScreenPlace) {
        slot.place = place
        slot.isOnScreen = true
        slot.isLeaving = false
        if !shown.contains(where: { $0 === slot }) { shown.append(slot) }
        update()
    }

    func disappeared(_ slot: ScreenSlot) {
        slot.isOnScreen = false
        slot.placeholders = []
        shown.removeAll { $0 === slot }
        recorder.forgetPlaceholders(on: slot.screen)
        update()
    }

    func stageChanged(to now: ScreenStage) {
        // Popped: from here on the screen under it is the one in front, not when the slide is over.
        if let place = now.place, place == stage.place, now.depth < stage.depth {
            top(in: place, depth: stage.depth)?.isLeaving = true
        }
        stage = now
        update()
    }

    /// The site path of the screen in front, nil under something that isn't a screen.
    var frontPath: String? { front?.screen.path }

    private var front: ScreenSlot? {
        guard let place = stage.place else { return nil }
        if place.level < ScreenPlace.cover.level, let cover = top(in: .cover, depth: 1) { return cover }
        return top(in: place, depth: stage.depth)
    }

    /// The tab's own screen, or the last one pushed. While one slides away or in, both are on screen.
    private func top(in place: ScreenPlace, depth: Int) -> ScreenSlot? {
        shown
            .filter { $0.place == place && $0.isRoot == (depth == 0) && !$0.isLeaving }
            .max { $0.screen.id < $1.screen.id }
    }

    private func update() {
        let slot: ScreenSlot? = stage.phase == .front ? front : nil
        let now: Told = stage.phase == .away ? .away : (slot.map { Told.front($0.screen.id) } ?? .nothing)
        guard now != told else { return }
        told = now
        if now == .away {
            recorder.leave(at: uptime())
        } else {
            recorder.front(slot?.screen, level: slot?.place?.level ?? 0, at: uptime())
        }
    }

    // MARK: Placeholders

    /// `top` is how far down the screen the placeholder starts: one below the bottom edge (the rail
    /// under a product) keeps nobody waiting.
    func placeholder(_ id: UUID, on slot: ScreenSlot, top: CGFloat) {
        if height == 0 { height = SeenTracker.windowBounds().height }
        guard height == 0 || top < height, slot.placeholders.insert(id).inserted else { return }
        recorder.placeholder(id, on: slot.screen, isShown: true, at: uptime())
    }

    func placeholderGone(_ id: UUID, on slot: ScreenSlot) {
        guard slot.placeholders.remove(id) != nil else { return }
        let time: TimeInterval = uptime()
        // A turn later it is known whether the content came, or the whole screen went.
        Task { @MainActor in
            guard slot.isOnScreen else { return }
            self.recorder.placeholder(id, on: slot.screen, isShown: false, at: time)
        }
    }
}

// MARK: - Environment

private struct ScreenPlaceKey: EnvironmentKey {
    static let defaultValue: ScreenPlace? = nil
}

private struct ScreenSlotKey: EnvironmentKey {
    static let defaultValue: ScreenSlot? = nil
}

extension EnvironmentValues {
    /// The part of the app this is in; set on each tab's stack and on the root's sheet.
    var screenPlace: ScreenPlace? {
        get { self[ScreenPlaceKey.self] }
        set { self[ScreenPlaceKey.self] = newValue }
    }

    /// The screen this is on; nil for what isn't part of one.
    var screenSlot: ScreenSlot? {
        get { self[ScreenSlotKey.self] }
        set { self[ScreenSlotKey.self] = newValue }
    }
}

// MARK: - Modifiers

/// The screen's own coordinates, for how far down a placeholder starts.
private let screenSpace = "yard.screen"

@MainActor
private struct WatchedScreenModifier: ViewModifier {
    let place: ScreenPlace?
    @Environment(\.screenPlace) private var placeHere: ScreenPlace?
    @State private var slot: ScreenSlot

    init(path: String, isRoot: Bool, place: ScreenPlace?) {
        self.place = place
        _slot = State(initialValue: ScreenSlot(path: path, isRoot: isRoot))
    }

    func body(content: Content) -> some View {
        content
            .environment(\.screenSlot, slot)
            .coordinateSpace(name: screenSpace)
            .onAppear {
                guard let place = place ?? placeHere else { return }
                ScreenWatch.shared.appeared(slot, in: place)
            }
            .onDisappear { ScreenWatch.shared.disappeared(slot) }
    }
}

@MainActor
private struct PlaceholderModifier: ViewModifier {
    @Environment(\.screenSlot) private var slot: ScreenSlot?

    func body(content: Content) -> some View {
        content
            .background {
                if let slot {
                    PlaceholderProbe(slot: slot)
                }
            }
    }
}

@MainActor
private struct PlaceholderProbe: View {
    let slot: ScreenSlot
    @State private var id = UUID()

    var body: some View {
        GeometryReader { geo in
            let top: CGFloat = geo.frame(in: .named(screenSpace)).minY
            Color.clear
                .onAppear { ScreenWatch.shared.placeholder(id, on: slot, top: top) }
                .onDisappear { ScreenWatch.shared.placeholderGone(id, on: slot) }
        }
        .allowsHitTesting(false)
    }
}

/// What the root knows about what is showing (the same covers as `RootCover`).
@MainActor
private struct ScreenStageModifier: ViewModifier {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(Router.self) private var router
    @Environment(StudioStore.self) private var studio

    private var phase: ScreenStage.Phase {
        switch scenePhase {
        case .active: return .front
        case .background: return .away
        default: return .paused
        }
    }

    private var stage: ScreenStage {
        let admin = AdminStore.shared
        if admin.isPresented {
            return ScreenStage(place: .admin(admin.selectedTab), depth: admin.depth, phase: phase)
        }
        if router.sheet != nil {
            return ScreenStage(place: .sheet, depth: 1, phase: phase)
        }
        if YardPushCenter.shared.primingReason != nil {
            return ScreenStage(place: nil, depth: 0, phase: phase)
        }
        if studio.isInStudio {
            return ScreenStage(place: .studio(studio.selectedTab), depth: studio.depth, phase: phase)
        }
        return ScreenStage(place: .shop(router.selectedTab), depth: router.depth, phase: phase)
    }

    func body(content: Content) -> some View {
        content.onChange(of: stage, initial: true) { _, now in
            ScreenWatch.shared.stageChanged(to: now)
        }
    }
}

extension View {
    /// A screen of the app, as the website's `path` for it. `isRoot`: a tab's own screen. `place` only
    /// for the flows that belong to no tab; the others are where their stack is (`screenPlace`).
    @MainActor
    func watchedScreen(_ path: String, isRoot: Bool = false, in place: ScreenPlace? = nil) -> some View {
        modifier(WatchedScreenModifier(path: path, isRoot: isRoot, place: place))
    }

    /// Something shown in place of content that is still loading: the screen isn't there yet.
    @MainActor
    func countsAsPlaceholder() -> some View {
        modifier(PlaceholderModifier())
    }

    /// Once, at the root, inside the router's and Studio's environment.
    @MainActor
    func watchesScreens() -> some View {
        modifier(ScreenStageModifier())
    }
}
