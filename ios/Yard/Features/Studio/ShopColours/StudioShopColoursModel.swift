import Foundation
import Observation

// Studio › Me › Shop colours: what the server sends and takes (GET/PUT
// /api/studio/storefront/colours, GET …/preview) and the screen's state. The server owns the looks
// and works out every colour; the app only picks. A save changes the colours and nothing else, on
// the live shop at once (or in the unpublished shop, `live: false`).

// MARK: - From the server

/// What a shop has now: one of Yard's six colours on the classic black page (`colours` nil), or a
/// pair of its own.
struct StudioShopColoursNow: Decodable, Hashable, Sendable {
    let accent: String
    let colours: ShopColours?
    let palette: ShopPalette?

    init(accent: String, colours: ShopColours?, palette: ShopPalette?) {
        self.accent = accent
        self.colours = colours
        self.palette = palette
    }

    enum CodingKeys: String, CodingKey { case accent, colours, palette }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        accent = c.lenient(.accent, "violet")
        colours = c.lenientOptional(.colours)
        palette = c.lenientOptional(.palette)
    }
}

/// One of Yard's looks: a dot in the row. One that can't be drawn is left out of the list.
struct StudioShopLook: Decodable, Hashable, Sendable, Identifiable {
    let id: String
    let name: String
    let accent: String
    /// Nil: the classic black page in `accent`.
    let colours: ShopColours?
    let palette: ShopPalette

    /// The two colours it is made of: a classic one is the black page with its accent.
    var pair: ShopColours { colours ?? ShopColours(page: palette.page, main: palette.main) }
}

/// GET /api/studio/storefront/colours.
struct StudioShopColours: Decodable, Sendable {
    let current: StudioShopColoursNow
    /// The shop is published: a save shows at once.
    let live: Bool
    let looks: [StudioShopLook]

    init(current: StudioShopColoursNow, live: Bool, looks: [StudioShopLook]) {
        self.current = current
        self.live = live
        self.looks = looks
    }

    enum CodingKeys: String, CodingKey { case current, live, looks }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let now = try c.decode(StudioShopColoursNow.self, forKey: .current)
        guard now.palette != nil else {
            throw DecodingError.dataCorruptedError(forKey: .current, in: c, debugDescription: "No palette to draw the shop with")
        }
        current = now
        live = c.lenient(.live, false)
        looks = c.lenient(.looks, LenientArray<StudioShopLook>()).items
    }
}

/// PUT /api/studio/storefront/colours.
struct StudioShopColoursSaved: Decodable, Sendable {
    let live: Bool
    let current: StudioShopColoursNow?

    init(live: Bool, current: StudioShopColoursNow?) {
        self.live = live
        self.current = current
    }

    enum CodingKeys: String, CodingKey { case live, current }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        live = c.lenient(.live, false)
        current = c.lenientOptional(.current)
    }
}

/// GET /api/studio/storefront/colours/preview.
struct StudioShopColoursWorkedOut: Decodable, Sendable {
    let palette: ShopPalette
}

/// The part of GET /api/studio/storefront the picture of the shop needs: its cover.
struct StudioStorefrontCover: Decodable, Sendable {
    struct Version: Decodable, Sendable {
        let config: StorefrontConfig
    }

    let live: Version?
    let draft: Version?

    enum CodingKeys: String, CodingKey { case live, draft }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        live = c.lenientOptional(.live)
        draft = c.lenientOptional(.draft)
    }

    var url: URL? {
        guard let config = (live ?? draft)?.config else { return nil }
        // Read as the brand: before the shop is listed its cover is private.
        if let id = config.coverMediaId, !id.isEmpty { return Config.url(for: Config.mediaPath(id: id) + "?as=brand") }
        return config.coverURL
    }
}

// MARK: - To the server

/// What the seller picked. With `colours` the pair decides; without, the accent of the black shop.
struct ShopColoursChoice: Encodable, Hashable, Sendable {
    let accent: String
    let colours: ShopColours?

    /// The same shop to look at (a pair saved next to another accent is still that pair).
    func matches(accent: String, colours: ShopColours?) -> Bool {
        if self.colours == nil && colours == nil { return self.accent == accent }
        return self.colours == colours
    }

    enum CodingKeys: String, CodingKey { case accent, colours }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(accent, forKey: .accent)
        // Always there: null is what goes back to the classic black shop.
        if let colours {
            try c.encode(colours, forKey: .colours)
        } else {
            try c.encodeNil(forKey: .colours)
        }
    }
}

extension StudioAPI {
    /// GET /api/studio/storefront/colours (any member): the shop's colours now and the looks.
    static func shopColours() async throws -> StudioShopColours {
        try await APIClient.shared.get("/api/studio/storefront/colours", as: StudioShopColours.self)
    }

    /// GET /api/studio/storefront/colours/preview?page=&main= (any member): the palette a pair gives.
    static func shopColoursPreview(_ colours: ShopColours) async throws -> ShopPalette {
        let query: [URLQueryItem] = [
            URLQueryItem(name: "page", value: colours.page.text),
            URLQueryItem(name: "main", value: colours.main.text),
        ]
        return try await APIClient.shared.get("/api/studio/storefront/colours/preview", query: query, as: StudioShopColoursWorkedOut.self).palette
    }

