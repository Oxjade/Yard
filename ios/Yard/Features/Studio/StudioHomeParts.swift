import SwiftUI

// The pieces of Studio Home's wallet look (StudioHomeContent), with no Studio data in them, so Admin
// Home draws the same hero, tiles and rows. Each takes plain words and numbers.

/// Studio Home's radii (tiles and cards 20) and the hero's bottom corners.
enum StudioHomeRadius {
    static let hero: CGFloat = 32
    static let tile: CGFloat = 20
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
        // The gutter, so the hero's words line up with the tiles below.
        .padding(.horizontal, Spacing.gutter)
        .frame(maxWidth: contentMaxWidth ?? .infinity)
        .frame(maxWidth: .infinity)
        .padding(.top, Spacing.m)
        .padding(.bottom, Spacing.xl)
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

/// "Good morning" before noon, "Good afternoon" before five, "Good evening" after (`hour` 0 to 23).
func studioHomeGreeting(hour: Int) -> String {
    if hour < 12 { return "Good morning" }
    return hour < 17 ? "Good afternoon" : "Good evening"
}

/// The hour of the day on this phone, for the greeting.
func studioHomeCurrentHour() -> Int {
    Calendar.current.component(.hour, from: Date())
}

/// Avatar, a small line over the name ("Good evening", Admin adds the role), one round button on the right.
struct StudioHomeGreeting<Trailing: View>: View {
    let initials: String
    var logoURL: URL? = nil
    /// Studio (a brand): the avatar is the shared `BrandLogo`. Admin (a person): initials on a disc.
    var isBrand: Bool = false
    let line: String
    let name: String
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
                Text(line)
                    .font(.footnote)
                    .foregroundStyle(on.opacity(0.8))
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                Text(name)
                    .font(.headline)
                    .foregroundStyle(on)
                    .lineLimit(1)
            }
            // One VoiceOver stop: "Good evening, Name".
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text("\(line), \(name)"))
            Spacer(minLength: Spacing.s)
            trailing
        }
        .frame(minHeight: 44)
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

/// The hero's round button (Studio: the inbox; Admin and its sign-in: close), with an acid dot when
/// something is new.
struct StudioHomeHeroButton: View {
    let icon: YardIcon
    let label: String
    var iconSize: CGFloat = 22
    var dot: Bool = false
    let action: () -> Void

    var body: some View {
        let on = Color.yard.onStudioAccent
        Button { Haptics.selection(); action() } label: {
            YardIconView(icon, size: iconSize)
                .foregroundStyle(on)
                .frame(width: 44, height: 44)
                .background(on.opacity(0.18), in: Circle())
                .overlay(alignment: .topTrailing) {
                    if dot {
                        Circle().fill(Color.yard.acid).frame(width: 8, height: 8).offset(x: -10, y: 10)
                    }
                }
        }
        .buttonStyle(PressableButtonStyle(scale: 0.92))
        .accessibilityLabel(Text(label))
    }
}

/// The hero's figure: its label (with the eye beside it, and the window picker), the big amount, then
/// the pill on its own line. `amount` nil is loading: soft blocks as tall as the words they stand for,
/// so the violet's bottom edge never moves. `amountsHidden` is the "hide amounts" preference; leave it
/// nil when the figure isn't money (no eye, never blurred).
struct StudioHomeHeroFigure<Accessory: View>: View {
    let label: String
    let amount: String?
    /// What VoiceOver reads before the amount ("Net sales, month").
    let spokenLabel: String
    let delta: String?
    let note: String?
    let loadingLabel: String
    let amountsHidden: Binding<Bool>?
    let picker: Accessory

    /// 46pt, growing with Dynamic Type up to 60.
    @ScaledMetric(relativeTo: .largeTitle) private var amountSize: CGFloat = 46
    /// The picker's height, held while there is no picker so the row keeps its place.
    @ScaledMetric(relativeTo: .caption) private var rowHeight: CGFloat = 36

    init(
        label: String, amount: String?, spokenLabel: String, delta: String? = nil, note: String? = nil,
        loadingLabel: String = "Loading sales", amountsHidden: Binding<Bool>? = nil,
        @ViewBuilder picker: () -> Accessory
    ) {
        self.label = label
        self.amount = amount
        self.spokenLabel = spokenLabel
        self.delta = delta
        self.note = note
        self.loadingLabel = loadingLabel
        self.amountsHidden = amountsHidden
        self.picker = picker()
    }

