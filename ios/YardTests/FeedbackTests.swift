import XCTest
@testable import Yard

// "Send feedback" (Features/Feedback) and "How is it?" on a delivered order
// (Features/Orders/OrderFeedback.swift): what is sent, what each answer from the server does, and
// the limits counted the way the server counts them.

final class FeedbackTextTests: XCTestCase {
    /// A family of three: one character, eight UTF-16 units.
    private let family = "\u{1F469}\u{200D}\u{1F469}\u{200D}\u{1F467}"

    func testTextIsCutWhereTheServerWouldRefuseIt() {
        XCTAssertEqual(FeedbackText.length(family), 8)
        XCTAssertEqual(FeedbackText.limited("abcdef", to: 4), "abcd")
        XCTAssertEqual(FeedbackText.limited("abc", to: 4), "abc")
        // Never through the middle of a character.
        XCTAssertEqual(FeedbackText.limited("ab" + family, to: 9), "ab")
        XCTAssertEqual(FeedbackText.limited("ab" + family, to: 10), "ab" + family)
    }

    func testTheCountShowsOnlyNearTheEnd() {
        XCTAssertNil(FeedbackText.counter(String(repeating: "x", count: 800), max: 1000, room: 200))
        XCTAssertEqual(
            FeedbackText.counter(String(repeating: "x", count: 801), max: 1000, room: 200),
            "\(Formatters.grouped(801)) / \(Formatters.grouped(1000))"
        )
    }
}

@MainActor
final class SendFeedbackTests: XCTestCase {
    /// What reached the server.
    @MainActor
    private final class Posted {
        var bodies: [FeedbackBody] = []
        init() {}
    }

    private func filled(_ kind: FeedbackKind = .idea, _ message: String = "Let me save my size once.") -> SendFeedbackModel {
        let model = SendFeedbackModel()
        model.choose(kind)
        model.write(message: message)
        return model
    }

    func testAKindAndAFewWordsAreNeeded() async {
        let model = SendFeedbackModel()
        XCTAssertEqual(model.question, "Your feedback")
        let posted = Posted()
        let outcome = await model.send(isSignedOut: false) { posted.bodies.append($0) }
        XCTAssertEqual(outcome, .stays)
        XCTAssertTrue(posted.bodies.isEmpty)
        XCTAssertEqual(model.kindError, "Choose one.")
        XCTAssertEqual(model.messageError, "Write a few words first.")
        // Each goes as soon as its field is put right.
        model.choose(.problem)
        XCTAssertNil(model.kindError)
        XCTAssertNotNil(model.messageError)
        model.write(message: "The bag page is blank.")
        XCTAssertNil(model.messageError)
        XCTAssertEqual(model.question, "What happened, and where?")
    }

    func testTheEmailGoesOnlySignedOut() throws {
        let model = filled(.praise, "  Lovely shop.\n")
        XCTAssertEqual(model.checked(isSignedOut: true), FeedbackBody(kind: .praise, message: "Lovely shop."))
        model.write(email: " ada@example.com ")
        XCTAssertEqual(model.checked(isSignedOut: true)?.email, "ada@example.com")
        let signedIn = try XCTUnwrap(model.checked(isSignedOut: false))
        XCTAssertNil(signedIn.email)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(signedIn)) as? [String: String])
        XCTAssertEqual(json, ["kind": "praise", "message": "Lovely shop."])
    }

    func testAThousandCharactersAtMost() {
        let model = filled(.idea, String(repeating: "x", count: 1_200))
        XCTAssertEqual(FeedbackText.length(model.message), 1_000)
    }

    func testSent() async {
        let model = filled()
        let posted = Posted()
        let outcome = await model.send(isSignedOut: false) { posted.bodies.append($0) }
        XCTAssertEqual(outcome, .sent)
        XCTAssertEqual(posted.bodies, [FeedbackBody(kind: .idea, message: "Let me save my size once.")])
        XCTAssertFalse(model.isSending)
    }

    func testTheServersOwnWordsShowUnderTheirField() async {
        let model = filled()
        let refused = APIError(status: 400, code: "validation", message: "Check the form.", fields: ["email": "Enter a real email address."])
        let outcome = await model.send(isSignedOut: true) { _ in throw refused }
        XCTAssertEqual(outcome, .stays)
        XCTAssertEqual(model.emailError, "Enter a real email address.")
        XCTAssertNil(model.formError)
        model.write(email: "ada@example.com")
        XCTAssertNil(model.emailError)
    }

    func testTooManyAndOffline() async {
        let model = filled()
        let tooMany = APIError(status: 429, code: "rate_limited", message: "That's a lot of feedback. Try again tomorrow.")
        _ = await model.send(isSignedOut: false) { _ in throw tooMany }
        XCTAssertEqual(model.formError, "That's a lot of feedback. Try again tomorrow.")
        let offline = APIError(status: 0, code: "network", message: "You're offline.")
        _ = await model.send(isSignedOut: false) { _ in throw offline }
        XCTAssertEqual(model.formError, SendFeedbackModel.fallback)
        // The words are still there to send again.
        XCTAssertEqual(model.message, "Let me save my size once.")
    }

    func testAnOlderServerHasNoFeedback() async {
        let model = filled()
        let missing = APIError(status: 404, code: "not_found", message: "Not found.")
        let outcome = await model.send(isSignedOut: false) { _ in throw missing }
        XCTAssertEqual(outcome, .notThere)
    }
}

