import SwiftUI
import Observation

// "How is it?" on a delivered order (GET and PUT /api/orders/{id}/feedback), as on the website
// (src/components/market/account/order-feedback.tsx): three answers for each piece, saved as they are
// tapped, then optional chips and a short note. The server decides whether there is anything to ask,
// so nothing shows until it answers, and nothing at all when it can't. The note is never kept on disk
// or logged.

enum OrderAnswer: String, Codable, CaseIterable, Hashable, Identifiable, Sendable {
    case love
    case okay
    case notForMe = "not_for_me"

    var id: String { rawValue }

    var title: String {
        switch self {
        case .love: return "Love it"
        case .okay: return "It's okay"
        case .notForMe: return "Not for me"
        }
    }
}

enum OrderAnswerAbout: String, Codable, CaseIterable, Hashable, Identifiable, Sendable {
    case quality
    case fit
    case photos
    case delivery
    case packaging

    var id: String { rawValue }

    var title: String {
        switch self {
        case .quality: return "Quality"
        case .fit: return "Fit"
        case .photos: return "Looks like the photos"
        case .delivery: return "Delivery"
        case .packaging: return "Packaging"
        }
    }
}

struct OrderAnswerGiven: Decodable, Equatable, Sendable {
    let answer: OrderAnswer
    let about: [OrderAnswerAbout]
    let note: String

    init(answer: OrderAnswer, about: [OrderAnswerAbout] = [], note: String = "") {
        self.answer = answer
        self.about = about
        self.note = note
    }

    enum CodingKeys: String, CodingKey { case answer, about, note }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        answer = try c.decode(OrderAnswer.self, forKey: .answer)
        // A word a newer server knows is left out, not a reason to hide the answer.
        about = c.lenient(.about, [String]()).compactMap { OrderAnswerAbout(rawValue: $0) }
        note = c.lenient(.note, "")
    }
}

/// One delivered piece. `until` is the server's business: `canAnswer` already says it.
struct OrderFeedbackItem: Decodable, Equatable, Identifiable, Sendable {
    let lineId: String
    let title: String
    let variantLabel: String
    let image: OrderLineImage?
    let answer: OrderAnswerGiven?
    let canAnswer: Bool

    var id: String { lineId }
    var imageURL: URL? { Config.url(for: image?.src) }

    init(lineId: String, title: String, variantLabel: String = "", image: OrderLineImage? = nil, answer: OrderAnswerGiven? = nil, canAnswer: Bool = true) {
        self.lineId = lineId
        self.title = title
        self.variantLabel = variantLabel
        self.image = image
        self.answer = answer
        self.canAnswer = canAnswer
    }

    enum CodingKeys: String, CodingKey { case lineId, title, variantLabel, image, answer, canAnswer }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        lineId = try c.decode(String.self, forKey: .lineId)
        title = c.lenient(.title, "")
        variantLabel = c.lenient(.variantLabel, "")
        image = c.lenientOptional(.image, as: OrderLineImage.self)
        answer = c.lenientOptional(.answer, as: OrderAnswerGiven.self)
        canAnswer = c.lenient(.canAnswer, false)
    }
}

struct OrderFeedbackPage: Decodable, Sendable {
    let items: [OrderFeedbackItem]
}

struct OrderFeedbackSaved: Decodable, Sendable {
    let item: OrderFeedbackItem
}

/// PUT: what is left out is emptied, so all of it always goes.
struct OrderFeedbackBody: Encodable, Equatable, Sendable {
    let lineId: String
    let answer: OrderAnswer
    let about: [OrderAnswerAbout]
    let note: String
}

// MARK: - State

/// The question about one piece. Unit-tested.
@Observable
@MainActor
final class OrderQuestion: Identifiable {
    typealias Save = @Sendable (OrderFeedbackBody) async throws -> OrderFeedbackItem

    static let fallback = "That wasn't saved. Check your connection and try again."

    let id: String
    private(set) var item: OrderFeedbackItem
    /// The answer just tapped, shown as chosen while it saves.
    private(set) var tapped: OrderAnswer? = nil
    /// "What stood out?" and the note are open.
    private(set) var isOpen: Bool
    /// Being chosen and typed; only Save sends them.
    private(set) var about: [OrderAnswerAbout]
    private(set) var note: String
    private(set) var isSaving: Bool = false
    /// Raised by every answer that was saved (VoiceOver says so).
    private(set) var savedCount: Int = 0
    private(set) var error: String? = nil

    @ObservationIgnored private let save: Save

