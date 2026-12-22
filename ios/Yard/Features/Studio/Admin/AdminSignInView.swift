import SwiftUI
import UIKit

/// Admin sign-in: the Control Center's own sign-in on the website (password, then the
/// authenticator code), opened in an ASWebAuthenticationSession and finished through the site's
/// https callback (`AdminStore.startWebSignIn`, iOS 17.4+: below that the screen only says to
/// update). No password or code is typed in the app.
/// Neutral words, and nothing opens until "Continue on the website" is tapped (`yard://admin` can be
/// opened by anyone). Only `AdminStore.present(startSignIn: true)` (the person already tapped "Sign
/// in to Yard Admin") opens the website straight away; "Try again" starts a new sign-in. A separate
/// admin session (`yard_a`); the shopper and brand sessions stay as they are.
@MainActor
struct AdminSignInView: View {
    @Environment(AdminStore.self) private var admin

    var body: some View {
        AdminSignInContent(
            status: status,
            host: AdminHandoff.callbackHost() ?? "the Yard website",
            onStart: start,
            onClose: { admin.dismiss() }
        )
        .sensoryFeedback(.error, trigger: status) { _, new in new.isError }
        .onChange(of: status) { _, new in
            // The status row replaces the two calm rows: say it, the focus stays on the button.
            if let notice = new.notice(host: AdminHandoff.callbackHost() ?? "the Yard website") {
                UIAccessibility.post(notification: .announcement, argument: "\(notice.title). \(notice.text)")
            }
        }
        .task {
            if admin.startRequested && AdminHandoff.isSupportedHere { await admin.startWebSignIn() }
        }
    }

    private var status: AdminSignInStatus {
        AdminHandoff.isSupportedHere ? AdminSignInStatus(admin.webSignIn) : .unsupported
    }

    private func start() {
        Haptics.selection()
        Task { @MainActor in await admin.startWebSignIn() }
    }
}

/// What the sign-in screen shows (pure, unit-tested).
enum AdminSignInStatus: Equatable, Sendable {
    case ready
    /// The website is open, or its code is being exchanged.
    case working
    /// The person closed the page: neutral, not an error.
    case closed
    /// iOS wouldn't open the page: the phone hasn't linked this app to the site.
    case notLinked
    /// A refusal, in the app's own words (`AdminHandoff.messages`).
    case failed(String)
    /// Below iOS 17.4 there is no https callback, and no custom-scheme fallback: nothing to start.
    case unsupported

    /// The one row that replaces the two calm ones.
    struct Notice: Equatable, Sendable {
        let title: String
        let text: String
    }

    init(_ state: AdminStore.WebSignIn) {
        switch state {
        case .idle: self = .ready
        case .waiting, .exchanging: self = .working
        case .closed: self = .closed
        case .notLinked: self = .notLinked
        case .failed(let message): self = .failed(message)
        }
    }

    var isError: Bool {
        switch self {
        case .notLinked, .failed, .unsupported: return true
        case .ready, .working, .closed: return false
        }
    }

    func notice(host: String) -> Notice? {
        switch self {
        case .ready, .working:
            return nil
        case .closed:
            return Notice(title: "Sign-in wasn't finished", text: "The page closed before you signed in.")
        case .notLinked:
            return Notice(title: "Sign-in couldn't open",
                          text: "Your phone hasn't linked Yard to \(host) yet. Update or reinstall the app, then try again.")
        case .failed(let message):
            return Notice(title: "Sign-in didn't work", text: message)
        case .unsupported:
            return Notice(title: "Your iPhone needs an update", text: AdminHandoff.updateMessage)
        }
    }

    /// The button's words; nil when there is nothing to start.
    var buttonTitle: String? {
        switch self {
        case .ready: return "Continue on the website"
        case .working: return "Signing in…"
        case .closed, .notLinked, .failed: return "Try again"
        case .unsupported: return nil
        }
    }
}

/// The sign-in screen's look, with no store (the snapshot tests render it): Home's violet hero at the
/// same level, what the button does (or how the last try ended), and the button above the home
/// indicator.
struct AdminSignInContent: View {
    let status: AdminSignInStatus
    /// The site the button opens.
    let host: String
    var onStart: () -> Void
    var onClose: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(status: AdminSignInStatus, host: String, onStart: @escaping () -> Void = {}, onClose: @escaping () -> Void = {}) {
        self.status = status
        self.host = host
        self.onStart = onStart
        self.onClose = onClose
    }

