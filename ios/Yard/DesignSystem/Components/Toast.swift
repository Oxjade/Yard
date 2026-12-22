import SwiftUI
import Observation

/// A short message at the top of the screen.
struct Toast: Identifiable, Equatable, Sendable {
    enum Style: Sendable, Equatable {
        case info
        case success
        case error
    }

    let id = UUID()
    let message: String
    let style: Style
    /// SF Symbol; defaults per style when nil.
    let systemImage: String?
    /// Studio's and Admin's icon; defaults per style there when nil.
    let icon: YardIcon?

    init(_ message: String, style: Style = .info, systemImage: String? = nil) {
        self.message = message
        self.style = style
        self.systemImage = systemImage
        self.icon = nil
    }

    init(_ message: String, style: Style = .info, icon: YardIcon) {
        self.message = message
        self.style = style
        self.systemImage = nil
        self.icon = icon
    }

    /// The mark to draw: the toast's own icon, else the style's in the app's current icon set.
    func glyph(in set: YardIconSet) -> YardGlyph {
        if let icon { return .icon(icon) }
        guard set == .yard else { return .symbol(resolvedSystemImage) }
        switch style {
        case .info: return .icon(.info)
        case .success: return .icon(.checkCircleFill)
        case .error: return .icon(.warningCircleFill)
        }
    }

    var resolvedSystemImage: String {
        if let systemImage { return systemImage }
        switch style {
        case .info: return "info.circle.fill"
        case .success: return "checkmark.circle.fill"
        case .error: return "exclamationmark.triangle.fill"
        }
    }
}

/// Environment-driven toasts. Injected at the root; the root hosts them (`.yardToastHost(_:)`).
///
///   @Environment(ToastCenter.self) private var toast
///   toast.show("Added to your bag", style: .success)
///   toast.show(error)                        // any Error → its user-facing message
@Observable
@MainActor
final class ToastCenter {
    private(set) var current: Toast?
    private var dismissTask: Task<Void, Never>?

    init() {}

    func show(_ message: String, style: Toast.Style = .info, systemImage: String? = nil, duration: TimeInterval = 2.6) {
        show(Toast(message, style: style, systemImage: systemImage), duration: duration)
    }

    func show(_ message: String, style: Toast.Style = .info, icon: YardIcon, duration: TimeInterval = 2.6) {
        show(Toast(message, style: style, icon: icon), duration: duration)
    }

    func show(_ toast: Toast, duration: TimeInterval = 2.6) {
        dismissTask?.cancel()
        withAnimation(Motion.spring) { current = toast }
        let id = toast.id
        dismissTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(duration * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.dismiss(id: id)
        }
    }

    /// Shows an error's user-facing message (cancellations are ignored).
    func show(_ error: Error) {
        if let api = error as? APIError, api.isCancelled { return }
        show(APIError.message(for: error), style: .error)
    }

    func dismiss() {
        dismissTask?.cancel()
        withAnimation(Motion.spring) { current = nil }
    }

    private func dismiss(id: UUID) {
        guard current?.id == id else { return }
        withAnimation(Motion.spring) { current = nil }
    }
}

/// The toast itself.
struct ToastView: View {
    let toast: Toast
    @Environment(\.yardIconSet) private var iconSet

    init(toast: Toast) {
        self.toast = toast
    }

    private var iconColor: Color {
        switch toast.style {
        case .info: return Color.yard.ink
        case .success: return Color.yard.success
        case .error: return Color.yard.danger
        }
    }

    var body: some View {
        HStack(spacing: Spacing.s) {
            YardGlyphView(glyph: toast.glyph(in: iconSet), size: 20)
                .foregroundStyle(iconColor)
            Text(toast.message)
                .font(.yardCallout.weight(.semibold))
                .foregroundStyle(Color.yard.ink)
                .multilineTextAlignment(.leading)
                .lineLimit(5)
        }
        .padding(.horizontal, Spacing.l)
        .padding(.vertical, Spacing.m)
        // A capsule up to three lines; past that (large text) the corners stop growing, clear of the words.
        .yardGlass(RoundedRectangle(cornerRadius: 42, style: .continuous), elevation: .floating)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isStaticText)
    }
}

@MainActor
private struct ToastHostModifier: ViewModifier {
    let center: ToastCenter
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.yardIconSet) private var iconSet
    /// The app's root hosts Studio's toasts too: they take Studio's icons while it shows.
    @Environment(StudioStore.self) private var studio: StudioStore?

    func body(content: Content) -> some View {
        content.overlay(alignment: .top) {
            if let toast = center.current {
                ToastView(toast: toast)
                    .environment(\.yardIconSet, studio?.isInStudio == true ? .yard : iconSet)
                    .padding(.horizontal, Spacing.gutter)
                    .padding(.top, Spacing.s)
                    .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .scale(scale: 0.94, anchor: .top)).combined(with: .opacity))
                    .onTapGesture { center.dismiss() }
                    .id(toast.id)
            }
        }
    }
}

extension View {
    /// Shows `center`'s toasts over this view. The root applies it once; sheets apply it too.
    @MainActor
    func yardToastHost(_ center: ToastCenter) -> some View {
        modifier(ToastHostModifier(center: center))
    }
}

#Preview("Toast — dark") {
    VStack(spacing: 12) {
        ToastView(toast: Toast("Added to your bag", style: .success))
        ToastView(toast: Toast("Only 1 left.", style: .error))
        ToastView(toast: Toast("Reminder set", style: .info, systemImage: "bell.fill"))
    }
    .padding()
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Color.yard.bg)
    .preferredColorScheme(.dark)
}

#Preview("Toast — light") {
    VStack(spacing: 12) {
        ToastView(toast: Toast("Added to your bag", style: .success))
        ToastView(toast: Toast("Only 1 left.", style: .error))
    }
    .padding()
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Color.yard.bg)
    .preferredColorScheme(.light)
}