    init(item: OrderFeedbackItem, isOpen: Bool = false, save: @escaping Save) {
        // `let`s first: see `ShopListingModel.init`.
        self.id = item.lineId
        self.save = save
        self.item = item
        self.isOpen = isOpen
        self.about = item.answer?.about ?? []
        self.note = item.answer?.note ?? ""
    }

    var given: OrderAnswerGiven? { item.answer }
    var chosen: OrderAnswer? { tapped ?? given?.answer }
    var showsForm: Bool { item.canAnswer && isOpen && given != nil }
    var showsSaved: Bool { given != nil && isOpen && !isSaving && error == nil }
    var counter: String? { FeedbackText.counter(note, max: FeedbackText.noteMax, room: 60) }

    /// What they added, a line each: "Quality, Fit", then the note.
    var added: [String] {
        guard let given else { return [] }
        return [given.about.map(\.title).joined(separator: ", "), given.note].filter { !$0.isEmpty }
    }

    /// An answer tapped: it goes with what is saved already. Words still being typed wait for Save.
    func choose(_ answer: OrderAnswer) async {
        guard item.canAnswer, !isSaving, answer != chosen else { return }
        tapped = answer
        await send(OrderFeedbackBody(lineId: id, answer: answer, about: given?.about ?? [], note: given?.note ?? ""), staysOpen: true)
        tapped = nil
    }

    func toggle(_ word: OrderAnswerAbout) {
        if let index = about.firstIndex(of: word) {
            about.remove(at: index)
        } else {
            about.append(word)
        }
    }

    func write(note text: String) {
        note = FeedbackText.limited(text, to: FeedbackText.noteMax)
    }

    /// "Save" under the chips and the note.
    func saveMore() async {
        guard let given, !isSaving else { return }
        await send(OrderFeedbackBody(lineId: id, answer: given.answer, about: about, note: FeedbackText.trimmed(note)), staysOpen: false)
    }

    /// "Edit" or "Say more".
    func open() {
        about = given?.about ?? []
        note = given?.note ?? ""
        error = nil
        isOpen = true
    }

    /// The order was loaded again: what is being typed stays.
    func update(_ fresh: OrderFeedbackItem) {
        guard !isSaving, !isOpen else { return }
        item = fresh
    }

    private func send(_ body: OrderFeedbackBody, staysOpen: Bool) async {
        isSaving = true
        error = nil
        do {
            item = try await save(body)
            isOpen = staysOpen
            savedCount += 1
        } catch {
            if (error as? APIError)?.isCancelled != true {
                let isAnswered = ((error as? APIError)?.status ?? 0) > 0
                self.error = isAnswered ? APIError.message(for: error) : OrderQuestion.fallback
            }
        }
        isSaving = false
    }
}

/// Every delivered piece of one order.
@Observable
@MainActor
final class OrderFeedbackModel {
    private(set) var questions: [OrderQuestion] = []

    init() {}

    /// Previews and tests.
    init(questions: [OrderQuestion]) {
        self.questions = questions
    }

    /// Nothing to ask, an older server (404) or any other failure: the section isn't there.
    func load(orderId: String) async {
        guard let items = try? await OrdersAPI.feedback(id: orderId) else { return }
        show(items) { body in
            try await OrdersAPI.saveFeedback(id: orderId, body: body)
        }
    }

    func show(_ items: [OrderFeedbackItem], save: @escaping OrderQuestion.Save) {
        let current = questions
        questions = items.map { item in
            guard let question = current.first(where: { $0.id == item.lineId }) else {
                return OrderQuestion(item: item, save: save)
            }
            question.update(item)
            return question
        }
    }
}

// MARK: - Views

/// The card under the order's Status and Details.
@MainActor
struct OrderFeedbackCard: View {
    let model: OrderFeedbackModel

    init(model: OrderFeedbackModel) {
        self.model = model
    }

    var body: some View {
        if !model.questions.isEmpty {
            VStack(alignment: .leading, spacing: Spacing.l) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("How is it?")
                        .font(.yardHeadline)
                        .foregroundStyle(Color.yard.ink)
                        .accessibilityAddTraits(.isHeader)
                    Text("Only Yard sees this.")
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink2)
                }
                ForEach(model.questions) { question in
                    if question.id != model.questions.first?.id {
                        Divider().overlay(Color.yard.line)
                    }
                    OrderQuestionView(question: question, isNamed: model.questions.count > 1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Spacing.l)
            .yardCard()
        }
    }
}

@MainActor
private struct OrderQuestionView: View {
    let question: OrderQuestion
    let isNamed: Bool

