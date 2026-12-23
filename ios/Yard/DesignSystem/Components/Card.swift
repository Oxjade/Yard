import SwiftUI

/// A rounded (20pt, continuous) `surface` card with a hairline border.
///
///   Card { VStack { … } }
///   Card(padding: 0) { settingsRows }          // rows that draw their own padding
///   anyView.yardCard()                          // the same look as a modifier
struct Card<Content: View>: View {
    var padding: CGFloat = Spacing.l
    /// Nil: `surface`.
    var background: Color? = nil
    @ViewBuilder let content: () -> Content

    init(padding: CGFloat = Spacing.l, background: Color? = nil, @ViewBuilder content: @escaping () -> Content) {
        self.padding = padding
        self.background = background
        self.content = content
    }

    var body: some View {
        content()
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .yardCard(background: background)
    }
}

private struct YardCardModifier: ViewModifier {
    let background: Color?
    let radius: CGFloat
    @Environment(\.yard) private var yard

    func body(content: Content) -> some View {
        content
            .background(background ?? yard.surface, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .strokeBorder(yard.line, lineWidth: 1)
            )
    }
}

private struct YardScreenFill: View {
    @Environment(\.yard) private var yard

    var body: some View {
        yard.bg.ignoresSafeArea()
    }
}

extension View {
    /// Card chrome: `surface` fill, 20pt continuous corners, hairline border.
    func yardCard(background: Color? = nil, radius: CGFloat = Radius.card) -> some View {
        modifier(YardCardModifier(background: background, radius: radius))
    }

    /// The app background, full-bleed (use on every screen's root).
    func yardScreenBackground() -> some View {
        background(YardScreenFill())
    }
}

/// A settings-style row: icon tile, title, optional value, chevron (reference 08-settings).
///
///   Card(padding: 0) {
///       VStack(spacing: 0) {
///           SettingsRow("Appearance", systemImage: "circle.lefthalf.filled", value: "System")
///           Divider().overlay(Color.yard.line)
///           SettingsRow("Notifications", systemImage: "bell") { Toggle("", isOn: $on).labelsHidden() }
///       }
///   }
/// Wrap in `NavigationLink(value:)` or `Button` for navigation; the row shows a chevron unless an
/// accessory is given.
struct SettingsRow<Accessory: View>: View {
    let title: String
    let glyph: YardGlyph
    var value: String? = nil
    var tint: Color = Color.yard.ink
    var showsChevron: Bool = true
    @ViewBuilder let accessory: () -> Accessory

    init(_ title: String, systemImage: String, value: String? = nil, tint: Color = Color.yard.ink, showsChevron: Bool = true, @ViewBuilder accessory: @escaping () -> Accessory) {
        self.init(title, glyph: .symbol(systemImage), value: value, tint: tint, showsChevron: showsChevron, accessory: accessory)
    }

    init(_ title: String, icon: YardIcon, value: String? = nil, tint: Color = Color.yard.ink, showsChevron: Bool = true, @ViewBuilder accessory: @escaping () -> Accessory) {
        self.init(title, glyph: .icon(icon), value: value, tint: tint, showsChevron: showsChevron, accessory: accessory)
    }

    private init(_ title: String, glyph: YardGlyph, value: String?, tint: Color, showsChevron: Bool, accessory: @escaping () -> Accessory) {
        self.title = title
        self.glyph = glyph
        self.value = value
        self.tint = tint
        self.showsChevron = showsChevron
        self.accessory = accessory
    }

    /// The chevron follows the row's own icon set.
    private var chevron: YardGlyph {
        if case .icon = glyph { return .icon(.caretRightBold) }
        return .symbol("chevron.right")
    }

    var body: some View {
        HStack(spacing: Spacing.m) {
            YardGlyphView(glyph: glyph, size: 20)
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(tint)
                .frame(width: 36, height: 36)
                .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            Text(title)
                .font(.yardBody)
                .foregroundStyle(tint)
            Spacer(minLength: Spacing.s)
            if let value {
                Text(value)
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink2)
                    .lineLimit(1)
            }
            accessory()
            if showsChevron && Accessory.self == EmptyView.self {
                YardGlyphView(glyph: chevron, size: 14)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Color.yard.ink3)
            }
        }
        .padding(.horizontal, Spacing.m)
        .padding(.vertical, Spacing.s)
        .frame(minHeight: 52)
        .contentShape(Rectangle())
    }
}

extension SettingsRow where Accessory == EmptyView {
    init(_ title: String, systemImage: String, value: String? = nil, tint: Color = Color.yard.ink, showsChevron: Bool = true) {
        self.init(title, systemImage: systemImage, value: value, tint: tint, showsChevron: showsChevron) { EmptyView() }
    }

    init(_ title: String, icon: YardIcon, value: String? = nil, tint: Color = Color.yard.ink, showsChevron: Bool = true) {
        self.init(title, icon: icon, value: value, tint: tint, showsChevron: showsChevron) { EmptyView() }
    }
}

#Preview("Card — dark") {
    CardPreview().preferredColorScheme(.dark)
}

#Preview("Card — light") {
    CardPreview().preferredColorScheme(.light)
}

private struct CardPreview: View {
    @State private var on = true
    var body: some View {
        VStack(spacing: 16) {
            Card {
                Text("Designers focused on impactful, considered streetwear.")
                    .font(.yardBody)
                    .foregroundStyle(Color.yard.ink)
            }
            Card(padding: 0) {
                VStack(spacing: 0) {
                    SettingsRow("Appearance", systemImage: "circle.lefthalf.filled", value: "System")
                    Divider().overlay(Color.yard.line)
                    SettingsRow("Drop alerts", systemImage: "bell") {
                        Toggle("", isOn: $on).labelsHidden().tint(Color.yard.acid)
                    }
                    Divider().overlay(Color.yard.line)
                    SettingsRow("Sign out", systemImage: "rectangle.portrait.and.arrow.right", tint: Color.yard.danger, showsChevron: false)
                }
            }
        }
        .padding()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.yard.bg)
    }
}
