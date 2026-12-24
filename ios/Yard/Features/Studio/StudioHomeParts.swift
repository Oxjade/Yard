import SwiftUI
import UIKit

// The pieces of Studio Home's wallet look (StudioHomeContent), with no Studio data in them, so Admin
// Home draws the same card, quick actions, tiles and rows. Each takes plain words and numbers.

enum StudioHomeRadius {
    /// Tiles and the prompt card.
    static let tile: CGFloat = 28
}

enum StudioHomeSpacing {
    /// Between the card, the quick actions, the tiles and the lists.
    static let section: CGFloat = 20
}

// MARK: - Screen

/// The phone, as the violet card needs it: the card is measured from the top edge of the screen,
/// under the status bar, not from the safe area the scroll content starts at.
struct StudioHomeScreen: Equatable, Sendable {
    /// The top safe area (the status bar).
    var safeTop: CGFloat
    /// The whole screen, safe areas included.
    var height: CGFloat

    /// The canvas around the card: left, right and above it.
    static let margin: CGFloat = 8

    /// The card's bottom edge, from the top of the screen: 404 pt on an 852 pt phone, the same share
    /// (about 47%) of any other.
    var cardBottom: CGFloat {
        min(440, max(300, (height * 404 / 852).rounded()))
    }

    /// Close to the screen's own corners, or a plain card's on a phone with square ones.
    var cardRadius: CGFloat { safeTop > 24 ? 47 : 28 }
}

private struct StudioHomeScreenKey: EnvironmentKey {
    static let defaultValue = StudioHomeScreen(safeTop: 59, height: 852)
}

extension EnvironmentValues {
    var studioHomeScreen: StudioHomeScreen {
        get { self[StudioHomeScreenKey.self] }
        set { self[StudioHomeScreenKey.self] = newValue }
    }
}

/// The scroll view of a Home (Studio, Admin): it measures the screen for the card, turns the pull to
/// refresh spinner white (add `.refreshable` outside), and paints the canvas everywhere. The status
/// bar turns to the canvas once the content under the card (`yardScrollEdgeProbe()`) reaches it.
struct StudioHomeScroll<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        GeometryReader { geo in
            ScrollView {
                content
                    .environment(\.studioHomeScreen, StudioHomeScreen(
                        safeTop: geo.safeAreaInsets.top,
                        height: geo.size.height + geo.safeAreaInsets.top + geo.safeAreaInsets.bottom
                    ))
                    .background(alignment: .top) {
                        StudioHomeSpinnerTint()
                            .frame(width: 1, height: 1)
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
            }
            .scrollIndicators(.hidden)
            .toolbar(.hidden, for: .navigationBar)
        }
        .background { Color.yard.studioCanvas.ignoresSafeArea() }
        .yardTopChrome(surface: .whenScrolled)
    }
}

/// Makes the enclosing scroll view's own refresh spinner white and draws it over the violet card.
/// Only this scroll view's: `UIRefreshControl`'s appearance stays as it is elsewhere.
private struct StudioHomeSpinnerTint: UIViewRepresentable {
    func makeUIView(context: Context) -> StudioHomeSpinnerTintView { StudioHomeSpinnerTintView() }
    func updateUIView(_ view: StudioHomeSpinnerTintView, context: Context) { view.findScrollView() }
}

final class StudioHomeSpinnerTintView: UIView {
    private let spinnerColor = UIColor(Color.yard.onStudioAccent)
    private weak var scrollView: UIScrollView?
    private var offsetObservation: NSKeyValueObservation?

    override func didMoveToWindow() {
        super.didMoveToWindow()
        offsetObservation = nil
        scrollView = nil
        findScrollView()
    }

    /// Watches the nearest scroll view above this one, once it is there. Harmless when there is none.
    func findScrollView() {
        guard window != nil else { return }
        if scrollView == nil {
            var ancestor: UIView? = superview
            while let view = ancestor, !(view is UIScrollView) { ancestor = view.superview }
            guard let found = ancestor as? UIScrollView else { return }
            scrollView = found
            // SwiftUI can add the control later, or replace it: look again whenever the content moves,
            // which a pull always does before the spinner shows.
            offsetObservation = found.observe(\.contentOffset) { [weak self] _, _ in
                guard let view = self else { return }
                MainActor.assumeIsolated { view.tintSpinner() }
            }
        }
        tintSpinner()
    }

