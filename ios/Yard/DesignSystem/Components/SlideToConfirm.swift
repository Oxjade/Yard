import SwiftUI

/// The pure maths of the slider (unit-tested).
enum SlideToConfirmMath {
    /// How far (0…1) the knob must travel before letting go confirms.
    static let completionThreshold: CGFloat = 0.85
    /// Haptic ticks along the track.
    static let tickCount: Int = 10

    /// Distance the knob can travel inside a track of `trackWidth` (inner padding included).
    static func travel(trackWidth: CGFloat, knob: CGFloat, padding: CGFloat) -> CGFloat {
        max(0, trackWidth - knob - padding * 2)
    }

    /// 0…1 for an offset along `travel`.
    static func progress(offset: CGFloat, travel: CGFloat) -> CGFloat {
        guard travel > 0, offset.isFinite else { return 0 }
        return min(1, max(0, offset / travel))
    }

    static func isComplete(_ progress: CGFloat) -> Bool {
        progress >= completionThreshold
    }

    /// The tick index for `progress` (0…tickCount).
    static func tick(_ progress: CGFloat) -> Int {
        Int((min(1, max(0, progress)) * CGFloat(tickCount)).rounded(.down))
    }
}

/// Slide to complete a key action (submit, mark shipped, publish): a dark pill (dark in both modes,
/// `slideTrack`) with a hairline edge, a light shimmering label, an acid fill that grows behind the
/// glowing acid knob and a faint chevron hint at the end that fades as you slide.
/// Rising haptic ticks while sliding, success when it completes. VoiceOver and Switch Control get
/// a plain button action ("Double-tap to …") instead of the drag.
///
///   SlideToConfirm("Slide to publish", isLoading: publishing) { publish() }
///
/// While `isLoading` the knob waits at the end with a spinner; it springs back when loading ends
/// (a failure) or 0.8 s after a synchronous action.
struct SlideToConfirm: View {
    let title: String
    var systemImage: String = "arrow.right"
    var isLoading: Bool = false
    var isEnabled: Bool = true
    let action: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var offset: CGFloat = 0
    @State private var lastTick: Int = 0
    @State private var completed: Bool = false

    private let height: CGFloat = 64
    private let knob: CGFloat = 56
    private let padding: CGFloat = 4

    init(_ title: String, systemImage: String = "arrow.right", isLoading: Bool = false, isEnabled: Bool = true, action: @escaping () -> Void) {
        self.title = title
        self.systemImage = systemImage
        self.isLoading = isLoading
        self.isEnabled = isEnabled
        self.action = action
    }

