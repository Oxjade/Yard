import Foundation
import CoreLocation

// The website's gazetteer and area cameras (src/lib/around/gazetteer.ts, geo.ts) for the globe,
// the iOS twin of Android's AroundGazetteer.kt. The data is Resources/around/data/gazetteer.json,
// generated from gazetteer.ts and also read by the globe page (rings, names, title), so Swift and
// the page share one list of cities.
//
// Privacy (§5.6): a location fix only ever chooses an *area* camera (a neighbourhood or city
// centroid), never the fix itself; a manual choice of that area lands on the same camera.

struct AroundNeighbourhood: Decodable, Hashable, Sendable {
    let slug: String
    let name: String
    let lat: Double
    let lng: Double
    let aliases: [String]

    enum CodingKeys: String, CodingKey { case slug, name, lat, lng, aliases }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        slug = try c.decode(String.self, forKey: .slug)
        name = try c.decode(String.self, forKey: .name)
        lat = try c.decode(Double.self, forKey: .lat)
        lng = try c.decode(Double.self, forKey: .lng)
        aliases = c.lenient(.aliases, [String]())
    }
}

struct AroundCity: Decodable, Hashable, Sendable {
    let slug: String
    let name: String
    let country: String
    let lat: Double
    let lng: Double
    let aliases: [String]
    let neighbourhoods: [AroundNeighbourhood]

    enum CodingKeys: String, CodingKey { case slug, name, country, lat, lng, aliases, neighbourhoods }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        slug = try c.decode(String.self, forKey: .slug)
        name = try c.decode(String.self, forKey: .name)
        country = c.lenient(.country, "")
        lat = try c.decode(Double.self, forKey: .lat)
        lng = try c.decode(Double.self, forKey: .lng)
        aliases = c.lenient(.aliases, [String]())
        neighbourhoods = c.lenient(.neighbourhoods, [AroundNeighbourhood]())
    }
}

private struct AroundGazetteerFile: Decodable {
    let cities: [AroundCity]
}

/// A city or neighbourhood (website `AreaHit`).
struct AroundArea: Hashable, Sendable {
    let isCity: Bool
    let slug: String
    let name: String
    let label: String
    let city: AroundCity
    let lat: Double
    let lng: Double
}

struct AroundGazetteer: Sendable {
    let cities: [AroundCity]

    static let cityZoomMax: Double = 11.5
    static let cityZoomMin: Double = 10.4
    static let hoodZoom: Double = 10.2
    private static let framePad: Double = 0.012

    // MARK: Loading

    static func parse(_ data: Data) -> AroundGazetteer {
        let cities = (try? JSONDecoder().decode(AroundGazetteerFile.self, from: data))?.cities ?? []
        return AroundGazetteer(cities: cities)
    }

    /// The folder the globe page is served from (`Yard.app/around/`).
    static var bundleFolder: URL? {
        Bundle(for: AroundGlobeBundleToken.self).url(forResource: "around", withExtension: nil)
    }

    /// The bundled gazetteer (read once; empty if the file is missing).
    static let shared: AroundGazetteer = {
        guard let url = bundleFolder?.appendingPathComponent("data/gazetteer.json"),
              let data = try? Data(contentsOf: url) else { return AroundGazetteer(cities: []) }
        return parse(data)
    }()

    // MARK: Lookup

    private func cityHit(_ c: AroundCity) -> AroundArea {
        AroundArea(isCity: true, slug: c.slug, name: c.name, label: c.name, city: c, lat: c.lat, lng: c.lng)
    }

    private func hoodHit(_ c: AroundCity, _ h: AroundNeighbourhood) -> AroundArea {
        AroundArea(isCity: false, slug: "\(c.slug)/\(h.slug)", name: h.name, label: "\(h.name), \(c.name)", city: c, lat: h.lat, lng: h.lng)
    }

    func city(_ slug: String) -> AroundArea? {
        cities.first { $0.slug == slug }.map { cityHit($0) }
    }

    /// Cities and neighbourhoods matching the text (names and aliases, accents ignored), best first (`searchAreas`).
    func search(_ query: String, limit: Int = 8) -> [AroundArea] {
        let q = AroundGazetteer.fold(query)
        if q.isEmpty { return [] }
        func score(_ names: [String]) -> Int {
            var best = 0
            for n in names {
                let f = AroundGazetteer.fold(n)
                let s: Int = f == q ? 3 : (f.hasPrefix(q) ? 2 : (f.contains(q) ? 1 : 0))
                best = max(best, s)
            }
            return best
        }
        var scored: [(area: AroundArea, score: Double)] = []
        for c in cities {
            let sc = score([c.name] + c.aliases)
            if sc > 0 { scored.append((cityHit(c), Double(sc) + 0.5)) }
            for h in c.neighbourhoods {
                let sh = score([h.name] + h.aliases)
                if sh > 0 { scored.append((hoodHit(c, h), Double(sh))) }
            }
        }
        let sorted = scored.sorted { a, b in
            if a.score != b.score { return a.score > b.score }
            return a.area.label < b.area.label
        }
        return Array(sorted.prefix(limit)).map { $0.area }
    }

    /// The nearest area within `maxKm`: neighbourhoods and/or cities (`nearestArea`).
    func nearest(lat: Double, lng: Double, maxKm: Double, neighbourhoods: Bool, cities includeCities: Bool) -> (area: AroundArea, km: Double)? {
        var best: (area: AroundArea, km: Double)?
        for c in cities {
            if includeCities {
                let km = AroundGazetteer.haversineKm(lat, lng, c.lat, c.lng)
                if km <= maxKm && (best == nil || km < best!.km) { best = (cityHit(c), km) }
            }
            if neighbourhoods {
                for h in c.neighbourhoods {
                    let km = AroundGazetteer.haversineKm(lat, lng, h.lat, h.lng)
                    if km <= maxKm && (best == nil || km < best!.km) { best = (hoodHit(c, h), km) }
                }
            }
        }
        return best
    }

