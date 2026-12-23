import SwiftUI

/// A pill-shaped segmented control with a sliding selection (reference 07: Status / Details).
///
///   SegmentedPill(selection: $tab, options: [.status, .details]) { $0.title }
///   SegmentedPill(selection: $phase, options: ["live", "upcoming"]) { $0.capitalized }
struct SegmentedPill<Value: Hashable>: View {
    @Binding var selection: Value
    let options: [Value]
    let title: (Value) -> String
    @Namespace private var namespace
    @Environment(\.yard) private var yard
    @Environment(\.shopPalette) private var shop

    init(selection: Binding<Value>, options: [Value], title: @escaping (Value) -> String) {
        self._selection = selection
        self.options = options
        self.title = title
    }

    var body: some View {
        HStack(spacing: 0) {
            ForEach(options, id: \.self) { option in
                let isSelected = option == selection
                Button {
                    withAnimation(Motion.spring) { selection = option }
                } label: {
                    Text(title(option))
                        .font(.yardCallout.weight(.semibold))
                        .foregroundStyle(isSelected ? selectedInk : yard.ink2)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity)
                        .frame(height: 36)
                        .background {
                            if isSelected {
                                Capsule()
                                    .fill(selectedFill)
                                    .shopButtonEdge(Capsule())
                                    .shadow(color: yard.scrim.opacity(shop == nil ? 0.08 : 0), radius: 4, y: 1)
                                    .matchedGeometryEffect(id: "segment", in: namespace)
                            }
                        }
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
            }
        }
        .padding(4)
        .background(yard.surface2, in: Capsule())
        .sensoryFeedback(.selection, trigger: selection)
    }

    /// In a shop's own colours the selection is filled like its buttons.
    private var selectedFill: Color { shop == nil ? yard.surface : yard.acid }
    private var selectedInk: Color { shop == nil ? yard.ink : yard.onAcid }
}

#Preview("Segmented — dark") {
    SegmentedPreview().preferredColorScheme(.dark)
}

#Preview("Segmented — light") {
    SegmentedPreview().preferredColorScheme(.light)
}

private struct SegmentedPreview: View {
    @State private var tab = "Status"
    var body: some View {
        SegmentedPill(selection: $tab, options: ["Status", "Details"]) { $0 }
            .padding()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.yard.bg)
    }
}
