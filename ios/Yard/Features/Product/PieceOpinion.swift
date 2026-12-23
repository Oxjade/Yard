import SwiftUI
import Observation

// "More like this" and "Not for me" under a piece's details, as on the website
// (src/components/market/product/piece-opinion.tsx). The line becomes the answer, with Undo where
// there is something to undo.

/// What was said about one piece while its screen is open. Unit-tested.
@Observable
@MainActor
final class PieceOpinionModel {
    enum Said: Equatable, Sendable {
        case more
        case less
        /// Personal picks is switched off: nothing was sent.
        case off
    }

    private(set) var said: Said? = nil
    private(set) var isPending: Bool = false
    private(set) var error: String? = nil

    @ObservationIgnored private let picks: PersonalPicks
    @ObservationIgnored private let send: @Sendable (ActivityEvent) async throws -> Void
    @ObservationIgnored private let isPicksOn: @Sendable () async throws -> Bool

    init(
        picks: PersonalPicks,
        send: @escaping @Sendable (ActivityEvent) async throws -> Void = { try await ActivityAPI.send($0) },
        isPicksOn: @escaping @Sendable () async throws -> Bool = { try await ActivityAPI.setting() }
    ) {
        self.picks = picks
        self.send = send
        self.isPicksOn = isPicksOn
    }

    /// Previews and snapshot tests: what was said already. Sends nothing.
    convenience init(previewSaid said: Said?) {
        self.init(picks: PersonalPicks.shared, send: { _ in }, isPicksOn: { true })
        self.said = said
    }

    /// Signed in, the switch is read first: with it off the person is told so and nothing is sent.
    func say(_ kind: ActivityKind, productId: String, isSignedIn: Bool) async {
        guard !isPending else { return }
        isPending = true
        error = nil
        defer { isPending = false }
        do {
            if isSignedIn && kind != .undoNotForMe {
                let isOn: Bool = try await isPicksOn()
                picks.settingAnswered(isOn: isOn)
                guard isOn else {
                    said = .off
                    return
                }
            }
            try await send(.opinion(kind, productId: productId))
            switch kind {
            case .moreLikeThis:
                picks.unhide(productId)
                said = .more
            case .notForMe:
                picks.hide(productId)
                said = .less
            default:
                picks.unhide(productId)
                said = nil
            }
        } catch {
            if (error as? APIError)?.isCancelled == true { return }
            picks.note(error)
            self.error = APIError.message(for: error)
        }
    }

    /// The switch changed, the activity was cleared or someone else signed in: ask again.
    func reset() {
        said = nil
        error = nil
    }
}

@MainActor
struct PieceOpinion: View {
    let productId: String

    @State private var model: PieceOpinionModel
    @Environment(SessionStore.self) private var session

    init(productId: String) {
        self.productId = productId
        self._model = State(initialValue: PieceOpinionModel(picks: PersonalPicks.shared))
    }

    /// Previews and snapshot tests: a line that was already answered.
    init(productId: String, model: PieceOpinionModel) {
        self.productId = productId
        self._model = State(initialValue: model)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            line
                .disabled(model.isPending)
                .opacity(model.isPending ? 0.6 : 1)
            if let error = model.error {
                Text(error)
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.danger)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: model.said) { _, said in
            announce(said)
        }
        .onChange(of: PersonalPicks.shared.feedResets) { _, _ in
            model.reset()
        }
        .onChange(of: session.shopper?.id) { _, _ in
            model.reset()
        }
    }

    @ViewBuilder
    private var line: some View {
        switch model.said {
        case .more:
            answer(PieceOpinion.words(.more))
        case .less:
            answer(PieceOpinion.words(.less)) {
                Button("Undo") { say(.undoNotForMe) }
                    .buttonStyle(OpinionLinkStyle())
            }
        case .off:
            answer(PieceOpinion.words(.off)) {
                NavigationLink("Turn it on in Settings", value: Route.settings)
                    .buttonStyle(OpinionLinkStyle())
            }
        case nil:
            ViewThatFits(in: .horizontal) {
                HStack(spacing: Spacing.xl) { choices }
                VStack(alignment: .leading, spacing: 0) { choices }
            }
        }
    }

    @ViewBuilder
    private var choices: some View {
        choice("More like this", systemImage: "hand.thumbsup", kind: .moreLikeThis)
        choice("Not for me", systemImage: "hand.thumbsdown", kind: .notForMe)
    }

    private func choice(_ title: String, systemImage: String, kind: ActivityKind) -> some View {
        Button {
            say(kind)
        } label: {
            HStack(spacing: Spacing.s) {
                Image(systemName: systemImage)
                    .font(.system(size: 15, weight: .regular))
                    .accessibilityHidden(true)
                Text(title)
                    .font(.yardCallout)
                    .lineLimit(1)
            }
            .foregroundStyle(Color.yard.ink2)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func answer(_ text: String) -> some View {
        answer(text) { EmptyView() }
    }

    private func answer<Action: View>(_ text: String, @ViewBuilder action: () -> Action) -> some View {
        let link = action()
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: Spacing.s) {
                answerText(text).lineLimit(1)
                link
            }
            VStack(alignment: .leading, spacing: 0) {
                answerText(text).fixedSize(horizontal: false, vertical: true)
                link
            }
        }
        .frame(minHeight: 44)
    }

    private func answerText(_ text: String) -> some View {
        Text(text)
            .font(.yardCallout)
            .foregroundStyle(Color.yard.ink2)
    }

    static func words(_ said: PieceOpinionModel.Said) -> String {
        switch said {
        case .more: return "Thanks. We'll show you more like this."
        case .less: return "Thanks. We'll show you less like this."
        case .off: return "Personal picks is off."
        }
    }

    private func say(_ kind: ActivityKind) {
        let isSignedIn = session.isSignedIn
        Task { @MainActor in
            await model.say(kind, productId: productId, isSignedIn: isSignedIn)
        }
    }

    /// The button pressed is gone: VoiceOver hears the answer.
    private func announce(_ said: PieceOpinionModel.Said?) {
        guard let said else { return }
        UIAccessibility.post(notification: .announcement, argument: PieceOpinion.words(said))
    }
}

/// The violet words next to an answer ("Undo").
private struct OpinionLinkStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.yardCallout.weight(.semibold))
            .foregroundStyle(Color.yard.violet)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
            .opacity(configuration.isPressed ? 0.6 : 1)
    }
}

#Preview("PieceOpinion: dark") {
    PieceOpinion(productId: "p_1")
        .padding(Spacing.gutter)
        .background(Color.yard.bg)
        .yardPreviewEnvironment()
        .preferredColorScheme(.dark)
}

#Preview("PieceOpinion: light") {
    PieceOpinion(productId: "p_1")
        .padding(Spacing.gutter)
        .background(Color.yard.bg)
        .yardPreviewEnvironment()
        .preferredColorScheme(.light)
}