    // MARK: Cameras

    /// The camera a manual area choice and a location fix both use (`areaCamera`): a neighbourhood's
    /// centroid at 13.5; a city framed with its neighbourhoods between 10.4 and 11.5, or, where even
    /// 10.4 can't fit them, the city's places down to `hoodZoom`.
    func areaCamera(_ area: AroundArea, frame: AroundFrame?, places: [CLLocationCoordinate2D] = []) -> AroundGlobeCamera {
        if !area.isCity { return AroundGlobeCamera(latitude: area.lat, longitude: area.lng, zoom: 13.5) }
        let pts = [CLLocationCoordinate2D(latitude: area.city.lat, longitude: area.city.lng)]
            + area.city.neighbourhoods.map { CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lng) }
        let city = AroundGazetteer.fitPoints(pts, frame: frame, minZoom: AroundGazetteer.cityZoomMin)
        if city.fits { return city.camera }
        let radius = AroundGazetteer.areaRadiusKm(area)
        let near = places.filter { AroundGazetteer.haversineKm(area.city.lat, area.city.lng, $0.latitude, $0.longitude) <= radius }
        return near.isEmpty ? city.camera : AroundGazetteer.fitPoints(near, frame: frame, minZoom: AroundGazetteer.hoodZoom).camera
    }

    /// After a fix: the nearest neighbourhood within 5 km, else city within 60 km, else the fix at zoom 10 (`cameraForFix`).
    func cameraForFix(lat: Double, lng: Double, frame: AroundFrame?, places: [CLLocationCoordinate2D] = []) -> (camera: AroundGlobeCamera, area: AroundArea?) {
        if let hood = nearest(lat: lat, lng: lng, maxKm: 5, neighbourhoods: true, cities: false) {
            return (areaCamera(hood.area, frame: frame, places: places), hood.area)
        }
        if let city = nearest(lat: lat, lng: lng, maxKm: 60, neighbourhoods: false, cities: true) {
            return (areaCamera(city.area, frame: frame, places: places), city.area)
        }
        return (AroundGlobeCamera(latitude: lat, longitude: lng, zoom: 10), nil)
    }

    static func areaRadiusKm(_ area: AroundArea) -> Double { area.isCity ? 60 : 5 }

    static func haversineKm(_ aLat: Double, _ aLng: Double, _ bLat: Double, _ bLng: Double) -> Double {
        let r: (Double) -> Double = { $0 * Double.pi / 180 }
        let dLat = r(bLat - aLat)
        let dLng = r(bLng - aLng)
        let x = sin(dLat / 2) * sin(dLat / 2) + cos(r(aLat)) * cos(r(bLat)) * sin(dLng / 2) * sin(dLng / 2)
        return 2 * 6371 * asin(min(1, x.squareRoot()))
    }

    private static func mercY(_ lat: Double) -> Double { log(tan(Double.pi / 4 + lat * Double.pi / 360)) }
    private static func fromMercY(_ y: Double) -> Double { atan(exp(y)) * 360 / Double.pi - 90 }
    private static func round5(_ v: Double) -> Double { (v * 1e5).rounded() / 1e5 }

    /// The camera framing `pts` (plus a ring's radius) in `frame`, no further out than `minZoom`, and whether they fit.
    static func fitPoints(_ pts: [CLLocationCoordinate2D], frame: AroundFrame?, minZoom: Double) -> (camera: AroundGlobeCamera, fits: Bool) {
        let lats = pts.map { $0.latitude }
        let lngs = pts.map { $0.longitude }
        let west = (lngs.min() ?? 0) - framePad
        let east = (lngs.max() ?? 0) + framePad
        let south = (lats.min() ?? 0) - framePad
        let north = (lats.max() ?? 0) + framePad
        let lat = round5(fromMercY((mercY(south) + mercY(north)) / 2))
        let lng = round5((west + east) / 2)
        guard let frame, frame.width > 0, frame.height > 0 else {
            return (AroundGlobeCamera(latitude: lat, longitude: lng, zoom: cityZoomMax), true)
        }
        let zx = log2(frame.width * 360 / (512 * (east - west)))
        let zy = log2(frame.height * 2 * Double.pi / (512 * (mercY(north) - mercY(south))))
        let z = (min(zx, zy) * 20).rounded(.down) / 20
        return (AroundGlobeCamera(latitude: lat, longitude: lng, zoom: min(cityZoomMax, max(minZoom, z))), z >= minZoom)
    }

    /// Lower-case, accents removed, punctuation collapsed to single spaces (gazetteer.ts `fold`).
    static func fold(_ s: String) -> String {
        var out = ""
        var pendingSpace = false
        for scalar in s.decomposedStringWithCanonicalMapping.unicodeScalars {
            if scalar.properties.generalCategory == .nonspacingMark { continue }
            for lower in String(scalar).lowercased().unicodeScalars {
                let v = lower.value
                let keep = (v >= 0x61 && v <= 0x7A) || (v >= 0x30 && v <= 0x39)
                    || (v >= 0x3040 && v <= 0x30FF) || (v >= 0x4E00 && v <= 0x9FFF) || (v >= 0xAC00 && v <= 0xD7AF)
                if keep {
                    if pendingSpace && !out.isEmpty { out.append(" ") }
                    pendingSpace = false
                    out.unicodeScalars.append(lower)
                } else {
                    pendingSpace = true
                }
            }
        }
        return out
    }
}

/// Finds the app bundle from any target (the unit tests too).
final class AroundGlobeBundleToken {}
