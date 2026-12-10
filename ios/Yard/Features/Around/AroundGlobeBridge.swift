import Foundation
import CoreLocation
import MapKit

// The typed message API between Swift and the globe page (Resources/around/globe.js), the iOS twin
// of Android's AroundGlobeBridge.kt. Pure functions, so the encoding, parsing and camera maths are
// unit tested without a web view (YardTests/AroundGlobeBridgeTests.swift).
//
//   Swift → JS  window.yardGlobe.receive(<message>)
//     {"type":"places","places":[{id,lat,lng,brand,markText,markStyle,kindLabel,area,city,citySlug,status,sample}]}
//     {"type":"select","id":"loc_1"|null,"area":"Ikoyi"|null}   (area: the open place's, for the title)
//     {"type":"flyTo","lat":6.45,"lng":3.43,"zoom":12.3,"animate":true}
//     {"type":"reveal","id":"loc_1","lat":…,"lng":…}   (bring that place's own pin into view)
//     {"type":"you","lat":…,"lng":…}  or  {"type":"you"} to remove the dot
//     {"type":"chrome","wide":false,"peek":150,"covered":420}   (points under the sheet at rest / now)
//     {"type":"motion","reduced":true}
//   JS → Swift  webkit.messageHandlers.yardGlobe.postMessage("<json>")
//     ready · placeTapped{id} · cameraIdle{lat,lng,zoom,west,south,east,north,user} (bounds of what
//     isn't under the title or the sheet) · youHint{text} · streets{state} · fallback{reason} ·
//     cityTapped{slug}

/// A MapLibre camera: centre and zoom (website `Camera`).
struct AroundGlobeCamera: Equatable, Sendable {
    var latitude: Double
    var longitude: Double
    var zoom: Double
}

/// Bounds of the visible map in degrees (west may exceed east across the antimeridian).
struct AroundGlobeBounds: Equatable, Sendable {
    var west: Double
    var south: Double
    var east: Double
    var north: Double
}

/// The part of the map a camera frames, in points: the map minus the padding the page keeps for
/// the screen's chrome (title on top, the sheet's peek below).
struct AroundFrame: Equatable, Sendable {
    var width: Double
    var height: Double
}

/// What the globe page tells Swift.
enum AroundGlobeEvent: Equatable, Sendable {
    /// The page's script is running: Swift replays places, selection, the "you" dot and the camera.
    case ready
    case placeTapped(id: String)
    /// The camera came to rest (`moveend`); `user` when a gesture moved it.
    case cameraIdle(camera: AroundGlobeCamera, bounds: AroundGlobeBounds, user: Bool)
    /// OpenFreeMap streets loaded (true) or the bundled map stays (false).
    case streets(ready: Bool)
    /// No WebGL 2, or the bundled data didn't load: the page shows the simplified SVG map instead.
    case fallback(reason: String)
    /// A city button on the simplified map was tapped.
    case cityTapped(slug: String)
    /// "You're N km <direction> of the map centre" when the "you" dot is off screen, else nil.
    case youHint(text: String?)
}

enum AroundGlobeBridge {
    /// The page's custom scheme (served from the bundle's `around/` folder by `AroundGlobeSchemeHandler`).
    static let scheme = "yard-globe"
    static let host = "app"
    static let pageURL = URL(string: "yard-globe://app/index.html")!
    /// `window.webkit.messageHandlers.<name>`: the page's only way back.
    static let messageHandler = "yardGlobe"

    /// The globe the screen opens on: Africa and Europe, Nigeria in front (website `GLOBE_CAMERA`; wide screens 2.1).
    static func globeCamera(wide: Bool = false) -> AroundGlobeCamera {
        AroundGlobeCamera(latitude: 12, longitude: 15, zoom: wide ? 2.1 : 1.6)
    }

    static let minZoom: Double = 0.8
    /// The bundled map's limit with streets; the page clamps to whatever it has.
    static let maxZoom: Double = 18
    /// Below this every place counts as in view, as on the website (`basis.zoom >= 4`).
    static let globeZoom: Double = 4
    /// The website's `fitTo` margin (`fitBounds(…, { padding: 56 })`), on top of the map's own padding.
    static let fitMargin: Double = 56

    // MARK: Swift → JS

    /// The pin's kind dot (website `pinStatus`): store ink, showroom grey, a live dated place acid, else upcoming.
    static func pinStatus(_ place: AroundPlace, now: Date) -> String {
        switch place.kind {
        case .store: return "store"
        case .showroom: return "showroom"
        case .popup, .exhibition:
            return AroundTime.timedStatus(startsAt: place.startsAt, endsAt: place.endsAt, at: now) == .live ? "live" : "upcoming"
        }
    }

    /// The place's area as the website names it: its neighbourhood, else its city.
    static func areaName(_ place: AroundPlace) -> String {
        if let n = place.neighbourhood, !n.isEmpty { return n }
        return place.city
    }

    private static let markStyles: Set<String> = ["condensed", "expanded", "grotesk"]