    private func tintSpinner() {
        guard let control = scrollView?.refreshControl else { return }
        if control.tintColor != spinnerColor { control.tintColor = spinnerColor }
        // The card is scroll content and can sit above the control: bring the spinner over it.
        if control.layer.zPosition != 1 { control.layer.zPosition = 1 }
    }
}

// MARK: - Card

/// The violet card: 8 pt inside the screen's left, right and top edges, under the status bar, with
/// only the top row and the figure on it. Its bottom edge stays at `StudioHomeScreen.cardBottom`
/// whatever the figure shows (loading, hidden, zero); larger text can only make it taller. Without a
/// figure it is just as tall as the top row needs.
struct StudioHomeHero<TopRow: View, Figure: View>: View {
    let showsFigure: Bool
    let topRow: TopRow
    let figure: Figure

    @Environment(\.studioHomeScreen) private var screen

    init(showsFigure: Bool = true, @ViewBuilder topRow: () -> TopRow, @ViewBuilder figure: () -> Figure) {
        self.showsFigure = showsFigure
        self.topRow = topRow()
        self.figure = figure()
    }

    var body: some View {
        VStack(spacing: 0) {
            topRow
            if showsFigure {
                Spacer(minLength: Spacing.l)
                figure
                // Holds the "Also £…" line under the amount at any text size.
                Spacer(minLength: Spacing.xl)
            }
        }
        .padding(.horizontal, StudioHomeScreen.margin + Spacing.l)
        .padding(.top, Spacing.xs)
        .padding(.bottom, showsFigure ? 22 : Spacing.l)
        .frame(maxWidth: .infinity, minHeight: showsFigure ? screen.cardBottom - screen.safeTop : nil)
        .background { StudioHomeCardBackground(screen: screen) }
    }
}

/// The card itself, from 8 pt under the top of the screen. A pull stretches it: its top edge stays
/// where it is and the spinner has violet behind it.
private struct StudioHomeCardBackground: View {
    let screen: StudioHomeScreen

    var body: some View {
        GeometryReader { geo in
            let pulled = max(0, geo.frame(in: .global).minY - screen.safeTop)
            RoundedRectangle(cornerRadius: screen.cardRadius, style: .continuous)
                .fill(Color.yard.studioAccent)
                .padding(.horizontal, StudioHomeScreen.margin)
                .padding(.top, StudioHomeScreen.margin - screen.safeTop - pulled)
        }
    }
}

/// The card's top row: the round avatar on the left, one round button on the right. Nothing else.
struct StudioHomeTopRow<Trailing: View>: View {
    let initials: String
    var logoURL: URL? = nil
    /// A brand (Studio): its logo. nil is a person (Admin): initials on a disc.
    var brandName: String? = nil
    /// Carries the name, which isn't drawn.
    let avatarLabel: String
    let onAvatar: () -> Void
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(spacing: 0) {
            Button { Haptics.selection(); onAvatar() } label: { avatar }
                .buttonStyle(PressableButtonStyle(scale: 0.94))
                .accessibilityLabel(Text(avatarLabel))
            Spacer(minLength: Spacing.l)
            trailing
        }
        .frame(height: 44)
    }

    @ViewBuilder
    private var avatar: some View {
        if let brandName {
            BrandLogo(name: brandName, logoURL: logoURL, size: 44, initials: initials, round: true)
        } else {
            Text(String(initials.prefix(2)))
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Color.yard.onStudioAccent)
                .frame(width: 44, height: 44)
                .background(Color.yard.onStudioAccent.opacity(0.22), in: Circle())
        }
    }
}

