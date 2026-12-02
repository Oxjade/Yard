import SwiftUI

/// The pure steps of the admin sign-in (unit-tested).
enum AdminSignInStep: Equatable, Sendable {
    case credentials
    case code(challenge: String)
    /// The account has no authenticator yet: enrolment happens on the website.
    case enrol
    /// The email isn't verified yet: a new verification email was sent.
    case verifyEmail
    case done

    static func after(_ result: AdminSignInResult) -> AdminSignInStep {
        switch result.status {
        case "mfa_required":
            if let challenge = result.challenge, !challenge.isEmpty { return .code(challenge: challenge) }
            return .credentials
        case "mfa_enrol_required": return .enrol
        case "verify_email": return .verifyEmail
        case "signed_in": return .done
        default: return .credentials
        }
    }
}

/// Admin sign-in: email (prefilled), password, then the authenticator code. A separate admin
/// session (`actor=admin`); the shopper and brand sessions stay as they are.
@MainActor
struct AdminSignInView: View {
    @Environment(AdminStore.self) private var admin
    @Environment(ToastCenter.self) private var toast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var email: String = ""
    @State private var password: String = ""
    @State private var code: String = ""
    @State private var step: AdminSignInStep = .credentials
    @State private var busy = false
    @State private var error: String?
    @State private var webPage: YouWebPage?
    @FocusState private var focus: Field?

    private enum Field { case email, password, code }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.xl) {
                VStack(alignment: .leading, spacing: Spacing.s) {
                    Text("Admin")
                        .yardDisplay(40)
                        .foregroundStyle(Color.yard.ink)
                    Text(subtitle)
                        .font(.yardCallout)
                        .foregroundStyle(Color.yard.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                content
                if let error {
                    AdminErrorLine(message: error)
                }
            }
            .padding(.horizontal, Spacing.gutter)
            .padding(.top, Spacing.s)
            .padding(.bottom, Spacing.xl)
            .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: step)
        }
        .scrollDismissesKeyboard(.interactively)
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
        .sensoryFeedback(.error, trigger: error) { _, new in new != nil }
        .youWebPage($webPage)
        .onAppear {
            if email.isEmpty { email = admin.rememberedEmail ?? "" }
            focus = email.isEmpty ? .email : .password
        }
    }

    private var subtitle: String {
        switch step {
        case .credentials, .done: return "Sign in with your Yard admin account."
        case .code: return "Enter the 6-digit code from your authenticator app."
        case .enrol: return "Your admin account needs an authenticator first."
        case .verifyEmail: return "Check your inbox."
        }
    }

    @ViewBuilder
    private var content: some View {
        switch step {
        case .credentials, .done:
            VStack(spacing: Spacing.m) {
                TextField("Admin email", text: $email)
                    .textContentType(.username)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .focused($focus, equals: .email)
                    .submitLabel(.next)
                    .onSubmit { focus = .password }
                    .modifier(AdminInputStyle())
                SecureField("Password", text: $password)
                    .textContentType(.password)
                    .focused($focus, equals: .password)
                    .submitLabel(.go)
                    .onSubmit { signIn() }
                    .modifier(AdminInputStyle())
                YardButton("Continue", isLoading: busy) { signIn() }
                    .disabled(email.trimmingCharacters(in: .whitespaces).isEmpty || password.isEmpty)
            }
            .transition(.opacity)
        case .code:
            VStack(spacing: Spacing.m) {
                TextField("123 456", text: $code)
                    .textContentType(.oneTimeCode)
                    .keyboardType(.numberPad)
                    .font(.yardBody.monospacedDigit())
                    .focused($focus, equals: .code)
                    .modifier(AdminInputStyle())
                    .onAppear { focus = .code }
                YardButton("Sign in", isLoading: busy) { verify() }
                    .disabled(AdminReauth.normalizedCode(code) == nil)
                YardButton("Start over", style: .ghost, size: .medium) {
                    Haptics.selection()
                    reset()
                }
            }
            .transition(.opacity.combined(with: .move(edge: .trailing)))
        case .enrol:
            VStack(alignment: .leading, spacing: Spacing.m) {
                Text("Set up your authenticator app in the Control Center on the website, then sign in here.")
                    .font(.yardBody)
                    .foregroundStyle(Color.yard.ink)
                    .fixedSize(horizontal: false, vertical: true)
                YardButton("Open the Control Center", systemImage: "safari", style: .secondary) {
                    webPage = YouWebPage(url: Config.webURL("/admin"))
                }
                YardButton("Start over", style: .ghost, size: .medium) { reset() }
            }
            .padding(Spacing.l)
            .yardCard()
            .transition(.opacity)
        case .verifyEmail:
            VStack(alignment: .leading, spacing: Spacing.m) {
                Text("We sent a link to \(email). Verify your email, then sign in again.")
                    .font(.yardBody)
                    .foregroundStyle(Color.yard.ink)
                    .fixedSize(horizontal: false, vertical: true)
                YardButton("Start over", style: .ghost, size: .medium) { reset() }
            }
            .padding(Spacing.l)
            .yardCard()
            .transition(.opacity)
        }
    }

    private func reset() {
        step = .credentials
        code = ""
        password = ""
        error = nil
        focus = .password
    }

    private func signIn() {
        let address = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !address.isEmpty, !password.isEmpty, !busy else { return }
        busy = true
        error = nil
        Haptics.impact(.light)
        Task { @MainActor in
            defer { busy = false }
            do {
                let result = try await AdminAPI.signIn(email: address, password: password)
                let next = AdminSignInStep.after(result)
                if next == .done {
                    await finish(result.profile, email: address)
                } else {
                    step = next
                }
            } catch {
                self.error = APIError.message(for: error)
            }
        }
    }

    private func verify() {
        guard case .code(let challenge) = step, let digits = AdminReauth.normalizedCode(code), !busy else { return }
        busy = true
        error = nil
        Task { @MainActor in
            defer { busy = false }
            do {
                let result = try await AdminAPI.verify(challenge: challenge, code: digits)
                if AdminSignInStep.after(result) == .done {
                    await finish(result.profile, email: email)
                } else {
                    error = "That code didn't work. Try the newest one."
                }
            } catch {
                code = ""
                self.error = APIError.message(for: error)
            }
        }
    }

    private func finish(_ profile: AdminProfile?, email: String) async {
        password = ""
        code = ""
        await admin.didSignIn(profile, email: email)
        Haptics.success()
        toast.show("Signed in to Admin", style: .success)
    }
}

/// The input look Studio uses for its re-confirmation fields.
struct AdminInputStyle: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(.yardBody)
            .padding(.horizontal, Spacing.m)
            .frame(height: 48)
            .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
    }
}