    private var hidden: Bool { amountsHidden?.wrappedValue ?? false }
    private var amountFont: Font { .system(size: min(amountSize, 60), weight: .bold) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            labelRow
                .frame(minHeight: rowHeight)
            // The hidden zero holds one full line even when a long amount shrinks to fit.
            ZStack(alignment: .leading) {
                Text("0")
                    .font(amountFont)
                    .hidden()
                    .accessibilityHidden(true)
                if let amount {
                    amountText(amount)
                } else {
                    loadingBlock
                }
            }
            .padding(.top, Spacing.s)
            if amount == nil {
                StudioHomeDeltaPill(text: "000,000 past week")
                    .opacity(0)
                    .accessibilityHidden(true)
                    .overlay { Capsule().fill(Color.yard.onStudioAccent.opacity(0.14)) }
                    .padding(.top, 10)
            } else if delta != nil || showsNote {
                pillRow
                    .padding(.top, 10)
            } else {
                // Nothing to add ("Orders", today): the pill's line stays, so the violet keeps its level
                // from one window to the next.
                StudioHomeDeltaPill(text: "0")
                    .opacity(0)
                    .accessibilityHidden(true)
                    .padding(.top, 10)
            }
        }
    }

    /// The picker drops under the label at text sizes where both don't fit on one line.
    private var labelRow: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: Spacing.s) {
                labelAndEye
                Spacer(minLength: Spacing.s)
                picker
            }
            VStack(alignment: .leading, spacing: Spacing.s) {
                labelAndEye
                picker
            }
        }
    }

    private var labelAndEye: some View {
        HStack(spacing: Spacing.s) {
            Text(label)
                .font(.footnote)
                .foregroundStyle(Color.yard.onStudioAccent.opacity(0.9))
                .lineLimit(1)
                .minimumScaleFactor(0.6)
            if let amountsHidden {
                AmountsEyeButton(hidden: amountsHidden)
            }
        }
    }

    private func amountText(_ amount: String) -> some View {
        HideableAmount(amount: amount, hidden: hidden, blur: HiddenAmounts.largeBlur, spokenLabel: spokenLabel)
            .font(amountFont)
            .monospacedDigit()
            .tracking(-1.2)
            .foregroundStyle(Color.yard.onStudioAccent)
            .lineLimit(1)
            .minimumScaleFactor(0.5)
    }

    private var loadingBlock: some View {
        RoundedRectangle(cornerRadius: 10, style: .continuous)
            .fill(Color.yard.onStudioAccent.opacity(0.18))
            .frame(width: 190, height: 38)
            .accessibilityElement()
            .accessibilityLabel(Text(loadingLabel))
    }

    private var showsNote: Bool { !(note ?? "").isEmpty }

    /// The pill, with the note ("Also £1,250") beside it when it fits, so a note doesn't make the
    /// hero taller.
    @ViewBuilder
    private var pillRow: some View {
        if showsNote {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { pill; noteLine }
                VStack(alignment: .leading, spacing: 6) { pill; noteLine }
            }
        } else {
            pill
        }
    }

    @ViewBuilder
    private var pill: some View {
        if let delta { StudioHomeDeltaPill(text: delta, hidden: hidden) }
    }

    @ViewBuilder
    private var noteLine: some View {
        if let note, !note.isEmpty {
            HideableAmountLine(text: note, hidden: hidden)
                .font(.caption)
                .monospacedDigit()
                .lineLimit(1)
                .foregroundStyle(Color.yard.onStudioAccent.opacity(0.8))
        }
    }
}

/// The pill under the amount: "+₦300,000 past week" draws an acid up arrow, then "₦300,000 past week"
/// (the arrow says the plus; VoiceOver still reads it). While `hidden` only the money blurs.
struct StudioHomeDeltaPill: View {
    let text: String
    let hidden: Bool

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(text: String, hidden: Bool = false) {
        self.text = text
        self.hidden = hidden
    }