    /// PUT /api/studio/storefront/colours (content.publish): only the colours change.
    static func saveShopColours(_ choice: ShopColoursChoice) async throws -> StudioShopColoursSaved {
        try await APIClient.shared.put("/api/studio/storefront/colours", body: choice, as: StudioShopColoursSaved.self)
    }

    /// The shop's cover (GET /api/studio/storefront, any member): the live one, else the draft's.
    static func shopCover() async throws -> URL? {
        try await APIClient.shared.get("/api/studio/storefront", as: StudioStorefrontCover.self).url
    }
}

/// The calls the screen makes, so tests can answer them.
struct StudioShopColoursService {
    var load: () async throws -> StudioShopColours
    var preview: (_ colours: ShopColours) async throws -> ShopPalette
    var save: (_ choice: ShopColoursChoice) async throws -> StudioShopColoursSaved
    var cover: () async throws -> URL?
    var pieces: () async throws -> [StudioProduct]

    static var live: StudioShopColoursService {
        StudioShopColoursService(
            load: { try await StudioAPI.shopColours() },
            preview: { colours in try await StudioAPI.shopColoursPreview(colours) },
            save: { choice in try await StudioAPI.saveShopColours(choice) },
            cover: { try await StudioAPI.shopCover() },
            pieces: { try await StudioAPI.products(status: "all", q: "", lowStock: false, offset: 0).products }
        )
    }
}

// MARK: - Model

enum StudioShopColoursRules {
    /// Wait this long after the last change before asking for a mixed pair's palette.
    static let previewDebounceNanos: UInt64 = 300_000_000
    /// The seller's own mix, as a dot (never a look's id: those are single words from the server).
    static let ownDot = "own-colours"
}

/// The Shop colours screen. It lives as long as the screen: leaving with an unsaved choice drops it.
@Observable
@MainActor
final class StudioShopColoursModel {
    /// One dot of the row.
    struct Dot: Identifiable, Hashable, Sendable {
        let id: String
        let name: String
        let palette: ShopPalette
    }

    /// The shop as saved.
    private(set) var saved: StudioShopColoursNow?
    private(set) var looks: [StudioShopLook] = []
    private(set) var choice: ShopColoursChoice?
    /// A pair that is nobody's look, kept as a dot of its own while the seller tries the others.
    private(set) var own: ShopColours?
    private(set) var saving: Bool = false
    private(set) var loadError: String?
    /// For the picture of the shop. Missing ones are drawn as plain blocks.
    private(set) var cover: URL?
    private(set) var pieces: [StudioProduct] = []

    /// What the server worked out for the pairs mixed on this visit.
    private var workedOut: [ShopColours: ShopPalette] = [:]
    private let service: StudioShopColoursService
    private let debounceNanos: UInt64
    @ObservationIgnored private var previewTask: Task<Void, Never>?

    init(service: StudioShopColoursService = .live, debounceNanos: UInt64 = StudioShopColoursRules.previewDebounceNanos) {
        self.service = service
        self.debounceNanos = debounceNanos
    }

    /// Previews and snapshots: already loaded.
    convenience init(preview: StudioShopColours, cover: URL? = nil, pieces: [StudioProduct] = []) {
        self.init()
        show(preview)
        self.cover = cover
        self.pieces = pieces
    }

    // MARK: What the screen shows

    /// The look the choice is, nil for the seller's own mix.
    var look: StudioShopLook? {
        guard let choice else { return nil }
        return looks.first { choice.matches(accent: $0.accent, colours: $0.colours) }
    }

    /// The row: the seller's own mix first, then Yard's looks in the server's order.
    var dots: [Dot] {
        var row: [Dot] = []
        if let own { row.append(Dot(id: StudioShopColoursRules.ownDot, name: "Yours", palette: drawn(own))) }
        for look in looks { row.append(Dot(id: look.id, name: look.name, palette: look.palette)) }
        return row
    }

    var pickedDot: String? {
        if let look { return look.id }
        return own != nil && choice?.colours == own ? StudioShopColoursRules.ownDot : nil
    }

    /// The colours the preview and the wells are drawn from.
    var palette: ShopPalette? {
        guard let choice else { return nil }
        if let colours = choice.colours { return drawn(colours) }
        if let look { return look.palette }
        return saved?.accent == choice.accent ? saved?.palette : nil
    }

    /// What the two wells show: the pair, or what the picked look is made of.
    var pair: ShopColours? {
        choice?.colours ?? palette.map { ShopColours(page: $0.page, main: $0.main) }
    }

    var isDirty: Bool {
        guard let choice, let saved else { return false }
        return !choice.matches(accent: saved.accent, colours: saved.colours)
    }

    /// The server's palette for a pair, or black and white text on the two colours until it answers.
    private func drawn(_ colours: ShopColours) -> ShopPalette {
        known(colours) ?? ShopPalette.guess(colours)
    }

