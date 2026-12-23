import Foundation
import Observation

/// What this run of the app knows about the person's own picks: the pieces they said aren't for them
/// (gone from the lists on screen at once), and when For you must start over.
///
/// In memory only: from the next request on, the server leaves those pieces out by itself.
@Observable
@MainActor
final class PersonalPicks {
    static let shared = PersonalPicks()

    /// Pieces marked "Not for me", and when.
    private(set) var hidden: [String: Date] = [:]
    /// Bumped when Home's For you must load again with a new seed.
    private(set) var feedResets: Int = 0
    /// False once the server answered 404 to an activity call (an older server): the buttons and the
    /// Settings rows stay away until the app starts again.
    private(set) var isSupported: Bool = true

    @ObservationIgnored private let recorder: ActivityRecorder

    init(recorder: ActivityRecorder = .shared) {
        self.recorder = recorder
    }

    // MARK: Pieces

    func hide(_ productId: String, at date: Date = Date()) {
        hidden[productId] = date
    }

    func unhide(_ productId: String) {
        hidden[productId] = nil
    }

    /// `products` without the pieces marked "Not for me" after the list was loaded; a list loaded
    /// later shows what the server sent. Without a date: whenever they were marked (Home, the
    /// pieces picked for this person on a product's screen).
    func visible(_ products: [Product], loadedAt: Date = .distantPast) -> [Product] {
        guard !hidden.isEmpty else { return products }
        return products.filter { !isHidden($0.id, loadedAt: loadedAt) }
    }

    func isHidden(_ productId: String, loadedAt: Date = .distantPast) -> Bool {
        guard let date = hidden[productId] else { return false }
        return date >= loadedAt
    }

    // MARK: Changes

    /// Personal picks was switched on or off: For you loads again. Off also empties what is waiting.
    func settingChanged(isOn: Bool) {
        if !isOn { forget() }
        feedResets += 1
    }

    /// "Clear my activity" was answered: this phone's own notes go too (the pieces Home showed, the
    /// recent searches), and For you loads again.
    func activityCleared() {
        forget()
        HomeSeenStore.shared.clear()
        SearchRecents.clear()
        feedResets += 1
    }

    /// Someone signed out: nothing of theirs stays for whoever is next.
    func signedOut() {
        forget()
    }

    /// Nothing waits to be sent and no piece is hidden.
    private func forget() {
        recorder.drop()
        if !hidden.isEmpty { hidden = [:] }
    }

    /// What an activity call failed with: a 404 means this server doesn't have them.
    func note(_ error: Error) {
        if (error as? APIError)?.isNotFound == true { isSupported = false }
    }
}

// MARK: - Calls

/// GET and PATCH /api/activity/settings.
struct PersonalPicksSetting: Codable, Equatable, Sendable {
    let personalPicks: Bool
}

enum ActivityAPI {
    /// "More like this", "Not for me" and Undo go by themselves, straight away.
    static func send(_ event: ActivityEvent) async throws {
        try await APIClient.shared.send(.post, "/api/activity", body: ActivityBatch(events: [event]))
    }

    static func setting() async throws -> Bool {
        let answer: PersonalPicksSetting = try await APIClient.shared.get("/api/activity/settings")
        return answer.personalPicks
    }

    static func setSetting(_ isOn: Bool) async throws -> Bool {
        let answer: PersonalPicksSetting = try await APIClient.shared.patch("/api/activity/settings", body: PersonalPicksSetting(personalPicks: isOn))
        return answer.personalPicks
    }

    static func clear() async throws {
        try await APIClient.shared.send(.delete, "/api/activity")
    }
}
