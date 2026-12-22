import SwiftUI

/// What a shared component draws beside its words: an SF Symbol (the shopper screens) or one of
/// Studio's and Admin's icons (`YardIcon`). Components take either: `YardButton("Bag", systemImage: "bag")`
/// or `YardButton("Add product", icon: .plusBold)`.
enum YardGlyph: Hashable, Sendable {
    case symbol(String)
    case icon(YardIcon)

    init?(systemImage: String?) {
        guard let systemImage else { return nil }
        self = .symbol(systemImage)
    }
}

/// A glyph inside a shared component: the SF Symbol at the font it inherits, or the icon at `size` points.
struct YardGlyphView: View {
    let glyph: YardGlyph
    let size: CGFloat

    var body: some View {
        switch glyph {
        case .symbol(let name): Image(systemName: name)
        case .icon(let icon): YardIconView(icon, size: size)
        }
    }
}

/// Which icon set the shared components use for the glyphs they draw on their own (an error state's
/// icon, a sheet's close button, a toast's mark, the slider's arrow): SF Symbols in the shopper app,
/// `YardIcon` inside Studio and Admin. Their roots set it: `.environment(\.yardIconSet, .yard)`.
enum YardIconSet: Sendable {
    case symbols
    case yard
}

private struct YardIconSetKey: EnvironmentKey {
    static let defaultValue: YardIconSet = .symbols
}

extension EnvironmentValues {
    var yardIconSet: YardIconSet {
        get { self[YardIconSetKey.self] }
        set { self[YardIconSetKey.self] = newValue }
    }
}
