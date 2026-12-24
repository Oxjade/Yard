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
    /// In front for less than this, a screen was only passed on the way to another. Whoever is back on the
    /// one before it within this time never left it.
    static let passing: TimeInterval = 0.3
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
    /// What there is to send about it, once it is over; nil when it was only passed.
    private(set) var line: QualityVisit?
    private var bad: [QualityKind] = []
    private var told: Set<QualityProblem> = []

    init(screen: QualityScreen, level: Int) {
        self.screen = screen
        self.level = level
        self.isOpening = !screen.content.wasThere
    }

    /// Its content took longer than `slow`, or they left after waiting that long.
    var isSlow: Bool { (ms ?? 0) > ScreenVisit.milliseconds(ScreenVisit.slow) }

    /// Nobody looked at it for so short a time, and nothing went wrong on it.
    var wasOnlyPassed: Bool { total < ScreenVisit.passing && bad.isEmpty }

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
        if !bad.contains(problem.kind) { bad.append(problem.kind) }
        guard told.count < ScreenVisit.maxProblems else { return false }
        return told.insert(problem).inserted
    }

    // MARK: The end

    /// They left. Whoever waited longer than `slow` for content that never came waited that long.
    func end(at now: TimeInterval) {
        pause(at: now)
        // Passing a screen isn't opening it: that is still to come.
        guard isOpening, !wasOnlyPassed else { return }
        if let clearFrom {
            contentWasThere(after: clearFrom)
        } else if total > ScreenVisit.slow {
            ms = min(ScreenVisit.maxMs, ScreenVisit.milliseconds(total))
        }
    }

    /// What is sent about it, once; nil when the screen was only passed.
    func close() -> QualityVisit? {
        guard !isOver else { return nil }
        isOver = true
        guard !wasOnlyPassed else { return nil }
        line = QualityVisit(path: screen.path, ms: ms, seconds: min(ScreenVisit.maxSeconds, Int(total.rounded())), bad: bad)
        return line
    }

    /// They only passed another screen and are back: it isn't over after all.
    fileprivate func goOn() {
        isOver = false
        line = nil
    }
}

/// The visits that aren't over: the one in front, and under it the ones it only covers.
struct ScreenVisits {
    private(set) var pile: [ScreenVisit] = []
    /// The last visit that ended, and when: they can be back before it counts as left.
    private var left: (visit: ScreenVisit, at: TimeInterval)?

    init() {}

    /// The visit in front, or the last one while nothing is (a prompt, Control Centre).
    var current: ScreenVisit? { pile.last }

    func visit(to screen: QualityScreen) -> ScreenVisit? {
        pile.first { $0.screen.id == screen.id }
    }

    /// `screen` is in front from now on; nil: nothing is, for the moment. Returns the visits that are
    /// over: a screen beside another one ends it, a sheet or a cover leaves what is under it waiting.
    /// `takeBack` gives back the line of a visit that goes on after all; false: it was sent already.
    mutating func front(
        _ screen: QualityScreen?,
        level: Int,
        at now: TimeInterval,
        takeBack: (QualityVisit) -> Bool = { _ in true }
    ) -> [ScreenVisit] {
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
        if let last = over.last(where: { !$0.wasOnlyPassed }) { left = (visit: last, at: now) }
        if visit(to: screen) == nil {
            pile.append(backAgain(on: screen, at: now, takeBack: takeBack) ?? ScreenVisit(screen: screen, level: level))
        }
        pile.last?.start(at: now)
        return over
    }

    /// The visit that ended a moment ago, when they only passed another screen since (a fast switch and
    /// back): it goes on as if they hadn't.
    private mutating func backAgain(on screen: QualityScreen, at now: TimeInterval, takeBack: (QualityVisit) -> Bool) -> ScreenVisit? {
        guard let (visit, end) = left, visit.screen.id == screen.id, now - end < ScreenVisit.passing else { return nil }
        left = nil
        guard let line = visit.line, takeBack(line) else { return nil }
        visit.goOn()
        return visit
    }

    /// The app is no longer in front: every visit is over.
    mutating func leave(at now: TimeInterval) -> [ScreenVisit] {
        let over: [ScreenVisit] = pile
        for visit in over { visit.end(at: now) }
        pile = []
        left = nil
        return over
    }
}
