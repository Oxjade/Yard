import SwiftUI

// The pieces of Studio Home's wallet look (StudioHomeContent), with no Studio data in them, so Admin
// Home draws the same hero, tiles and rows. Each takes plain words and numbers.

/// Studio Home's radii (tiles 20, small tiles 16) and the hero's bottom corners.
enum StudioHomeRadius {
    static let hero: CGFloat = 32
    static let tile: CGFloat = 20
    static let small: CGFloat = 16
}

// MARK: - Hero

/// The violet hero: rounded bottom corners, the gutter inside. The violet above it, under the
/// status bar, is the scroll view's backdrop (`studioHomeScrollBackdrop()`): a scroll view turns the
/// top safe area into a content inset, so a background inside the content never reaches the top
/// edge. `contentMaxWidth` keeps the words in a column on wide screens while the violet runs edge to
/// edge (Admin Home: 640, its body's cap).
struct StudioHomeHero<Content: View>: View {
    var contentMaxWidth: CGFloat? = nil
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            content
        }
        // The gutter, so the hero's words and inset card line up with the tiles below.
        .padding(.horizontal, Spacing.gutter)
        .frame(maxWidth: contentMaxWidth ?? .infinity)
        .frame(maxWidth: .infinity)
        .padding(.top, Spacing.m)
        .padding(.bottom, Spacing.l)
        .background {
            UnevenRoundedRectangle(bottomLeadingRadius: StudioHomeRadius.hero, bottomTrailingRadius: StudioHomeRadius.hero, style: .continuous)
                .fill(Color.yard.studioAccent)
        }
    }
}

extension View {
    /// Behind a Home scroll view (Studio, Admin): violet over the top half, the canvas under the
    /// bottom half, out through the safe areas. The violet fills the status bar above the hero and
    /// a pull to refresh; the canvas fills under the tab bar and an overscroll at the bottom. The
    /// content keeps its own canvas (`frame(minHeight:)` + `background`) so the violet never shows
    /// below the hero.
    func studioHomeScrollBackdrop() -> some View {
        background {
            VStack(spacing: 0) {
                Color.yard.studioAccent
                Color.yard.studioCanvas
            }
            .ignoresSafeArea()
        }
    }
}

/// How the greeting shows its small line: plain words under the name (Studio) or a darker violet
/// chip (Admin's role).
enum StudioHomeGreetingDetail: Sendable { case text, chip }

/// Avatar, "Hello 👋 / Name" (and an optional small line under it), one round button on the right.
struct StudioHomeGreeting<Trailing: View>: View {
    let initials: String
    var logoURL: URL? = nil
    /// Studio (a brand): the avatar is the shared `BrandLogo`. Admin (a person): initials on a disc.
    var isBrand: Bool = false
    let name: String
    var detail: String? = nil
    var detailStyle: StudioHomeGreetingDetail = .text
    var avatarLabel: String? = nil
    var onAvatar: (() -> Void)? = nil
    @ViewBuilder var trailing: Trailing

    var body: some View {
        let on = Color.yard.onStudioAccent
        HStack(spacing: Spacing.m) {
            if let onAvatar {
                Button { Haptics.selection(); onAvatar() } label: { StudioHomeAvatar(initials: initials, logoURL: logoURL, brandName: isBrand ? name : nil) }
                    .buttonStyle(PressableButtonStyle(scale: 0.94))
                    .accessibilityLabel(Text(avatarLabel ?? name))
            } else {
                StudioHomeAvatar(initials: initials, logoURL: logoURL, brandName: isBrand ? name : nil)
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 1) {
                Text("Hello \u{1F44B}")
                    .font(.footnote)
                    .foregroundStyle(on.opacity(0.8))
                Text(name)
                    .font(.headline)
                    .foregroundStyle(on)
                    .lineLimit(1)
                if let detail, !detail.isEmpty {
                    switch detailStyle {
                    case .text:
                        Text(detail)
                            .font(.caption)
                            .foregroundStyle(on.opacity(0.8))
                            .lineLimit(1)
                    case .chip:
                        Text(detail)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(on)
                            .lineLimit(1)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 4)
                            .background(Color.yard.studioAccentDeep, in: Capsule())
                            .padding(.top, Spacing.xs)
                    }
                }
            }
            // One VoiceOver stop: "Hello, Name, detail".
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(spokenGreeting))
            Spacer(minLength: Spacing.s)
            trailing
        }
    }

    private var spokenGreeting: String {
        guard let detail, !detail.isEmpty else { return "Hello, \(name)" }
        return "Hello, \(name), \(detail)"
    }
}

