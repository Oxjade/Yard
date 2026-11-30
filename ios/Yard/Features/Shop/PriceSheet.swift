import SwiftUI

/// The Price sheet, opened from the listing's Price chip (website `price-sheet.tsx`): the quick
/// ranges as chips, Min / Max fields with the currency symbol and thousands separators, Clear and
/// Apply. Like the Filters sheets it edits a draft: Apply sets the range, closing discards it.
/// Amounts are in the shopper's currency.
@MainActor
struct PriceSheet: View {
    let value: PriceFilterValue?
    /// The shopper's currency (CartStore.currency); the filter is set in it.
    let currency: String
    let onApply: (PriceFilterValue?) -> Void

    @State private var minText: String
    @State private var maxText: String
    /// "Max below min" waits until Max has been left, so typing 1, 10, 100 never flashes it.
    @State private var maxTouched: Bool = false
    @FocusState private var focused: Bound?
    @Environment(\.dismiss) private var dismiss

    enum Bound: Hashable {
        case min, max
    }

    init(value: PriceFilterValue?, currency: String, onApply: @escaping (PriceFilterValue?) -> Void) {
        self.value = value
        self.currency = currency
        self.onApply = onApply
        let start = PriceSheet.fieldText(value, cur: PriceFilter.filterCurrency(currency))
        _minText = State(initialValue: start.min)
        _maxText = State(initialValue: start.max)
    }

    /// The fields' starting text: the set range in the shopper's currency, grouped ("10,000").
    static func fieldText(_ value: PriceFilterValue?, cur: String) -> (min: String, max: String) {
        guard let value, !value.range.isEmpty else { return ("", "") }
        let shown = PriceFilter.convertRange(value.range, from: value.cur, to: cur)
        return (shown.min.map { PriceFilter.grouped($0, currency: cur) } ?? "", shown.max.map { PriceFilter.grouped($0, currency: cur) } ?? "")
    }

    private var cur: String { PriceFilter.filterCurrency(currency) }
    private var check: PriceFilter.FieldCheck { PriceFilter.check(min: minText, max: maxText, currency: cur) }

    var body: some View {
        let check = self.check
        VStack(spacing: 0) {
            YardSheetHeader("Price") { dismiss() }
            ScrollView {
                VStack(alignment: .leading, spacing: Spacing.l) {
                    Text(PriceFilter.note)
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink3)
                        .fixedSize(horizontal: false, vertical: true)
                    ChartsFlowLayout(spacing: Spacing.s) {
                        ForEach(PriceFilter.presets(cur), id: \.self) { band in
                            let selected = check.range == band
                            Chip(PriceFilter.rangeLabel(band, currency: cur), isSelected: selected) {
                                maxTouched = false
                                if selected {
                                    minText = ""
                                    maxText = ""
                                } else {
                                    minText = band.min.map { PriceFilter.grouped($0, currency: cur) } ?? ""
                                    maxText = band.max.map { PriceFilter.grouped($0, currency: cur) } ?? ""
                                }
                            }
                        }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel(Text("Quick price ranges"))
                    HStack(alignment: .top, spacing: Spacing.m) {
                        field(.min, label: "Min", text: $minText, placeholder: "0", error: check.minError)
                        field(.max, label: "Max", text: $maxText, placeholder: "Any", error: check.isCrossField && !maxTouched ? nil : check.maxError)
                    }
                }
                .padding(.horizontal, Spacing.gutter)
                .padding(.vertical, Spacing.s)
            }
            .scrollDismissesKeyboard(.interactively)
            HStack(spacing: Spacing.s) {
                YardButton("Clear", style: .secondary, fullWidth: false) {
                    minText = ""
                    maxText = ""
                    maxTouched = false
                }
                .disabled(minText.isEmpty && maxText.isEmpty && (value?.range.isEmpty ?? true))
                YardButton(check.isValid ? "Apply" : "Check the price range") {
                    let range = check.range ?? PriceFilterRange()
                    onApply(range.isEmpty ? nil : PriceFilterValue(range: range, cur: cur))
                    dismiss()
                }
                .disabled(!check.isValid)
            }
            .padding(.horizontal, Spacing.gutter)
            .padding(.vertical, Spacing.m)
        }
        .background(Color.yard.bg)
        .onChange(of: focused) { old, _ in
            // Leaving a field shows a valid amount grouped ("10000" → "10,000").
            if old == .min { minText = regroup(minText) }
            if old == .max {
                maxText = regroup(maxText)
                maxTouched = true
            }
        }
        .yardSheet(detents: [.medium, .large])
    }

    private func regroup(_ text: String) -> String {
        if case .value(let n) = PriceFilter.parseBound(text, currency: cur) { return PriceFilter.grouped(n, currency: cur) }
        return text
    }

    private func field(_ bound: Bound, label: String, text: Binding<String>, placeholder: String, error: String?) -> some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            CheckoutFieldLabel(label: label, optional: false)
            HStack(spacing: Spacing.xs) {
                Text(MoneyFormatter.info(for: cur).symbol)
                    .font(.yardBody)
                    .foregroundStyle(Color.yard.ink3)
                    .accessibilityHidden(true)
                TextField("", text: text, prompt: Text(placeholder).foregroundColor(Color.yard.ink3))
                    .font(.yardBody)
                    .monospacedDigit()
                    .foregroundStyle(Color.yard.ink)
                    .keyboardType(MoneyFormatter.info(for: cur).minor > 0 ? .decimalPad : .numberPad)
                    .autocorrectionDisabled(true)
                    .focused($focused, equals: bound)
                    .accessibilityLabel(Text("\(label) price"))
            }
            .padding(.horizontal, Spacing.m)
            .frame(minHeight: 48)
            .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
                    .strokeBorder(error == nil ? Color.clear : Color.yard.danger, lineWidth: 1)
            )
            CheckoutFieldMessage(error: error, hint: nil)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

#Preview("PriceSheet — dark") {
    Color.yard.bg
        .sheet(isPresented: .constant(true)) {
            PriceSheet(value: PriceFilterValue(range: PriceFilterRange(min: 25_000, max: 50_000), cur: "NGN"), currency: "NGN") { _ in }
        }
        .preferredColorScheme(.dark)
}

#Preview("PriceSheet — light") {
    Color.yard.bg
        .sheet(isPresented: .constant(true)) {
            PriceSheet(value: nil, currency: "USD") { _ in }
        }
        .preferredColorScheme(.light)
}