@MainActor
final class OrderFeedbackTests: XCTestCase {
    /// Stands in for PUT /api/orders/{id}/feedback: keeps what it gets, as the server does.
    private actor Server {
        private(set) var bodies: [OrderFeedbackBody] = []
        private let failure: APIError?

        init(failure: APIError? = nil) {
            self.failure = failure
        }

        func save(_ body: OrderFeedbackBody) throws -> OrderFeedbackItem {
            bodies.append(body)
            if let failure { throw failure }
            return OrderFeedbackItem(lineId: body.lineId, title: "Boot", answer: OrderAnswerGiven(answer: body.answer, about: body.about, note: body.note))
        }
    }

    private func question(_ item: OrderFeedbackItem, _ server: Server) -> OrderQuestion {
        OrderQuestion(item: item, save: { try await server.save($0) })
    }

    func testAnAnswerIsSavedAsItIsTapped() async {
        let server = Server()
        let asked = question(OrderFeedbackItem(lineId: "ol_1", title: "Boot"), server)
        XCTAssertNil(asked.chosen)
        XCTAssertFalse(asked.showsForm)
        await asked.choose(.love)
        XCTAssertEqual(asked.chosen, .love)
        XCTAssertTrue(asked.showsSaved)
        XCTAssertTrue(asked.showsForm)
        // The same answer again is nothing to save.
        await asked.choose(.love)
        XCTAssertEqual(asked.savedCount, 1)
        let bodies = await server.bodies
        XCTAssertEqual(bodies, [OrderFeedbackBody(lineId: "ol_1", answer: .love, about: [], note: "")])
    }

    func testAnotherAnswerKeepsWhatWasSaved() async {
        let server = Server()
        let given = OrderAnswerGiven(answer: .love, about: [.quality, .photos], note: "Lovely stitching")
        let asked = question(OrderFeedbackItem(lineId: "ol_1", title: "Boot", answer: given), server)
        asked.open()
        // Not saved yet: it must not go along.
        asked.toggle(.fit)
        await asked.choose(.okay)
        let bodies = await server.bodies
        XCTAssertEqual(bodies, [OrderFeedbackBody(lineId: "ol_1", answer: .okay, about: [.quality, .photos], note: "Lovely stitching")])
    }

    func testSaveSendsTheChipsAndTheNoteAndCloses() async {
        let server = Server()
        let asked = question(OrderFeedbackItem(lineId: "ol_1", title: "Boot", answer: OrderAnswerGiven(answer: .love)), server)
        XCTAssertEqual(asked.added, [])
        asked.open()
        asked.toggle(.quality)
        asked.toggle(.fit)
        asked.toggle(.quality)
        asked.write(note: "  Fits well. " + String(repeating: "x", count: 400))
        XCTAssertEqual(FeedbackText.length(asked.note), 300)
        asked.write(note: "  Fits well. ")
        // Opening and writing saved nothing, so VoiceOver isn't told that it did.
        XCTAssertEqual(asked.savedCount, 0)
        await asked.saveMore()
        XCTAssertEqual(asked.savedCount, 1)
        XCTAssertFalse(asked.showsForm)
        XCTAssertEqual(asked.added, ["Fit", "Fits well."])
        let bodies = await server.bodies
        XCTAssertEqual(bodies, [OrderFeedbackBody(lineId: "ol_1", answer: .love, about: [.fit], note: "Fits well.")])
    }

