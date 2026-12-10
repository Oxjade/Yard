import XCTest
import CoreLocation
import MapKit
@testable import Yard

// The Swift ⇄ globe page messages and the camera maths (Features/Around/AroundGlobeBridge.swift).
// Mirrors the Android AroundGlobeBridgeTest.

@MainActor
final class AroundGlobeBridgeTests: XCTestCase {
    private let now: Date = YardDate.parse("2026-11-14T12:00:00.000Z") ?? Date(timeIntervalSince1970: 1_794_657_600)

    private func brand(_ name: String, id: String, mark: BrandMark? = nil) -> AroundBrand {
        AroundBrand(id: id, handle: id, name: name, mark: mark)
    }

    private func place(
        id: String = "loc_1",
        brand: AroundBrand? = nil,
        kind: AroundPlaceKind = .store,
        neighbourhood: String? = "Ikoyi",
        city: String = "Lagos",
        citySlug: String = "lagos",
        lat: Double = 6.4541,
        lng: Double = 3.4339,
        startsAt: String? = nil,
        endsAt: String? = nil,
        sample: Bool = false
    ) -> AroundPlace {
        AroundPlace(
            id: id,
            brand: brand ?? self.brand("Lagos Thread", id: "brand_1", mark: BrandMark(text: "LT", style: "grotesk")),
            kind: kind,
            name: "A place",
            neighbourhood: neighbourhood,
            city: city,
            citySlug: citySlug,
            country: "NG",
            lat: lat,
            lng: lng,
            startsAt: startsAt,
            endsAt: endsAt,
            sample: sample
        )
    }

    private var store: AroundPlace { place() }
    private var popup: AroundPlace {
        place(id: "loc_2", brand: brand("Acme Studio", id: "brand_2"), kind: .popup, neighbourhood: "Shoreditch", city: "London", citySlug: "london", lat: 51.5246, lng: -0.0786)
    }

    private func obj(_ raw: String, file: StaticString = #filePath, line: UInt = #line) -> [String: Any] {
        guard let data = raw.data(using: .utf8),
              let any = try? JSONSerialization.jsonObject(with: data, options: []),
              let dict = any as? [String: Any] else {
            XCTFail("not a JSON object: \(raw)", file: file, line: line)
            return [:]
        }
        return dict
    }

    // MARK: Swift → JS

    func testPlacesMessageEncodesEveryPinLikeTheWebsite() {
        let places = [store, popup]
        let msg = obj(AroundGlobeBridge.placesMessage(places, now: now))
        XCTAssertEqual(msg["type"] as? String, "places")
        let pins = msg["places"] as? [[String: Any]] ?? []
        XCTAssertEqual(pins.count, places.count)
        let pin = pins.first { ($0["id"] as? String) == store.id } ?? [:]
        XCTAssertEqual(pin["lat"] as? Double ?? 0, store.lat, accuracy: 1e-9)
        XCTAssertEqual(pin["lng"] as? Double ?? 0, store.lng, accuracy: 1e-9)
        XCTAssertEqual(pin["brand"] as? String, "Lagos Thread")
        // The brand's own wordmark and face, as the website's pins draw them.
        XCTAssertEqual(pin["markText"] as? String, "LT")
        XCTAssertEqual(pin["markStyle"] as? String, "grotesk")
        XCTAssertEqual(pin["kindLabel"] as? String, "Store")
        XCTAssertEqual(pin["area"] as? String, "Ikoyi")
        XCTAssertEqual(pin["city"] as? String, "Lagos")
        XCTAssertEqual(pin["citySlug"] as? String, "lagos")
        XCTAssertEqual(pin["status"] as? String, "store")
        XCTAssertEqual(pin["sample"] as? Bool, false)
        XCTAssertNil(pin["logo"])
        // No mark from the API: the monogram in the grotesk face.
        let other = pins.first { ($0["id"] as? String) != store.id } ?? [:]
        XCTAssertEqual(other["markText"] as? String, "AC")
        XCTAssertEqual(other["markStyle"] as? String, "grotesk")
        // An unknown face falls back too; a known one is kept.
        let odd = obj(AroundGlobeBridge.placeJSON(place(brand: brand("Lagos Thread", id: "b", mark: BrandMark(text: "ZZ", style: "gothic"))), now: now))
        XCTAssertEqual(odd["markText"] as? String, "ZZ")
        XCTAssertEqual(odd["markStyle"] as? String, "grotesk")
        let condensed = obj(AroundGlobeBridge.placeJSON(place(brand: brand("Lagos Thread", id: "b", mark: BrandMark(text: "LT", style: "condensed"))), now: now))
        XCTAssertEqual(condensed["markStyle"] as? String, "condensed")
        // A blank mark is no mark; a place without a neighbourhood is named by its city.
        let blank = obj(AroundGlobeBridge.placeJSON(place(brand: brand("Lagos Thread", id: "b", mark: BrandMark(text: "  ", style: "expanded")), neighbourhood: nil, citySlug: ""), now: now))
        XCTAssertEqual(blank["markText"] as? String, "LA")
        XCTAssertEqual(blank["markStyle"] as? String, "grotesk")
        XCTAssertEqual(blank["area"] as? String, "Lagos")
        XCTAssertEqual(blank["citySlug"] as? String, "lagos")
    }

