import SwiftUI

// Small pieces shared by the Admin screens. They follow Studio's: inline composers in cards,
// StudioRowsSkeleton / EmptyState for loading and failure, Tag for status words.

extension AdminClaimState.Style {
    var tag: Tag.Style {
        switch self {
        case .neutral: return .neutral
        case .attention: return .acid
        case .success: return .success
        case .danger: return .danger
        case .violet: return .violet
        }
    }
}

enum AdminPayoutStyle {
    static func tag(_ status: String) -> Tag.Style {
        switch status {
        case "requested", "awaiting_second_approval": return .acid
        case "approved", "sending", "processing": return .violet
        case "paid": return .success
        case "failed", "rejected": return .danger
        default: return .neutral
        }
    }
}

/// A one-line input on `surface2`, the Studio order composer's field.
struct AdminField: View {
    let placeholder: String
    @Binding var text: String
    var icon: String
    var axis: Axis = .horizontal

    init(_ placeholder: String, text: Binding<String>, icon: String, axis: Axis = .horizontal) {
        self.placeholder = placeholder
        self._text = text
        self.icon = icon
        self.axis = axis
    }

    var body: some View {
        HStack(alignment: axis == .vertical ? .top : .center, spacing: Spacing.m) {
            Image(systemName: icon)
                .foregroundStyle(Color.yard.ink3)
                .frame(width: 22)
                .padding(.top, axis == .vertical ? 14 : 0)
            TextField(placeholder, text: $text, axis: axis)
                .font(.yardBody)
                .lineLimit(axis == .vertical ? 2...6 : 1...1)
                .padding(.vertical, axis == .vertical ? 12 : 0)
        }
        .padding(.horizontal, Spacing.m)
        .frame(minHeight: 48)
        .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
    }
}

/// A red inline error line (Studio's composer error).
struct AdminErrorLine: View {
    let message: String

    var body: some View {
        Label(message, systemImage: "exclamationmark.circle.fill")
            .font(.yardCallout)
            .foregroundStyle(Color.yard.danger)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// Inline re-confirmation for claim links and payout decisions (403 `fields.reauth = "required"`):
/// the newest authenticator code, then `onConfirmed` retries the waiting action.
@MainActor
struct AdminReauthPanel: View {
    let onConfirmed: () -> Void
    let onCancel: () -> Void

    @State private var code: String = ""
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focused: Bool

    init(onConfirmed: @escaping () -> Void, onCancel: @escaping () -> Void) {
        self.onConfirmed = onConfirmed
        self.onCancel = onCancel
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            HStack {
                Label("Confirm it's you", systemImage: "lock.shield.fill")
                    .font(.yardHeadline)
                    .foregroundStyle(Color.yard.ink)
                Spacer()
                Button("Not now") { onCancel() }
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink2)
            }
            Text("Enter the newest 6-digit code from your authenticator app.")
                .font(.yardCallout)
                .foregroundStyle(Color.yard.ink2)
            TextField("123 456", text: $code)
                .textContentType(.oneTimeCode)
                .keyboardType(.numberPad)
                .font(.yardBody.monospacedDigit())
                .focused($focused)
                .padding(.horizontal, Spacing.m)
                .frame(height: 48)
                .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
            YardButton("Confirm", isLoading: busy) { confirm() }
                .disabled(AdminReauth.normalizedCode(code) == nil)
            if let error {
                AdminErrorLine(message: error)
            }
        }
        .padding(Spacing.l)
        .yardCard()
        .onAppear { focused = true }
        .transition(.opacity.combined(with: .move(edge: .top)))
    }

    private func confirm() {
        guard let digits = AdminReauth.normalizedCode(code) else { return }
        busy = true
        error = nil
        Task { @MainActor in
            defer { busy = false }
            do {
                try await AdminAPI.reauth(code: digits)
                code = ""
                Haptics.success()
                onConfirmed()
            } catch {
                Haptics.error()
                self.error = APIError.message(for: error)
            }
        }
    }
}

/// A brand mark for admin rows: the brand's logo, else its initials on the Studio violet.
struct AdminBrandMark: View {
    let name: String
    let logoPath: String?
    var size: CGFloat = 44

    var body: some View {
        ZStack {
            Circle().fill(Color.yard.studio)
            Text(initials)
                .font(.system(size: size * 0.36, weight: .black).width(.compressed))
                .foregroundStyle(Color.yard.onPhoto)
            if let logoPath, let url = Config.url(for: logoPath) {
                RemoteImage(url: url, contentMode: .fill, maxPixelSize: size * 3) { Color.clear }
                    .clipShape(Circle())
            }
        }
        .frame(width: size, height: size)
        .overlay(Circle().strokeBorder(Color.yard.line, lineWidth: 1))
        .accessibilityHidden(true)
    }

    private var initials: String {
        let letters = name.split(separator: " ").prefix(2).compactMap { $0.first }.map { String($0) }.joined()
        return letters.isEmpty ? "?" : letters.uppercased()
    }
}
