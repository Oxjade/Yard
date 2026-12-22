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

    // MARK: Idle hint (opt-in `idleHint`, checkout's "Slide to pay")

    /// One loop of the idle hint (seconds): the knob's two chevrons light up in turn, the knob
    /// nudges right and back, then it rests until the loop starts again.
    static let hintCycle: Double = 2.7
    /// How far the knob nudges to the right (points).
    static let hintNudgeDistance: CGFloat = 4
    /// How lit a knob chevron is between its glows (0…1).
    static let hintChevronRest: Double = 0.35

    /// `seconds` on any clock as a time inside the loop, 0 ..< hintCycle.
    static func hintTime(_ seconds: Double) -> Double {
        guard seconds.isFinite else { return 0 }
        let t = seconds.truncatingRemainder(dividingBy: hintCycle)
        return t < 0 ? t + hintCycle : t
    }

    /// The knob's nudge at `t` (0…hintNudgeDistance): out and back between 0.3 s and 1.1 s.
    static func hintNudge(at t: Double) -> CGFloat {
        let start = 0.3
        let length = 0.8
        guard t > start, t < start + length else { return 0 }
        return hintNudgeDistance * CGFloat(sin(Double.pi * (t - start) / length))
    }

    /// How lit chevron `index` (0 = the left one) is at `t` (hintChevronRest…1): each glows in
    /// turn, the left one peaking at 0.35 s and the right one 0.2 s later.
    static func hintChevron(_ index: Int, at t: Double) -> Double {
        let peak = 0.35 + 0.2 * Double(max(0, index))
        let halfWidth = 0.25
        let distance = abs(t - peak)
        guard distance < halfWidth else { return hintChevronRest }
        return hintChevronRest + (1 - hintChevronRest) * (1 - distance / halfWidth)
    }
}