    var body: some View {
        let large = dynamicTypeSize.isAccessibilitySize
        let added = text.hasPrefix("+")
        HStack(spacing: 5) {
            // A small acid arrow when the latest days added something (one of the acid traces).
            if added {
                YardIconView(.arrowUpBold, size: 11)
                    .foregroundStyle(Color.yard.acid)
            }
            HideableAmountLine(text: added ? String(text.dropFirst()) : text, hidden: hidden)
                .font(.caption.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(Color.yard.onStudioAccent)
                // At accessibility text sizes it may wrap instead of running off the screen.
                .lineLimit(large ? 2 : 1)
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 6)
        .background(Color.yard.onStudioAccent.opacity(0.2), in: Capsule())
        .fixedSize(horizontal: !large, vertical: true)
        // The pill's width follows the decoy with the blur.
        .animation(reduceMotion ? nil : Motion.spring, value: hidden)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(HiddenAmounts.spoken(text, hidden: hidden)))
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
                        // The largest text sizes shrink to the screen's width instead of breaking a word.
                        .lineLimit(1)
                        .minimumScaleFactor(0.5)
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

/// One quick action inside the hero, as a bank app draws them: a 52pt disc over its label. The first
/// (`primary`) is a solid white disc, the rest are translucent.
struct StudioHomeQuickAction: View {
    let title: String
    let icon: YardIcon
    var primary: Bool = false

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let on = Color.yard.onStudioAccent
        VStack(spacing: Spacing.s) {
            YardIconView(icon, size: 22)
                .foregroundStyle(primary ? Color.yard.studioAccentDeep : on)
                .frame(width: 52, height: 52)
                .background(primary ? on : on.opacity(0.18), in: Circle())
            // One line up to the default size, where "Onboard brand" fills its column (a second line
            // would push the violet down); two above it ("Add / product") rather than an ellipsis.
            // The four columns hold a word up to the first accessibility size: the label stops there.
            Text(title)
                .font(.caption.weight(.medium))
                .foregroundStyle(on)
                .multilineTextAlignment(.center)
                .lineLimit(dynamicTypeSize > .large ? 2 : 1)
                .minimumScaleFactor(0.8)
                .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        }
        .padding(.horizontal, 2)
        .frame(maxWidth: .infinity, alignment: .top)
        .contentShape(Rectangle())
    }
}

// MARK: - Card

/// The one thing worth doing now, first under the hero: an icon disc, the words, a close X, then its
/// call to action.
struct StudioHomePromptCard<CTA: View>: View {
    let icon: YardIcon
    let lead: String
    let text: String
    let onClose: () -> Void
    @ViewBuilder var cta: CTA

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top, spacing: Spacing.m) {
                YardIconView(icon, size: 20)
                    .foregroundStyle(Color.yard.studioAccentInk)
                    .frame(width: 40, height: 40)
                    .background(Color.yard.studioAccentTint, in: Circle())
                VStack(alignment: .leading, spacing: 2) {
                    Text(lead)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Color.yard.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(text)
                        .font(.footnote)
                        .foregroundStyle(Color.yard.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
                Button {
                    Haptics.selection()
                    onClose()
                } label: {
                    YardIconView(.xBold, size: 14)
                        .foregroundStyle(Color.yard.ink2)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                // The 44pt hit area reaches into the card's padding, so the X lines up with its edge.
                .padding(.top, -12)
                .padding(.trailing, -14)
                .accessibilityLabel(Text("Close"))
            }
            cta
        }
        .padding(Spacing.l)
        .background(Color.yard.studioTile, in: RoundedRectangle(cornerRadius: StudioHomeRadius.tile, style: .continuous))
    }
}

/// The card's button face: a full-width `ink` pill, or (`slide`) the bulk Accept all look, with a
/// disc and carets. Both are a plain tap, never a drag.
struct StudioHomeCTALabel: View {
    let title: String
    var slide: Bool = false

    var body: some View {
        if slide {
            HStack(spacing: 0) {
                YardIconView(.caretRightBold, size: 16)
                    .foregroundStyle(Color.yard.ink)
                    .frame(width: 40, height: 40)
                    .background(Color.yard.bg, in: Circle())
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Color.yard.bg)
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
                    .frame(maxWidth: .infinity)
                    .padding(.horizontal, Spacing.s)
                YardIconView(.caretDoubleRightBold, size: 16)
                    .foregroundStyle(Color.yard.bg.opacity(0.4))
                    .padding(.trailing, 12)
            }
            .padding(6)
            .frame(minHeight: 52)
            .background(Color.yard.ink, in: Capsule())
            .contentShape(Capsule())
        } else {
            Text(title)
                .font(.body.weight(.semibold))
                .foregroundStyle(Color.yard.bg)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .padding(.horizontal, Spacing.l)
                .frame(maxWidth: .infinity, minHeight: 52)
                .background(Color.yard.ink, in: Capsule())
                .contentShape(Capsule())
        }
    }
}

// MARK: - Tiles

/// The contrast tile (white in dark, black in light): a title, a big count, its window, an optional line.
struct StudioHomeContrastTile: View {
    let title: String
    let icon: YardIcon
    let value: String
    let caption: String
    var extra: String? = nil
    /// "Hide amounts" is on: money in `extra` ("₦30,000 refunded") blurs.
    var amountsHidden: Bool = false

    var body: some View {
        let ink = Color.yard.onStudioContrast
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: Spacing.s) {
                YardIconView(icon, size: 20)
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
                HideableAmountLine(text: extra, hidden: amountsHidden)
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