    func testAFailedAnswerGoesBack() async {
        let late = Server(failure: APIError(status: 422, code: "invalid", message: "It's too late to change this."))
        let asked = question(OrderFeedbackItem(lineId: "ol_1", title: "Boot"), late)
        await asked.choose(.love)
        XCTAssertNil(asked.chosen)
        XCTAssertEqual(asked.error, "It's too late to change this.")
        XCTAssertEqual(asked.savedCount, 0)
        let offline = question(OrderFeedbackItem(lineId: "ol_1", title: "Boot"), Server(failure: APIError(status: 0, code: "network", message: "You're offline.")))
        await offline.choose(.love)
        XCTAssertEqual(offline.error, OrderQuestion.fallback)
    }

    func testAfterItsTimeAnAnswerIsOnlyShown() async {
        let server = Server()
        let asked = question(OrderFeedbackItem(lineId: "ol_1", title: "Boot", answer: OrderAnswerGiven(answer: .love), canAnswer: false), server)
        await asked.choose(.okay)
        asked.open()
        XCTAssertFalse(asked.showsForm)
        let bodies = await server.bodies
        XCTAssertTrue(bodies.isEmpty)
    }

    func testLoadingAgainKeepsWhatIsBeingWritten() {
        let model = OrderFeedbackModel()
        let save: OrderQuestion.Save = { _ in throw APIError(status: 0, code: "network", message: "You're offline.") }
        let first = OrderFeedbackItem(lineId: "ol_1", title: "Boot", answer: OrderAnswerGiven(answer: .love))
        let second = OrderFeedbackItem(lineId: "ol_2", title: "Hoodie")
        model.show([first, second], save: save)
        model.questions[0].open()
        model.questions[0].write(note: "Fits")
        model.show([first, OrderFeedbackItem(lineId: "ol_2", title: "Hoodie", answer: OrderAnswerGiven(answer: .okay))], save: save)
        XCTAssertEqual(model.questions[0].note, "Fits")
        XCTAssertEqual(model.questions[1].chosen, .okay)
        // The server has nothing left to ask: the section goes.
        model.show([], save: save)
        XCTAssertTrue(model.questions.isEmpty)
    }

    func testTheServersAnswer() throws {
        let json = #"""
        { "items": [
          { "lineId": "ol_1", "productId": "p_1", "title": "Archive Brogue Boot", "variantLabel": "UK 9",
            "image": { "src": "/api/media/boot.jpg", "alt": "", "width": 1200, "height": 1500 },
            "answer": { "answer": "love", "about": ["quality", "colour"], "note": "Lovely stitching", "answeredAt": "2026-12-23T17:00:00.000Z" },
            "canAnswer": true, "until": "2027-01-22T17:00:00.000Z" },
          { "lineId": "ol_2", "productId": "p_2", "title": "Hoodie", "variantLabel": "", "image": null,
            "answer": null, "canAnswer": true, "until": "2027-03-22T17:00:00.000Z" }
        ] }
        """#
        let items = try JSONDecoder().decode(OrderFeedbackPage.self, from: Data(json.utf8)).items
        XCTAssertEqual(items.map(\.lineId), ["ol_1", "ol_2"])
        XCTAssertEqual(items[0].answer, OrderAnswerGiven(answer: .love, about: [.quality], note: "Lovely stitching"))
        XCTAssertEqual(items[0].image?.src, "/api/media/boot.jpg")
        XCTAssertNil(items[1].answer)
        XCTAssertTrue(items[1].canAnswer)
    }

    func testAllOfTheAnswerGoes() throws {
        let body = OrderFeedbackBody(lineId: "ol_1", answer: .notForMe, about: [], note: "")
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: Any])
        XCTAssertEqual(Set(json.keys), ["lineId", "answer", "about", "note"])
        XCTAssertEqual(json["answer"] as? String, "not_for_me")
    }
}
