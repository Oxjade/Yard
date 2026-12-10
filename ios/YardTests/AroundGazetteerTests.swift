import XCTest
import CoreLocation
@testable import Yard

// The bundled gazetteer (Resources/around/data/gazetteer.json, from the website's gazetteer.ts) and
// the website's area cameras (geo.ts areaCamera / cameraForFix / searchAreas).
// Mirrors the Android AroundGazetteerTest.

@MainActor
final class AroundGazetteerTests: XCTestCase {
    private let gaz = AroundGazetteer.shared
    /// The website's phone frame on a 390 × 844 screen (PAD_PHONE: 32 + 72 wide, 140 + 260 tall).
    private let webPhone = AroundFrame(width: 390 - 32 - 72, height: 844 - 140 - 260)

    func testLoadsEveryCityAndNeighbourhood() throws {
        let lagos = try XCTUnwrap(gaz.cities.first { $0.slug == "lagos" })
        XCTAssertEqual(lagos.neighbourhoods.count, 6)
        XCTAssertGreaterThanOrEqual(gaz.cities.count, 100)
        XCTAssertTrue(AroundGazetteer.parse(Data("not json".utf8)).cities.isEmpty)
    }

    func testSearchFindsCitiesNeighbourhoodsAndAliases() {
        XCTAssertEqual(gaz.search("Lagos").first?.slug, "lagos")
        XCTAssertEqual(gaz.search("eko").first?.slug, "lagos")
        let vi = gaz.search("VI").first
        XCTAssertEqual(vi?.slug, "lagos/victoria-island")
        XCTAssertEqual(vi?.label, "Victoria Island, Lagos")
        XCTAssertEqual(gaz.search("neukolln").first?.slug, "berlin/neukolln")
        XCTAssertEqual(gaz.search("Neukölln").first?.name, "Neukölln")
        XCTAssertTrue(gaz.search("   ").isEmpty)
        XCTAssertTrue(gaz.search("zzzz").isEmpty)
    }

    func testFoldMatchesTheWebsite() {
        XCTAssertEqual(AroundGazetteer.fold("  Neukölln "), "neukolln")
        XCTAssertEqual(AroundGazetteer.fold("Mexico-City!!"), "mexico city")
        XCTAssertEqual(AroundGazetteer.fold("São  Paulo"), "sao paulo")
        XCTAssertEqual(AroundGazetteer.fold("..."), "")
    }

    func testAreaCameraMatchesTheWebsite() throws {
        // geo.ts: a neighbourhood is its centroid at 13.5.
        let ikoyi = try XCTUnwrap(gaz.search("Ikoyi").first)
        XCTAssertEqual(gaz.areaCamera(ikoyi, frame: webPhone), AroundGlobeCamera(latitude: ikoyi.lat, longitude: ikoyi.lng, zoom: 13.5))
        // A city frames its neighbourhoods; on the website's 390 × 844 phone Lagos lands on
        // { lat: 6.51496, lng: 3.4119, zoom: 10.4 } (checked against the web build).
        let lagos = try XCTUnwrap(gaz.city("lagos"))
        let cam = gaz.areaCamera(lagos, frame: webPhone)
        XCTAssertEqual(cam.latitude, 6.51496, accuracy: 1e-5)
        XCTAssertEqual(cam.longitude, 3.4119, accuracy: 1e-5)
        XCTAssertEqual(cam.zoom, 10.4, accuracy: 1e-9)
        // A big frame comes closer, never past 11.5.
        XCTAssertEqual(gaz.areaCamera(lagos, frame: AroundFrame(width: 4000, height: 4000)).zoom, 11.5, accuracy: 1e-9)
    }

    func testSmallFrameFramesTheCitysPlaces() throws {
        let lagos = try XCTUnwrap(gaz.city("lagos"))
        let tiny = AroundFrame(width: 200, height: 150)
        let places = [CLLocationCoordinate2D(latitude: 6.45, longitude: 3.47), CLLocationCoordinate2D(latitude: 6.43, longitude: 3.42)]
        let cam = gaz.areaCamera(lagos, frame: tiny, places: places)
        XCTAssertGreaterThanOrEqual(cam.zoom, AroundGazetteer.hoodZoom)
        XCTAssertEqual(cam.latitude, 6.44, accuracy: 0.01)
    }

    func testLocateUsesTheAreaNeverTheFix() throws {
        // A fix in Ikoyi: Ikoyi's camera, not the fix.
        let hood = gaz.cameraForFix(lat: 6.452, lng: 3.436, frame: webPhone)
        XCTAssertEqual(hood.area?.slug, "lagos/ikoyi")
        XCTAssertEqual(hood.camera.zoom, 13.5, accuracy: 1e-9)
        XCTAssertEqual(hood.camera.latitude, 6.4474, accuracy: 1e-9)
        // 30 km out of Lagos: the city's camera.
        let city = gaz.cameraForFix(lat: 6.70, lng: 3.20, frame: webPhone)
        let cityArea = try XCTUnwrap(city.area)
        XCTAssertEqual(cityArea.slug, "lagos")
        XCTAssertEqual(city.camera, gaz.areaCamera(cityArea, frame: webPhone))
        // Nowhere near a gazetteer area: the fix at zoom 10.
        let sea = gaz.cameraForFix(lat: -40, lng: -30, frame: webPhone)
        XCTAssertNil(sea.area)
        XCTAssertEqual(sea.camera, AroundGlobeCamera(latitude: -40, longitude: -30, zoom: 10))
    }
}
