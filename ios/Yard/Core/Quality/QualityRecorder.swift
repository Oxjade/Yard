import Foundation
import MetricKit
import Network

/// Notices by itself where people run into trouble, and sends it to POST /api/quality: every visit to
/// a screen, and what failed, was slow, froze or broke on it. It names no one and chooses nothing for
/// anyone, so it also runs with Personal picks off (Docs/quality.md).
///
/// - Every call returns at once: it is worked out on a queue of its own, off the main thread.
/// - What waits goes about every ten seconds, just after a screen is left, and when the app goes to the
///   background (`flushInBackground()`), in requests of at most 20 visits, 20 problems and 8 KB.
/// - What fails is dropped: nothing is tried again, and nothing is written to a log.
/// - On disk are only the current screen's path and a crash (`QualityNotes`), for the next start.
/// - A server without the call answers 404: nothing more is collected until the app starts again.
final class QualityRecorder: @unchecked Sendable {
    static let shared = QualityRecorder(send: QualityRecorder.request, isEnabled: !ActivityRecorder.isTestRun, notes: QualityNotes.standard)

    enum Answer: Sendable {
        /// Kept or refused: either way it is over.
        case done
        /// It never arrived.
        case lost
        /// The server doesn't have this call.
        case notThere
    }

    typealias Send = @Sendable (QualityBatch) async -> Answer

    /// Seconds between two requests.
    static let interval: TimeInterval = 10
    /// One request that takes longer than this is slow.
    static let slowRequest: TimeInterval = 8
    static let maxProblemsPerHour: Int = 50
    /// What may wait at once: far more than ten seconds of anything.
    private static let maxWaiting: Int = 100

    private let app: String
    private let send: Send
    private let interval: TimeInterval
    private let notes: QualityNotes?
    /// Everything below is only touched on this queue, in the order the calls came.
    private let queue = DispatchQueue(label: "yard.quality", qos: .utility)
    /// False once the server answered 404: it has nothing to send to.
    private var isEnabled: Bool
    private var screens = ScreenVisits()
    private var visits: [QualityVisit] = []
    private var problems: [QualityProblem] = []
    /// When each problem of the last hour was told.
    private var told: [TimeInterval] = []
    private var isOnline: Bool = true
    /// How often the app has left the front: a request cut off by that isn't anyone's problem.
    private var trips: Int = 0
    /// The path noted on disk.
    private var noted: String?
    /// When the waiting things go, and which timer does it.
    private var due: TimeInterval?
    private var timer: Int = 0
    private var lastSent: TimeInterval = QualityRecorder.now
    private var sending: Task<Void, Never>?
    /// The screen that was in front when the app last died, if it did, and whether that crash was
    /// told already.
    private var lastScreen: ScreenNote?
    private var toldCrash: Bool = false
    /// Kept alive here; set once, at the start.
    private var monitor: NWPathMonitor?
    private var diagnostics: QualityDiagnostics?

    init(
        send: @escaping Send,
        interval: TimeInterval = QualityRecorder.interval,
        isEnabled: Bool = true,
        app: String = QualityWords.thisApp,
        notes: QualityNotes? = nil
    ) {
        self.send = send
        self.interval = interval
        self.isEnabled = isEnabled
        self.app = app
        self.notes = notes
    }

    static var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    // MARK: Screens

    /// `screen` is in front from now on; nil: nothing is, for the moment (`ScreenWatch` decides).
    func front(_ screen: QualityScreen?, level: Int = 0, at time: TimeInterval = QualityRecorder.now) {
        queue.async {
            guard self.isEnabled else { return }
            self.finish(self.screens.front(screen, level: level, at: time, takeBack: self.takeBack), at: time)
            if let screen { self.note(screen.path) }
        }
    }

    /// The app is no longer in front: every visit is over.
    func leave(at time: TimeInterval = QualityRecorder.now) {
        queue.async {
            self.trips += 1
            self.finish(self.screens.leave(at: time), at: time)
            self.noted = nil
            self.notes?.removeScreen()
        }
    }

