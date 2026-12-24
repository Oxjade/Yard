import Foundation

// What POST /api/quality takes (Docs/quality.md): one visit to one screen, and what went wrong on it.
// Nothing here says who it was, what they typed or what an answer held.

/// What can go wrong. The website also sends `error`, and `stuck`, which the app can't tell for sure.
enum QualityKind: String, Encodable, Sendable {
    case crash
    case failed
    case slow
    case frozen
    case photo
}

struct QualityVisit: Encodable, Equatable, Sendable {
    /// The website's path for the screen (`sitePath`).
    let path: String
    /// Milliseconds until the content was there; nil when unknown.
    let ms: Int?
    /// Whole seconds in front.
    let seconds: Int
    let bad: [QualityKind]

    private enum CodingKeys: String, CodingKey {
        case path, ms, seconds, bad
    }

    /// Written by hand: every field is always there, also when it is null.
    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(path, forKey: .path)
        try container.encode(ms, forKey: .ms)
        try container.encode(seconds, forKey: .seconds)
        try container.encode(bad, forKey: .bad)
    }
}

struct QualityProblem: Encodable, Hashable, Sendable {
    let kind: QualityKind
    let path: String
    /// `http_500`, `timeout`, `screen`, `ns_range_exception`, `sigtrap`…
    let code: String?
    /// `GET /api/cart`: never the query.
    let api: String?
    /// A crash's own words, cleaned (`QualityWords.message`).
    let message: String?
    /// Up to three places in Yard's own code (`where`), for a crash and a freeze only.
    let place: String?
    /// The app died and tells it at its next start: that visit was never sent.
    let killed: Bool

    init(kind: QualityKind, path: String, code: String? = nil, api: String? = nil, message: String? = nil, place: String? = nil, killed: Bool = false) {
        self.kind = kind
        self.path = path
        self.code = code
        self.api = api
        self.message = message
        self.place = place
        self.killed = killed
    }

    private enum CodingKeys: String, CodingKey {
        case kind, path, code, api, message, killed
        case place = "where"
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(kind, forKey: .kind)
        try container.encode(path, forKey: .path)
        try container.encode(code, forKey: .code)
        try container.encode(api, forKey: .api)
        try container.encode(message, forKey: .message)
        try container.encode(place, forKey: .place)
        try container.encode(killed, forKey: .killed)
    }
}

/// One request's worth: at most 20 visits, 20 problems and 8 KB.
struct QualityBatch: Encodable, Equatable, Sendable {
    static let maxVisits: Int = 20
    static let maxProblems: Int = 20
    static let maxBytes: Int = 8 * 1024

    /// The version the visits and problems are from (a crash can be an older one's): "1.4.0 (12)".
    let app: String
    let visits: [QualityVisit]
    let problems: [QualityProblem]

    /// Everything, in as few requests as the limits allow. One that is too big on its own is dropped.
    static func batches(app: String, visits: [QualityVisit], problems: [QualityProblem]) -> [QualityBatch] {
        let encoder = JSONEncoder()
        // One more for the comma between two of them.
        func size<T: Encodable>(_ value: T) -> Int {
            guard let data = try? encoder.encode(value) else { return maxBytes }
            return data.count + 1
        }
        let empty: Int = size(QualityBatch(app: app, visits: [], problems: []))
        var all: [QualityBatch] = []
        var someVisits: [QualityVisit] = []
        var someProblems: [QualityProblem] = []
        var bytes: Int = empty

        func close() {
            guard !someVisits.isEmpty || !someProblems.isEmpty else { return }
            all.append(QualityBatch(app: app, visits: someVisits, problems: someProblems))
            someVisits = []
            someProblems = []
            bytes = empty
        }

        for visit in visits {
            let more: Int = size(visit)
            guard empty + more <= maxBytes else { continue }
            if someVisits.count == maxVisits || bytes + more > maxBytes { close() }
            someVisits.append(visit)
            bytes += more
        }
        for problem in problems {
            let more: Int = size(problem)
            guard empty + more <= maxBytes else { continue }
            if someProblems.count == maxProblems || bytes + more > maxBytes { close() }
            someProblems.append(problem)
            bytes += more
        }
        close()
        return all
    }
}
