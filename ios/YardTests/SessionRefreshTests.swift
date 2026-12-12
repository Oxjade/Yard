import XCTest
@testable import Yard

// SessionStore.refresh (Core/Stores/SessionStore.swift): only a 2xx answer says who is signed in.
// A failed read keeps an earlier answer; with none yet (a cold launch while the server restarts)
// the app stays "connecting" and tries again after 1, 2, 4, 8 and 15 s, never "signed out".

final class SessionRetryTests: XCTestCase {
    func testAFailureKeepsAnEarlierAnswer() {
        XCTAssertEqual(SessionRetry.afterFailure(hasAnswer: true, retryPending: false, triesSoFar: 0), .keepState)
        XCTAssertEqual(SessionRetry.afterFailure(hasAnswer: true, retryPending: true, triesSoFar: 3), .keepState)
    }

    func testNoAnswerYetRetriesWithBackoffThenGivesUp() {
        XCTAssertEqual(SessionRetry.delays, [1, 2, 4, 8, 15])
        let steps = (0...5).map { SessionRetry.afterFailure(hasAnswer: false, retryPending: false, triesSoFar: $0) }
        XCTAssertEqual(steps, [.retry(after: 1), .retry(after: 2), .retry(after: 4), .retry(after: 8), .retry(after: 15), .giveUp])
    }

    func testAPendingTryIsNotScheduledTwice() {
        XCTAssertEqual(SessionRetry.afterFailure(hasAnswer: false, retryPending: true, triesSoFar: 1), .waitForRetry)
    }
}

/// Answers every request in order (the last one repeats) and counts them.
private final class SessionStubProtocol: URLProtocol {
    static var answers: [(status: Int, body: String)] = []
    static var requests = 0

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let all = SessionStubProtocol.answers
        let index = min(SessionStubProtocol.requests, max(0, all.count - 1))
        SessionStubProtocol.requests += 1
        let answer = all.isEmpty ? (status: 200, body: "{}") : all[index]
        let response = HTTPURLResponse(url: request.url!, statusCode: answer.status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(answer.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

@MainActor
final class SessionStoreRefreshTests: XCTestCase {
    private let signedIn = #"{"shopper":{"id":"u_1","name":"Ada Obi","email":"ada@example.com","status":"active","demo":false,"photoSrc":null,"brands":[]},"brand":null,"sampleData":false}"#
    private let signedOut = #"{"shopper":null,"brand":null,"sampleData":false}"#
    private let badGateway = #"{"error":{"code":"bad_gateway","message":"Yard is restarting."}}"#

    /// A store whose requests get `answers`; long delays by default, so no retry fires mid-test.
    private func store(_ answers: [(status: Int, body: String)], delays: [Double] = [60, 60, 60, 60, 60]) -> SessionStore {
        SessionStubProtocol.answers = answers
        SessionStubProtocol.requests = 0
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [SessionStubProtocol.self]
        return SessionStore(api: APIClient(session: URLSession(configuration: config)), retryDelays: delays)
    }

    private func waitUntilLoaded(_ s: SessionStore) async throws {
        var waited = 0
        while !s.hasLoaded && waited < 100 {
            try await Task.sleep(nanoseconds: 30_000_000)
            waited += 1
        }
    }

    func testA2xxWithoutAShopperIsSignedOut() async {
        let s = store([(status: 200, body: signedOut)])
        await s.refresh()
        XCTAssertTrue(s.hasLoaded)
        XCTAssertFalse(s.isSignedIn)
        XCTAssertTrue(s.isConfirmedSignedOut)
        XCTAssertFalse(s.isRetrying)
        XCTAssertNil(s.lastError)
    }

    func testAFailedFirstReadIsNotSignedOutAndRetries() async {
        let s = store([(status: 502, body: badGateway)])
        await s.refresh()
        XCTAssertFalse(s.hasLoaded, "still connecting: no sign-in card, no sign-in sheet")
        XCTAssertFalse(s.isSignedIn)
        XCTAssertFalse(s.isConfirmedSignedOut)
        XCTAssertTrue(s.isRetrying, "a try is scheduled")
        XCTAssertEqual(s.lastError?.status, 502)
    }

    func testAnEmpty2xxIsNotAnAnswer() async {
        let s = store([(status: 200, body: "")])
        await s.refresh()
        XCTAssertFalse(s.hasLoaded)
        XCTAssertFalse(s.isConfirmedSignedOut)
        XCTAssertTrue(s.isRetrying)
    }

    func testAFailureKeepsAnEarlierAnswer() async {
        let s = store([(status: 200, body: signedIn), (status: 503, body: badGateway)])
        await s.refresh()
        XCTAssertEqual(s.shopper?.id, "u_1")
        await s.refresh()
        XCTAssertEqual(s.shopper?.id, "u_1", "the shopper stays signed in")
        XCTAssertTrue(s.hasLoaded)
        XCTAssertFalse(s.isRetrying)
        XCTAssertEqual(s.lastError?.status, 503)
    }

    func testTheRetryPicksUpTheAnswer() async throws {
        let s = store([(status: 502, body: badGateway), (status: 200, body: signedIn)], delays: [0.05, 0.05])
        await s.refresh()
        XCTAssertFalse(s.hasLoaded)
        try await waitUntilLoaded(s)
        XCTAssertTrue(s.hasLoaded)
        XCTAssertEqual(s.shopper?.id, "u_1")
        XCTAssertFalse(s.isRetrying)
        XCTAssertEqual(SessionStubProtocol.requests, 2)
    }

    func testOutOfTriesShowsWhatThereIs() async throws {
        let s = store([(status: 502, body: badGateway)], delays: [0.02, 0.02])
        await s.refresh()
        try await waitUntilLoaded(s)
        XCTAssertTrue(s.hasLoaded, "after the last try: as before")
        XCTAssertFalse(s.isSignedIn)
        XCTAssertFalse(s.isConfirmedSignedOut, "the server never said so: checkout doesn't open sign-in by itself")
        XCTAssertFalse(s.isRetrying)
        XCTAssertEqual(SessionStubProtocol.requests, 3, "the first read and two tries")
    }
}
