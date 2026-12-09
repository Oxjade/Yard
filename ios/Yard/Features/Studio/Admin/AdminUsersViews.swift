import SwiftUI

/// Admin › Users: search accounts by name or email.
@MainActor
struct AdminUsersView: View {
    @Environment(AdminStore.self) private var admin

    @State private var search: String = ""
    @State private var committed: String = ""
    @State private var items: [AdminUser] = []
    @State private var loaded = false
    @State private var error: String?

    /// Shown as a tab of the Admin bar (its own big title, no navigation bar) rather than pushed.
    let asTabRoot: Bool

    init(asTabRoot: Bool = false) {
        self.asTabRoot = asTabRoot
        _error = State(initialValue: nil)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.l) {
                if asTabRoot {
                    // A tab's root: the big title, as Studio's tab roots (no navigation bar).
                    Text("Users")
                        .yardDisplay(40)
                        .foregroundStyle(Color.yard.ink)
                }
                searchField
                if !loaded {
                    StudioRowsSkeleton()
                } else if let error, items.isEmpty {
                    EmptyState.error(message: error) { await load() }
                } else if items.isEmpty {
                    EmptyState(title: committed.isEmpty ? "No accounts yet" : "No one matches", message: committed.isEmpty ? nil : "Try a name or a full email address.", systemImage: "person.2")
                } else {
                    LazyVStack(spacing: Spacing.s) {
                        ForEach(items) { user in
                            Button {
                                Haptics.selection()
                                admin.push(.user(id: user.id, name: user.name))
                            } label: {
                                row(user)
                            }
                            .buttonStyle(PressableButtonStyle())
                            .disabled(!admin.can(.support))
                        }
                    }
                }
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.top, asTabRoot ? Spacing.s : Spacing.l)
            .padding(.bottom, Spacing.l)
        }
        .scrollDismissesKeyboard(.interactively)
        .yardScreenBackground()
        .navigationTitle(asTabRoot ? "" : "Users")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(asTabRoot ? .hidden : .automatic, for: .navigationBar)
        .yardTopChrome()
        .refreshable { await load() }
        .task(id: committed) { await load() }
    }

    private var searchField: some View {
        HStack(spacing: Spacing.s) {
            Image(systemName: "magnifyingglass").foregroundStyle(Color.yard.ink3)
            TextField("Name or email", text: $search)
                .font(.yardBody)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.emailAddress)
                .submitLabel(.search)
                .onSubmit { committed = search }
            if !search.isEmpty {
                Button {
                    search = ""
                    committed = ""
                } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(Color.yard.ink3)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("Clear search"))
            }
        }
        .padding(.horizontal, Spacing.m)
        .frame(height: 44)
        .background(Color.yard.surface2, in: Capsule())
    }

    private func load() async {
        do {
            let q = committed
            items = try await admin.call { try await AdminAPI.users(query: q) }
            error = nil
        } catch {
            if (error as? APIError)?.isCancelled != true { self.error = APIError.message(for: error) }
        }
        loaded = true
    }

    private func row(_ user: AdminUser) -> some View {
        HStack(spacing: Spacing.m) {
            PersonAvatar(initials: AdminHomeFigures.initials(user.name), photoURL: nil, size: 40)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(user.name)
                    .font(.yardBodyEmphasis)
                    .foregroundStyle(Color.yard.ink)
                    .lineLimit(1)
                Text(user.email)
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink2)
                    .lineLimit(1)
            }
            Spacer(minLength: Spacing.s)
            if user.status != "active" {
                Tag(user.status.capitalized, style: .danger)
            }
            if admin.can(.support) {
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Color.yard.ink3)
            }
        }
        .padding(Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .yardCard()
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// One account's sign-in diagnosis (how it signs in, verified, locked, the last reset emails) and
/// Send password reset email, as on the website's Admin › Users.
@MainActor
struct AdminUserDetailView: View {
    let userId: String
    let name: String

    @Environment(AdminStore.self) private var admin
    @Environment(ToastCenter.self) private var toast

    @State private var help: AdminSignInHelp?
    @State private var error: String?
    @State private var sending = false
    @State private var sendError: String?
    @State private var key = AdminKey.make()

    init(userId: String, name: String) {
        self.userId = userId
        self.name = name
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.l) {
                if let help {
                    summary(help)
                    StudioGroup("How they sign in") {
                        SettingsRow("Email", systemImage: "envelope", value: help.email, showsChevron: false)
                        divider
                        SettingsRow("Password", systemImage: "key", value: help.password.set ? "Set" : "Not set", showsChevron: false)
                        divider
                        SettingsRow("Other sign-in", systemImage: "person.badge.key", value: help.providers.isEmpty ? "None" : help.providers.map(\.label).joined(separator: ", "), showsChevron: false)
                        divider
                        SettingsRow("Email verified", systemImage: "checkmark.seal", value: help.emailVerified ? "Yes" : "No", showsChevron: false)
                        divider
                        SettingsRow("Last sign-in", systemImage: "clock", value: help.lastSignInAt.map { Formatters.relative($0) } ?? "Never", showsChevron: false)
                        if let locked = help.lockedUntil, let date = YardDate.parse(locked), date > Date() {
                            divider
                            SettingsRow("Locked until", systemImage: "lock", value: Formatters.dateTime(date), tint: Color.yard.danger, showsChevron: false)
                        }
                    }
                    resetCard(help)
                } else if let error {
                    EmptyState.error(message: error) { await load() }
                } else {
                    Skeleton(cornerRadius: Radius.card).frame(height: 96)
                    StudioRowsSkeleton(count: 3)
                }
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.vertical, Spacing.l)
        }
        .yardScreenBackground()
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .yardTopChrome()
        .refreshable { await load() }
        .task { await load() }
    }

    private var divider: some View {
        Divider().overlay(Color.yard.line).padding(.leading, 60)
    }

    private func summary(_ help: AdminSignInHelp) -> some View {
        let tint: Color = help.summary.tone == "danger" ? Color.yard.danger : (help.summary.tone == "warn" ? Color.yard.violet : Color.yard.success)
        return Label(help.summary.text, systemImage: help.summary.tone == "ok" ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
            .font(.yardCallout)
            .foregroundStyle(tint)
            .fixedSize(horizontal: false, vertical: true)
            .padding(Spacing.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .yardCard()
    }

    private func resetCard(_ help: AdminSignInHelp) -> some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            Text("Yard emails \(help.email) the same reset link Forgot password sends, so they choose their own password. Older unused links stop working.")
                .font(.yardCallout)
                .foregroundStyle(Color.yard.ink2)
                .fixedSize(horizontal: false, vertical: true)
            if !help.canSend.ok, let reason = help.canSend.reason {
                AdminErrorLine(message: reason)
            }
            if let sendError {
                AdminErrorLine(message: sendError)
            }
            YardButton("Send password reset email", systemImage: "envelope.badge", style: .secondary, isLoading: sending) {
                send()
            }
            .disabled(!help.canSend.ok)
        }
        .padding(Spacing.l)
        .yardCard()
    }

    private func load() async {
        do {
            let id = userId
            help = try await admin.call { try await AdminAPI.signInHelp(id) }
            error = nil
        } catch {
            if (error as? APIError)?.isCancelled != true { self.error = APIError.message(for: error) }
        }
    }

    private func send() {
        sending = true
        sendError = nil
        Haptics.impact(.light)
        Task { @MainActor in
            defer { sending = false }
            do {
                let id = userId
                let k = key
                let result = try await admin.call { try await AdminAPI.sendPasswordReset(id, key: k) }
                help = result.help
                key = AdminKey.make()
                Haptics.success()
                toast.show("Reset email sent to \(result.sent.to)", style: .success)
            } catch {
                Haptics.error()
                sendError = APIError.message(for: error)
            }
        }
    }
}