/// Slide to complete a key action (submit, mark shipped, publish): a dark pill (dark in both modes,
/// `slideTrack`) with a hairline edge, a light shimmering label, a faint white fill that grows behind the
/// solid white knob with a black arrow (no yellow, no glow) and a faint chevron hint at the end.
/// Rising haptic ticks while sliding, success when it completes. VoiceOver and Switch Control get
/// a plain button action ("Double-tap to …") instead of the drag.
///
///   SlideToConfirm("Slide to publish", isLoading: publishing) { publish() }
///   SlideToConfirm("Slide to publish", icon: .sparkle) { publish() }        // Studio's icon set
///
/// While `isLoading` the knob waits at the end with a spinner; it springs back when loading ends
/// (a failure) or 0.8 s after a synchronous action.
///
/// Opt-in (checkout's Pay; every default above stays as it is):
/// - `celebratesOnComplete: false`: no success haptic or checkmark before the result. One medium
///   tap at the end and the knob holds there; the caller's `isLoading` shows the spinner. If the
///   action starts nothing (it refused, e.g. a form error), the knob springs back with a warning.
/// - `idleHint: true`: the knob carries a double chevron "»" that lights up in turn while the knob
///   nudges right and back (a 2.7 s loop, with the label's shimmer); nothing moves under Reduce Motion.
/// - `accessibilityTitle`: what VoiceOver reads instead of the title ("Pay ₦18,500").
/// - `locksWhenDisabled: true`: disabled reads as locked: a lock on a dimmed knob, no motion, and
///   the title stays readable (it says what is missing, on up to two lines). `.onLockedTap { … }`
///   runs on a tap or the VoiceOver action.
struct SlideToConfirm: View {
    let title: String
    var systemImage: String = "arrow.right"
    /// The knob's icon from Studio's set, in place of `systemImage`.
    var icon: YardIcon? = nil
    var isLoading: Bool = false
    var isEnabled: Bool = true
    var celebratesOnComplete: Bool = true
    var idleHint: Bool = false
    var accessibilityTitle: String? = nil
    var locksWhenDisabled: Bool = false
    /// Set with `.onLockedTap(_:)`.
    private var lockedTap: (() -> Void)? = nil
    let action: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.yardIconSet) private var iconSet
    @State private var offset: CGFloat = 0
    @State private var lastTick: Int = 0
    @State private var completed: Bool = false
    /// Loading started after the last completion (`celebratesOnComplete: false` waits for it).
    @State private var startedLoading: Bool = false

    private let height: CGFloat = 64
    private let knob: CGFloat = 56
    private let padding: CGFloat = 4

    init(
        _ title: String,
        systemImage: String = "arrow.right",
        isLoading: Bool = false,
        isEnabled: Bool = true,
        celebratesOnComplete: Bool = true,
        idleHint: Bool = false,
        accessibilityTitle: String? = nil,
        locksWhenDisabled: Bool = false,
        action: @escaping () -> Void
    ) {
        self.title = title
        self.systemImage = systemImage
        self.isLoading = isLoading
        self.isEnabled = isEnabled
        self.celebratesOnComplete = celebratesOnComplete
        self.idleHint = idleHint
        self.accessibilityTitle = accessibilityTitle
        self.locksWhenDisabled = locksWhenDisabled
        self.action = action
    }

    init(
        _ title: String,
        icon: YardIcon,
        isLoading: Bool = false,
        isEnabled: Bool = true,
        celebratesOnComplete: Bool = true,
        idleHint: Bool = false,
        accessibilityTitle: String? = nil,
        locksWhenDisabled: Bool = false,
        action: @escaping () -> Void
    ) {
        self.init(title, isLoading: isLoading, isEnabled: isEnabled, celebratesOnComplete: celebratesOnComplete,
                  idleHint: idleHint, accessibilityTitle: accessibilityTitle, locksWhenDisabled: locksWhenDisabled, action: action)
        self.icon = icon
    }

    /// Studio's icons: on its screens, or when the caller gave one.
    private var usesYardIcons: Bool { iconSet == .yard || icon != nil }

    /// What the knob shows at rest, and once the slide is done.
    private var knobGlyph: YardGlyph {
        let done = completed && celebratesOnComplete
        guard usesYardIcons else { return .symbol(done ? "checkmark" : systemImage) }
        if done { return .icon(.checkBold) }
        if let icon { return .icon(icon) }
        return systemImage == "arrow.right" ? .icon(.arrowRightBold) : .symbol(systemImage)
    }

    /// What a tap (or the VoiceOver action) does while locked (`locksWhenDisabled` and not enabled);
    /// nil: nothing (no hint, not a button).
    func onLockedTap(_ handler: (() -> Void)?) -> SlideToConfirm {
        var copy = self
        copy.lockedTap = handler
        return copy
    }

    /// Disabled, shown as locked (opt-in).
    private var isLocked: Bool { !isEnabled && locksWhenDisabled }
    /// Locked with something to do on a tap.
    private var lockedTappable: Bool { isLocked && !isLoading && lockedTap != nil }

    var body: some View {
        GeometryReader { geo in
            let travel = SlideToConfirmMath.travel(trackWidth: geo.size.width, knob: knob, padding: padding)
            let shown: CGFloat = (completed || isLoading) ? travel : offset
            let progress = SlideToConfirmMath.progress(offset: shown, travel: travel)
            let hinting: Bool = idleHint && isEnabled && !isLoading && !completed && progress == 0 && !reduceMotion
            ZStack(alignment: .leading) {
                // The track: dark in both modes, with a hairline edge.
                Capsule()
                    .fill(Color.yard.slideTrack)
                    .overlay(Capsule().strokeBorder(Color.yard.slideTrackEdge, lineWidth: 1))
                // A faint white fill that grows behind the knob (no yellow haze).
                Capsule()
                    .fill(
                        LinearGradient(
                            colors: [Color.white.opacity(0.04), Color.white.opacity(0.10)],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                    )
                    .frame(width: shown + knob + padding * 2)
                // A faint "this way" hint at the far end; fades as the knob travels. With the idle
                // hint the knob carries the chevrons instead.
                if !idleHint {
                    YardGlyphView(glyph: usesYardIcons ? .icon(.caretDoubleRightBold) : .symbol("chevron.right.2"), size: 16)
                        .font(.system(size: 15, weight: .bold))
                        .foregroundStyle(Color.yard.onPhoto.opacity(0.32))
                        .frame(maxWidth: .infinity, alignment: .trailing)
                        .padding(.trailing, Spacing.l + Spacing.xs)
                        .opacity(Double(max(0, 1 - progress * 2.4)))
                        .accessibilityHidden(true)
                }
                Text(title)
                    .font(.yardBodyEmphasis)
                    .foregroundStyle(Color.yard.onPhoto.opacity(isLocked ? 0.75 : 0.9))
                    .lineLimit(isLocked ? 2 : 1)
                    .multilineTextAlignment(.center)
                    .minimumScaleFactor(isLocked ? 0.7 : 0.8)
                    .padding(.leading, knob + padding * 2)
                    // Clear of the chevron hint at the end.
                    .padding(.trailing, idleHint ? Spacing.l : Spacing.xxl + Spacing.xs)
                    .frame(maxWidth: .infinity)
                    .opacity(Double(max(0, 1 - progress * 1.6)))
                    .shimmering(isEnabled && !isLoading && progress == 0 && !reduceMotion, highlight: 0.9)
                    // The track is dark in both modes: resolve the shimmer's `ink` as the light one.
                    .environment(\.colorScheme, .dark)
                if idleHint {
                    // Paused (one still frame) unless the hint plays.
                    // At most 60 frames a second (not 120 on ProMotion) for this small idle motion.
                    TimelineView(.animation(minimumInterval: 1.0 / 60, paused: !hinting)) { context in
                        let t: Double = SlideToConfirmMath.hintTime(context.date.timeIntervalSinceReferenceDate)
                        knobView(progress: progress, hintTime: hinting ? t : nil)
                            .offset(x: padding + shown + (hinting ? SlideToConfirmMath.hintNudge(at: t) : 0))
                            .gesture(drag(travel: travel))
                    }
                } else {
                    knobView(progress: progress, hintTime: nil)
                        .offset(x: padding + shown)
                        .gesture(drag(travel: travel))
                }
            }
            .contentShape(Capsule())
        }
        .frame(height: height)
        .opacity(isEnabled || locksWhenDisabled ? 1 : 0.4)
        // Locked: a tap anywhere explains what is missing (off otherwise; the knob's drag still works).
        .gesture(TapGesture().onEnded { if lockedTappable { lockedTap?() } }, including: lockedTappable ? .all : .subviews)
        .allowsHitTesting((isEnabled && !isLoading) || lockedTappable)
        .onChange(of: isLoading) { wasLoading, loading in
            if loading { startedLoading = true }
            if wasLoading && !loading { reset() }
        }
        // Disabled (or locked) mid-drag: the drag ends without moving the knob, so send it home
        // rather than leave it stranded mid-track.
        .onChange(of: isEnabled) { _, enabled in
            if !enabled && !completed && offset != 0 { reset() }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(accessibilityTitle ?? title))
        .accessibilityValue(Text(isLoading ? "Working" : ""))
        .accessibilityHint(Text(accessibilityHintText))
        .accessibilityAddTraits(isLocked && lockedTap == nil ? [] : .isButton)
        .accessibilityAction {
            if !isEnabled {
                if lockedTappable { lockedTap?() }
                return
            }
            guard !isLoading else { return }
            complete()
        }
    }

    private var accessibilityHintText: String {
        if isLocked { return lockedTap == nil ? "" : "Double-tap to see what's missing." }
        return "Double-tap to confirm."
    }

    /// The solid white knob with a black arrow (no yellow, no glow); a lock on a dimmed knob while
    /// locked; the double chevron with the idle hint.
    private func knobView(progress: CGFloat, hintTime: Double?) -> some View {
        ZStack {
            Circle().fill(Color.yard.onPhoto)
            if isLoading {
                ProgressView().tint(Color.yard.onAcid)
            } else if isLocked {
                YardGlyphView(glyph: usesYardIcons ? .icon(.lockSimpleFill) : .symbol("lock.fill"), size: 20)
                    .font(.system(size: 18, weight: .bold))
                    .foregroundStyle(Color.yard.onAcid)
            } else if idleHint {
                HStack(spacing: -5) {
                    ForEach(0..<2, id: \.self) { (index: Int) in
                        YardGlyphView(glyph: usesYardIcons ? .icon(.caretRightBold) : .symbol("chevron.right"), size: 18)
                            .font(.system(size: 17, weight: .bold))
                            .foregroundStyle(Color.yard.onAcid)
                            .opacity(hintTime.map { SlideToConfirmMath.hintChevron(index, at: $0) } ?? 1)
                    }
                }
            } else {
                YardGlyphView(glyph: knobGlyph, size: 22)
                    .font(.system(size: 20, weight: .bold))
                    .foregroundStyle(Color.yard.onAcid)
                    .contentTransition(.symbolEffect(.replace))
            }
        }
        .frame(width: knob, height: knob)
        .opacity(isLocked ? 0.5 : 1)
    }

    private func drag(travel: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 2)
            .onChanged { value in
                guard isEnabled, !completed, !isLoading else { return }
                let next = min(travel, max(0, value.translation.width))
                offset = next
                let tick = SlideToConfirmMath.tick(SlideToConfirmMath.progress(offset: next, travel: travel))
                if tick > lastTick {
                    Haptics.tick(SlideToConfirmMath.progress(offset: next, travel: travel))
                }
                lastTick = tick
            }
            .onEnded { _ in
                guard isEnabled, !completed, !isLoading else { return }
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
        if celebratesOnComplete {
            Haptics.success()
            action()
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 800_000_000)
                if !isLoading { reset() }
            }
        } else {
            // Nothing to celebrate before the result: one firm tap, and the knob holds at the end
            // (the spinner once the caller starts loading; loading ending springs it back).
            Haptics.impact(.medium)
            startedLoading = false
            action()
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 400_000_000)
                // `startedLoading` is state (read live); the action started nothing → back, warned.
                if completed && !startedLoading {
                    Haptics.warning()
                    reset()
                }
            }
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

#Preview("Slide to pay — dark") {
    VStack(spacing: 20) {
        SlideToConfirm("Slide to pay · ₦18,500", celebratesOnComplete: false, idleHint: true, accessibilityTitle: "Pay ₦18,500") {}
        SlideToConfirm("Add your delivery address to see the total", isEnabled: false, idleHint: true, locksWhenDisabled: true) {}
            .onLockedTap {}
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
