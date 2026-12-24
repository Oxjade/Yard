import SwiftUI

/// A shimmering placeholder block for loading states. While one shows, the screen's content isn't
/// there yet (Docs/quality.md).
///
///   Skeleton().frame(height: 220)                      // image-radius block
///   Skeleton(cornerRadius: 6).frame(width: 120, height: 14)   // a text line
///   Skeleton(shape: .circle).frame(width: 40, height: 40)
///   anyView.shimmering()                                // shimmer any placeholder shape
struct Skeleton: View {
    enum ShapeKind: Sendable {
        case rounded
        case circle
        case capsule
    }

    var cornerRadius: CGFloat = Radius.image
    var shape: ShapeKind = .rounded
    @Environment(\.yard) private var yard

    init(cornerRadius: CGFloat = Radius.image, shape: ShapeKind = .rounded) {
        self.cornerRadius = cornerRadius
        self.shape = shape
    }

    var body: some View {
        Group {
            switch shape {
            case .rounded:
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous).fill(yard.surface2)
            case .circle:
                Circle().fill(yard.surface2)
            case .capsule:
                Capsule().fill(yard.surface2)
            }
        }
        .shimmering()
        .accessibilityHidden(true)
        .countsAsPlaceholder()
    }
}

/// Sweeps a soft highlight across the view, masked to its shape.
private struct ShimmerModifier: ViewModifier {
    var active: Bool
    /// Peak opacity of the highlight (0.07 for placeholders).
    var highlight: Double = 0.07
    var tint: Color = Color.yard.ink
    @State private var phase: CGFloat = -1
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @ViewBuilder
    func body(content: Content) -> some View {
        if !active || reduceMotion {
            content
        } else {
            content
                .overlay(
                    GeometryReader { geo in
                        LinearGradient(
                            colors: [tint.opacity(0), tint.opacity(highlight), tint.opacity(0)],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                        .frame(width: geo.size.width * 0.6)
                        .offset(x: phase * geo.size.width * 1.6)
                    }
                    .mask(content)
                    .allowsHitTesting(false)
                )
                .onAppear {
                    phase = -1
                    withAnimation(.linear(duration: 1.3).repeatForever(autoreverses: false)) {
                        phase = 1
                    }
                }
        }
    }
}

extension View {
    /// A repeating shimmer (off when Reduce Motion is on). `highlight` is the peak opacity of the
    /// sweep; light text on a dark surface needs a stronger one to show. `tint` is its colour (`ink`,
    /// white on the Studio violet).
    func shimmering(_ active: Bool = true, highlight: Double = 0.07, tint: Color = Color.yard.ink) -> some View {
        modifier(ShimmerModifier(active: active, highlight: highlight, tint: tint))
    }
}

/// A loading placeholder shaped like `MasonryGrid` of product tiles.
///
///   if isLoading { MasonrySkeleton(count: 8) }
struct MasonrySkeleton: View {
    var count: Int = 8
    var spacing: CGFloat = Spacing.gridGap
    var showsCaption: Bool = true

    init(count: Int = 8, spacing: CGFloat = Spacing.gridGap, showsCaption: Bool = true) {
        self.count = count
        self.spacing = spacing
        self.showsCaption = showsCaption
    }

    /// Repeating tile aspects (w/h) so the placeholder looks like a real masonry.
    private static let aspects: [CGFloat] = [0.75, 0.62, 0.8, 0.7, 0.66, 0.85, 0.72, 0.6]

    var body: some View {
        HStack(alignment: .top, spacing: spacing) {
            column(offset: 0)
            column(offset: 1)
        }
    }

    private func column(offset: Int) -> some View {
        VStack(spacing: spacing + (showsCaption ? 4 : 0)) {
            ForEach(Array(stride(from: offset, to: count, by: 2)), id: \.self) { i in
                VStack(alignment: .leading, spacing: 6) {
                    Skeleton()
                        .aspectRatio(MasonrySkeleton.aspects[i % MasonrySkeleton.aspects.count], contentMode: .fit)
                    if showsCaption {
                        Skeleton(cornerRadius: 4).frame(height: 10).padding(.trailing, 40)
                        Skeleton(cornerRadius: 4).frame(width: 50, height: 10)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity)
    }
}

/// Loading placeholder for a row that scrolls sideways (product rails, brand avatars). It runs off the
/// screen's edge like the real row; a plain `HStack` of fixed sizes would make the whole page wider
/// than the phone.
struct SkeletonRail<Item: View>: View {
    var count: Int
    var spacing: CGFloat = Spacing.m
    @ViewBuilder let item: () -> Item

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: spacing) {
                ForEach(0..<count, id: \.self) { _ in item() }
            }
            .padding(.horizontal, Spacing.gutter)
        }
        .scrollDisabled(true)
    }
}

#Preview("Skeleton — dark") {
    ScrollView { MasonrySkeleton() }
        .background(Color.yard.bg)
        .preferredColorScheme(.dark)
}

#Preview("Skeleton — light") {
    VStack(alignment: .leading, spacing: 12) {
        HStack {
            Skeleton(shape: .circle).frame(width: 44, height: 44)
            VStack(alignment: .leading) {
                Skeleton(cornerRadius: 4).frame(width: 140, height: 12)
                Skeleton(cornerRadius: 4).frame(width: 90, height: 10)
            }
        }
        Skeleton().frame(height: 200)
    }
    .padding()
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Color.yard.bg)
    .preferredColorScheme(.light)
}
