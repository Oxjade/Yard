import XCTest
import SwiftUI
import UIKit
@testable import Yard

// A shop's own colours: what the server sends, read leniently (anything missing or malformed is the
// classic shop, as before), the choice Studio sends back, and the Shop colours screen's state.

/// Answers copied from the website's own rules (src/lib/storefront/colours.ts), field for field.
enum ShopColoursFixtures {
    static let acid = """
    {"tone":"light","page":"#f5ff00","ink":"#080808","ink2":"#636705","surface":"#eef800","card":"#eaf400","elevated":"#e2eb01","line":"#d9e201","lineSoft":"#e3ec01","main":"#6d19d9","onMain":"#ffffff","mainHover":"#813cb8","mainText":"#6d19d9","mainEdge":null,"danger":"#ad3b4e"}
    """
    static let whiteViolet = """
    {"tone":"light","page":"#ffffff","ink":"#080808","ink2":"#696969","surface":"#f8f8f8","card":"#f4f4f4","elevated":"#ebebeb","line":"#e2e2e2","lineSoft":"#ececec","main":"#9452ff","onMain":"#080808","mainHover":"#a46cff","mainText":"#874be9","mainEdge":null,"danger":"#b73e52"}
    """
    static let forest = """
    {"tone":"dark","page":"#10291f","ink":"#f5f5f5","ink2":"#96a19d","surface":"#172f25","card":"#1b3229","elevated":"#223930","line":"#2b4138","lineSoft":"#21392f","main":"#c8ff3d","onMain":"#080808","mainHover":"#acdf39","mainText":"#c8ff3d","mainEdge":null,"danger":"#fe6b83"}
    """
    /// White buttons on a white page: they get an outline.
    static let whiteWhite = """
    {"tone":"light","page":"#ffffff","ink":"#080808","ink2":"#696969","surface":"#f8f8f8","card":"#f4f4f4","elevated":"#ebebeb","line":"#e2e2e2","lineSoft":"#ececec","main":"#ffffff","onMain":"#080808","mainHover":"#ffffff","mainText":"#707070","mainEdge":"#929292","danger":"#b73e52"}
    """
    /// The classic black shop with violet, and with acid.
    static let classicViolet = """
    {"tone":"dark","page":"#080808","ink":"#f5f5f5","ink2":"#858585","surface":"#0f0f0f","card":"#131313","elevated":"#1b1b1b","line":"#242424","lineSoft":"#1a1a1a","main":"#9452ff","onMain":"#080808","mainHover":"#a46cff","mainText":"#9757ff","mainEdge":null,"danger":"#ff5470"}
    """
    static let classicAcid = """
    {"tone":"dark","page":"#080808","ink":"#f5f5f5","ink2":"#858585","surface":"#0f0f0f","card":"#131313","elevated":"#1b1b1b","line":"#242424","lineSoft":"#1a1a1a","main":"#f5ff00","onMain":"#080808","mainHover":"#d1da01","mainText":"#f5ff00","mainEdge":null,"danger":"#ff5470"}
    """

    static func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    static func palette(_ json: String) throws -> ShopPalette { try decode(ShopPalette.self, json) }

    static func pair(_ page: UInt32, _ main: UInt32) -> ShopColours {
        ShopColours(page: ShopHex(rgb: page), main: ShopHex(rgb: main))
    }

    /// GET /api/studio/storefront/colours with five of the looks (and one from a newer server that
    /// this app can't draw).
    static func studio(current: String, live: Bool = true) throws -> StudioShopColours {
        try decode(StudioShopColours.self, """
        { "current": \(current), "live": \(live),
          "looks": [
            { "id": "violet", "name": "Violet", "accent": "violet", "colours": null, "palette": \(classicViolet) },
            { "id": "acid", "name": "Acid", "accent": "acid", "colours": null, "palette": \(classicAcid) },
            { "id": "loud", "name": "Loud", "accent": "violet", "colours": { "page": "#f5ff00", "main": "#6d19d9" }, "palette": \(acid) },
            { "id": "grape", "name": "Grape", "accent": "violet", "colours": { "page": "#ffffff", "main": "#9452ff" }, "palette": \(whiteViolet) },
            { "id": "forest", "name": "Forest", "accent": "acid", "colours": { "page": "#10291f", "main": "#c8ff3d" }, "palette": \(forest) },
            { "id": "tomorrow", "name": "Tomorrow", "accent": "violet", "colours": null, "palette": { "page": "red" } }
          ] }
        """)
    }