    func testPlacesMessageEscapesNamesSafely() {
        let tricky = place(id: "loc_x", brand: brand("Quote \" </script> \\ \u{2028} Brand\n", id: "b"))
        let raw = AroundGlobeBridge.placesMessage([tricky], now: now)
        XCTAssertFalse(raw.contains("</script>"))
        XCTAssertFalse(raw.contains("\u{2028}"))
        let pin = (obj(raw)["places"] as? [[String: Any]])?.first ?? [:]
        XCTAssertEqual(pin["brand"] as? String, "Quote \" </script> \\ \u{2028} Brand\n")
        XCTAssertTrue(AroundGlobeBridge.script(raw).hasPrefix("window.yardGlobe&&window.yardGlobe.receive({"))
        XCTAssertTrue(AroundGlobeBridge.script(raw).hasSuffix("})"))
    }

    func testRevealChromeAndMotionMessages() {
        let reveal = obj(AroundGlobeBridge.revealMessage(store))
        XCTAssertEqual(reveal["type"] as? String, "reveal")
        XCTAssertEqual(reveal["id"] as? String, store.id)
        XCTAssertEqual(reveal["lat"] as? Double ?? 0, store.lat, accuracy: 1e-9)
        XCTAssertEqual(reveal["lng"] as? Double ?? 0, store.lng, accuracy: 1e-9)
        let chrome = obj(AroundGlobeBridge.chromeMessage(wide: false, peek: 150.4, covered: 420))
        XCTAssertEqual(chrome["type"] as? String, "chrome")
        XCTAssertEqual(chrome["wide"] as? Bool, false)
        XCTAssertEqual(chrome["peek"] as? Int, 150)
        XCTAssertEqual(chrome["covered"] as? Int, 420)
        // Equal state, equal string: the controller never re-sends what the page has.
        XCTAssertEqual(AroundGlobeBridge.chromeMessage(wide: false, peek: 150, covered: 420), AroundGlobeBridge.chromeMessage(wide: false, peek: 150.2, covered: 419.6))
        XCTAssertEqual(obj(AroundGlobeBridge.motionMessage(reduced: true))["reduced"] as? Bool, true)
        XCTAssertEqual(obj(AroundGlobeBridge.motionMessage(reduced: false))["type"] as? String, "motion")
    }

    func testPinStatusFollowsKindAndDates() {
        XCTAssertEqual(AroundGlobeBridge.pinStatus(store, now: now), "store")
        XCTAssertEqual(AroundGlobeBridge.pinStatus(place(kind: .showroom), now: now), "showroom")
        let live = place(kind: .popup, startsAt: "2026-11-01T10:00:00.000Z", endsAt: "2026-12-01T18:00:00.000Z")
        XCTAssertEqual(AroundGlobeBridge.pinStatus(live, now: now), "live")
        let upcoming = place(kind: .exhibition, startsAt: "2027-01-01T10:00:00.000Z", endsAt: "2027-01-05T18:00:00.000Z")
        XCTAssertEqual(AroundGlobeBridge.pinStatus(upcoming, now: now), "upcoming")
    }

