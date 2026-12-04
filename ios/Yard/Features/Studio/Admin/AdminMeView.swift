import SwiftUI

/// What Admin › Me asks its store to do.
enum AdminMeAction: Hashable {
    case page(AdminPage)
    case web(String)
    case signOut
}

/// Admin › Me, in Studio Me's frame: who is signed in and their role, the role's pages that are not
/// in the bar, Yard Admin on the web, and Sign out of Admin. No switch to Studio or shopping, and
/// no Close row (Home's X closes Admin).
@MainActor
struct AdminMeView: View {
    @Environment(AdminStore.self) private var admin
    @Environment(ToastCenter.self) private var toast

    @State private var webPage: YouWebPage?
    @State private var signingOut = false

    var body: some View {
        ScrollView {
            AdminMeContent(
                name: admin.profile?.name ?? "Yard admin",
                role: admin.profile.map { AdminRoleLabel.label($0.role) },
                tools: AdminTab.meTools(pages: admin.pages, tabs: admin.tabs),
                signingOut: signingOut,
                onAction: perform
            )
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.top, Spacing.s)
            .padding(.bottom, Spacing.xl)
            // Wide screens: a readable column, centred.
            .frame(maxWidth: AdminHomeContent.maxContentWidth)
            .frame(maxWidth: .infinity)
        }
        .yardScreenBackground()
        .toolbar(.hidden, for: .navigationBar)
        .yardTopChrome()
        .youWebPage($webPage)
    }

    private func perform(_ action: AdminMeAction) {
        switch action {
        case .page(let page):
            Haptics.selection()
            admin.push(.page(page))
        case .web(let path):
            Haptics.selection()
            webPage = YouWebPage(url: Config.webURL(path))
        case .signOut:
            signOut()
        }
    }

    private func signOut() {
        guard !signingOut else { return }
        signingOut = true
        Haptics.impact(.medium)
        Task { @MainActor in
            // Signs out on the server and locally; the session end sends Admin back to Home's
            // defaults (tabs, stacks, counts and closed cards forgotten) and to the sign-in screen.
            await admin.signOut()
            signingOut = false
            toast.show("Signed out of Admin")
        }
    }
}

/// Admin › Me's look, with no store (the snapshot tests render it).
struct AdminMeContent: View {
    let name: String
    let role: String?
    let tools: [AdminPage]
    let signingOut: Bool
    var onAction: (AdminMeAction) -> Void

    init(name: String, role: String?, tools: [AdminPage], signingOut: Bool, onAction: @escaping (AdminMeAction) -> Void) {
        self.name = name
        self.role = role
        self.tools = tools
        self.signingOut = signingOut
        self.onAction = onAction
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xl) {
            Text("Me")
                .yardDisplay(40)
                .foregroundStyle(Color.yard.ink)
            identity
            StudioGroup("Tools") {
                ForEach(tools) { page in
                    Button { onAction(.page(page)) } label: {
                        SettingsRow(page.title, systemImage: page.systemImage)
                    }
                    .buttonStyle(.plain)
                    divider
                }
                Button { onAction(.web("/admin")) } label: {
                    SettingsRow("Yard Admin on the web", systemImage: "safari")
                }
                .buttonStyle(.plain)
            }
            VStack(spacing: Spacing.s) {
                YardButton("Sign out of Admin", style: .ghost, isLoading: signingOut) {
                    onAction(.signOut)
                }
                Text("Studio and shopping stay signed in.")
                    .font(.footnote)
                    .foregroundStyle(Color.yard.ink3)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
            }
        }
    }

    /// The admin's initials (Admin keeps no photo on the phone), name and role.
    private var identity: some View {
        HStack(spacing: Spacing.m) {
            PersonAvatar(initials: AdminHomeFigures.initials(name), photoURL: nil, size: 56)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(name)
                    .font(.yardTitle)
                    .foregroundStyle(Color.yard.ink)
                    .lineLimit(1)
                if let role, !role.isEmpty {
                    Tag(role, style: .violet)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(Spacing.l)
        .yardCard()
        .accessibilityElement(children: .combine)
    }

    private var divider: some View {
        Divider().overlay(Color.yard.line).padding(.leading, 60)
    }
}
