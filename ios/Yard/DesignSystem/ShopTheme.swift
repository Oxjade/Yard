import SwiftUI
import UIKit

// MARK: - A shop's own colours on its pages
//
// A brand can give its shop its own page and button colours. Its brand page and collection pages
// then draw with a second set of `YardPalette` values, handed down through the environment; the
// rest of the app keeps `Color.yard`. The shared pieces those pages use (ProductTile, PriceText,
// Tag, YardButton, SegmentedPill, EmptyState, Skeleton, glass, the top chrome …) read
// `@Environment(\.yard)`, which is `Color.yard` everywhere else.
//
//   content.shopColours(ShopTheme(palette))         // nil: nothing changes
//   @Environment(\.yard) private var yard           // in a shared piece: yard.ink, yard.acid …
//   @Environment(\.shopPalette) private var shop    // only where a coloured shop is drawn differently
//
// Pushed screens and sheets don't inherit it: leaving the page is enough to be back in Yard's colours.

extension ShopHex {
    var uiColor: UIColor { UIColor(yardHex: rgb) }
    var color: Color { Color(uiColor: uiColor) }
}

extension ShopPalette {
    /// What the page's light/dark mode (materials, menus' labels, spinners) follows.
    var colorScheme: ColorScheme { tone == .light ? .light : .dark }
}

extension YardPalette {
    /// Yard's tokens in a shop's colours: the buttons take the place of the acid, and anything laid on
    /// a photo (white text, scrims) stays as it is.
    init(shop: ShopPalette) {
        self = Color.yard
        let ink = shop.ink.color
        let ink2 = shop.ink2.color
        let line = shop.line.color
        let main = shop.main.color
        let mainText = shop.mainText.color
        self.bg = shop.page.color
        self.surface = shop.card.color
        self.surface2 = shop.elevated.color
        self.line = line
        self.ink = ink
        self.ink2 = ink2
        // The palette has two strengths of text; the faintest one is the second.
        self.ink3 = ink2
        self.acid = main
        self.onAcid = shop.onMain.color
        self.purple = main
        self.violet = mainText
        self.danger = shop.danger.color
        self.success = mainText
        // Floating glass is mostly the page colour, so its `ink` icon reads over any photo.
        self.glassTint = shop.page.color.opacity(0.82)
        self.glassEdge = line
    }
}

// MARK: - Environment

private struct YardPaletteKey: EnvironmentKey {
    static let defaultValue: YardPalette = Color.yard
}

private struct ShopPaletteKey: EnvironmentKey {
    static let defaultValue: ShopPalette? = nil
}

extension EnvironmentValues {
    /// The colours to draw with: Yard's, or a shop's own on its pages.
    var yard: YardPalette {
        get { self[YardPaletteKey.self] }
        set { self[YardPaletteKey.self] = newValue }
    }

    /// The shop's own colours while one of its pages (or its preview) draws; nil everywhere else.
    var shopPalette: ShopPalette? {
        get { self[ShopPaletteKey.self] }
        set { self[ShopPaletteKey.self] = newValue }
    }
}

/// A shop's palette with its tokens worked out once. `nil` palette: Yard's own.
struct ShopTheme: Sendable {
    let palette: ShopPalette?
    let yard: YardPalette

    init(_ palette: ShopPalette? = nil) {
        self.palette = palette
        self.yard = palette.map { YardPalette(shop: $0) } ?? Color.yard
    }
}

extension View {
    /// Draws everything inside in a shop's own colours, in the light or dark mode that suits them.
    /// Without a palette nothing changes.
    func shopColours(_ theme: ShopTheme) -> some View {
        self
            .environment(\.shopPalette, theme.palette)
            .environment(\.yard, theme.yard)
            .transformEnvironment(\.colorScheme) { scheme in
                if let palette = theme.palette { scheme = palette.colorScheme }
            }
    }
}

// MARK: - Buttons close to the page colour

private struct ShopButtonEdge<S: InsettableShape>: ViewModifier {
    let shape: S
    let isOn: Bool
    @Environment(\.shopPalette) private var shop

    func body(content: Content) -> some View {
        content.overlay {
            if isOn, let edge = shop?.mainEdge {
                shape.strokeBorder(edge.color, lineWidth: 1.5)
            }
        }
    }
}

extension View {
    /// The outline a shop's filled buttons get when they are too close to its page to be seen. Draws
    /// nothing in Yard's own colours, or when the button stands out by itself.
    func shopButtonEdge<S: InsettableShape>(_ shape: S, when isOn: Bool = true) -> some View {
        modifier(ShopButtonEdge(shape: shape, isOn: isOn))
    }
}

// MARK: - Known shops

/// The colours of the shops seen since launch, so a shop's pages open in them while they load (and
/// Studio › Shop colours shows on the brand page at once). In memory only.
@MainActor
enum ShopPaletteMemory {
    private static var palettes: [String: ShopPalette] = [:]

    static func palette(for handle: String) -> ShopPalette? {
        palettes[handle.lowercased()]
    }

    /// Nil forgets it (the shop is back to the classic look).
    static func remember(_ palette: ShopPalette?, for handle: String) {
        let key = handle.lowercased()
        guard !key.isEmpty else { return }
        palettes[key] = palette
    }
}