    func testSelectFlyToAndYouMessages() {
        XCTAssertEqual(obj(AroundGlobeBridge.selectMessage("loc_1"))["id"] as? String, "loc_1")
        XCTAssertTrue(obj(AroundGlobeBridge.selectMessage(nil))["id"] is NSNull)
        // While a place is open the title names its area.
        XCTAssertEqual(obj(AroundGlobeBridge.selectMessage("loc_1", area: "Ikoyi"))["area"] as? String, "Ikoyi")
        XCTAssertTrue(obj(AroundGlobeBridge.selectMessage("loc_1"))["area"] is NSNull)

        let fly = obj(AroundGlobeBridge.flyToMessage(AroundGlobeCamera(latitude: 6.45, longitude: 3.43, zoom: 12.5), animate: true))
        XCTAssertEqual(fly["type"] as? String, "flyTo")
        XCTAssertEqual(fly["lat"] as? Double ?? 0, 6.45, accuracy: 1e-9)
        XCTAssertEqual(fly["lng"] as? Double ?? 0, 3.43, accuracy: 1e-9)
        XCTAssertEqual(fly["zoom"] as? Double ?? 0, 12.5, accuracy: 1e-9)
        XCTAssertEqual(fly["animate"] as? Bool, true)

        let you = obj(AroundGlobeBridge.youMessage(CLLocationCoordinate2D(latitude: 51.5, longitude: -0.1)))
        XCTAssertEqual(you["lat"] as? Double ?? 0, 51.5, accuracy: 1e-9)
        XCTAssertEqual(you["lng"] as? Double ?? 0, -0.1, accuracy: 1e-9)
        let none = obj(AroundGlobeBridge.youMessage(nil))
        XCTAssertEqual(Set(none.keys), ["type"])
    }

    // MARK: JS → Swift