    static let currentViolet = #"{ "accent": "violet", "colours": null, "palette": \#(classicViolet) }"#
    static let currentLoud = ##"{ "accent": "violet", "colours": { "page": "#f5ff00", "main": "#6d19d9" }, "palette": \##(acid) }"##
}

// MARK: - From the server

final class ShopColoursDecodingTests: XCTestCase {
    private func decodeConfig(_ fields: String) throws -> StorefrontConfig {
        try ShopColoursFixtures.decode(StorefrontConfig.self, #"{ "template": "street", "accent": "acid", "intro": "Cut in Lagos."\#(fields) }"#)
    }

    func testAColourIsAHashAndSixDigits() {
        XCTAssertEqual(ShopHex("#6d19d9")?.rgb, 0x6D19D9)
        XCTAssertEqual(ShopHex("#F5FF00")?.text, "#f5ff00", "any case in, lower case out")
        XCTAssertEqual(ShopHex(rgb: 0x000A0B).text, "#000a0b", "leading zeros stay")
        for bad in ["", "#", "6d19d9", "#fff", "#6d19d", "#6d19d9ff", "#gggggg", "#+12345", "red", "#١٢٣٤٥٦"] {
            XCTAssertNil(ShopHex(bad), bad)
        }
    }

    func testAShopWithoutColoursIsAsBefore() throws {
        let config = try decodeConfig("")
        XCTAssertNil(config.colours)
        XCTAssertNil(config.palette)
        XCTAssertNil(config.shopPalette)
        XCTAssertEqual(config.accent, "acid")
        XCTAssertEqual(config.intro, "Cut in Lagos.")
    }

    func testAColouredShop() throws {
        let config = try decodeConfig(##", "colours": { "page": "#F5FF00", "main": "#6D19D9" }, "palette": \##(ShopColoursFixtures.acid)"##)
        XCTAssertEqual(config.colours, ShopColoursFixtures.pair(0xF5FF00, 0x6D19D9))
        let palette = try XCTUnwrap(config.shopPalette)
        XCTAssertEqual(palette.tone, .light)
        XCTAssertEqual(palette.page.rgb, 0xF5FF00)
        XCTAssertEqual(palette.ink.rgb, 0x080808)
        XCTAssertEqual(palette.ink2.rgb, 0x636705)
        XCTAssertEqual(palette.surface.rgb, 0xEEF800)
        XCTAssertEqual(palette.card.rgb, 0xEAF400)
        XCTAssertEqual(palette.elevated.rgb, 0xE2EB01)
        XCTAssertEqual(palette.line.rgb, 0xD9E201)
        XCTAssertEqual(palette.lineSoft.rgb, 0xE3EC01)
        XCTAssertEqual(palette.main.rgb, 0x6D19D9)
        XCTAssertEqual(palette.onMain.rgb, 0xFFFFFF)
        XCTAssertEqual(palette.mainText.rgb, 0x6D19D9)
        XCTAssertNil(palette.mainEdge)
        XCTAssertEqual(palette.danger.rgb, 0xAD3B4E)
    }

    func testAnOutlineComesWithButtonsCloseToThePage() throws {
        XCTAssertEqual(try ShopColoursFixtures.palette(ShopColoursFixtures.whiteWhite).mainEdge?.rgb, 0x929292)
    }

    func testAnythingBrokenMeansTheClassicShop() throws {
        let acid = ShopColoursFixtures.acid
        let pair = ##"{ "page": "#f5ff00", "main": "#6d19d9" }"##
        let half = ##"{ "page": "#f5ff00" }"##
        let named = ##"{ "page": "acid", "main": "#6d19d9" }"##
        let noPage = acid.replacingOccurrences(of: "\"page\":\"#f5ff00\",", with: "")
        let oddTone = acid.replacingOccurrences(of: "\"tone\":\"light\"", with: "\"tone\":\"dusk\"")
        XCTAssertNotEqual(noPage, acid)
        XCTAssertNotEqual(oddTone, acid)

        var broken: [(name: String, fields: String)] = []
        broken.append((name: "no palette", fields: ", \"colours\": \(pair)"))
        broken.append((name: "no colours", fields: ", \"palette\": \(acid)"))
        broken.append((name: "a null palette", fields: ", \"colours\": \(pair), \"palette\": null"))
        broken.append((name: "a colour missing", fields: ", \"colours\": \(half), \"palette\": \(acid)"))
        broken.append((name: "a colour that isn't one", fields: ", \"colours\": \(named), \"palette\": \(acid)"))
        broken.append((name: "a palette without its page", fields: ", \"colours\": \(pair), \"palette\": \(noPage)"))
        broken.append((name: "a palette with an odd tone", fields: ", \"colours\": \(pair), \"palette\": \(oddTone)"))
        broken.append((name: "lists", fields: ", \"colours\": [], \"palette\": []"))
        for item in broken {
            let config = try decodeConfig(item.fields)
            XCTAssertNil(config.shopPalette, item.name)
            XCTAssertEqual(config.intro, "Cut in Lagos.", "\(item.name): the rest of the shop still opens")
        }
    }

    func testACollectionBringsItsShopsColours() throws {
        func response(_ storefront: String) throws -> ShopCollectionResponse {
            try ShopColoursFixtures.decode(ShopCollectionResponse.self, """
            { "brand": { "id": "b_1", "handle": "kachi", "name": "Kachi" },
              "collection": { "id": "c_1", "handle": "rain", "name": "Rain" }, "products": []\(storefront) }
            """)
        }
        XCTAssertNil(try response("").storefront?.config.shopPalette)
        let coloured = try response(##", "storefront": { "version": 3, "publishedAt": "2026-12-01T10:00:00.000Z", "config": { "colours": { "page": "#10291f", "main": "#c8ff3d" }, "palette": \##(ShopColoursFixtures.forest) } }"##)
        XCTAssertEqual(coloured.storefront?.config.shopPalette?.page.rgb, 0x10291F)
        XCTAssertEqual(coloured.brand.handle, "kachi")
    }

    func testTheStudioAnswerDropsLooksItCannotDraw() throws {
        let data = try ShopColoursFixtures.studio(current: ShopColoursFixtures.currentLoud)
        XCTAssertEqual(data.looks.map(\.id), ["violet", "acid", "loud", "grape", "forest"])
        XCTAssertTrue(data.live)
        XCTAssertEqual(data.current.colours, ShopColoursFixtures.pair(0xF5FF00, 0x6D19D9))
        XCTAssertNil(data.looks.first?.colours)
        XCTAssertThrowsError(try ShopColoursFixtures.studio(current: #"{ "accent": "violet", "colours": null }"#), "nothing to draw: the screen offers to try again")
    }

    func testTheCoverIsTheLiveShopsElseTheDrafts() throws {
        func cover(_ json: String) throws -> String? {
            try ShopColoursFixtures.decode(StudioStorefrontCover.self, json).url?.absoluteString
        }
        let draft = #""draft": { "config": { "coverMediaId": "med_draft" } }"#
        XCTAssertEqual(try cover("{ \(draft), \"live\": null }")?.hasSuffix("/api/media/med_draft?as=brand"), true)
        XCTAssertEqual(try cover("{ \(draft), \"live\": { \"config\": { \"coverMediaId\": \"med_live\" } } }")?.hasSuffix("/api/media/med_live?as=brand"), true)
        XCTAssertNil(try cover(#"{ "draft": { "config": {} }, "live": null }"#))
    }
}

// MARK: - Colours

final class ShopThemeTests: XCTestCase {
    func testNoPaletteIsYard() {
        let theme = ShopTheme()
        XCTAssertNil(theme.palette)
        XCTAssertEqual(theme.yard.bg, Color.yard.bg)
        XCTAssertEqual(theme.yard.ink, Color.yard.ink)
        XCTAssertEqual(theme.yard.acid, Color.yard.acid)
        XCTAssertEqual(theme.yard.onAcid, Color.yard.onAcid)
        XCTAssertEqual(EnvironmentValues().yard.bg, Color.yard.bg)
        XCTAssertNil(EnvironmentValues().shopPalette)
    }

    func testAPaletteTakesOverTheTokens() throws {
        let palette = try ShopColoursFixtures.palette(ShopColoursFixtures.acid)
        let theme = ShopTheme(palette)
        XCTAssertEqual(ShopHex(theme.yard.bg), palette.page)
        XCTAssertEqual(ShopHex(theme.yard.ink), palette.ink)
        XCTAssertEqual(ShopHex(theme.yard.acid), palette.main)
        XCTAssertEqual(ShopHex(theme.yard.onAcid), palette.onMain)
        XCTAssertEqual(theme.yard.onPhoto, Color.yard.onPhoto, "words on a photo stay white")
        XCTAssertEqual(palette.colorScheme, .light)
        XCTAssertEqual(try ShopColoursFixtures.palette(ShopColoursFixtures.forest).colorScheme, .dark)
    }

    func testAColourSurvivesTheColourPicker() {
        for rgb: UInt32 in [0x000000, 0xFFFFFF, 0xF5FF00, 0x6D19D9, 0x10291F, 0xC8FF3D, 0x010203] {
            XCTAssertEqual(ShopHex(ShopHex(rgb: rgb).color).rgb, rgb)
        }
        let wide = ShopHex(Color(.displayP3, red: 0, green: 1, blue: 0, opacity: 1))
        XCTAssertEqual(wide.rgb & 0x00FF00, 0x00FF00, "a colour outside sRGB is brought inside")
    }

    func testTheGuessIsAlwaysReadable() {
        for page: UInt32 in [0xF5FF00, 0xFFFFFF, 0x10291F, 0xCF1020, 0x777777, 0xFF3D9A, 0x1A3CFF, 0x000000] {
            for main: UInt32 in [0x6D19D9, 0xFFFFFF, 0x080808, 0x9452FF, 0x777777] {
                let palette = ShopPalette.guess(ShopColoursFixtures.pair(page, main))
                XCTAssertEqual(palette.page.rgb, page)
                XCTAssertEqual(palette.main.rgb, main)
                XCTAssertGreaterThanOrEqual(palette.ink.contrast(with: palette.page), 4.5)
                XCTAssertGreaterThanOrEqual(palette.onMain.contrast(with: palette.main), 4.5)
                XCTAssertGreaterThanOrEqual(palette.mainText.contrast(with: palette.page), 4.5)
            }
        }
        XCTAssertNotNil(ShopPalette.guess(ShopColoursFixtures.pair(0xFFFFFF, 0xFFFFFF)).mainEdge)
        XCTAssertNil(ShopPalette.guess(ShopColoursFixtures.pair(0xF5FF00, 0x6D19D9)).mainEdge)
    }

    @MainActor
    func testShopsAreRememberedByHandle() throws {
        let handle = "Colour-Test-\(UUID().uuidString)"
        let palette = try ShopColoursFixtures.palette(ShopColoursFixtures.forest)
        XCTAssertNil(BrandProfileModel(handle: handle).theme.palette)
        XCTAssertEqual(ShopPaletteMemory.answered(palette, for: handle), palette)
        XCTAssertEqual(BrandProfileModel(handle: handle.lowercased()).theme.palette, palette, "a shop seen before opens in its colours")
        XCTAssertNil(ShopPaletteMemory.answered(nil, for: handle))
        XCTAssertNil(BrandProfileModel(handle: handle).theme.palette)
    }

    /// The public shop is cached for a while: right after a save its answer can still be the old one.
    @MainActor
    func testJustAfterASaveAnOlderAnswerDoesNotTakeTheColoursBack() throws {
        let handle = "colour-test-\(UUID().uuidString)"
        let old = try ShopColoursFixtures.palette(ShopColoursFixtures.forest)
        let new = try ShopColoursFixtures.palette(ShopColoursFixtures.acid)
        let start = Date(timeIntervalSinceReferenceDate: 800_000_000)
        func after(_ seconds: TimeInterval) -> Date { start.addingTimeInterval(seconds) }

        XCTAssertEqual(ShopPaletteMemory.answered(old, for: handle, now: start), old)
        ShopPaletteMemory.saved(new, for: handle, at: start)
        XCTAssertEqual(ShopPaletteMemory.answered(old, for: handle.uppercased(), now: after(1)), new)
        XCTAssertEqual(ShopPaletteMemory.answered(nil, for: handle, now: after(59)), new)
        XCTAssertEqual(ShopPaletteMemory.palette(for: handle), new, "the next page opens in them too")
        // Later the shop's own answer counts again: it may have been changed somewhere else.
        XCTAssertEqual(ShopPaletteMemory.answered(old, for: handle, now: after(60)), old)
        XCTAssertEqual(ShopPaletteMemory.palette(for: handle), old)
        XCTAssertNil(ShopPaletteMemory.answered(nil, for: handle, now: after(61)))

        // Back to a classic look: nothing to draw, whatever the older answer says.
        ShopPaletteMemory.saved(nil, for: handle, at: after(100))
        XCTAssertNil(ShopPaletteMemory.answered(old, for: handle, now: after(110)))
        XCTAssertNil(ShopPaletteMemory.palette(for: handle))
        XCTAssertEqual(ShopPaletteMemory.answered(old, for: handle, now: after(200)), old)
    }

    /// The block a coloured shop with no photo starts with waits until the pieces have answered.
    @MainActor
    func testAShopWithNoPhotoAtAllStopsWaiting() {
        XCTAssertTrue(BrandProfileModel(handle: "colour-test-\(UUID().uuidString)").heroPending)
        let brand = StorefrontBrand(id: "brd_colour", handle: "kachi", name: "Kachi Studio", city: "Lagos", country: "NG", currency: "NGN", categories: [], verified: true, forSale: true)
        let empty = BrandProfileModel(previewStorefront: PublicStorefront(brand: brand, storefront: nil, collections: []), story: nil, products: [], followers: nil)
        XCTAssertNil(empty.heroURL)
        XCTAssertFalse(empty.heroPending)
    }

    @MainActor
    func testTheStatusBarWindowComesAndGoes() throws {
        guard UIApplication.shared.connectedScenes.contains(where: { $0 is UIWindowScene }) else {
            throw XCTSkip("No window scene in the test host")
        }
        let bar = ShopStatusBarWindow()
        XCTAssertFalse(bar.isShowing)
        bar.show(.darkContent)
        XCTAssertTrue(bar.isShowing)
        bar.show(.lightContent)
        XCTAssertTrue(bar.isShowing)
        bar.show(nil)
        XCTAssertFalse(bar.isShowing)
    }
}

// MARK: - The Shop colours screen

@MainActor
final class StudioShopColoursModelTests: XCTestCase {
    private final class Calls {
        var previews: [ShopColours] = []
        var saves: [ShopColoursChoice] = []
        var live = true
        var previewError: Error?
        var saveError: Error?
        var loadErrors: [Error] = []
    }

    private func makeStudio(handle: String = "a") -> StudioStore {
        let name = "studio.colours.tests.\(UUID().uuidString)"
        let store = StudioStore(gate: StudioSessionGate(switcher: { _ in StudioSwitchResult(profile: nil) }), preferences: StudioPreferences(defaults: UserDefaults(suiteName: name)!))
        store.sync(shopper: Shopper(id: "u_1", name: "Ada", email: "a@b.c", brands: [ShopperBrand(id: "b_1", handle: handle, name: "A", role: "owner")]))
        return store
    }

    /// Answers with `current`, works out any pair as the white and violet palette, and saves what it
    /// is sent.
    private func service(_ calls: Calls, current: String = ShopColoursFixtures.currentViolet) throws -> StudioShopColoursService {
        let data = try ShopColoursFixtures.studio(current: current)
        let worked = try ShopColoursFixtures.palette(ShopColoursFixtures.whiteViolet)
        return StudioShopColoursService(
            load: {
                if !calls.loadErrors.isEmpty { throw calls.loadErrors.removeFirst() }
                return data
            },
            preview: { colours in
                calls.previews.append(colours)
                if let error = calls.previewError { throw error }
                return worked
            },
            save: { choice in
                calls.saves.append(choice)
                if let error = calls.saveError { throw error }
                return StudioShopColoursSaved(live: calls.live, current: StudioShopColoursNow(accent: choice.accent, colours: choice.colours, palette: worked))
            },
            cover: { URL(string: "https://example.com/cover.jpg") },
            pieces: { [] }
        )
    }

    private func dot(_ id: String, in model: StudioShopColoursModel) throws -> StudioShopColoursModel.Dot {
        try XCTUnwrap(model.dots.first { $0.id == id })
    }

    func testOpensOnWhatTheShopHas() async throws {
        let model = StudioShopColoursModel(service: try service(Calls()), debounceNanos: 0)
        XCTAssertNil(model.palette)
        await model.load(studio: makeStudio())
        XCTAssertEqual(model.pickedDot, "violet")
        XCTAssertEqual(model.palette?.main.rgb, 0x9452FF)
        XCTAssertEqual(model.pair, ShopColoursFixtures.pair(0x080808, 0x9452FF), "the wells show what the look is made of")
        XCTAssertFalse(model.isDirty)
        XCTAssertEqual(model.cover?.lastPathComponent, "cover.jpg")
        XCTAssertNil(model.loadError)
    }

    func testAFailedLoadCanBeTriedAgain() async throws {
        let calls = Calls()
        calls.loadErrors = [APIError(status: 500, code: "internal", message: "Something went wrong.")]
        let studio = makeStudio()
        let model = StudioShopColoursModel(service: try service(calls), debounceNanos: 0)
        await model.load(studio: studio)
        XCTAssertNotNil(model.loadError)
        XCTAssertNil(model.palette)
        await model.load(studio: studio)
        XCTAssertNil(model.loadError)
        XCTAssertEqual(model.pickedDot, "violet")
    }

    func testPickingALookAndGoingBack() async throws {
        let calls = Calls()
        let studio = makeStudio()
        let model = StudioShopColoursModel(service: try service(calls), debounceNanos: 0)
        await model.load(studio: studio)
        model.pick(try dot("acid", in: model), studio: studio)
        XCTAssertEqual(model.choice, ShopColoursChoice(accent: "acid", colours: nil))
        XCTAssertTrue(model.isDirty, "another of the six is a change too")
        model.pick(try dot("forest", in: model), studio: studio)
        XCTAssertEqual(model.pickedDot, "forest")
        XCTAssertEqual(model.palette?.tone, .dark)
        XCTAssertEqual(model.pair, ShopColoursFixtures.pair(0x10291F, 0xC8FF3D))
        model.pick(try dot("violet", in: model), studio: studio)
        XCTAssertFalse(model.isDirty, "back to what is saved")
        XCTAssertEqual(calls.previews, [], "Yard's looks come with their colours")
    }

    func testAMixOfTheirOwn() async throws {
        let calls = Calls()
        let studio = makeStudio()
        let model = StudioShopColoursModel(service: try service(calls, current: ShopColoursFixtures.currentLoud), debounceNanos: 0)
        await model.load(studio: studio)
        XCTAssertEqual(model.pickedDot, "loud")

        model.mix(page: ShopHex(rgb: 0xF5FF00), studio: studio)
        XCTAssertEqual(model.pickedDot, "loud", "the well reporting its own colour changes nothing")

        model.mix(page: ShopHex(rgb: 0xFFEEDD), studio: studio)
        XCTAssertEqual(model.pickedDot, StudioShopColoursRules.ownDot)
        XCTAssertEqual(model.dots.first?.name, "Yours")
        XCTAssertEqual(model.choice, ShopColoursChoice(accent: "violet", colours: ShopColoursFixtures.pair(0xFFEEDD, 0x6D19D9)))
        XCTAssertEqual(model.palette, ShopPalette.guess(ShopColoursFixtures.pair(0xFFEEDD, 0x6D19D9)), "a readable guess until the server answers")
        await model.waitForPreview()
        XCTAssertEqual(calls.previews, [ShopColoursFixtures.pair(0xFFEEDD, 0x6D19D9)])
        XCTAssertEqual(model.palette, try ShopColoursFixtures.palette(ShopColoursFixtures.whiteViolet))

        // Trying a look keeps the mix as a dot of its own.
        model.pick(try dot("grape", in: model), studio: studio)
        XCTAssertEqual(model.pickedDot, "grape")
        model.pick(try dot(StudioShopColoursRules.ownDot, in: model), studio: studio)
        XCTAssertEqual(model.choice?.colours, ShopColoursFixtures.pair(0xFFEEDD, 0x6D19D9))
        XCTAssertEqual(calls.previews.count, 1, "already worked out")
    }

    func testOnlyTheLastOfAFewQuickChangesIsAsked() async throws {
        let calls = Calls()
        let studio = makeStudio()
        let model = StudioShopColoursModel(service: try service(calls), debounceNanos: 20_000_000)
        await model.load(studio: studio)
        for page: UInt32 in [0x111111, 0x222222, 0x333333] {
            model.mix(page: ShopHex(rgb: page), studio: studio)
        }
        await model.waitForPreview()
        XCTAssertEqual(calls.previews, [ShopColoursFixtures.pair(0x333333, 0x9452FF)])
    }

    func testAMixThatIsALookIsThatLook() async throws {
        let calls = Calls()
        let studio = makeStudio()
        let model = StudioShopColoursModel(service: try service(calls), debounceNanos: 0)
        await model.load(studio: studio)
        model.mix(page: .white, studio: studio)
        await model.waitForPreview()
        XCTAssertEqual(model.pickedDot, "grape", "white with violet is Grape")
        XCTAssertEqual(calls.previews, [])
        XCTAssertFalse(model.dots.contains { $0.id == StudioShopColoursRules.ownDot })
    }

    /// Mixing back to black with a classic colour is the classic look again, not a pair of their own.
    func testMixingBackToAClassicLook() async throws {
        let calls = Calls()
        let studio = makeStudio()
        let model = StudioShopColoursModel(service: try service(calls), debounceNanos: 0)
        await model.load(studio: studio)
        model.mix(page: .white, studio: studio)
        XCTAssertEqual(model.pickedDot, "grape")
        model.mix(page: ShopHex(rgb: 0x080808), studio: studio)
        await model.waitForPreview()
        XCTAssertEqual(model.pickedDot, "violet")
        XCTAssertEqual(model.choice, ShopColoursChoice(accent: "violet", colours: nil))
        XCTAssertFalse(model.isDirty, "back to what is saved")
        XCTAssertFalse(model.dots.contains { $0.id == StudioShopColoursRules.ownDot })
        XCTAssertEqual(calls.previews, [], "a look comes with its colours")

        // Another of the six, from Violet's black page: that one's button colour.
        let acid = try XCTUnwrap(model.dots.first { $0.id == "acid" })
        model.mix(main: acid.palette.main, studio: studio)
        XCTAssertEqual(model.choice, ShopColoursChoice(accent: "acid", colours: nil))
    }

    /// Their mix kept its guess because the server couldn't be reached: picking it again asks again.
    func testTheirMixIsAskedAgainWhenItCouldNotBeRead() async throws {
        let calls = Calls()
        calls.previewError = APIError(status: 500, code: "internal", message: "Something went wrong.")
        let studio = makeStudio()
        let model = StudioShopColoursModel(service: try service(calls), debounceNanos: 0)
        await model.load(studio: studio)
        let mix = ShopColoursFixtures.pair(0x080808, 0x00AA66)
        model.mix(main: mix.main, studio: studio)
        await model.waitForPreview()
        XCTAssertEqual(model.palette, ShopPalette.guess(mix))

        calls.previewError = nil
        model.pick(try dot("grape", in: model), studio: studio)
        model.pick(try dot(StudioShopColoursRules.ownDot, in: model), studio: studio)
        await model.waitForPreview()
        XCTAssertEqual(calls.previews, [mix, mix])
        XCTAssertEqual(model.palette, try ShopColoursFixtures.palette(ShopColoursFixtures.whiteViolet))
    }

    func testAPreviewThatCannotBeReadKeepsTheGuess() async throws {
        let calls = Calls()
        calls.previewError = APIError(status: 500, code: "internal", message: "Something went wrong.")
        let studio = makeStudio()
        let model = StudioShopColoursModel(service: try service(calls), debounceNanos: 0)
        await model.load(studio: studio)
        model.mix(main: ShopHex(rgb: 0x00AA66), studio: studio)
        await model.waitForPreview()
        XCTAssertEqual(model.palette, ShopPalette.guess(ShopColoursFixtures.pair(0x080808, 0x00AA66)))
        XCTAssertTrue(model.isDirty, "it can still be saved")
    }

    func testSavingALiveShop() async throws {
        let calls = Calls()
        let handle = "colour-test-\(UUID().uuidString.lowercased())"
        let studio = makeStudio(handle: handle)
        let model = StudioShopColoursModel(service: try service(calls), debounceNanos: 0)
        await model.load(studio: studio)
        let nothing = await model.save(studio: studio)
        XCTAssertNil(nothing, "nothing changed, nothing sent")

        model.pick(try dot("grape", in: model), studio: studio)
        let outcome = await model.save(studio: studio)
        XCTAssertEqual(try XCTUnwrap(outcome).get(), "Your shop has its new colours.")
        XCTAssertEqual(calls.saves, [ShopColoursChoice(accent: "violet", colours: ShopColoursFixtures.pair(0xFFFFFF, 0x9452FF))])
        XCTAssertFalse(model.isDirty)
        XCTAssertFalse(model.saving)
        XCTAssertEqual(ShopPaletteMemory.palette(for: handle)?.page.rgb, 0xFFFFFF, "the brand page opens in them")

        model.pick(try dot("acid", in: model), studio: studio)
        _ = await model.save(studio: studio)
        XCTAssertNil(ShopPaletteMemory.palette(for: handle), "back to the classic shop")
    }

    func testSavingAShopThatIsNotPublished() async throws {
        let calls = Calls()
        calls.live = false
        let handle = "colour-test-\(UUID().uuidString.lowercased())"
        let studio = makeStudio(handle: handle)
        let model = StudioShopColoursModel(service: try service(calls), debounceNanos: 0)
        await model.load(studio: studio)
        model.pick(try dot("forest", in: model), studio: studio)
        let outcome = await model.save(studio: studio)
        XCTAssertEqual(try XCTUnwrap(outcome).get(), "Saved. They show when you publish your shop.")
        XCTAssertFalse(model.isDirty)
        XCTAssertNil(ShopPaletteMemory.palette(for: handle))
    }

    func testARefusedSaveKeepsTheChoice() async throws {
        let calls = Calls()
        calls.saveError = APIError(status: 409, code: "conflict", message: "Yard is reviewing your shop.")
        let studio = makeStudio()
        let model = StudioShopColoursModel(service: try service(calls), debounceNanos: 0)
        await model.load(studio: studio)
        model.pick(try dot("forest", in: model), studio: studio)
        let outcome = await model.save(studio: studio)
        guard case .failure(let error)? = outcome else { return XCTFail("the refusal is reported") }
        XCTAssertEqual(APIError.message(for: error), "Yard is reviewing your shop.")
        XCTAssertEqual(model.pickedDot, "forest")
        XCTAssertTrue(model.isDirty)
        XCTAssertFalse(model.saving)
    }

    func testWhatIsSentAlwaysSaysTheColours() throws {
        func object(_ choice: ShopColoursChoice) throws -> [String: Any] {
            try XCTUnwrap(try JSONSerialization.jsonObject(with: JSONEncoder().encode(choice)) as? [String: Any])
        }
        let classic = try object(ShopColoursChoice(accent: "ember", colours: nil))
        XCTAssertEqual(Set(classic.keys), ["accent", "colours"])
        XCTAssertEqual(classic["accent"] as? String, "ember")
        XCTAssertTrue(classic["colours"] is NSNull, "null goes back to the black shop")
        let pair = try object(ShopColoursChoice(accent: "violet", colours: ShopColoursFixtures.pair(0xF5FF00, 0x6D19D9)))
        XCTAssertEqual(pair["colours"] as? [String: String], ["page": "#f5ff00", "main": "#6d19d9"])
    }

    func testTheSameShopToLookAt() {
        let loud = ShopColoursFixtures.pair(0xF5FF00, 0x6D19D9)
        let choice = ShopColoursChoice(accent: "violet", colours: loud)
        XCTAssertTrue(choice.matches(accent: "acid", colours: loud), "with a pair the accent doesn't show")
        XCTAssertFalse(choice.matches(accent: "violet", colours: nil))
        XCTAssertTrue(ShopColoursChoice(accent: "ink", colours: nil).matches(accent: "ink", colours: nil))
        XCTAssertFalse(ShopColoursChoice(accent: "ink", colours: nil).matches(accent: "aqua", colours: nil))
    }
}