/// The card's icon button (Studio: the inbox; Admin: close): a bare 28pt icon, 20pt from the card's
/// edge, with an acid dot on it when something is new.
struct StudioHomeHeroButton: View {
    let icon: YardIcon
    let label: String
    var dot: Bool = false
    let action: () -> Void

    var body: some View {
        Button { Haptics.selection(); action() } label: {
            YardIconView(icon, size: 28)
                .foregroundStyle(Color.yard.onStudioAccent)
                .overlay(alignment: .topTrailing) {
                    if dot {
                        Circle()
                            .fill(Color.yard.acid)
                            .frame(width: 9, height: 9)
                            .padding(2)
                            .background(Color.yard.studioAccent, in: Circle())
                    }
                }
                .frame(width: 44, height: 44, alignment: .trailing)
                .contentShape(Rectangle())
        }
        .buttonStyle(PressableButtonStyle(scale: 0.92))
        .padding(.trailing, Spacing.xs)
        .accessibilityLabel(Text(label))
    }
}

// MARK: - Figure

/// The card's figure, as drawn and as read (pure, unit-tested).
struct StudioHomeAmount: Equatable, Sendable {
    /// Stays readable while the amount is hidden; empty for a count.
    let symbol: String
    /// Whole units only: "₦1,150,000", never its kobo.
    let text: String
    /// What VoiceOver reads: the exact amount, as it is written everywhere else.
    let spoken: String

    static func money(minor: Int, currency: String) -> StudioHomeAmount {
        let info = MoneyFormatter.info(for: currency)
        var unit = 1
        for _ in 0..<info.minor { unit *= 10 }
        return StudioHomeAmount(
            symbol: info.symbol,
            text: Formatters.price(minor: minor - minor % unit, currency: currency),
            spoken: Formatters.price(minor: minor, currency: currency)
        )
    }

    static func count(_ value: Int) -> StudioHomeAmount {
        let text = Formatters.count(value)
        return StudioHomeAmount(symbol: "", text: text, spoken: text)
    }
}

/// The card's figure, centred: its label with the eye right after it, then the big amount (a tap on
/// the amount does what the eye does). `amount` nil is loading: two soft bars where the label and the
/// amount will be, in the same height, so nothing moves when they come. `amountsHidden` is the "hide
/// amounts" preference; nil when the figure isn't money (no eye, never hidden).
struct StudioHomeFigure: View {
    let label: String
    let amount: StudioHomeAmount?
    /// "Also £1,250", under the amount.
    let note: String?
    let loadingLabel: String
    let amountsHidden: Binding<Bool>?
    /// False holds the bars still (nothing is loading any more, or a snapshot).
    let animated: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// 52pt, growing with Dynamic Type up to 66.
    @ScaledMetric(relativeTo: .largeTitle) private var amountSize: CGFloat = 52

    init(label: String, amount: StudioHomeAmount?, note: String? = nil, loadingLabel: String = "Loading sales",
         amountsHidden: Binding<Bool>?, animated: Bool = true) {
        self.label = label
        self.amount = amount
        self.note = note
        self.loadingLabel = loadingLabel
        self.amountsHidden = amountsHidden
        self.animated = animated
    }

    private var hidden: Bool { amountsHidden?.wrappedValue ?? false }
    private var on: Color { Color.yard.onStudioAccent }

    var body: some View {
        VStack(spacing: 6) {
            labelRow
                .opacity(amount == nil ? 0 : 1)
                .allowsHitTesting(amount != nil)
                .accessibilityHidden(amount == nil)
                .overlay {
                    if amount == nil { bar(width: 120, height: 12) }
                }
            ZStack {
                // One full line, held while loading and when a long amount shrinks to fit.
                Text("0")
                    .hidden()
                    .accessibilityHidden(true)
                if let amount {
                    figure(amount)
                        .transition(.opacity)
                } else {
                    bar(width: 224, height: 42)
                        .accessibilityElement()
                        .accessibilityLabel(Text(loadingLabel))
                }
            }
            .font(.system(size: min(amountSize, 66), weight: .semibold))
            .frame(maxWidth: .infinity)
            .overlay(alignment: .bottom) {
                // Hangs under the amount without moving it.
                noteLine
                    .alignmentGuide(.bottom) { dimensions in dimensions[.top] - Spacing.xs }
            }
        }
        .animation(reduceMotion ? nil : Motion.crossfade, value: amount)
    }