    /// A placeholder on `screen` came or went.
    func placeholder(_ id: UUID, on screen: QualityScreen, isShown: Bool, at time: TimeInterval = QualityRecorder.now) {
        queue.async {
            if isShown {
                screen.content.placeholders.insert(id)
            } else {
                screen.content.placeholders.remove(id)
            }
            guard let visit = self.screens.visit(to: screen) else { return }
            self.look(at: visit, time)
            guard !isShown else { return }
            // Slow is told when the content is finally there, not only when they leave.
            self.queue.asyncAfter(deadline: .now() + ScreenVisit.settle) {
                self.look(at: visit, time + ScreenVisit.settle)
            }
        }
    }

    /// `screen` left the display: whatever still loads on it says so again when it is back.
    func forgetPlaceholders(on screen: QualityScreen) {
        queue.async { screen.content.placeholders = [] }
    }

    private func look(at visit: ScreenVisit, _ time: TimeInterval) {
        guard isEnabled, !visit.isOver else { return }
        visit.look(at: time)
        if visit.isSlow { tell(.slow, code: "screen", on: visit, at: time) }
    }

    private func finish(_ over: [ScreenVisit], at time: TimeInterval) {
        for visit in over {
            if visit.isSlow { tell(.slow, code: "screen", on: visit, at: time) }
            guard let line = visit.close(), isEnabled, visits.count < QualityRecorder.maxWaiting else { continue }
            visits.append(line)
            // Not at once: they can be back on it, and then the visit goes on.
            sendBy(max(lastSent + interval, QualityRecorder.now + ScreenVisit.passing))
        }
    }

    /// The visit of the last line isn't over after all; false when the line was sent already.
    private func takeBack(_ line: QualityVisit) -> Bool {
        guard visits.last == line else { return false }
        visits.removeLast()
        return true
    }

    private func note(_ path: String) {
        guard noted != path else { return }
        noted = path
        notes?.write(ScreenNote(app: app, path: path))
    }

    // MARK: Problems

    /// A request starts: tell what is returned how it ended. Nil for the app's own background senders.
    func watch(_ request: URLRequest, at time: TimeInterval = QualityRecorder.now) -> QualityRequest? {
        guard let path = request.url?.path, !QualityRequest.isBackground(path),
              let api = QualityWords.api(method: request.httpMethod ?? "GET", path: path) else { return nil }
        let watched = QualityRequest(api: api, recorder: self, at: time)
        queue.async {
            watched.visit = self.screens.current
            watched.trip = self.trips
        }
        return watched
    }

    fileprivate func ended(_ request: QualityRequest, how end: QualityRequest.End, at time: TimeInterval) {
        queue.async {
            // Started with no screen in front: nobody was waiting for it.
            guard let visit = request.visit else { return }
            let wasInFront: Bool = request.trip == self.trips
            switch end {
            case .answered(let status):
                if let code = QualityRequest.code(status: status) {
                    self.tell(.failed, code: code, api: request.api, on: visit, at: time)
                } else if wasInFront, time - request.started > QualityRecorder.slowRequest {
                    self.tell(.slow, code: "request", api: request.api, on: visit, at: time)
                }
            case .unanswered(let code):
                guard wasInFront, self.isOnline else { return }
                self.tell(.failed, code: code, api: request.api, on: visit, at: time)
            }
        }
    }

    /// A photo that should be there couldn't be loaded.
    func photoFailed(_ error: Error, at time: TimeInterval = QualityRecorder.now) {
        // A connection that was cut (the app slept) says nothing about the photo.
        guard QualityRequest.code(for: error) != nil, (error as? URLError)?.code != .networkConnectionLost else { return }
        queue.async {
            guard self.isOnline, let visit = self.screens.current else { return }
            self.tell(.photo, code: nil, on: visit, at: time)
        }
    }

    private func tell(_ kind: QualityKind, code: String?, api: String? = nil, on visit: ScreenVisit, at time: TimeInterval) {
        let problem = QualityProblem(kind: kind, path: visit.screen.path, code: code, api: api)
        guard isEnabled, visit.takes(problem) else { return }
        add(problem, at: time)
    }