    /// One pin for the page, as the website's `toFeatures`: the brand's wordmark text and face (the
    /// monogram in the grotesk face when the brand has none), labels and status.
    static func placeJSON(_ place: AroundPlace, now: Date) -> String {
        let mark: BrandMark? = {
            guard let m = place.brand.mark, !m.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            return m
        }()
        let style: String = {
            if let s = mark?.style, markStyles.contains(s) { return s }
            return "grotesk"
        }()
        return AroundJSON.object([
            ("id", .string(place.id)),
            ("lat", .number(place.lat)),
            ("lng", .number(place.lng)),
            ("brand", .string(place.brand.name)),
            ("markText", .string(mark?.text ?? BrandCard.monogram(for: place.brand.name))),
            ("markStyle", .string(style)),
            ("kindLabel", .string(place.kind.label)),
            ("area", .string(areaName(place))),
            ("city", .string(place.city)),
            ("citySlug", .string(place.citySlug.isEmpty ? place.city.lowercased() : place.citySlug)),
            ("status", .string(pinStatus(place, now: now))),
            ("sample", .bool(place.sample)),
        ])
    }

    static func placesMessage(_ places: [AroundPlace], now: Date) -> String {
        let pins = places.map { placeJSON($0, now: now) }.joined(separator: ",")
        return AroundJSON.object([("type", .string("places")), ("places", .raw("[\(pins)]"))])
    }

    /// The selected pin, and (while a place is open) its area for the title.
    static func selectMessage(_ id: String?, area: String? = nil) -> String {
        AroundJSON.object([
            ("type", .string("select")),
            ("id", id.map { .string($0) } ?? .null),
            ("area", area.map { .string($0) } ?? .null),
        ])
    }

    static func revealMessage(_ place: AroundPlace) -> String {
        AroundJSON.object([
            ("type", .string("reveal")),
            ("id", .string(place.id)),
            ("lat", .number(place.lat)),
            ("lng", .number(place.lng)),
        ])
    }

    /// The screen around the map: wide (rotation, zoom buttons) and the sheet's height at rest and now, in points.
    static func chromeMessage(wide: Bool, peek: Double, covered: Double) -> String {
        AroundJSON.object([
            ("type", .string("chrome")),
            ("wide", .bool(wide)),
            ("peek", .int(Int(peek.rounded()))),
            ("covered", .int(Int(covered.rounded()))),
        ])
    }

    static func motionMessage(reduced: Bool) -> String {
        AroundJSON.object([("type", .string("motion")), ("reduced", .bool(reduced))])
    }

    static func flyToMessage(_ camera: AroundGlobeCamera, animate: Bool) -> String {
        AroundJSON.object([
            ("type", .string("flyTo")),
            ("lat", .number(camera.latitude)),
            ("lng", .number(camera.longitude)),
            ("zoom", .number(camera.zoom)),
            ("animate", .bool(animate)),
        ])
    }

    static func youMessage(_ you: CLLocationCoordinate2D?) -> String {
        guard let you else { return AroundJSON.object([("type", .string("you"))]) }
        return AroundJSON.object([
            ("type", .string("you")),
            ("lat", .number(you.latitude)),
            ("lng", .number(you.longitude)),
        ])
    }

    /// The script that hands `message` (a JSON object, which is also a JS literal) to the page.
    static func script(_ message: String) -> String {
        "window.yardGlobe&&window.yardGlobe.receive(\(message))"
    }

    // MARK: JS → Swift

