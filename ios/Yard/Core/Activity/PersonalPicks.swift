import Foundation
import Observation

/// What this run of the app knows about the person's own picks: the pieces they said aren't for them
/// (gone from the lists on screen at once), when For you must start over, and whether what they look
/// at may be sent at all (the recorder's gate: Personal picks is a switch on the account).
///
/// In memory only: from the next request on, the server leaves those pieces out by itself.
@Observable
@MainActor
final class PersonalPicks {
    static let shared = PersonalPicks(readSetting: {
        // The unit tests run inside the app: nothing there asks the server.
        if ActivityRecorder.isTestRun { return true }
        return try await ActivityAPI.setting()
    })

    /// Who is signed in, as the last answer of GET /api/session said.
    private enum Person: Equatable {
        case unknown
        case signedOut
        case account(String)
    }

    /// Pieces marked "Not for me", and when.
    private(set) var hidden: [String: Date] = [:]
    /// Bumped when what was known about the person no longer holds: Personal picks was switched, the
    /// activity cleared, or someone else is signed in. Home's For you then loads again with a new seed,
    /// and a piece's screen starts timing from zero.
    private(set) var feedResets: Int = 0
    /// False once the server answered 404 to an activity call (an older server): the buttons and the
    /// Settings rows stay away until the app starts again.
    private(set) var isSupported: Bool = true

    @ObservationIgnored private let recorder: ActivityRecorder
    @ObservationIgnored private let readSetting: @Sendable () async throws -> Bool
    @ObservationIgnored private var person: Person = .unknown
    /// The account's switch as the server last answered it; nil until then.
    @ObservationIgnored private var isSwitchedOn: Bool? = nil
    /// The read of the switch that is under way.
    @ObservationIgnored private(set) var settingRead: Task<Void, Never>? = nil
    /// Raised when the read under way no longer counts. It is never cancelled: its answer may carry
    /// the session's renewed cookie.
    @ObservationIgnored private var settingTurn: Int = 0

    init(recorder: ActivityRecorder = .shared, readSetting: @escaping @Sendable () async throws -> Bool = { true }) {
        self.recorder = recorder
        self.readSetting = readSetting
    }

    // MARK: Who

    /// GET /api/session answered; nil: nobody is signed in.
    func sessionAnswered(shopperId: String?) {
        become(shopperId.map { Person.account($0) } ?? Person.signedOut)
        if person == .signedOut {
            recorder.setGate(.open)
        } else if let isSwitchedOn {
            recorder.setGate(isSwitchedOn ? .open : .shut)
        } else {
            learnSetting()
        }
    }

    /// Someone signed in. What happens waits until the session says who, and their switch is read.
    func signedIn() {
        // The session never answered before: whoever it names now wasn't here until this sign-in.
        if person == .unknown { person = .signedOut }
        recorder.setGate(.held)
    }

    /// The shopper is signing out: what they looked at and hid goes with them, sent or not.
    func signingOut() {
        forget()
    }

    /// The shopper signed out here. What happens waits until the session says so too.
    func signedOut() {
        become(.signedOut)
        recorder.setGate(.held)
    }

    /// The first answer after launch only says who it already was; any other person starts over.
    private func become(_ now: Person) {
        let before: Person = person
        guard now != before else { return }
        person = now
        isSwitchedOn = nil
        forgetRead()
        // What was done signed out joins the account that signs in, on the server too. Nothing of an
        // account's is for whoever comes next.
        if case .account = before { forget() }
        if before != .unknown { feedResets += 1 }
    }

    /// Reads the account's switch, once. Until it answers what happens waits in memory; when it can't
    /// be read, the next session answer (the app coming back) asks again.
    private func learnSetting() {
        recorder.setGate(.held)
        guard settingRead == nil, isSupported else { return }
        let read = readSetting
        let turn: Int = settingTurn
        settingRead = Task { @MainActor [weak self] in
            do {
                let isOn: Bool = try await read()
                guard let self, self.settingTurn == turn else { return }
                self.settingAnswered(isOn: isOn)
            } catch {
                guard let self, self.settingTurn == turn else { return }
                self.settingRead = nil
                self.note(error)
            }
        }
    }

    private func forgetRead() {
        settingTurn += 1
        settingRead = nil
    }

    /// What GET or PATCH /api/activity/settings said. Off: nothing is collected or sent, and no piece
    /// stays hidden (the server hides none either).
    func settingAnswered(isOn: Bool) {
        // Asked for someone who signed out meanwhile: signed out there is no switch.
        guard person != .signedOut else { return }
        forgetRead()
        isSwitchedOn = isOn
        recorder.setGate(isOn ? .open : .shut)
        if !isOn { forget() }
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

    /// Personal picks was switched on or off: For you loads again.
    func settingChanged(isOn: Bool) {
        settingAnswered(isOn: isOn)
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

    /// Nothing waits to be sent and no piece is hidden.
    private func forget() {
        recorder.drop()
        if !hidden.isEmpty { hidden = [:] }
    }

    /// What an activity call failed with: a 404 means this server doesn't have them.
    func note(_ error: Error) {
        guard (error as? APIError)?.isNotFound == true else { return }
        isSupported = false
        recorder.stop()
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