/// A brand (`brandName` set): the shared `BrandLogo`. A person: initials on a translucent disc,
/// or the picture over them.
struct StudioHomeAvatar: View {
    let initials: String
    var logoURL: URL? = nil
    var brandName: String? = nil

    var body: some View {
        if let brandName {
            BrandLogo(name: brandName, logoURL: logoURL, size: 44, initials: initials)
        } else {
            personAvatar
        }
    }

    private var personAvatar: some View {
        ZStack {
            Circle().fill(Color.yard.onStudioAccent.opacity(0.22))
            Text(String(initials.prefix(2)))
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Color.yard.onStudioAccent)
            if let logoURL {
                RemoteImage(url: logoURL, contentMode: .fill, maxPixelSize: 150) { Color.clear }
                    .clipShape(Circle())
            }
        }
        .frame(width: 44, height: 44)
    }
}

/// The hero's round button (Studio: the inbox), with an acid dot when something is new.
struct StudioHomeHeroButton: View {
    let systemImage: String
    let label: String
    var dot: Bool = false
    let action: () -> Void

    var body: some View {
        let on = Color.yard.onStudioAccent
        Button { Haptics.selection(); action() } label: {
            Image(systemName: systemImage)
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(on)
                .frame(width: 44, height: 44)
                .background(on.opacity(0.18), in: Circle())
                .overlay(alignment: .topTrailing) {
                    if dot {
                        Circle().fill(Color.yard.acid).frame(width: 8, height: 8).offset(x: -11, y: 11)
                    }
                }
        }
        .buttonStyle(PressableButtonStyle(scale: 0.92))
        .accessibilityLabel(Text(label))
    }
}

/// The hero's figure: its label (and the window picker beside it), then the big amount and the pill.
/// `amount` nil is loading: soft blocks in their place (the hero itself never flashes).
struct StudioHomeHeroFigure<Accessory: View>: View {
    let label: String
    let amount: String?
    let amountLabel: String
    var delta: String? = nil
    var note: String? = nil
    var loadingLabel: String = "Loading sales"
    @ViewBuilder var picker: Accessory

    var body: some View {
        let on = Color.yard.onStudioAccent
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(label)
                    .font(.footnote)
                    .foregroundStyle(on.opacity(0.8))
                Spacer()
                picker
            }
            Group {
                if let amount {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 10) { amountText(amount); pill }
                        VStack(alignment: .leading, spacing: 6) { amountText(amount); pill }
                    }
                } else {
                    HStack(spacing: 10) {
                        RoundedRectangle(cornerRadius: 10, style: .continuous).fill(on.opacity(0.18)).frame(width: 170, height: 38)
                        Capsule().fill(on.opacity(0.14)).frame(width: 96, height: 26)
                    }
                    .padding(.vertical, 6)
                    .accessibilityLabel(Text(loadingLabel))
                }
            }
            .padding(.top, Spacing.xs)
            if let note, !note.isEmpty, amount != nil {
                Text(note)
                    .font(.caption)
                    .monospacedDigit()
                    .foregroundStyle(on.opacity(0.8))
                    .padding(.top, Spacing.xs)
            }
        }
    }

    @ViewBuilder
    private var pill: some View {
        if let delta { StudioHomeDeltaPill(text: delta) }
    }

    private func amountText(_ amount: String) -> some View {
        Text(amount)
            .font(.system(.largeTitle, design: .default, weight: .bold))
            .monospacedDigit()
            .tracking(-0.5)
            .foregroundStyle(Color.yard.onStudioAccent)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .contentTransition(.numericText())
            .accessibilityLabel(Text(amountLabel))
    }
}

/// The pill beside the amount ("+₦300,000 past week"); an acid arrow when it starts with "+".
/// At accessibility text sizes it may wrap to two lines instead of running off the screen.
struct StudioHomeDeltaPill: View {
    let text: String

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    init(text: String) {
        self.text = text
    }