    private var labelRow: some View {
        HStack(spacing: 7) {
            Text(label)
                .font(.subheadline)
                .foregroundStyle(on.opacity(0.78))
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                // Read with the amount.
                .accessibilityHidden(true)
            if let amountsHidden {
                AmountsEyeButton(hidden: amountsHidden, color: on.opacity(0.78))
            }
        }
        .frame(minHeight: 20)
    }

    private func bar(width: CGFloat, height: CGFloat) -> some View {
        Capsule()
            .fill(on.opacity(0.18))
            .frame(width: width, height: height)
            .shimmering(animated, highlight: 1, tint: on)
    }

    private func figure(_ amount: StudioHomeAmount) -> some View {
        ZStack {
            if hidden {
                decoy(symbol: amount.symbol)
                    .transition(.hiddenAmount)
            } else {
                Text(amount.text)
                    .contentTransition(reduceMotion ? ContentTransition.identity : ContentTransition.numericText())
                    .minimumScaleFactor(0.4)
                    .transition(.hiddenAmount)
            }
        }
        .monospacedDigit()
        .tracking(-1.2)
        .foregroundStyle(on)
        .lineLimit(1)
        .animation(reduceMotion ? nil : Motion.spring, value: hidden)
        .contentShape(Rectangle())
        .onTapGesture {
            guard let amountsHidden else { return }
            Haptics.selection()
            amountsHidden.wrappedValue.toggle()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("\(label): \(hidden ? HiddenAmounts.spokenHidden : amount.spoken)"))
    }

    /// The symbol sharp, the fixed digits blurred. Both layers lay out the same line, so they shrink
    /// together.
    private func decoy(symbol: String) -> some View {
        let digits = HiddenAmounts.decoyDigits
        let clearSymbol: Text = Text(symbol).foregroundStyle(Color.clear)
        let clearDigits: Text = Text(digits).foregroundStyle(Color.clear)
        let sharp: Text = Text(symbol) + clearDigits
        let blurred: Text = clearSymbol + Text(digits)
        return ZStack {
            sharp
            blurred.blur(radius: HiddenAmounts.largeBlur)
        }
        .minimumScaleFactor(0.4)
    }

    @ViewBuilder
    private var noteLine: some View {
        if let note, !note.isEmpty {
            HideableAmountLine(text: note, hidden: hidden, singleLine: true)
                .font(.caption)
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                .foregroundStyle(on.opacity(0.78))
                // One line under the amount is all the card has room for.
                .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        }
    }
}

// MARK: - Quick actions

/// The round buttons under the card, centred: up to three 84pt wide with 26pt between, four as equal
/// columns.
struct StudioHomeQuickActions<Content: View>: View {
    let count: Int
    @ViewBuilder var content: Content

    var body: some View {
        let columns = count > 3
        HStack(alignment: .top, spacing: columns ? 0 : 26) { content }
            .frame(maxWidth: columns ? CGFloat.infinity : CGFloat(count * 84 + max(0, count - 1) * 26))
            .frame(maxWidth: .infinity)
    }
}

/// One quick action: a 56pt disc over its label. The main one (`primary`) is the contrast disc.
struct StudioHomeQuickAction: View {
    let title: String
    let icon: YardIcon
    var primary: Bool = false

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        VStack(spacing: 10) {
            YardIconView(icon, size: 22)
                .foregroundStyle(primary ? Color.yard.onStudioContrast : Color.yard.ink)
                .frame(width: 56, height: 56)
                .background(primary ? Color.yard.studioContrast : Color.yard.studioTile2, in: Circle())
            // One line up to the default size, two above it ("Add / product") rather than an ellipsis.
            // A column holds a word up to the first accessibility size: the label stops there.
            Text(title)
                .font(.footnote.weight(.medium))
                .foregroundStyle(Color.yard.ink)
                .multilineTextAlignment(.center)
                .lineLimit(dynamicTypeSize > .large ? 2 : 1)
                .minimumScaleFactor(0.8)
                .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        }
        .frame(maxWidth: .infinity, alignment: .top)
        .contentShape(Rectangle())
    }
}