    var body: some View {
        GeometryReader { geo in
            let travel = SlideToConfirmMath.travel(trackWidth: geo.size.width, knob: knob, padding: padding)
            let shown: CGFloat = (completed || isLoading) ? travel : offset
            let progress = SlideToConfirmMath.progress(offset: shown, travel: travel)
            ZStack(alignment: .leading) {
                // The track: dark in both modes, with a hairline edge.
                Capsule()
                    .fill(Color.yard.slideTrack)
                    .overlay(Capsule().strokeBorder(Color.yard.slideTrackEdge, lineWidth: 1))
                // The acid fill that grows behind the knob (a faint seat around it at rest).
                Capsule()
                    .fill(
                        LinearGradient(
                            colors: [Color.yard.acid.opacity(0.10), Color.yard.acid.opacity(0.28)],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                    )
                    .frame(width: shown + knob + padding * 2)
                // A faint "this way" hint at the far end; fades as the knob travels.
                Image(systemName: "chevron.right.2")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(Color.yard.onPhoto.opacity(0.32))
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .padding(.trailing, Spacing.l + Spacing.xs)
                    .opacity(Double(max(0, 1 - progress * 2.4)))
                    .accessibilityHidden(true)
                Text(title)
                    .font(.yardBodyEmphasis)
                    .foregroundStyle(Color.yard.onPhoto.opacity(0.9))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                    .padding(.leading, knob + padding * 2)
                    // Clear of the chevron hint at the end.
                    .padding(.trailing, Spacing.xxl + Spacing.xs)
                    .frame(maxWidth: .infinity)
                    .opacity(Double(max(0, 1 - progress * 1.6)))
                    .shimmering(isEnabled && !isLoading && progress == 0 && !reduceMotion, highlight: 0.9)
                    // The track is dark in both modes: resolve the shimmer's `ink` as the light one.
                    .environment(\.colorScheme, .dark)
                knobView(progress: progress)
                    .offset(x: padding + shown)
                    .gesture(drag(travel: travel))
            }
        }
        .frame(height: height)
        .opacity(isEnabled ? 1 : 0.4)
        .allowsHitTesting(isEnabled && !isLoading)
        .onChange(of: isLoading) { wasLoading, loading in
            if wasLoading && !loading { reset() }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(title))
        .accessibilityValue(Text(isLoading ? "Working" : ""))
        .accessibilityHint(Text("Double-tap to confirm."))
        .accessibilityAddTraits(.isButton)
        .accessibilityAction {
            guard isEnabled, !isLoading else { return }
            complete()
        }
    }

    /// The acid knob with a soft acid glow that warms as it travels.
    private func knobView(progress: CGFloat) -> some View {
        let p = Double(min(1, max(0, progress)))
        return ZStack {
            Circle().fill(Color.yard.acid)
            if isLoading {
                ProgressView().tint(Color.yard.onAcid)
            } else {
                Image(systemName: completed ? "checkmark" : systemImage)
                    .font(.system(size: 20, weight: .bold))
                    .foregroundStyle(Color.yard.onAcid)
                    .contentTransition(.symbolEffect(.replace))
            }
        }
        .frame(width: knob, height: knob)
        .shadow(color: Color.yard.acid.opacity(isEnabled ? 0.30 : 0), radius: 4)
        .shadow(color: Color.yard.acid.opacity(isEnabled ? 0.18 + 0.22 * p : 0), radius: 12 + 6 * CGFloat(p))
    }

    private func drag(travel: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 2)
            .onChanged { value in
                guard !completed, !isLoading else { return }
                let next = min(travel, max(0, value.translation.width))
                offset = next
                let tick = SlideToConfirmMath.tick(SlideToConfirmMath.progress(offset: next, travel: travel))
                if tick > lastTick {
                    Haptics.tick(SlideToConfirmMath.progress(offset: next, travel: travel))
                }
                lastTick = tick
            }
            .onEnded { _ in
                guard !completed, !isLoading else { return }
                if SlideToConfirmMath.isComplete(SlideToConfirmMath.progress(offset: offset, travel: travel)) {
                    complete()
                } else {
                    withAnimation(Motion.resolved(.spring(response: 0.4, dampingFraction: 0.62), reduceMotion: reduceMotion)) {
                        offset = 0
                    }
                    lastTick = 0
                }
            }
    }

    private func complete() {
        withAnimation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion)) {
            completed = true
        }
        Haptics.success()
        action()
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 800_000_000)
            if !isLoading { reset() }
        }
    }

    private func reset() {
        withAnimation(Motion.resolved(.spring(response: 0.45, dampingFraction: 0.7), reduceMotion: reduceMotion)) {
            completed = false
            offset = 0
        }
        lastTick = 0
    }
}

#Preview("Slide — dark") {
    VStack(spacing: 20) {
        SlideToConfirm("Slide to publish") {}
        SlideToConfirm("Slide to mark shipped", systemImage: "shippingbox", isLoading: true) {}
    }
    .padding()
    .frame(maxHeight: .infinity)
    .yardScreenBackground()
    .preferredColorScheme(.dark)
}

#Preview("Slide — light") {
    SlideToConfirm("Slide to submit") {}
        .padding()
        .frame(maxHeight: .infinity)
        .yardScreenBackground()
        .preferredColorScheme(.light)
}