    var body: some View {
        let large = dynamicTypeSize.isAccessibilitySize
        HStack(spacing: 4) {
            // A small acid arrow when the latest days added something (one of the acid traces).
            if text.hasPrefix("+") {
                Image(systemName: "arrow.up")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(Color.yard.acid)
            }
            Text(text)
                .font(.caption.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(Color.yard.onStudioAccent)
                .lineLimit(large ? 2 : 1)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(Color.yard.onStudioAccent.opacity(0.2), in: Capsule())
        .fixedSize(horizontal: !large, vertical: true)
    }
}

/// Translucent segments on the violet (Today · Week · Month); the picked one is a white pill.
struct StudioHomeRangePicker<Value: Hashable>: View {
    @Binding var selection: Value
    let options: [Value]
    let title: (Value) -> String

    var body: some View {
        let on = Color.yard.onStudioAccent
        HStack(spacing: 0) {
            ForEach(options, id: \.self) { r in
                Button {
                    if selection != r { Haptics.selection() }
                    selection = r
                } label: {
                    Text(title(r))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(selection == r ? Color.yard.studioAccentDeep : on.opacity(0.85))
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
                        .background(selection == r ? on : Color.clear, in: Capsule())
                        // A 44pt-tall hit area around the 30pt segment; the negative padding
                        // below keeps the picker's drawn size.
                        .padding(.vertical, 8)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.vertical, -8)
                .accessibilityAddTraits(selection == r ? .isSelected : [])
            }
        }
        .padding(3)
        .background(on.opacity(0.16), in: Capsule())
    }
}

/// The darker inset card inside the hero (20pt under the figure): the words, a close X, then its
/// call to action.
struct StudioHomeHeroCard<CTA: View>: View {
    let lead: String
    let text: String
    let onClose: () -> Void
    @ViewBuilder var cta: CTA

    var body: some View {
        let on = Color.yard.onStudioAccent
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top, spacing: Spacing.m) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(lead)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(on)
                    Text(text)
                        .font(.footnote)
                        .foregroundStyle(on.opacity(0.85))
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Button {
                    Haptics.selection()
                    onClose()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(Color.yard.studioAccentDeep)
                        .frame(width: 26, height: 26)
                        .background(on.opacity(0.9), in: Circle())
                        .frame(width: 44, height: 44, alignment: .topTrailing)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.top, -2)
                .accessibilityLabel(Text("Close"))
            }
            cta
        }
        .padding(Spacing.l)
        .background(Color.yard.studioAccentDeep, in: RoundedRectangle(cornerRadius: StudioHomeRadius.tile, style: .continuous))
        // Its gap under the figure, part of the card so it comes and goes with it.
        .padding(.top, 20)
    }
}

/// The inset card's button face: a plain white pill, or (`slide`) the bulk Accept all look —
/// a black disc with an acid ›, the label, and ». Both are a plain tap, never a drag.
struct StudioHomeCTALabel: View {
    let title: String
    var slide: Bool = false

    var body: some View {
        if slide {
            HStack(spacing: 0) {
                Image(systemName: "chevron.right")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(Color.yard.acid)
                    .frame(width: 40, height: 40)
                    .background(Color.yard.onPhotoInk, in: Circle())
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Color.yard.onPhotoInk)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity)
                    .padding(.horizontal, Spacing.s)
                Image(systemName: "chevron.right.2")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Color.yard.onPhotoInk.opacity(0.35))
                    .padding(.trailing, 12)
            }
            .padding(6)
            .frame(minHeight: 52)
            .background(Color.yard.onPhoto, in: Capsule())
            .contentShape(Capsule())
        } else {
            Text(title)
                .font(.body.weight(.semibold))
                .foregroundStyle(Color.yard.onPhotoInk)
                .lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: 52)
                .background(Color.yard.onPhoto, in: Capsule())
                .contentShape(Capsule())
        }
    }
}

// MARK: - Tiles

/// A square-ish dark tile: icon disc over the label (the reference's Deposit / Withdraw).
struct StudioHomeQuickTile: View {
    let title: String
    let systemImage: String
    var accent: Bool = false

    var body: some View {
        VStack(spacing: Spacing.s) {
            Image(systemName: systemImage)
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(accent ? Color.yard.onStudioAccent : Color.yard.ink)
                .frame(width: 38, height: 38)
                .background(accent ? Color.yard.studioAccent : Color.yard.studioTile2, in: Circle())
            // Two lines at large text sizes ("Add / product") rather than an ellipsis.
            Text(title)
                .font(.caption.weight(.medium))
                .foregroundStyle(Color.yard.ink)
                .multilineTextAlignment(.center)
                .lineLimit(2)
        }
        .padding(.horizontal, Spacing.xs)
        .padding(.vertical, Spacing.m)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .frame(minHeight: 88)
        .background(Color.yard.studioTile, in: RoundedRectangle(cornerRadius: StudioHomeRadius.small, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: StudioHomeRadius.small, style: .continuous))
    }
}