    private func known(_ colours: ShopColours) -> ShopPalette? {
        if let look = looks.first(where: { $0.pair == colours }) { return look.palette }
        if let saved, saved.colours == colours, let palette = saved.palette { return palette }
        return workedOut[colours]
    }

    // MARK: Loading

    func load(studio: StudioStore) async {
        guard saved == nil else { return }
        loadError = nil
        let service = self.service
        do {
            show(try await studio.call { try await service.load() })
        } catch {
            if (error as? APIError)?.isCancelled != true {
                loadError = APIError.message(for: error)
            }
            return
        }
        // The picture is a bonus: the colours work without it. Set together, so one photo never
        // replaces another.
        async let foundCover: URL? = self.findCover(studio: studio)
        async let foundPieces: [StudioProduct] = self.findPieces(studio: studio)
        let found = await (foundCover, foundPieces)
        cover = found.0
        pieces = found.1
    }

    private func findCover(studio: StudioStore) async -> URL? {
        let service = self.service
        guard let url = try? await studio.call({ try await service.cover() }) else { return nil }
        return url
    }

    /// Pieces with a photo, the ones on sale first.
    private func findPieces(studio: StudioStore) async -> [StudioProduct] {
        let service = self.service
        guard let all = try? await studio.call({ try await service.pieces() }) else { return [] }
        let pictured = all.filter { $0.imageURL != nil }
        return pictured.filter { $0.isLive } + pictured.filter { !$0.isLive }
    }

    private func show(_ data: StudioShopColours) {
        looks = data.looks
        wear(data.current)
    }

    /// `now` is what the shop has: picked, with a dot of its own when it is nobody's look.
    private func wear(_ now: StudioShopColoursNow) {
        saved = now
        choice = ShopColoursChoice(accent: now.accent, colours: now.colours)
        if let colours = now.colours, look == nil { own = colours }
    }

    // MARK: Picking

    func pick(_ dot: Dot, studio: StudioStore) {
        guard !saving, dot.id != pickedDot else { return }
        if dot.id == StudioShopColoursRules.ownDot {
            guard let own else { return }
            choice = ShopColoursChoice(accent: choice?.accent ?? "violet", colours: own)
            // Asked again if it couldn't be worked out when it was mixed.
            workOut(own, studio: studio)
        } else if let look = looks.first(where: { $0.id == dot.id }) {
            choice = ShopColoursChoice(accent: look.accent, colours: look.colours)
        }
    }

    /// One colour of the seller's own, starting from whatever is picked now.
    func mix(page: ShopHex? = nil, main: ShopHex? = nil, studio: StudioStore) {
        guard !saving, let now = pair else { return }
        let next = ShopColours(page: page ?? now.page, main: main ?? now.main)
        // The wells report the colour they were given when they open: that is no change.
        guard next != now else { return }
        let accent = choice?.accent ?? "violet"
        // A mix that is one of the looks, the classic ones included, is that look (as on the website).
        let same = looks.filter { $0.pair == next }
        if let look = same.first(where: { $0.accent == accent }) ?? same.first {
            choice = ShopColoursChoice(accent: look.accent, colours: look.colours)
        } else {
            choice = ShopColoursChoice(accent: accent, colours: next)
            own = next
        }
        workOut(next, studio: studio)
    }

    /// Asks for the pair's real palette once the seller stops moving. The guess stays if it can't be read.
    private func workOut(_ colours: ShopColours, studio: StudioStore) {
        previewTask?.cancel()
        previewTask = nil
        guard known(colours) == nil else { return }
        let service = self.service
        let wait = debounceNanos
        previewTask = Task { @MainActor [weak self] in
            if wait > 0 { try? await Task.sleep(nanoseconds: wait) }
            guard !Task.isCancelled else { return }
            guard let palette = try? await studio.call({ try await service.preview(colours) }) else { return }
            self?.workedOut[colours] = palette
        }
    }

    /// Waits for the preview on its way (tests).
    func waitForPreview() async {
        await previewTask?.value
    }

    // MARK: Saving

    /// Saves the choice: the line to show, or the error (the choice stays). Nil when there was nothing
    /// to save.
    func save(studio: StudioStore) async -> Result<String, Error>? {
        guard isDirty, !saving, let sent = choice else { return nil }
        saving = true
        defer { saving = false }
        let service = self.service
        // The shop being saved, even if the seller has moved to another brand when the answer comes.
        let handle = studio.activeBrand?.handle
        do {
            let answer = try await studio.call { try await service.save(sent) }
            wear(answer.current ?? StudioShopColoursNow(accent: sent.accent, colours: sent.colours, palette: palette))
            guard answer.live else { return .success("Saved. They show when you publish your shop.") }
            if let handle {
                // The brand page opens in them straight away.
                ShopPaletteMemory.saved(saved?.colours == nil ? nil : saved?.palette, for: handle)
            }
            return .success("Your shop has its new colours.")
        } catch {
            if (error as? APIError)?.isCancelled == true { return nil }
            return .failure(error)
        }
    }
}
