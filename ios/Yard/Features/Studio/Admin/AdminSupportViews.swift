import SwiftUI
import Observation

/// Admin › Support: open (or resolved) conversations with shoppers and brands, unread first.
@MainActor
struct AdminSupportView: View {
    @Environment(AdminStore.self) private var admin
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var filter: String = "open"
    @State private var items: [AdminSupportCase] = []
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
                    Text("Support")
                        .yardDisplay(40)
                        .foregroundStyle(Color.yard.ink)
                }
                HStack(spacing: Spacing.s) {
                    Chip("Open", isSelected: filter == "open") { select("open") }
                    Chip("Resolved", isSelected: filter == "resolved") { select("resolved") }
                }
                if !loaded {
                    StudioRowsSkeleton()
                } else if let error, items.isEmpty {
                    EmptyState.error(message: error) { await load() }
                } else if items.isEmpty {
                    EmptyState(title: filter == "open" ? "No open tickets" : "Nothing resolved yet", message: filter == "open" ? "Messages to Yard Support land here." : nil, systemImage: "lifepreserver")
                } else {
                    LazyVStack(spacing: Spacing.s) {
                        ForEach(items) { c in
                            Button {
                                Haptics.selection()
                                admin.push(.supportCase(id: c.id))
                            } label: {
                                row(c)
                            }
                            .buttonStyle(PressableButtonStyle())
                        }
                    }
                }
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.top, asTabRoot ? Spacing.s : Spacing.l)
            .padding(.bottom, Spacing.l)
        }
        .yardScreenBackground()
        .navigationTitle(asTabRoot ? "" : "Support")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(asTabRoot ? .hidden : .automatic, for: .navigationBar)
        .yardTopChrome()
        .refreshable { await load() }
        .task(id: "\(filter)|\(admin.dataVersion)") { await load() }
    }

    private func select(_ value: String) {
        Haptics.selection()
        withAnimation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion)) { filter = value }
    }

    private func load() async {
        do {
            let f = filter
            items = try await admin.call { try await AdminAPI.supportCases(filter: f) }.items
            error = nil
        } catch {
            if (error as? APIError)?.isCancelled != true { self.error = APIError.message(for: error) }
        }
        loaded = true
    }

    private func row(_ c: AdminSupportCase) -> some View {
        HStack(alignment: .top, spacing: Spacing.m) {
            Image(systemName: c.party.kind == "brand" ? "storefront" : "person")
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(Color.yard.studioAccentInk)
                .frame(width: 40, height: 40)
                .background(Color.yard.studioAccentTint, in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text(c.party.name)
                        .font(.yardBodyEmphasis)
                        .foregroundStyle(Color.yard.ink)
                        .lineLimit(1)
                    Spacer()
                    if let at = c.lastMessage?.at {
                        Text(Formatters.relative(at))
                            .font(.yardCaption)
                            .foregroundStyle(Color.yard.ink3)
                    }
                }
                Text(c.lastMessage?.preview ?? "")
                    .font(.yardCallout)
                    .foregroundStyle(c.unread > 0 ? Color.yard.ink : Color.yard.ink2)
                    .lineLimit(2)
                if let assignee = c.assignee {
                    Text("With \(assignee.name)")
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink3)
                }
            }
            if c.unread > 0 {
                StudioBadge(count: c.unread)
            }
        }
        .padding(Spacing.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .yardCard()
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// One support conversation as Yard Support sees it: read, reply, resolve or reopen.
@MainActor
struct AdminSupportThreadView: View {
    let caseId: String

    @Environment(AdminStore.self) private var admin
    @Environment(ToastCenter.self) private var toast

    @State private var supportCase: AdminSupportCase?
    @State private var messages: [InboxMessage] = []
    @State private var loaded = false
    @State private var error: String?
    @State private var draft: String = ""
    @State private var sending = false
    @State private var changing = false

    init(caseId: String) {
        self.caseId = caseId
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: Spacing.s) {
                    if !loaded && error == nil {
                        StudioRowsSkeleton(count: 3)
                    } else if let error, messages.isEmpty {
                        EmptyState.error(message: error) { await load() }
                    } else if messages.isEmpty {
                        EmptyState(title: "No messages yet", systemImage: "bubble.left.and.bubble.right")
                    }
                    ForEach(messages) { message in
                        bubble(message).id(message.id)
                    }
                }
                .yardScrollEdgeProbe()
                .padding(.horizontal, Spacing.gutter)
                .padding(.vertical, Spacing.l)
            }
            .defaultScrollAnchor(.bottom)
            .onChange(of: messages.count) { _, _ in
                if let last = messages.last { withAnimation(Motion.spring) { proxy.scrollTo(last.id, anchor: .bottom) } }
            }
        }
        .safeAreaInset(edge: .bottom) { composer }
        .yardScreenBackground()
        .navigationTitle(supportCase?.party.name ?? "Support")
        .navigationBarTitleDisplayMode(.inline)
        .yardTopChrome()
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if let c = supportCase {
                    Button(c.status == "open" ? "Resolve" : "Reopen") { setStatus(resolved: c.status == "open") }
                        .font(.yardCallout.weight(.semibold))
                        .foregroundStyle(Color.yard.ink)
                        .disabled(changing)
                }
            }
        }
        .task { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        do {
            let id = caseId
            supportCase = try await admin.call { try await AdminAPI.supportCase(id) }
            let thread = try await admin.call { try await AdminAPI.supportThread(id) }
            messages = thread.messages
            error = nil
            if let last = thread.messages.last { await AdminAPI.supportRead(id, upToSeq: last.seq) }
        } catch {
            if (error as? APIError)?.isCancelled != true { self.error = APIError.message(for: error) }
        }
        loaded = true
    }

    private func bubble(_ m: InboxMessage) -> some View {
        let mine = m.side == "support"
        return Group {
            if m.isSystem {
                Text(m.body ?? "")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, Spacing.xs)
            } else {
                HStack {
                    if mine { Spacer(minLength: 48) }
                    VStack(alignment: mine ? .trailing : .leading, spacing: 4) {
                        if let body = m.body, !body.isEmpty {
                            Text(body)
                                .font(.yardBody)
                                .foregroundStyle(mine ? Color.yard.onAcid : Color.yard.ink)
                                .padding(.horizontal, Spacing.m)
                                .padding(.vertical, 10)
                                .background(mine ? Color.yard.acid : Color.yard.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                                .textSelection(.enabled)
                        }
                        ForEach(m.attachments, id: \.mediaId) { a in
                            RemoteImage(url: a.url, contentMode: .fill, maxPixelSize: 600)
                                .frame(width: 180, height: 180)
                                .clipShape(RoundedRectangle(cornerRadius: Radius.image, style: .continuous))
                        }
                        if let date = m.date {
                            Text(Formatters.time(date))
                                .font(.yardMicro)
                                .foregroundStyle(Color.yard.ink3)
                        }
                    }
                    if !mine { Spacer(minLength: 48) }
                }
            }
        }
    }

    private var composer: some View {
        HStack(spacing: Spacing.s) {
            TextField("Reply as Yard Support", text: $draft, axis: .vertical)
                .lineLimit(1...5)
                .font(.yardBody)
                .padding(.horizontal, Spacing.m)
                .padding(.vertical, 10)
                .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            Button {
                send()
            } label: {
                Group {
                    if sending {
                        ProgressView().tint(Color.yard.onAcid)
                    } else {
                        Image(systemName: "arrow.up").font(.system(size: 16, weight: .bold))
                    }
                }
                .foregroundStyle(Color.yard.onAcid)
                .frame(width: 44, height: 44)
                .background(Color.yard.acid, in: Circle())
            }
            .buttonStyle(PressableButtonStyle(scale: Motion.pressScale))
            .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || sending)
            .accessibilityLabel(Text("Send"))
        }
        .padding(.horizontal, Spacing.gutter)
        .padding(.vertical, Spacing.s)
        .background(.ultraThinMaterial)
    }

    private func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !sending else { return }
        sending = true
        Haptics.impact(.light)
        Task { @MainActor in
            defer { sending = false }
            do {
                let id = caseId
                let clientId = UUID().uuidString
                if let message = try await admin.call({ try await AdminAPI.supportReply(id, text: String(text.prefix(2000)), clientId: clientId) }) {
                    messages.append(message)
                } else {
                    await load()
                }
                draft = ""
                Haptics.success()
            } catch {
                Haptics.error()
                toast.show(APIError.message(for: error), style: .error)
            }
        }
    }

    private func setStatus(resolved: Bool) {
        changing = true
        Haptics.impact(.light)
        Task { @MainActor in
            defer { changing = false }
            do {
                let id = caseId
                supportCase = try await admin.call { try await AdminAPI.setSupportStatus(id, resolved: resolved) }
                admin.bumpData()
                Haptics.success()
                toast.show(resolved ? "Marked resolved" : "Reopened", style: .success)
            } catch {
                Haptics.error()
                toast.show(APIError.message(for: error), style: .error)
            }
        }
    }
}