/// The contrast tile (white in dark, black in light): a title, a big count, its window, an optional line.
struct StudioHomeContrastTile: View {
    let title: String
    let systemImage: String
    let value: String
    let caption: String
    var extra: String? = nil

    var body: some View {
        let ink = Color.yard.onStudioContrast
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: Spacing.s) {
                Image(systemName: systemImage)
                    .font(.system(size: 16, weight: .semibold))
                Text(title)
                    .font(.subheadline.weight(.semibold))
            }
            .foregroundStyle(ink)
            Spacer(minLength: Spacing.l)
            Text(value)
                .font(.system(.title, design: .default, weight: .bold))
                .monospacedDigit()
                .foregroundStyle(ink)
                .contentTransition(.numericText())
            Text(caption)
                .font(.caption)
                .foregroundStyle(ink.opacity(0.6))
            if let extra {
                Text(extra)
                    .font(.caption)
                    .monospacedDigit()
                    .foregroundStyle(ink.opacity(0.6))
                    .lineLimit(1)
            }
        }
        .padding(Spacing.l)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .frame(minHeight: 156)
        .background(Color.yard.studioContrast, in: RoundedRectangle(cornerRadius: StudioHomeRadius.tile, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: StudioHomeRadius.tile, style: .continuous))
    }
}

/// "Weekly activity": a title, one line, seven thin rounded bars on faint tracks, today in violet.
struct StudioHomeActivityTile: View {
    let title: String
    let caption: String
    let values: [Int]
    let accessibilityText: String
    var animated: Bool = true

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.yard.ink)
                .lineLimit(1)
            Text(caption)
                .font(.caption)
                .foregroundStyle(Color.yard.ink2)
                .lineLimit(1)
            Spacer(minLength: Spacing.m)
            StudioWeekBars(values: values, animated: animated)
                .frame(height: 64)
                .accessibilityLabel(Text(accessibilityText))
        }
        .padding(Spacing.l)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .frame(minHeight: 156)
        .background(Color.yard.studioTile, in: RoundedRectangle(cornerRadius: StudioHomeRadius.tile, style: .continuous))
    }
}

// MARK: - Rows and loading

/// A section title over the rows ("Your shop").
struct StudioHomeSectionTitle: View {
    let title: String

    var body: some View {
        Text(title)
            .font(.headline)
            .foregroundStyle(Color.yard.ink)
            .padding(.top, Spacing.m)
            .padding(.bottom, Spacing.xs)
            .padding(.leading, Spacing.xs)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Loading: the two tiles and `rows` rows as soft blocks in the same places.
struct StudioHomeSkeleton: View {
    var rows: Int = 3
    var animated: Bool = true

    var body: some View {
        VStack(spacing: Spacing.s) {
            HStack(spacing: Spacing.s) {
                ForEach(0..<2, id: \.self) { _ in
                    VStack(alignment: .leading, spacing: 0) {
                        Capsule().fill(Color.yard.studioTile2).frame(width: 84, height: 14)
                        Spacer()
                        RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.yard.studioTile2).frame(width: 64, height: 28)
                        Capsule().fill(Color.yard.studioTile2).frame(width: 72, height: 10).padding(.top, Spacing.s)
                    }
                    .padding(Spacing.l)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .frame(height: 156)
                    .background(Color.yard.studioTile, in: RoundedRectangle(cornerRadius: StudioHomeRadius.tile, style: .continuous))
                }
            }
            ForEach(0..<rows, id: \.self) { _ in
                HStack(spacing: Spacing.m) {
                    Circle().fill(Color.yard.studioTile2).frame(width: 40, height: 40)
                    VStack(alignment: .leading, spacing: 6) {
                        Capsule().fill(Color.yard.studioTile2).frame(width: 140, height: 13)
                        Capsule().fill(Color.yard.studioTile2).frame(width: 96, height: 10)
                    }
                    Spacer()
                }
                .padding(.horizontal, Spacing.l)
                .frame(height: 72)
                .background(Color.yard.studioTile, in: RoundedRectangle(cornerRadius: StudioHomeRadius.tile, style: .continuous))
            }
        }
        .shimmering(animated)
        .accessibilityElement()
        .accessibilityLabel(Text("Loading"))
    }
}
