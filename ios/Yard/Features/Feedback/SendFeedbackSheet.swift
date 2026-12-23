import SwiftUI
import Observation

// "Send feedback": an idea, a problem or some praise, in their own words (POST /api/feedback), as on
// the website (src/components/feedback/send-feedback.tsx). From You next to Help, and from Studio
// next to Yard Support (as=brand). The words live in this sheet only: never on disk, never in a log.

enum FeedbackKind: String, CaseIterable, Encodable, Hashable, Identifiable, Sendable {
    case idea
    case problem
    case praise

    var id: String { rawValue }

    var title: String {
        switch self {
        case .idea: return "Idea"
        case .problem: return "Problem"
        case .praise: return "Praise"
        }
    }

    /// The label of the message field.
    var question: String {
        switch self {
        case .idea: return "What should Yard do?"
        case .problem: return "What happened, and where?"
        case .praise: return "What do you like?"
        }
    }
}

/// Length limits counted as the server counts them (UTF-16 units: an emoji is two or more).
enum FeedbackText {
    static let messageMax: Int = 1000
    static let noteMax: Int = 300

    static func length(_ text: String) -> Int { text.utf16.count }

    /// `text` cut to `max`, never through the middle of a character.
    static func limited(_ text: String, to max: Int) -> String {
        guard length(text) > max else { return text }
        var kept = ""
        var count: Int = 0
        for character in text {
            let size = String(character).utf16.count
            if count + size > max { break }
            kept.append(character)
            count += size
        }
        return kept
    }

    /// "812 / 1,000" near the end, nil while there is plenty of room.
    static func counter(_ text: String, max: Int, room: Int) -> String? {
        let count = length(text)
        guard count > max - room else { return nil }
        return "\(Formatters.grouped(count)) / \(Formatters.grouped(max))"
    }

    static func trimmed(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// POST /api/feedback. `email` only signed out; never `turnstileToken`, `hp` or `formStartedAt`.
struct FeedbackBody: Encodable, Equatable, Sendable {
    let kind: FeedbackKind
    let message: String
    var email: String? = nil
}

/// Whether the server takes feedback: false after a 404 (an older server), and the rows go away
/// until the app starts again.
@Observable
@MainActor
final class FeedbackSupport {
    static let shared = FeedbackSupport()
    private(set) var isSupported: Bool = true

    init() {}

    func notThere() { isSupported = false }
}

/// The form. Unit-tested.
@Observable
@MainActor
final class SendFeedbackModel {
    enum Outcome: Equatable, Sendable {
        case sent
        /// Something to put right, or to try again: the errors are set.
        case stays
        /// The server has no such call.
        case notThere
    }

    static let fallback = "Your feedback wasn't sent. Check your connection and try again."

    private(set) var kind: FeedbackKind? = nil
    private(set) var message: String = ""
    private(set) var email: String = ""

    private(set) var kindError: String? = nil
    private(set) var messageError: String? = nil
    private(set) var emailError: String? = nil
    private(set) var formError: String? = nil
    private(set) var isSending: Bool = false

    init() {}

    // An error goes as soon as its field is put right.

    func choose(_ kind: FeedbackKind) {
        self.kind = kind
        kindError = nil
    }

    func write(message text: String) {
        let limited = FeedbackText.limited(text, to: FeedbackText.messageMax)
        if limited != message { messageError = nil }
        message = limited
    }

    func write(email text: String) {
        if text != email { emailError = nil }
        email = text
    }

    /// The field's label follows the kind.
    var question: String { kind?.question ?? "Your feedback" }

    var counter: String? { FeedbackText.counter(message, max: FeedbackText.messageMax, room: 200) }

    /// What would be sent, or nil with the errors set.
    func checked(isSignedOut: Bool) -> FeedbackBody? {
        let words = FeedbackText.trimmed(message)
        kindError = self.kind == nil ? "Choose one." : nil
        messageError = words.isEmpty ? "Write a few words first." : nil
        guard let kind, !words.isEmpty else { return nil }
        let address = FeedbackText.trimmed(email)
        return FeedbackBody(kind: kind, message: words, email: isSignedOut && !address.isEmpty ? address : nil)
    }

    func send(isSignedOut: Bool, using post: SendFeedbackSheet.Post) async -> Outcome {
        guard !isSending else { return .stays }
        emailError = nil
        formError = nil
        guard let body = checked(isSignedOut: isSignedOut) else { return .stays }
        isSending = true
        defer { isSending = false }
        do {
            try await post(body)
            return .sent
        } catch {
            let api = error as? APIError
            if api?.isCancelled == true { return .stays }
            if api?.isNotFound == true { return .notThere }
            let fields = api?.fields ?? [:]
            kindError = fields["kind"]
            messageError = fields["message"]
            emailError = fields["email"]
            if kindError == nil && messageError == nil && emailError == nil {
                formError = (api?.status ?? 0) > 0 ? APIError.message(for: error) : SendFeedbackModel.fallback
            }
            return .stays
        }
    }
}

/// The sheet: the kind, the words, an optional email signed out, and Send.
@MainActor
struct SendFeedbackSheet: View {
    /// Who is writing: a shopper (or someone signed out), or the brand open in Studio.
    enum Sender: Sendable {
        case shopper
        case brand
    }

    typealias Post = @MainActor (FeedbackBody) async throws -> Void

    let sender: Sender
    private let post: Post

    @State private var model: SendFeedbackModel
    @Environment(SessionStore.self) private var session
    @Environment(ToastCenter.self) private var toast
    @Environment(\.dismiss) private var dismiss

    /// `post` sends the body: Studio runs it with its brand session open.
    init(sender: Sender, model: SendFeedbackModel, post: @escaping Post) {
        self.sender = sender
        self.post = post
        self._model = State(initialValue: model)
    }

    /// From You.
    init() {
        self.init(sender: .shopper, model: SendFeedbackModel()) { body in
            try await APIClient.shared.send(.post, "/api/feedback", body: body)
        }
    }

    /// From Studio, as the brand that is open.
    init(studio: StudioStore) {
        self.init(sender: .brand, model: SendFeedbackModel()) { body in
            try await studio.call {
                try await APIClient.shared.send(.post, "/api/feedback", body: body, query: [URLQueryItem(name: "as", value: "brand")])
            }
        }
    }

    private var isSignedOut: Bool { sender == .shopper && !session.isSignedIn }

    var body: some View {
        VStack(spacing: 0) {
            YardSheetHeader(
                "Send feedback",
                subtitle: "This goes to the Yard team. Need help or an answer? Message Yard Support instead."
            ) { dismiss() }
            ScrollView {
                VStack(alignment: .leading, spacing: Spacing.l) {
                    kinds
                    messageField
                    if isSignedOut { emailField }
                    if let error = model.formError {
                        FeedbackErrorText(error)
                    }
                    YardButton("Send", isLoading: model.isSending) { send() }
                }
                .yardScrollEdgeProbe()
                .padding(Spacing.gutter)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .background(Color.yard.bg.ignoresSafeArea())
        // Holds typed words: only the X closes it.
        .interactiveDismissDisabled()
        .yardSheet(detents: [.large])
    }

    private var kinds: some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            WelcomeFlowLayout(spacing: Spacing.s) {
                ForEach(FeedbackKind.allCases) { kind in
                    Chip(kind.title, isSelected: model.kind == kind) { model.choose(kind) }
                }
            }
            .sensoryFeedback(.selection, trigger: model.kind)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(Text("Kind of feedback"))
            if let error = model.kindError {
                FeedbackErrorText(error)
            }
        }
    }

    private var messageField: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            FeedbackFieldLabel(title: model.question, counter: model.counter)
            FeedbackTextArea(
                title: model.question,
                text: Binding(get: { model.message }, set: { model.write(message: $0) }),
                lines: 5...10,
                hasError: model.messageError != nil
            )
            if let error = model.messageError {
                FeedbackErrorText(error)
            }
        }
    }

