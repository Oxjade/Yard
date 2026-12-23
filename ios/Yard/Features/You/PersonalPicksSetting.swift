import SwiftUI
import Observation

// Settings › General: "Personal picks" (GET and PATCH /api/activity/settings, signed in) and
// "Clear my activity" (DELETE /api/activity, signed in or not), as on the website
// (src/components/market/account/personal-picks-setting.tsx).

/// The switch and the clearing. Unit-tested.
@Observable
@MainActor
final class PersonalPicksModel {
    enum Phase: Equatable, Sendable {
        case idle
        case loading
        case loaded
        case failed
    }

    struct Calls: Sendable {
        var load: @Sendable () async throws -> Bool = { try await ActivityAPI.setting() }
        var save: @Sendable (Bool) async throws -> Bool = { try await ActivityAPI.setSetting($0) }
        var clear: @Sendable () async throws -> Void = { try await ActivityAPI.clear() }
    }

    private(set) var phase: Phase = .idle
    private(set) var isOn: Bool = true
    private(set) var isBusy: Bool = false

    @ObservationIgnored private let picks: PersonalPicks
    @ObservationIgnored private let recorder: ActivityRecorder
    @ObservationIgnored private let calls: Calls
    /// Times the switch was moved: an answer to a question asked before that is out of date.
    @ObservationIgnored private var changes: Int = 0

    init(picks: PersonalPicks, recorder: ActivityRecorder = .shared, calls: Calls = Calls()) {
        self.picks = picks
        self.recorder = recorder
        self.calls = calls
    }

    /// Previews and snapshot tests: the switch as it is once loaded. Calls nothing.
    convenience init(previewIsOn isOn: Bool) {
        self.init(picks: PersonalPicks.shared, calls: Calls(load: { isOn }, save: { $0 }, clear: {}))
        self.phase = .loaded
        self.isOn = isOn
    }

    func load() async {
        if phase != .loaded { phase = .loading }
        let asked: Int = changes
        do {
            let answer: Bool = try await calls.load()
            guard !Task.isCancelled, asked == changes else { return }
            isOn = answer
            phase = .loaded
            picks.settingAnswered(isOn: answer)
        } catch {
            if (error as? APIError)?.isCancelled == true { return }
            picks.note(error)
            if phase != .loaded { phase = .failed }
        }
    }

    /// Signed out: there is no switch to show.
    func reset() {
        phase = .idle
        isOn = true
    }

    /// Saved as it is switched; it goes back when that fails. The answer is what the server kept.
    func set(_ newValue: Bool) async throws {
        guard !isBusy, newValue != isOn else { return }
        let before = isOn
        changes += 1
        isOn = newValue
        isBusy = true
        defer { isBusy = false }
        do {
            isOn = try await calls.save(newValue)
            picks.settingChanged(isOn: isOn)
        } catch {
            isOn = before
            picks.note(error)
            throw error
        }
    }

    func clear() async throws {
        guard !isBusy else { return }
        isBusy = true
        defer { isBusy = false }
        // Nothing still waiting may arrive after it.
        recorder.drop()
        do {
            try await calls.clear()
            picks.activityCleared()
        } catch {
            picks.note(error)
            throw error
        }
    }
}

/// The two rows, in the General card under "Your interests". Not there on a server without them.
@MainActor
struct PersonalPicksRows: View {
    @State private var model: PersonalPicksModel
    @State private var asksToClear: Bool = false
    @Environment(SessionStore.self) private var session
    @Environment(ToastCenter.self) private var toast

    init() {
        _model = State(initialValue: PersonalPicksModel(picks: PersonalPicks.shared))
    }

    /// Previews and snapshot tests.
    init(model: PersonalPicksModel) {
        _model = State(initialValue: model)
    }

    var body: some View {
        if PersonalPicks.shared.isSupported {
            rows
                .task(id: session.shopper?.id) {
                    if session.isSignedIn {
                        await model.load()
                    } else {
                        model.reset()
                    }
                }
        }
    }

    private var rows: some View {
        VStack(spacing: 0) {
            if session.isSignedIn {
                switchRow
            }
            clearRow
        }
    }

    @ViewBuilder
    private var switchRow: some View {
        switch model.phase {
        case .idle, .loading:
            YouSkeletonRow()
        case .failed:
            Button {
                Task { @MainActor in await model.load() }
            } label: {
                SettingsRow("Couldn't load this setting", systemImage: "exclamationmark.triangle", value: "Retry", showsChevron: false)
            }
            .buttonStyle(.plain)
        case .loaded:
            YouToggleRow(
                title: "Personal picks",
                detail: "Use what I look at and save to choose what I see.",
                systemImage: "wand.and.stars",
                isOn: Binding(get: { model.isOn }, set: { change($0) }),
                isEnabled: !model.isBusy
            )
        }
    }

    private var clearRow: some View {
        Button { asksToClear = true } label: {
            SettingsRow("Clear my activity", systemImage: "clock.arrow.circlepath", showsChevron: false)
        }
        .buttonStyle(.plain)
        .disabled(model.isBusy)
        .confirmationDialog(
            "Clear what you've looked at and searched for from your picks?",
            isPresented: $asksToClear,
            titleVisibility: .visible
        ) {
            Button("Clear", role: .destructive) { clear() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This can't be undone.")
        }
    }

    private func change(_ isOn: Bool) {
        Task { @MainActor in
            do {
                try await model.set(isOn)
                toast.show(isOn ? "Personal picks on. Saved." : "Personal picks off. Saved.", style: .success)
            } catch {
                toast.show(error)
            }
        }
    }

    private func clear() {
        Task { @MainActor in
            do {
                try await model.clear()
                toast.show("Your activity is cleared.", style: .success)
            } catch {
                toast.show(error)
            }
        }
    }
}

#Preview("PersonalPicksRows: dark") {
    YouSettingsGroup("General") { PersonalPicksRows(model: PersonalPicksModel(previewIsOn: true)) }
        .padding(Spacing.gutter)
        .background(Color.yard.bg)
        .yardPreviewEnvironment()
        .preferredColorScheme(.dark)
}

#Preview("PersonalPicksRows: light") {
    YouSettingsGroup("General") { PersonalPicksRows(model: PersonalPicksModel(previewIsOn: false)) }
        .padding(Spacing.gutter)
        .background(Color.yard.bg)
        .yardPreviewEnvironment()
        .preferredColorScheme(.light)
}
