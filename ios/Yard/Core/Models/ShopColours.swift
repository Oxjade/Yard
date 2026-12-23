import Foundation

// A shop's own colours (src/lib/storefront/colours.ts). The brand picks two, the page and its
// buttons; the server works out every other colour (`ShopPalette`), so text stays readable on
// whatever they pick. Decoded strictly here and leniently by `StorefrontConfig`: anything missing or
// malformed means no palette, which is the classic black shop, exactly as before.

/// One colour from the API, "#rrggbb" (any case).
struct ShopHex: Hashable, Sendable {
    /// 0xRRGGBB.
    let rgb: UInt32

    init(rgb: UInt32) {
        self.rgb = rgb & 0xFFFFFF
    }

    /// Nil for anything that isn't "#" and six hex digits: short hex, names, a colour with opacity.
    init?(_ text: String) {
        let digits = text.dropFirst()
        guard text.first == "#", digits.count == 6,
              digits.allSatisfy({ $0.isASCII && $0.isHexDigit }),
              let value = UInt32(digits, radix: 16) else { return nil }
        self.rgb = value
    }

    /// "#rrggbb", lower case, as the server saves it.
    var text: String { String(format: "#%06x", rgb) }

    static let black = ShopHex(rgb: 0x000000)
    static let white = ShopHex(rgb: 0xFFFFFF)
}

extension ShopHex: Codable {
    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        guard let hex = ShopHex(raw) else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Not a #rrggbb colour")
        }
        self = hex
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(text)
    }
}

/// The two colours a brand picks: its page and its buttons.
struct ShopColours: Codable, Hashable, Sendable {
    let page: ShopHex
    let main: ShopHex
}

/// Every colour a coloured shop is drawn with, worked out by the server from `ShopColours`.
struct ShopPalette: Decodable, Hashable, Sendable {
    enum Tone: String, Decodable, Sendable {
        /// Dark text on a light page: the status bar and the page's light/dark mode follow it.
        case light
        case dark
    }

    let tone: Tone
    let page: ShopHex
    /// Text, and quieter text: both readable on `page`, `surface`, `card` and `elevated`.
    let ink: ShopHex
    let ink2: ShopHex
    let surface: ShopHex
    let card: ShopHex
    let elevated: ShopHex
    let line: ShopHex
    let lineSoft: ShopHex
    /// The buttons, exactly as picked, and the text on them.
    let main: ShopHex
    let onMain: ShopHex
    /// `main` as text on the page or a card.
    let mainText: ShopHex
    /// An outline for buttons too close to the page to be seen; nil when they stand out.
    let mainEdge: ShopHex?
    let danger: ShopHex
}

// MARK: - Before the server answers

extension ShopHex {
    /// Relative luminance (WCAG 2), 0 to 1.
    var luminance: Double {
        func channel(_ shift: UInt32) -> Double {
            let c = Double((rgb >> shift) & 0xFF) / 255
            return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0)
    }

    /// The contrast ratio of two colours, 1 to 21.
    func contrast(with other: ShopHex) -> Double {
        let a = luminance
        let b = other.luminance
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }

    /// Black or white, whichever reads better on this colour (always at least 4.5:1).
    var readableInk: ShopHex {
        contrast(with: .black) >= contrast(with: .white) ? .black : .white
    }

    /// `amount` (0 to 1) of the way to `other`.
    func mixed(with other: ShopHex, _ amount: Double) -> ShopHex {
        func channel(_ shift: UInt32) -> UInt32 {
            let from = Double((rgb >> shift) & 0xFF)
            let to = Double((other.rgb >> shift) & 0xFF)
            let value = (from + (to - from) * amount).rounded()
            return UInt32(min(max(value, 0), 255)) << shift
        }
        return ShopHex(rgb: channel(16) | channel(8) | channel(0))
    }
}

extension ShopPalette {
    /// What a pair of colours looks like while the server works out the real palette (Studio › Shop
    /// colours): the two colours as picked with black or white text on each. Never saved.
    static func guess(_ colours: ShopColours) -> ShopPalette {
        let page = colours.page
        let main = colours.main
        let ink = page.readableInk
        let gap = main.contrast(with: page)
        return ShopPalette(
            tone: ink == .black ? .light : .dark,
            page: page,
            ink: ink,
            ink2: ink,
            surface: page,
            card: page,
            elevated: page,
            line: page.mixed(with: ink, 0.14),
            lineSoft: page.mixed(with: ink, 0.08),
            main: main,
            onMain: main.readableInk,
            mainText: gap >= 4.5 ? main : ink,
            mainEdge: gap < 1.6 ? ink : nil,
            danger: ink
        )
    }
}