    func testParsesPageMessages() {
        XCTAssertEqual(AroundGlobeBridge.parse(#"{"type":"ready"}"#), .ready)
        XCTAssertEqual(AroundGlobeBridge.parse(#"{"type":"placeTapped","id":"loc_9"}"#), .placeTapped(id: "loc_9"))
        XCTAssertEqual(AroundGlobeBridge.parse(#"{"type":"streets","state":"ready"}"#), .streets(ready: true))
        XCTAssertEqual(AroundGlobeBridge.parse(#"{"type":"streets","state":"failed"}"#), .streets(ready: false))
        XCTAssertEqual(AroundGlobeBridge.parse(#"{"type":"streets","state":"loading"}"#), .streets(ready: false))
        XCTAssertEqual(AroundGlobeBridge.parse(#"{"type":"fallback","reason":"webgl"}"#), .fallback(reason: "webgl"))
        XCTAssertEqual(AroundGlobeBridge.parse(#"{"type":"fallback"}"#), .fallback(reason: "error"))
        XCTAssertEqual(AroundGlobeBridge.parse(#"{"type":"cityTapped","slug":"lagos"}"#), .cityTapped(slug: "lagos"))
        XCTAssertEqual(AroundGlobeBridge.parse(#"{"type":"youHint","text":"You're 12 km north of the map centre"}"#), .youHint(text: "You're 12 km north of the map centre"))
        XCTAssertEqual(AroundGlobeBridge.parse(#"{"type":"youHint","text":null}"#), .youHint(text: nil))
        XCTAssertEqual(AroundGlobeBridge.parse(#"{"type":"youHint","text":"  "}"#), .youHint(text: nil))

        let idle = AroundGlobeBridge.parse(#"{"type":"cameraIdle","lat":6.5,"lng":3.4,"zoom":10.4,"west":3.1,"south":6.3,"east":3.7,"north":6.7,"user":true}"#)
        XCTAssertEqual(idle, .cameraIdle(
            camera: AroundGlobeCamera(latitude: 6.5, longitude: 3.4, zoom: 10.4),
            bounds: AroundGlobeBounds(west: 3.1, south: 6.3, east: 3.7, north: 6.7),
            user: true
        ))
    }

    func testIgnoresMalformedMessages() {
        XCTAssertNil(AroundGlobeBridge.parse("not json"))
        XCTAssertNil(AroundGlobeBridge.parse("[1,2]"))
        XCTAssertNil(AroundGlobeBridge.parse(#"{"type":"somethingNew"}"#))
        XCTAssertNil(AroundGlobeBridge.parse(#"{"type":"placeTapped"}"#))
        XCTAssertNil(AroundGlobeBridge.parse(#"{"type":"placeTapped","id":""}"#))
        XCTAssertNil(AroundGlobeBridge.parse(#"{"type":"cityTapped"}"#))
        XCTAssertNil(AroundGlobeBridge.parse(#"{"type":"cameraIdle","lat":6.5,"lng":3.4,"zoom":10}"#))
        XCTAssertNil(AroundGlobeBridge.parse(#"{"type":"cameraIdle","lat":"x","lng":3.4,"zoom":10,"west":0,"south":0,"east":1,"north":1}"#))
        XCTAssertNil(AroundGlobeBridge.parse(#"{"type":"cameraIdle","lat":true,"lng":3.4,"zoom":10,"west":0,"south":0,"east":1,"north":1}"#))
        // A missing "user" means the camera moved on its own.
        let idle = AroundGlobeBridge.parse(#"{"type":"cameraIdle","lat":0,"lng":0,"zoom":5,"west":-1,"south":-1,"east":1,"north":1}"#)
        guard case .cameraIdle(_, _, let user)? = idle else { return XCTFail("expected cameraIdle") }
        XCTAssertFalse(user)
    }

    // MARK: Camera mapping

    func testWholeGlobeCountsAsTheWorld() {
        let r = AroundGlobeBridge.region(for: AroundGlobeCamera(latitude: 12, longitude: 15, zoom: 1.6), bounds: AroundGlobeBounds(west: -60, south: -70, east: 90, north: 85))
        XCTAssertEqual(r.span.latitudeDelta, 180, accuracy: 1e-9)
        XCTAssertEqual(r.span.longitudeDelta, 360, accuracy: 1e-9)
        // Every place, on either side of the globe, is in view for the list.
        let far = place(id: "loc_far", lat: -36.85, lng: 174.76)
        for p in [store, popup, far] {
            XCTAssertTrue(AroundViewModel.contains(r, p.coordinate), p.id)
        }
    }

    func testBelowCountryZoomCountsAsTheWorld() {
        // The website lists every place below zoom 4 (`basis.zoom >= 4`).
        let r = AroundGlobeBridge.region(for: AroundGlobeCamera(latitude: 8, longitude: 5, zoom: 3.9), bounds: AroundGlobeBounds(west: -10, south: -5, east: 20, north: 20))
        XCTAssertEqual(r.span.longitudeDelta, 360, accuracy: 1e-9)
        let close = AroundGlobeBridge.region(for: AroundGlobeCamera(latitude: 8, longitude: 5, zoom: 4), bounds: AroundGlobeBounds(west: -10, south: -5, east: 20, north: 20))
        XCTAssertEqual(close.span.longitudeDelta, 30, accuracy: 1e-9)
    }

    func testCloseCameraUsesVisibleBounds() {
        let r = AroundGlobeBridge.region(for: AroundGlobeCamera(latitude: 6.5, longitude: 3.4, zoom: 10), bounds: AroundGlobeBounds(west: 3.1, south: 6.3, east: 3.7, north: 6.7))
        XCTAssertEqual(r.center.latitude, 6.5, accuracy: 1e-9)
        XCTAssertEqual(r.span.latitudeDelta, 0.4, accuracy: 1e-9)
        XCTAssertEqual(r.span.longitudeDelta, 0.6, accuracy: 1e-9)
        // Across the antimeridian west > east.
        let fiji = AroundGlobeBridge.region(for: AroundGlobeCamera(latitude: -17, longitude: 179.5, zoom: 6), bounds: AroundGlobeBounds(west: 178, south: -19, east: -179, north: -15))
        XCTAssertEqual(fiji.span.longitudeDelta, 3, accuracy: 1e-9)
    }

    private func region(_ lat: Double, _ lng: Double, _ latDelta: Double, _ lngDelta: Double) -> MKCoordinateRegion {
        MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: lat, longitude: lng), span: MKCoordinateSpan(latitudeDelta: latDelta, longitudeDelta: lngDelta))
    }

    func testCameraForRegionMatchesWebsiteFit() {
        // A 0.4° × 0.4° box around Lagos in a 390 × 600 pt map.
        let cam = AroundGlobeBridge.camera(for: region(6.5, 3.4, 0.4, 0.4), width: 390, height: 600)
        XCTAssertEqual(cam.latitude, 6.5, accuracy: 1e-9)
        XCTAssertEqual(cam.longitude, 3.4, accuracy: 1e-9)
        // log2(390·360 / (512·0.4)) ≈ 9.41 (the narrower side), floored to 0.05.
        XCTAssertEqual(cam.zoom, 9.4, accuracy: 1e-9)
        // Half the span is one zoom level closer.
        let closer = AroundGlobeBridge.camera(for: region(6.5, 3.4, 0.2, 0.2), width: 390, height: 600)
        XCTAssertLessThanOrEqual(abs(closer.zoom - cam.zoom - 1), 0.05)
    }

    func testCameraForRegionFitsThePaddedFrameWithTheWebsiteMargin() {
        // Phone map 390 × 700 pt, sheet peek 150: the page pads 56 on top and 150 + 16 below, 16 a
        // side, so the free frame is 358 × 478, and the website's fitBounds leaves 56 more round it.
        let frame = AroundFrame(width: 390 - 32, height: 700 - 56 - 150 - 16)
        let tall = region(6.5, 3.4, 1.2, 0.3) // height decides
        let raw = AroundGlobeBridge.camera(for: tall, width: 390, height: 700)
        let cam = AroundGlobeBridge.camera(for: tall, frame: frame)
        XCTAssertEqual(cam, AroundGlobeBridge.camera(for: tall, width: 358 - 112, height: 478 - 112))
        XCTAssertGreaterThan(raw.zoom - cam.zoom, 0.6)
        // The region's height on screen at that zoom fits inside the frame minus the margin.
        func merc(_ deg: Double) -> Double { log(tan(Double.pi / 4 + deg * Double.pi / 180 / 2)) }
        let px = 512 * pow(2, cam.zoom) * (merc(6.5 + 0.6) - merc(6.5 - 0.6)) / (2 * Double.pi)
        XCTAssertLessThanOrEqual(px, 478 - 112, "region is \(px) pt tall")
        // A frame smaller than the margin still frames something rather than going negative.
        let small = AroundGlobeBridge.camera(for: tall, frame: AroundFrame(width: 100, height: 80))
        XCTAssertTrue((AroundGlobeBridge.minZoom...AroundGlobeBridge.maxZoom).contains(small.zoom))
    }

    func testCameraForClampsAndOpensOnTheGlobe() {
        let tiny = AroundGlobeBridge.camera(for: region(0, 0, 1e-7, 1e-7), width: 390, height: 600)
        XCTAssertEqual(tiny.zoom, AroundGlobeBridge.maxZoom, accuracy: 1e-9)
        let world = AroundGlobeBridge.camera(for: region(20, 0, 140, 340), width: 390, height: 600)
        XCTAssertEqual(world.zoom, 1.6, accuracy: 1e-9)
        let wide = AroundGlobeBridge.camera(for: region(20, 0, 140, 340), width: 1000, height: 800, wide: true)
        XCTAssertEqual(wide.zoom, 2.1, accuracy: 1e-9)
        // The opening camera is the website's: Africa and Europe, Nigeria in front.
        XCTAssertEqual(AroundGlobeBridge.globeCamera(wide: false), AroundGlobeCamera(latitude: 12, longitude: 15, zoom: 1.6))
        // Unknown size: a phone-sized default rather than a division by zero.
        let unsized = AroundGlobeBridge.camera(for: region(6.5, 3.4, 0.4, 0.4), width: 0, height: 0)
        XCTAssertTrue((AroundGlobeBridge.minZoom...AroundGlobeBridge.maxZoom).contains(unsized.zoom))
    }

    // MARK: The bundled page

    func testPageIsBundledAndServedOnlyFromItsFolder() throws {
        let root = try XCTUnwrap(AroundGazetteer.bundleFolder, "Yard.app/around is missing")
        for path in ["index.html", "globe.js", "globe.css", "vendor/maplibre-gl.js", "vendor/maplibre-gl-worker.js", "vendor/land-50m.json", "data/gazetteer.json", "coast/lagos.json", "fonts/archivo-latin-wdth-normal.woff2"] {
            XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent(path).path), path)
        }
        let index = try XCTUnwrap(URL(string: "yard-globe://app/index.html"))
        XCTAssertEqual(AroundGlobeSchemeHandler.file(for: index, root: root)?.lastPathComponent, "index.html")
        XCTAssertEqual(AroundGlobeSchemeHandler.file(for: URL(string: "yard-globe://app/")!, root: root)?.lastPathComponent, "index.html")
        XCTAssertNil(AroundGlobeSchemeHandler.file(for: URL(string: "yard-globe://app/../Info.plist")!, root: root))
        XCTAssertNil(AroundGlobeSchemeHandler.file(for: URL(string: "yard-globe://app/vendor/../../Info.plist")!, root: root))
        XCTAssertEqual(AroundGlobeSchemeHandler.mimeType(for: root.appendingPathComponent("globe.js")), "text/javascript; charset=utf-8")
        XCTAssertEqual(AroundGlobeSchemeHandler.mimeType(for: root.appendingPathComponent("data/gazetteer.json")), "application/json")
        XCTAssertEqual(AroundGlobeSchemeHandler.mimeType(for: root.appendingPathComponent("fonts/x.woff2")), "font/woff2")
        // The page answers through the iOS message handler.
        let js = try String(contentsOf: root.appendingPathComponent("globe.js"), encoding: .utf8)
        XCTAssertTrue(js.contains("window.webkit.messageHandlers.yardGlobe"))
        XCTAssertEqual(AroundGlobeBridge.messageHandler, "yardGlobe")
        XCTAssertEqual(AroundGlobeBridge.pageURL.scheme, AroundGlobeBridge.scheme)
    }
}
