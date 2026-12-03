import SwiftUI

/// Admin sign-in: the Control Center's own sign-in on the website (password, then the
/// authenticator code), opened in an ASWebAuthenticationSession and finished through
/// `yard://admin/complete` (`AdminStore.startWebSignIn`). No password or code is typed in the app.
/// Opens the website straight away when `AdminStore.present()` asked for it; "Try again" starts
/// a new sign-in. A separate admin session (`yard_a`); the shopper and brand sessions stay as they are.
@MainActor
struct AdminSignInView: View {
    @Environment(AdminStore.self) private var admin
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.xl) {
                VStack(alignment: .leading, spacing: Spacing.s) {
                    Text("Admin")
                        .yardDisplay(40)
                        .foregroundStyle(Color.yard.ink)
                    Text("Sign in with the Control Center on the Yard website: your password, then your authenticator code.")
                        .font(.yardCallout)
                        .foregroundStyle(Color.yard.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                content
            }
            .padding(.horizontal, Spacing.gutter)
            .padding(.top, Spacing.s)
            .padding(.bottom, Spacing.xl)
            .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: admin.webSignIn)
        }
        .yardScreenBackground()
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button {
                    Haptics.selection()
                    admin.dismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Color.yard.ink)
                }
                .accessibilityLabel(Text("Close"))
            }
        }
        .sensoryFeedback(.error, trigger: failureMessage) { _, new in new != nil }
        .task {
            if admin.startRequested { await admin.startWebSignIn() }
        }
    }

    private var failureMessage: String? {
        if case .failed(let message) = admin.webSignIn { return message }
        return nil
    }

    @ViewBuilder
    private var content: some View {
        switch admin.webSignIn {
        case .idle:
            YardButton("Sign in on the website") { start() }
        case .waiting:
            VStack(alignment: .leading, spacing: Spacing.m) {
                Text("Finish signing in on the website. You'll come back here when you're done.")
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                YardButton("Signing in…", isLoading: true) {}
                    .disabled(true)
            }
        case .exchanging:
            YardButton("Signing in…", isLoading: true) {}
                .disabled(true)
        case .failed(let message):
            VStack(alignment: .leading, spacing: Spacing.m) {
                AdminErrorLine(message: message)
                YardButton("Try again") { start() }
            }
        }
    }

    private func start() {
        Haptics.selection()
        Task { @MainActor in await admin.startWebSignIn() }
    }
}
