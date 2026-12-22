import SwiftUI

// MARK: - Hidden amounts
//
// "Hide amounts", as in a bank app: one device preference (`HiddenAmounts.storageKey`) shared by Studio
// Home, Studio's payouts balance and Admin Home. While it is on, the real figure is not in the view at
// all: a blurred decoy of constant length takes its place, so neither the digits nor how many there
// are can be read, and VoiceOver says "Amount hidden". Counts (orders, views, stock) stay visible.
//
//   @AppStorage(HiddenAmounts.storageKey) private var amountsHidden: Bool = false
//   AmountsEyeButton(hidden: $amountsHidden)
//   HideableAmount(amount: "₦1,150,000", hidden: amountsHidden, blur: HiddenAmounts.largeBlur)
//   HideableAmountLine(text: "Pending ₦300,000", hidden: amountsHidden)       // the words stay readable
//
// The violet card's figure (`StudioHomeFigure`) draws its own decoy: the currency symbol stays sharp and
// only the digits blur.

/// The pure parts (unit-tested).
enum HiddenAmounts {
    /// The device preference; false (shown) until the person hides them.
    static let storageKey = "yard.amountsHidden"
    /// What VoiceOver says instead of a hidden amount.
    static let spokenHidden = "Amount hidden"
    /// The blur over a big figure, and over small text.
    static let largeBlur: CGFloat = 11
    static let smallBlur: CGFloat = 5

    static let decoyDigits = "000,000"

    static func toggleLabel(hidden: Bool) -> String {
        hidden ? "Show amounts" : "Hide amounts"
    }

    /// What is drawn (blurred) for any amount in `currency`: "₦000,000", always the same length.
    static func decoy(currency: String) -> String {
        MoneyFormatter.info(for: currency).symbol + decoyDigits
    }

    /// The decoy for a formatted amount: its currency symbol, none of its digits, sign or length.
    static func decoy(for amount: String) -> String {
        symbol(in: amount) + decoyDigits
    }

    /// A piece of a line of text: an amount of money, or the words around it.
    struct Part: Equatable, Sendable {
        let text: String
        let isMoney: Bool
    }

    /// "Pending ₦300,000" → words "Pending", money "₦300,000". A bare count ("12 orders") is words: only
    /// a number carrying a currency symbol is money.
    static func parts(_ line: String) -> [Part] {
        var out: [Part] = []
        // Only plain spaces split: "1.250 €" keeps its no-break space, so it stays one amount.
        for token in line.split(separator: " ") {
            let text = String(token)
            if isMoney(text) {
                out.append(Part(text: text, isMoney: true))
            } else if let last = out.last, !last.isMoney {
                out[out.count - 1] = Part(text: last.text + " " + text, isMoney: false)
            } else {
                out.append(Part(text: text, isMoney: false))
            }
        }
        return out
    }

    /// What VoiceOver reads for a line: its amounts replaced while hidden, never their value.
    static func spoken(_ line: String, hidden: Bool) -> String {
        guard hidden else { return line }
        return parts(line).map { $0.isMoney ? spokenHidden : $0.text }.joined(separator: " ")
    }

    /// A number with a currency symbol ("₦", "GH₵") or a currency's letters ("KSh", "R", "XAF").
    private static func isMoney(_ token: String) -> Bool {
        guard token.contains(where: { $0.isNumber }) else { return false }
        let mark = symbol(in: token)
        return mark.contains(where: { $0.isCurrencySymbol }) || (mark.first?.isUppercase ?? false)
    }

    /// What is left of an amount without its digits, separators, spaces and sign.
    private static func symbol(in amount: String) -> String {
        let skipped = "+-\u{2212}.,'\u{2019}"
        return String(amount.filter { !$0.isNumber && !$0.isWhitespace && !skipped.contains($0) })
    }
}

/// One amount: the figure, or its blurred decoy while `hidden`. The digits roll and the blur comes in
/// together; under Reduce Motion it changes at once. The font and colour come from the caller.
struct HideableAmount: View {
    let amount: String
    let hidden: Bool
    let blur: CGFloat

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(amount: String, hidden: Bool, blur: CGFloat = HiddenAmounts.smallBlur) {
        self.amount = amount
        self.hidden = hidden
        self.blur = blur
    }