// MARK: - Prompt card

/// The one thing worth doing now, under the quick actions: an icon disc, the words, a close X, then its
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

/// One of the two equal cards: an icon disc and a grey title, then its content at the bottom.
struct StudioHomeTile<Content: View>: View {
    let title: String
    let icon: YardIcon
    @ViewBuilder var content: Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: StudioHomeRadius.tile, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                YardIconView(icon, size: 18)
                    .frame(width: 36, height: 36)
                    .background(Color.yard.studioTile2, in: Circle())
                Text(title)
                    .font(.subheadline)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
            }
            .foregroundStyle(Color.yard.ink2)
            Spacer(minLength: Spacing.xs)
            content
        }
        .padding(14)
        .frame(maxWidth: .infinity, minHeight: 118, maxHeight: .infinity, alignment: .topLeading)
        .background(Color.yard.studioTile, in: shape)
        .overlay { shape.strokeBorder(Color.yard.line, lineWidth: 1) }
        .contentShape(shape)
    }
}

/// "Orders": the count of the past 30 days.
struct StudioHomeOrdersTile: View {
    let count: Int
    /// Read, not drawn ("₦30,000 refunded", "604 paid").
    let spokenDetail: String?

    @ScaledMetric(relativeTo: .title) private var countSize: CGFloat = 26

    init(count: Int, spokenDetail: String? = nil) {
        self.count = count
        self.spokenDetail = spokenDetail
    }