    private var emailField: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            YouTextField(
                title: "Email (optional)",
                text: Binding(get: { model.email }, set: { model.write(email: $0) }),
                error: model.emailError,
                contentType: .emailAddress,
                keyboard: .emailAddress
            )
            if model.emailError == nil {
                Text("Only if we may write back about this.")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
            }
        }
    }

    private func send() {
        let isSignedOut = self.isSignedOut
        Task { @MainActor in
            switch await model.send(isSignedOut: isSignedOut, using: post) {
            case .sent:
                toast.show("Thank you. Your feedback is with the Yard team.", style: .success)
                dismiss()
            case .stays:
                break
            case .notThere:
                FeedbackSupport.shared.notThere()
                toast.show("Your feedback wasn't sent. Message Yard Support instead.", style: .error)
                dismiss()
            }
        }
    }
}

// MARK: - Parts shared with "How is it?" (OrderFeedbackCard)

/// A field's label, with the count at the end when the room runs out.
struct FeedbackFieldLabel: View {
    let title: String
    let counter: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Spacing.m) {
            Text(title)
                .font(.yardCaptionEmphasis)
                .foregroundStyle(Color.yard.ink2)
            Spacer(minLength: 0)
            if let counter {
                Text(counter)
                    .font(.yardCaption)
                    .monospacedDigit()
                    .foregroundStyle(Color.yard.ink3)
            }
        }
    }
}

/// `YouTextField`, for more than one line.
struct FeedbackTextArea: View {
    let title: String
    @Binding var text: String
    let lines: ClosedRange<Int>
    var hasError: Bool = false

    var body: some View {
        TextField("", text: $text, axis: .vertical)
            .lineLimit(lines)
            .font(.yardBody)
            .foregroundStyle(Color.yard.ink)
            .padding(Spacing.m)
            .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
                    .strokeBorder(hasError ? Color.yard.danger : Color.yard.line, lineWidth: 1)
            )
            .accessibilityLabel(Text(title))
    }
}

struct FeedbackErrorText: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(.yardCaption)
            .foregroundStyle(Color.yard.danger)
            .fixedSize(horizontal: false, vertical: true)
    }
}

#Preview("SendFeedbackSheet: dark") {
    SendFeedbackSheet()
        .yardPreviewEnvironment(signedIn: false)
        .preferredColorScheme(.dark)
}

#Preview("SendFeedbackSheet: light") {
    SendFeedbackSheet()
        .yardPreviewEnvironment()
        .preferredColorScheme(.light)
}