    private func add(_ problem: QualityProblem, at time: TimeInterval) {
        guard takesOneMore(at: time) else { return }
        problems.append(problem)
        sendBy(QualityRecorder.now + interval)
    }

    private func takesOneMore(at time: TimeInterval) -> Bool {
        told.removeAll { time - $0 >= 3600 }
        guard told.count < QualityRecorder.maxProblemsPerHour else { return false }
        told.append(time)
        return true
    }

    /// What the phone says about the connection (always online until it has said something).
    func setOnline(_ isOnline: Bool) {
        queue.async { self.isOnline = isOnline }
    }

    // MARK: Crashes and freezes

    /// The last run's crash and screen, read before anything of this run is noted.
    func readNotes() {
        queue.async {
            guard self.isEnabled, let notes = self.notes else { return }
            self.lastScreen = notes.screen()
            notes.removeScreen()
            guard let crash = notes.crash() else { return }
            self.toldCrash = true
            let problem = QualityProblem(
                kind: .crash,
                path: crash.path ?? QualityPath.unknown,
                code: crash.code,
                message: crash.message,
                place: crash.place,
                killed: crash.path != nil
            )
            self.transmit([QualityBatch(app: crash.app, visits: [], problems: [problem])]) { answer in
                if answer == .done { notes.removeCrash() }
            }
        }
    }

    /// What iOS itself kept about crashes and freezes (`QualityDiagnostics`). It doesn't know the
    /// screen: a single crash of the version that died last time was on the screen noted then.
    func tell(crashes: [CrashReport], freezes: [FreezeReport], at time: TimeInterval = QualityRecorder.now) {
        queue.async {
            guard self.isEnabled else { return }
            // An Objective-C exception was told by the note `CrashWatch` left, with more in it.
            let news: [CrashReport] = crashes.filter { !$0.isException && !(self.toldCrash && $0.code == "sigabrt") }
            for crash in news {
                let path: String? = news.count == 1 && self.lastScreen?.app == crash.app ? self.lastScreen?.path : nil
                if path != nil { self.lastScreen = nil }
                self.tellNow(QualityProblem(kind: .crash, path: path ?? QualityPath.unknown, code: crash.code, place: crash.place, killed: path != nil), app: crash.app, at: time)
            }
            for freeze in Set(freezes) {
                self.tellNow(QualityProblem(kind: .frozen, path: QualityPath.unknown, place: freeze.place), app: freeze.app, at: time)
            }
        }
    }

    /// On its own: it can be from an older version than what else is waiting.
    private func tellNow(_ problem: QualityProblem, app: String, at time: TimeInterval) {
        guard takesOneMore(at: time) else { return }
        transmit([QualityBatch(app: app, visits: [], problems: [problem])], then: nil)
    }

    // MARK: Sending

    /// Sends what is waiting at `time`, or sooner when that was the plan already.
    private func sendBy(_ time: TimeInterval) {
        if let due, due <= time { return }
        due = time
        timer += 1
        let mine: Int = timer
        queue.asyncAfter(deadline: .now() + max(0, time - QualityRecorder.now)) {
            guard self.due != nil, self.timer == mine else { return }
            self.sendWaiting(then: nil)
        }
    }

    /// Sends what is waiting now. `done` runs once it is over (also when there was nothing to send).
    func flush(then done: (@Sendable () -> Void)? = nil) {
        queue.async { self.sendWaiting(then: done) }
    }

    private func sendWaiting(then done: (@Sendable () -> Void)?) {
        due = nil
        let batches: [QualityBatch] = QualityBatch.batches(app: app, visits: visits, problems: problems)
        visits = []
        problems = []
        guard !batches.isEmpty || sending != nil else {
            done?()
            return
        }
        if !batches.isEmpty { lastSent = QualityRecorder.now }
        transmit(batches) { _ in done?() }
    }