    init(question: OrderQuestion, isNamed: Bool) {
        self.question = question
        self.isNamed = isNamed
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            if isNamed { piece }
            answers
            if question.showsSaved {
                Label("Saved. Thank you.", systemImage: "checkmark")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
            }
            if question.showsForm {
                form
            } else if question.given != nil {
                summary
            }
            if let error = question.error {
                FeedbackErrorText(error)
            }
        }
        .onChange(of: question.savedCount) { _, _ in
            UIAccessibility.post(notification: .announcement, argument: "Saved. Thank you.")
        }
    }

    private var piece: some View {
        HStack(spacing: Spacing.m) {
            RemoteImage(url: question.item.imageURL, maxPixelSize: 200)
                .frame(width: 44, height: 56)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(question.item.title)
                    .font(.yardCallout.weight(.semibold))
                    .foregroundStyle(Color.yard.ink)
                    .lineLimit(1)
                if !question.item.variantLabel.isEmpty {
                    Text(question.item.variantLabel)
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink3)
                        .lineLimit(1)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var answers: some View {
        if question.item.canAnswer {
            WelcomeFlowLayout(spacing: Spacing.s) {
                ForEach(OrderAnswer.allCases) { answer in
                    Chip(answer.title, isSelected: question.chosen == answer) {
                        Task { @MainActor in await question.choose(answer) }
                    }
                }
            }
            .sensoryFeedback(.selection, trigger: question.tapped) { _, now in now != nil }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(Text("How is \(question.item.title)?"))
        } else if let given = question.given {
            Text("You said: \(given.answer.title)")
                .font(.yardCallout)
                .foregroundStyle(Color.yard.ink)
        }
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            FeedbackFieldLabel(title: "What stood out? (optional)", counter: nil)
            WelcomeFlowLayout(spacing: Spacing.s) {
                ForEach(OrderAnswerAbout.allCases) { word in
                    Chip(word.title, isSelected: question.about.contains(word)) { question.toggle(word) }
                }
            }
            .sensoryFeedback(.selection, trigger: question.about)
            VStack(alignment: .leading, spacing: Spacing.xs) {
                FeedbackFieldLabel(title: "Note (optional)", counter: question.counter)
                FeedbackTextArea(
                    title: "Note (optional)",
                    text: Binding(get: { question.note }, set: { question.write(note: $0) }),
                    lines: 2...6
                )
            }
            YardButton("Save", style: .secondary, size: .medium, isLoading: question.isSaving && question.tapped == nil, fullWidth: false) {
                Task { @MainActor in await question.saveMore() }
            }
        }
    }

    @ViewBuilder
    private var summary: some View {
        let added: [String] = question.added
        if !added.isEmpty || question.item.canAnswer {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(added.enumerated()), id: \.offset) { _, line in
                    Text(verbatim: line)
                        .font(.yardCallout)
                        .foregroundStyle(Color.yard.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if question.item.canAnswer {
                    Button {
                        question.open()
                    } label: {
                        Text(added.isEmpty ? "Say more" : "Edit")
                            .font(.yardCallout.weight(.semibold))
                            .foregroundStyle(Color.yard.violet)
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }
}

#Preview("OrderFeedbackCard: dark") {
    OrderFeedbackCard(model: OrderFeedbackModel.preview)
        .padding(Spacing.gutter)
        .background(Color.yard.bg)
        .preferredColorScheme(.dark)
}

#Preview("OrderFeedbackCard: light") {
    OrderFeedbackCard(model: OrderFeedbackModel.preview)
        .padding(Spacing.gutter)
        .background(Color.yard.bg)
        .preferredColorScheme(.light)
}

extension OrderFeedbackModel {
    /// Two pieces: one just answered, one not yet (previews, snapshot tests).
    static var preview: OrderFeedbackModel {
        let save: OrderQuestion.Save = { body in
            OrderFeedbackItem(lineId: body.lineId, title: "Archive Brogue Boot", variantLabel: "UK 9", answer: OrderAnswerGiven(answer: body.answer, about: body.about, note: body.note))
        }
        let answered = OrderFeedbackItem(lineId: "ol_1", title: "Archive Brogue Boot", variantLabel: "UK 9", answer: OrderAnswerGiven(answer: .love, about: [.quality], note: ""))
        let waiting = OrderFeedbackItem(lineId: "ol_2", title: "Washed Hoodie", variantLabel: "M")
        return OrderFeedbackModel(questions: [
            OrderQuestion(item: answered, isOpen: true, save: save),
            OrderQuestion(item: waiting, save: save),
        ])
    }
}