    /// Parses one message from the page; nil for anything malformed or unknown.
    static func parse(_ raw: String) -> AroundGlobeEvent? {
        guard let data = raw.data(using: .utf8),
              let any = try? JSONSerialization.jsonObject(with: data, options: []),
              let obj = any as? [String: Any] else { return nil }
        func str(_ key: String) -> String? { obj[key] as? String }
        func num(_ key: String) -> Double? {
            guard let n = obj[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
            let d = n.doubleValue
            return d.isFinite ? d : nil
        }
        switch str("type") {
        case "ready":
            return .ready
        case "placeTapped":
            guard let id = str("id"), !id.isEmpty else { return nil }
            return .placeTapped(id: id)
        case "cameraIdle":
            guard let lat = num("lat"), let lng = num("lng"), let zoom = num("zoom"),
                  let west = num("west"), let south = num("south"), let east = num("east"), let north = num("north") else { return nil }
            let user = (obj["user"] as? Bool) ?? false
            return .cameraIdle(
                camera: AroundGlobeCamera(latitude: lat, longitude: lng, zoom: zoom),
                bounds: AroundGlobeBounds(west: west, south: south, east: east, north: north),
                user: user
            )
        case "streets":
            return .streets(ready: str("state") == "ready")
        case "fallback":
            return .fallback(reason: str("reason") ?? "error")
        case "cityTapped":
            guard let slug = str("slug"), !slug.isEmpty else { return nil }
            return .cityTapped(slug: slug)
        case "youHint":
            let text = str("text")?.trimmingCharacters(in: .whitespacesAndNewlines)
            return .youHint(text: (text?.isEmpty ?? true) ? nil : str("text"))
        default:
            return nil
        }
    }

    // MARK: Camera mapping

    /// The list's region for a camera at rest. Below `globeZoom` it counts as the world, so places
    /// on the far side stay in the list; closer in, the bounds of what isn't under the chrome.
    static func region(for camera: AroundGlobeCamera, bounds: AroundGlobeBounds) -> MKCoordinateRegion {
        let center = CLLocationCoordinate2D(latitude: camera.latitude, longitude: camera.longitude)
        if camera.zoom < globeZoom {
            return MKCoordinateRegion(center: center, span: MKCoordinateSpan(latitudeDelta: 180, longitudeDelta: 360))
        }
        var lngDelta = bounds.east - bounds.west
        if lngDelta < 0 { lngDelta += 360 }
        let latDelta = min(max(bounds.north - bounds.south, 0), 180)
        return MKCoordinateRegion(center: center, span: MKCoordinateSpan(latitudeDelta: latDelta, longitudeDelta: min(max(lngDelta, 0), 360)))
    }

    private static func mercY(_ lat: Double) -> Double {
        let clamped = min(max(lat, -85), 85)
        return log(tan(Double.pi / 4 + clamped * Double.pi / 180 / 2))
    }

    /// The camera that shows `region` inside `frame` (the map minus the page's padding, see
    /// `AroundGlobeController.frame()`), leaving the website's `fitMargin` round it. The page
    /// centres on the padded frame, so the region lands between the title and the sheet's peek.
    static func camera(for region: MKCoordinateRegion, frame: AroundFrame, wide: Bool = false) -> AroundGlobeCamera {
        let w = max(frame.width - 2 * fitMargin, frame.width / 2)
        let h = max(frame.height - 2 * fitMargin, frame.height / 2)
        return camera(for: region, width: w, height: h, wide: wide)
    }

    /// The camera that frames `region` in a map `width` × `height` (CSS px = points in the web view),
    /// as the website's `fitPoints` does: MapLibre's world is 512·2^z px wide. A region spanning most
    /// of the world is the opening globe.
    static func camera(for region: MKCoordinateRegion, width: Double, height: Double, wide: Bool = false) -> AroundGlobeCamera {
        if region.span.longitudeDelta >= 300 || region.span.latitudeDelta >= 150 {
            var cam = globeCamera(wide: wide)
            cam.latitude = min(max(region.center.latitude, -60), 60)
            cam.longitude = region.center.longitude
            return cam
        }
        let w = width > 0 ? width : 360
        let h = height > 0 ? height : 640
        let lngSpan = max(region.span.longitudeDelta, 1e-6)
        let north = region.center.latitude + region.span.latitudeDelta / 2
        let south = region.center.latitude - region.span.latitudeDelta / 2
        let ySpan = max(mercY(north) - mercY(south), 1e-9)
        let zx = log2(w * 360 / (512 * lngSpan))
        let zy = log2(h * 2 * Double.pi / (512 * ySpan))
        // Truncated to 0.05 steps, as Kotlin's `(z * 20).toInt() / 20.0`.
        let zoom = Double(Int(min(zx, zy) * 20)) / 20
        return AroundGlobeCamera(latitude: region.center.latitude, longitude: region.center.longitude, zoom: min(max(zoom, minZoom), maxZoom))
    }
}

/// A tiny ordered JSON writer: keys keep their order (so equal state gives equal strings and the
/// page isn't re-sent what it has), strings are escaped for both JSON and a JS source literal.
enum AroundJSON {
    enum Value {
        case string(String)
        case number(Double)
        case int(Int)
        case bool(Bool)
        case null
        /// Already-encoded JSON (an array of objects).
        case raw(String)
    }

    static func object(_ pairs: [(String, Value)]) -> String {
        var out = "{"
        for (i, pair) in pairs.enumerated() {
            if i > 0 { out += "," }
            out += quote(pair.0)
            out += ":"
            out += encode(pair.1)
        }
        out += "}"
        return out
    }

    static func encode(_ value: Value) -> String {
        switch value {
        case .string(let s): return quote(s)
        case .number(let d): return d.isFinite ? "\(d)" : "null"
        case .int(let i): return String(i)
        case .bool(let b): return b ? "true" : "false"
        case .null: return "null"
        case .raw(let r): return r
        }
    }

    /// A JSON string literal. `<`, `>` and U+2028/2029 are escaped too, so the message is also a safe
    /// JS literal inside `evaluateJavaScript` (a brand named "</script>" stays text).
    static func quote(_ s: String) -> String {
        var out = "\""
        for scalar in s.unicodeScalars {
            switch scalar {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            case "<": out += "\\u003c"
            case ">": out += "\\u003e"
            case "\u{2028}": out += "\\u2028"
            case "\u{2029}": out += "\\u2029"
            default:
                if scalar.value < 0x20 {
                    out += String(format: "\\u%04x", scalar.value)
                } else {
                    out.unicodeScalars.append(scalar)
                }
            }
        }
        out += "\""
        return out
    }
}