    private func transmit(_ batches: [QualityBatch], then done: (@Sendable (Answer) -> Void)?) {
        let send = self.send
        let previous = sending
        sending = Task.detached(priority: .utility) { [weak self] in
            if let previous { await previous.value }
            var answer: Answer = .done
            for batch in batches {
                if Task.isCancelled {
                    answer = .lost
                    break
                }
                answer = await send(batch)
                if answer == .notThere { self?.stop() }
                if answer != .done { break }
            }
            done?(answer)
        }
    }

    /// The server doesn't have the call: nothing more is collected until the app starts again.
    func stop() {
        queue.async {
            self.isEnabled = false
            self.visits = []
            self.problems = []
            self.due = nil
            self.sending?.cancel()
            self.sending = nil
        }
    }

    private static let request: Send = { batch in
        do {
            try await APIClient.shared.send(.post, "/api/quality", body: batch)
            return .done
        } catch {
            guard let answer = error as? APIError, answer.status > 0 else { return .lost }
            return answer.isNotFound ? .notThere : .done
        }
    }

    // MARK: The app

    /// Once, when the app starts.
    @MainActor
    func start() {
        guard !ActivityRecorder.isTestRun, diagnostics == nil, let notes else { return }
        CrashWatch.install(notes: notes)
        readNotes()
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            self?.setOnline(path.status == .satisfied)
        }
        monitor.start(queue: queue)
        self.monitor = monitor
        let diagnostics = QualityDiagnostics(recorder: self)
        self.diagnostics = diagnostics
        MXMetricManager.shared.add(diagnostics)
    }

    /// The app is going to the background: sends what is waiting, with a little time from iOS for it.
    @MainActor
    func flushInBackground() {
        let time = BackgroundTime("yard.quality")
        time.begin()
        flush {
            Task { @MainActor in time.end() }
        }
    }
}

// MARK: - One request

/// One request to Yard on its way, and the visit it was made on.
final class QualityRequest: @unchecked Sendable {
    enum End: Sendable {
        /// The server answered, whatever it said.
        case answered(status: Int)
        /// No answer came: `timeout` or `network`.
        case unanswered(code: String)
    }

    let api: String
    let started: TimeInterval
    private let recorder: QualityRecorder
    /// Only touched on the recorder's queue.
    fileprivate var visit: ScreenVisit?
    fileprivate var trip: Int = 0

    fileprivate init(api: String, recorder: QualityRecorder, at time: TimeInterval) {
        self.api = api
        self.recorder = recorder
        self.started = time
    }

    func answered(_ response: URLResponse, at time: TimeInterval = QualityRecorder.now) {
        guard let http = response as? HTTPURLResponse else { return }
        recorder.ended(self, how: .answered(status: http.statusCode), at: time)
    }

    func failed(_ error: Error, at time: TimeInterval = QualityRecorder.now) {
        guard let code = QualityRequest.code(for: error) else { return }
        recorder.ended(self, how: .unanswered(code: code), at: time)
    }

    /// What reports by itself, live streams, and the app's own security check (`AppAttest`), which the
    /// app goes on without when it fails: nobody notices those.
    static func isBackground(_ path: String) -> Bool {
        let parts: [Substring] = path.split(separator: "/")
        guard parts.count > 1, parts[0] == "api" else { return false }
        if parts.count > 2, parts[1] == "app", parts[2] == "attest" { return true }
        return ["quality", "activity", "funnel", "signals", "realtime"].contains(String(parts[1]))
    }

    /// The code for an answer that is a fault. The others (not signed in, not found, not allowed, sold
    /// out) say something normal.
    static func code(status: Int) -> String? {
        switch status {
        case 408, 429, 500...599: return "http_\(status)"
        default: return nil
        }
    }

    /// The code for no answer at all; nil when it was cancelled or the phone is offline.
    static func code(for error: Error) -> String? {
        if error is CancellationError { return nil }
        guard let urlError = error as? URLError else { return "network" }
        switch urlError.code {
        case .cancelled, .userCancelledAuthentication, .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff, .callIsActive:
            return nil
        case .timedOut:
            return "timeout"
        default:
            return "network"
        }
    }
}
