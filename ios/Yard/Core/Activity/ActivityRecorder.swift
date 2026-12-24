import Foundation
import UIKit

/// Collects what the person looks at, searches for and shares, and sends it to POST /api/activity.
///
/// - `record(_:)` returns at once: events wait in memory on a queue of their own, off the main thread.
/// - They go together ten seconds after the first one, and when the app goes to the background
///   (`flushInBackground()`), in requests of at most 50 events and 16 KB.
/// - What fails is dropped: nothing is tried again, kept on disk or written to a log.
/// - `setGate(_:)`: with Personal picks off nothing is collected; until it is known who this is and
///   whether they switched it off, events wait and nothing is sent (`PersonalPicks` decides).
/// - `drop()` empties it: sign-out, Clear my activity.
/// - A server without the call answers 404: nothing more is collected until the app starts again.
///
/// Studio and the Control Center record nothing: their screens never call this (Docs/activity.md).
final class ActivityRecorder: @unchecked Sendable {
    static let shared = ActivityRecorder(send: ActivityRecorder.request, isEnabled: !ActivityRecorder.isTestRun, gate: .held)

    enum Answer: Sendable {
        /// Kept, refused or lost on the way: either way it is over.
        case done
        /// The server doesn't have this call.
        case notThere
    }

    /// Whether what happens is collected and sent.
    enum Gate: Equatable, Sendable {
        case open
        /// Collected, and sent once it opens.
        case held
        /// Personal picks is off: not even collected.
        case shut
    }

    typealias Send = @Sendable ([ActivityEvent]) async -> Answer

    /// Seconds between the first event waiting and the request.
    static let interval: TimeInterval = 10

    private let send: Send
    private let interval: TimeInterval
    /// Everything below is only touched on this queue, in the order the calls came.
    private let queue = DispatchQueue(label: "yard.activity", qos: .utility)
    private var waiting = ActivityQueue()
    private var searches = SearchMemory()
    /// False once the server answered 404: it has nothing to send to.
    private var isEnabled: Bool
    private var gate: Gate
    /// The flush that is due; a flush in between (background) makes it do nothing.
    private var timer: Int = 0
    private var isTimerSet: Bool = false
    private var sending: Task<Void, Never>?

    init(send: @escaping Send, interval: TimeInterval = ActivityRecorder.interval, isEnabled: Bool = true, gate: Gate = .open) {
        self.send = send
        self.interval = interval
        self.isEnabled = isEnabled
        self.gate = gate
    }

    /// Shut also empties it, and stops what is on its way.
    func setGate(_ gate: Gate) {
        queue.async {
            self.gate = gate
            switch gate {
            case .open: self.startTimer()
            case .held: self.clearTimer()
            case .shut: self.empty()
            }
        }
    }

    // MARK: Recording

    func record(_ event: ActivityEvent) {
        queue.async { self.add(event) }
    }

    /// A search that was made, or whose result was opened. The same words count once in ten minutes.
    func recordSearch(_ words: String, results: Int?, categorySlug: String? = nil) {
        let now = Date()
        queue.async {
            guard self.collects, let made = self.searches.words(words, at: now) else { return }
            self.add(ActivityEvent.search(made, results: results, categorySlug: categorySlug, at: now))
        }
    }

    private var collects: Bool { isEnabled && gate != .shut }

    private func add(_ event: ActivityEvent) {
        guard collects else { return }
        waiting.add(event)
        startTimer()
    }

    private func startTimer() {
        guard gate == .open, !waiting.isEmpty, !isTimerSet else { return }
        isTimerSet = true
        let mine = timer
        queue.asyncAfter(deadline: .now() + interval) {
            guard self.isTimerSet, self.timer == mine else { return }
            self.sendWaiting(then: nil)
        }
    }

    // MARK: Sending

    /// Sends what is waiting now, unless the gate holds it. `done` runs once it is over (also when
    /// there was nothing to send).
    func flush(then done: (@Sendable () -> Void)? = nil) {
        queue.async { self.sendWaiting(then: done) }
    }

    private func sendWaiting(then done: (@Sendable () -> Void)?) {
        clearTimer()
        let batches: [[ActivityEvent]] = gate == .open ? waiting.takeBatches() : []
        guard !batches.isEmpty || sending != nil else {
            done?()
            return
        }
        let send = self.send
        // After the request before it, so a longer look never arrives before the shorter one.
        let previous = sending
        sending = Task.detached(priority: .utility) { [weak self] in
            if let previous {
                await withTaskCancellationHandler {
                    await previous.value
                } onCancel: {
                    previous.cancel()
                }
            }
            for batch in batches {
                if Task.isCancelled { break }
                if await send(batch) == .notThere {
                    self?.stop()
                    break
                }
            }
            done?()
        }
    }

    private func clearTimer() {
        timer += 1
        isTimerSet = false
    }

    /// Forgets what is waiting and what is on its way.
    func drop() {
        queue.async { self.empty() }
    }

    private func empty() {
        clearTimer()
        waiting.removeAll()
        searches.removeAll()
        sending?.cancel()
        sending = nil
    }

    /// The server doesn't have the call: nothing more is collected until the app starts again.
    func stop() {
        queue.async {
            self.isEnabled = false
            self.empty()
        }
    }

    // MARK: The app

    /// The app is going to the background: sends what is waiting, with a little time from iOS for it.
    @MainActor
    func flushInBackground() {
        let time = BackgroundTime("yard.activity")
        time.begin()
        flush {
            Task { @MainActor in time.end() }
        }
    }

    private static let request: Send = { events in
        do {
            try await APIClient.shared.send(.post, "/api/activity", body: ActivityBatch(events: events))
            return .done
        } catch {
            guard (error as? APIError)?.isNotFound == true else { return .done }
            await PersonalPicks.shared.note(error)
            return .notThere
        }
    }

    /// The unit tests run inside the app: what they draw isn't a person looking around.
    static let isTestRun: Bool = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil || NSClassFromString("XCTestCase") != nil
}

/// The seconds iOS gives an app that is leaving, given back as soon as the work is done.
@MainActor
final class BackgroundTime {
    private let name: String
    private var id: UIBackgroundTaskIdentifier = .invalid

    init(_ name: String) {
        self.name = name
    }

    func begin() {
        id = UIApplication.shared.beginBackgroundTask(withName: name) { [self] in
            // iOS calls this on the main thread, just before the time is up.
            MainActor.assumeIsolated { self.end() }
        }
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