    var body: some View {
        GeometryReader { geo in
            ScrollView {
                VStack(spacing: 0) {
                    hero
                    rows
                        .padding(.horizontal, Spacing.gutter)
                        .padding(.vertical, Spacing.l)
                        .frame(maxWidth: AdminHomeContent.maxContentWidth)
                        .frame(maxWidth: .infinity)
                }
                .frame(minHeight: geo.size.height, alignment: .top)
                .background { Color.yard.studioCanvas }
            }
            .scrollIndicators(.hidden)
            .scrollBounceBehavior(.basedOnSize)
            .studioHomeScrollBackdrop()
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { button }
        .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: status)
    }

    private var hero: some View {
        StudioHomeHero(contentMaxWidth: AdminHomeContent.maxContentWidth) {
            StudioHomeHeroButton(icon: .xBold, label: "Close", iconSize: 18, action: onClose)
            VStack(alignment: .leading, spacing: 0) {
                YardIconView(.shieldCheckFill, size: 34)
                    .foregroundStyle(Color.yard.studioAccentDeep)
                    .frame(width: 64, height: 64)
                    .background(Color.yard.onStudioAccent, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                Text("Sign in")
                    .yardDisplay(52)
                    .foregroundStyle(Color.yard.onStudioAccent)
                    .padding(.top, Spacing.l)
                    .accessibilityAddTraits(.isHeader)
                Text("Continue on the Yard website to sign in. You'll come straight back here.")
                    .font(.callout)
                    .foregroundStyle(Color.yard.onStudioAccent.opacity(0.88))
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, Spacing.xs)
            }
            .padding(.top, Spacing.xl)
            // Brings the violet down to Home's level; larger text makes it taller.
            .frame(maxWidth: .infinity, minHeight: 265, alignment: .bottomLeading)
        }
    }

    @ViewBuilder
    private var rows: some View {
        if let notice = status.notice(host: host) {
            AdminSignInRow(icon: status == .closed ? .arrowCounterClockwise : .warningCircle,
                           title: notice.title, text: notice.text, isError: status.isError)
                .transition(.opacity)
        } else {
            VStack(spacing: Spacing.s) {
                AdminSignInRow(icon: .globeSimple, title: "Opens \(host)", text: "Yard's own sign-in page, never typed in the app")
                AdminSignInRow(icon: .lockKey, title: "Private window", text: "Nothing is saved in your browser")
            }
            .transition(.opacity)
        }
    }

    @ViewBuilder
    private var button: some View {
        if let title = status.buttonTitle {
            Button {
                // Kept at full strength while it works (a disabled pill fades), so guard here.
                guard status != .working else { return }
                onStart()
            } label: {
                HStack(spacing: Spacing.s) {
                    if status == .working {
                        ProgressView().tint(Color.yard.onAcid)
                    }
                    Text(title)
                        .font(.yardBodyEmphasis)
                        .lineLimit(1)
                        .minimumScaleFactor(0.5)
                }
                .padding(.horizontal, Spacing.l)
                .frame(maxWidth: .infinity, minHeight: 54)
                .contentShape(Capsule())
            }
            .buttonStyle(YardPillButtonStyle(style: .primary))
            .allowsHitTesting(status != .working)
            .padding(.horizontal, Spacing.gutter)
            .frame(maxWidth: AdminHomeContent.maxContentWidth)
            .frame(maxWidth: .infinity)
            .padding(.top, Spacing.m)
            .padding(.bottom, Spacing.l)
            .background(Color.yard.studioCanvas)
        }
    }
}

/// One line of the sign-in screen, in the look of Home's rows; its words are never cut.
private struct AdminSignInRow: View {
    let icon: YardIcon
    let title: String
    let text: String
    var isError: Bool = false

    var body: some View {
        HStack(spacing: Spacing.m) {
            YardIconView(icon, size: 20)
                .foregroundStyle(isError ? Color.yard.danger : Color.yard.studioAccentInk)
                .frame(width: 40, height: 40)
                .background(isError ? Color.yard.danger.opacity(0.14) : Color.yard.studioAccentTint, in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Color.yard.ink)
                Text(text)
                    .font(.caption)
                    .foregroundStyle(Color.yard.ink2)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, Spacing.l)
        .padding(.vertical, Spacing.m)
        .frame(maxWidth: .infinity, minHeight: 72, alignment: .leading)
        .background(Color.yard.studioTile, in: RoundedRectangle(cornerRadius: StudioHomeRadius.tile, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

#Preview("Admin sign-in — dark") {
    AdminSignInContent(status: .ready, host: "yardstore.space").preferredColorScheme(.dark)
}

#Preview("Admin sign-in, page closed — light") {
    AdminSignInContent(status: .closed, host: "yardstore.space").preferredColorScheme(.light)
}