    var body: some View {
        Text(hidden ? HiddenAmounts.decoy(for: amount) : amount)
            .contentTransition(reduceMotion ? ContentTransition.identity : ContentTransition.numericText())
            .blur(radius: hidden ? blur : 0)
            .animation(reduceMotion ? nil : Motion.spring, value: hidden)
            .accessibilityLabel(Text(hidden ? HiddenAmounts.spokenHidden : amount))
    }
}

extension AnyTransition {
    /// A figure and its decoy changing places: the blur comes in and out with the digits.
    static var hiddenAmount: AnyTransition {
        .modifier(active: HiddenAmountFade(blur: HiddenAmounts.largeBlur, opacity: 0), identity: HiddenAmountFade(blur: 0, opacity: 1))
    }
}

private struct HiddenAmountFade: ViewModifier {
    let blur: CGFloat
    let opacity: Double

    func body(content: Content) -> some View {
        content.blur(radius: blur).opacity(opacity)
    }
}

/// A line with an amount in it ("Pending ₦30,000"): only the money hides. Where the line doesn't fit
/// (large text sizes) its words go under the amount, so a figure never breaks in two; `singleLine`
/// keeps it on one line and lets it shrink instead (the violet card has room for one).
struct HideableAmountLine: View {
    let text: String
    let hidden: Bool
    let singleLine: Bool

    init(text: String, hidden: Bool, singleLine: Bool = false) {
        self.text = text
        self.hidden = hidden
        self.singleLine = singleLine
    }

    var body: some View {
        Group {
            if singleLine {
                HStack(alignment: .firstTextBaseline, spacing: Spacing.xs) { pieces }
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: Spacing.xs) { pieces }
                    VStack(alignment: .leading, spacing: 0) { pieces }
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(HiddenAmounts.spoken(text, hidden: hidden)))
    }

    private var pieces: some View {
        ForEach(Array(HiddenAmounts.parts(text).enumerated()), id: \.offset) { _, part in
            if part.isMoney {
                HideableAmount(amount: part.text, hidden: hidden)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
            } else {
                Text(part.text)
            }
        }
    }
}

/// The eye right after a balance's label: a bare 18pt icon with a 44pt hit area. `color` is the text
/// colour of the surface it sits on (white on the violet card and on the ink balance card).
struct AmountsEyeButton: View {
    @Binding var hidden: Bool
    let color: Color

    init(hidden: Binding<Bool>, color: Color = Color.yard.onStudioAccent) {
        self._hidden = hidden
        self.color = color
    }

    var body: some View {
        Button {
            Haptics.selection()
            hidden.toggle()
        } label: {
            YardIconView(hidden ? .eyeSlash : .eye, size: 18)
                .foregroundStyle(color)
                // Padded out to 44 for the hit shape; the negative padding below puts the icon back.
                .padding(13)
                .contentShape(Circle())
        }
        .buttonStyle(PressableButtonStyle(scale: 0.92))
        .padding(-13)
        .accessibilityLabel(Text(HiddenAmounts.toggleLabel(hidden: hidden)))
    }
}

#Preview("Hidden amounts — dark") {
    HiddenAmountPreview().preferredColorScheme(.dark)
}

#Preview("Hidden amounts — light") {
    HiddenAmountPreview().preferredColorScheme(.light)
}

private struct HiddenAmountPreview: View {
    @State private var hidden = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            AmountsEyeButton(hidden: $hidden)
            HideableAmount(amount: "₦1,150,000", hidden: hidden, blur: HiddenAmounts.largeBlur)
                .font(.system(size: 46, weight: .bold))
            HideableAmountLine(text: "Pending ₦300,000", hidden: hidden)
                .font(.caption.weight(.semibold))
        }
        .foregroundStyle(Color.yard.onStudioAccent)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.yard.studioAccent)
    }
}