    var body: some View {
        StudioHomeTile(title: "Orders", icon: .package) {
            Text(Formatters.count(count))
                .font(.system(size: countSize, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(Color.yard.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .contentTransition(.numericText())
            Text("Past 30 days")
                .font(.caption)
                .foregroundStyle(Color.yard.ink2)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(Text(spokenDetail ?? ""))
    }
}

/// "This week": seven thin rounded bars, today in violet. The week's count of orders is read, not drawn.
struct StudioHomeWeekTile: View {
    let values: [Int]
    let orders: Int
    /// What the bars are ("Net sales each day of the last 7 days, today last").
    let spokenBars: String
    var animated: Bool = true

    var body: some View {
        StudioHomeTile(title: "This week", icon: .chartLineUp) {
            StudioWeekBars(values: values, animated: animated)
                .frame(height: 42)
                .padding(.horizontal, 2)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("This week. \(spokenBars)"))
        .accessibilityValue(Text(Self.spokenOrders(orders)))
    }

    static func spokenOrders(_ n: Int) -> String {
        if n == 0 { return "No orders yet this week" }
        return "\(n) \(n == 1 ? "order" : "orders") this week"
    }
}

/// Seven 8pt bars; today (last) is violet, a day with nothing is a faint dot. Grows in unless
/// `animated` is false.
struct StudioWeekBars: View {
    let values: [Int]
    var animated: Bool
    @State private var grown: Bool

    init(values: [Int], animated: Bool = true) {
        self.values = values
        self.animated = animated
        _grown = State(initialValue: !animated)
    }

    var body: some View {
        let slots = 7
        let recent = Array(values.suffix(slots))
        let padded = Array(repeating: 0, count: slots - recent.count) + recent
        let maxValue = max(1, recent.max() ?? 1)
        GeometryReader { geo in
            let w: CGFloat = 8
            HStack(alignment: .bottom, spacing: 0) {
                ForEach(0..<slots, id: \.self) { i in
                    let color = i == slots - 1 ? Color.yard.studioAccent : Color.yard.ink
                    let v = padded[i]
                    let full = w + (geo.size.height - w) * CGFloat(v) / CGFloat(maxValue)
                    if i > 0 { Spacer(minLength: 0) }
                    Capsule()
                        .fill(color.opacity(v > 0 ? 1 : 0.22))
                        .frame(width: w, height: v > 0 && grown ? full : w)
                }
            }
            .frame(width: geo.size.width, height: geo.size.height, alignment: .bottom)
        }
        .onAppear {
            guard !grown else { return }
            withAnimation(.spring(response: 0.7, dampingFraction: 0.85)) { grown = true }
        }
    }
}

// MARK: - Rows and loading

/// A titled list of plain rows ("To do", "Your shop").
struct StudioHomeSection<Content: View>: View {
    let title: String
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title)
                .font(.headline)
                .foregroundStyle(Color.yard.ink)
                .padding(.bottom, Spacing.xxs)
                .accessibilityAddTraits(.isHeader)
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A plain row: a 44pt disc (an icon or a product photo), title and detail, the value at the right. No
/// tile, no chevron. `hidesValue` blurs a `value` that is money while amounts are hidden.
struct StudioHomeRow: View {
    enum Leading { case icon(YardIcon), image(String?) }
    let title: String
    let detail: String
    let leading: Leading
    var value: String? = nil
    var valueCaption: String? = nil
    var hidesValue: Bool = false

    var body: some View {
        HStack(spacing: Spacing.m) {
            Group {
                switch leading {
                case .icon(let icon):
                    YardIconView(icon, size: 21)
                        .foregroundStyle(Color.yard.ink)
                case .image(let path):
                    RemoteImage(path: path, contentMode: .fill, maxPixelSize: 150)
                }
            }
            .frame(width: 44, height: 44)
            .background(Color.yard.studioTile2)
            .clipShape(Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Color.yard.ink)
                    .lineLimit(2)
                Text(detail)
                    .font(.footnote)
                    .foregroundStyle(Color.yard.ink2)
                    .lineLimit(2)
            }
            Spacer(minLength: 0)
            if let value {
                VStack(alignment: .trailing, spacing: 2) {
                    HideableAmount(amount: value, hidden: hidesValue)
                        .font(.subheadline.weight(.medium))
                        .monospacedDigit()
                        .foregroundStyle(Color.yard.ink)
                        .lineLimit(1)
                    if let valueCaption {
                        Text(valueCaption)
                            .font(.footnote)
                            .foregroundStyle(Color.yard.ink2)
                    }
                }
            }
        }
        .padding(.vertical, 7)
        .frame(maxWidth: .infinity, minHeight: 58, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// Loading: the two tiles and `rows` rows as soft blocks in the same places.
struct StudioHomeSkeleton: View {
    var rows: Int = 3
    var animated: Bool = true

    var body: some View {
        VStack(alignment: .leading, spacing: StudioHomeSpacing.section) {
            HStack(spacing: Spacing.s) {
                tile
                tile
            }
            VStack(alignment: .leading, spacing: 0) {
                block(width: 56, height: 15)
                    .padding(.bottom, Spacing.s)
                ForEach(0..<rows, id: \.self) { _ in
                    HStack(spacing: Spacing.m) {
                        Circle().fill(Color.yard.studioTile2).frame(width: 44, height: 44)
                        VStack(alignment: .leading, spacing: 6) {
                            block(width: 140, height: 13)
                            block(width: 96, height: 10)
                        }
                    }
                    .frame(height: 58)
                }
            }
        }
        .shimmering(animated)
        .countsAsPlaceholder()
        .accessibilityElement()
        .accessibilityLabel(Text("Loading"))
    }

    private var tile: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                Circle().fill(Color.yard.studioTile2).frame(width: 36, height: 36)
                block(width: 64, height: 12)
            }
            Spacer(minLength: 0)
            block(width: 56, height: 22)
            block(width: 72, height: 10)
                .padding(.top, 6)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .frame(height: 118)
        .background(Color.yard.studioTile, in: RoundedRectangle(cornerRadius: StudioHomeRadius.tile, style: .continuous))
    }

    private func block(width: CGFloat, height: CGFloat) -> some View {
        Capsule().fill(Color.yard.studioTile2).frame(width: width, height: height)
    }
}
