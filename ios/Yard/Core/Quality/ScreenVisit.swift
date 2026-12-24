import Foundation

// One visit to one screen: how long until its content was there, how long it was in front and what
// went wrong. No clock and no view in here: the times are handed in, so all of it is unit-tested.
// Everything below is only touched on the recorder's queue (or in a test).

/// What is known about a screen's content, for as long as the screen exists.
final class ScreenContent: @unchecked Sendable {
    /// The placeholders showing now (`countsAsPlaceholder()`).
    var placeholders: Set<UUID> = []
    /// It has been there: coming back to the screen isn't opening it again.
    var wasThere: Bool = false

    init() {}
}

/// One screen as the recorder knows it. Screens opened later have a higher `id`.
struct QualityScreen: Sendable {
    let id: Int
    let path: String
    let content: ScreenContent

    init(id: Int, path: String, content: ScreenContent = ScreenContent()) {
        self.id = id
        self.path = path
        self.content = content
    }
}

final class ScreenVisit: @unchecked Sendable {
    /// Content is there once no placeholder has shown for this long: one part often loads after another.
    static let settle: TimeInterval = 0.5
    /// Longer than this until the content is there is slow.
    static let slow: TimeInterval = 4
    /// Nobody sees a screen for less than this: it only passed by while another one was opened.
    static let shortest: TimeInterval = 0.1
    static let maxSeconds: Int = 3600
    static let maxMs: Int = 120_000
    /// Different problems told for one visit.
    static let maxProblems: Int = 10

    let screen: QualityScreen
    /// What a visit lies on: a sheet's visit ends without ending the one under it.
    let level: Int
    private var total: TimeInterval = 0
    private var since: TimeInterval?
    /// The seconds in front when the last placeholder went; nil while one is showing.
    private var clearFrom: TimeInterval?
    /// Until its content has been there.
    private var isOpening: Bool
    private(set) var ms: Int?
    private(set) var isOver: Bool = false
    private var bad: [QualityKind] = []
    private var told: Set<QualityProblem> = []

    init(screen: QualityScreen, level: Int) {
        self.screen = screen
        self.level = level
        self.isOpening = !screen.content.wasThere
    }

    /// Its content took longer than `slow`, or they left after waiting that long.
    var isSlow: Bool { (ms ?? 0) > ScreenVisit.milliseconds(ScreenVisit.slow) }

    // MARK: Time in front

    func start(at now: TimeInterval) {
        guard since == nil, !isOver else { return }
        since = now
        look(at: now)
    }

    func pause(at now: TimeInterval) {
        total = inFront(at: now)
        since = nil
    }

    private func inFront(at now: TimeInterval) -> TimeInterval {
        guard let since else { return total }
        return total + max(0, now - since)
    }

    // MARK: Content

    /// Whether the content is there by now. Asked whenever a placeholder comes or goes.
    func look(at now: TimeInterval) {
        guard isOpening else { return }
        let time: TimeInterval = inFront(at: now)
        if let clearFrom, time - clearFrom >= ScreenVisit.settle {
            contentWasThere(after: clearFrom)
        } else if !screen.content.placeholders.isEmpty {
            clearFrom = nil
        } else if clearFrom == nil {
            clearFrom = time
        }
    }

    private func contentWasThere(after seconds: TimeInterval) {
        isOpening = false
        screen.content.wasThere = true
        ms = min(ScreenVisit.maxMs, ScreenVisit.milliseconds(seconds))
    }

    private static func milliseconds(_ seconds: TimeInterval) -> Int {
        Int((seconds * 1000).rounded())
    }

    // MARK: Problems

    /// Whether this problem is still to be told: each one once, and not too many a visit.
    func takes(_ problem: QualityProblem) -> Bool {
        if !isOver, !bad.contains(problem.kind) { bad.append(problem.kind) }
        guard told.count < ScreenVisit.maxProblems else { return false }
        return told.insert(problem).inserted
    }

    // MARK: The end

    /// They left. Whoever waited longer than `slow` for content that never came waited that long.
    func end(at now: TimeInterval) {
        pause(at: now)
        guard isOpening else { return }
        if let clearFrom {
            contentWasThere(after: clearFrom)
        } else if total > ScreenVisit.slow {
            ms = min(ScreenVisit.maxMs, ScreenVisit.milliseconds(total))
        }
    }

    /// What is sent about it, once; nil when the screen was never really in front.
    func close() -> QualityVisit? {
        guard !isOver else { return nil }
        isOver = true
        guard total >= ScreenVisit.shortest || !bad.isEmpty else { return nil }
        return QualityVisit(path: screen.path, ms: ms, seconds: min(ScreenVisit.maxSeconds, Int(total.rounded())), bad: bad)
    }
}

/// The visits that aren't over: the one in front, and under it the ones it only covers.
struct ScreenVisits {
    private(set) var pile: [ScreenVisit] = []

    init() {}

    /// The visit in front, or the last one while nothing is (a prompt, Control Centre).
    var current: ScreenVisit? { pile.last }

    func visit(to screen: QualityScreen) -> ScreenVisit? {
        pile.first { $0.screen.id == screen.id }
    }

    /// `screen` is in front from now on; nil: nothing is, for the moment. Returns the visits that are
    /// over: a screen beside another one ends it, a sheet or a cover leaves what is under it waiting.
    mutating func front(_ screen: QualityScreen?, level: Int, at now: TimeInterval) -> [ScreenVisit] {
        guard let screen else {
            pile.last?.pause(at: now)
            return []
        }
        if let current, current.screen.id == screen.id {
            current.start(at: now)
            return []
        }
        pile.last?.pause(at: now)
        let over: [ScreenVisit] = pile.filter { $0.level >= level && $0.screen.id != screen.id }
        for visit in over { visit.end(at: now) }
        pile.removeAll { visit in over.contains { $0 === visit } }
        if visit(to: screen) == nil { pile.append(ScreenVisit(screen: screen, level: level)) }
        pile.last?.start(at: now)
        return over
    }

    /// The app is no longer in front: every visit is over.
    mutating func leave(at now: TimeInterval) -> [ScreenVisit] {
        let over: [ScreenVisit] = pile
        for visit in over { visit.end(at: now) }
        pile = []
        return over
    }
}
