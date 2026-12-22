import SwiftUI
import Observation
import UIKit
import UniformTypeIdentifiers

@Observable
@MainActor
final class AdminClaimModel {
    let brandId: String
    private(set) var brand: AdminFoundingBrand?
    private(set) var error: String?
    private(set) var sending = false
    private(set) var revoking = false
    var actionError: String?
    /// The link just issued: Yard shows it only now (only its hash is stored).
    private(set) var issued: AdminClaimLinkResult?
    private(set) var needsReauth = false
    /// One key per Send, reused on a retry (the same link, no second email).
    private var key = AdminKey.make()
    private var pendingEmail: String?

    init(brandId: String) {
        self.brandId = brandId
    }

    var state: AdminClaimState? {
        brand.map { AdminClaimState.of(status: $0.status, claimStatus: $0.claimStatus, link: $0.claimLink) }
    }

    func load(admin: AdminStore) async {
        do {
            let id = brandId
            brand = try await admin.call { try await AdminAPI.foundingBrand(id) }
            error = nil
        } catch {
            if (error as? APIError)?.isCancelled != true { self.error = APIError.message(for: error) }
        }
    }

    static func emailProblem(_ email: String) -> String? {
        let v = email.trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = v.split(separator: "@")
        guard parts.count == 2, !parts[0].isEmpty, parts[1].contains("."), !v.contains(" ") else { return "Enter the owner's email address." }
        return nil
    }

    func send(email: String, admin: AdminStore) async -> Bool {
        if let problem = Self.emailProblem(email) {
            actionError = problem
            return false
        }
        let address = email.trimmingCharacters(in: .whitespacesAndNewlines)
        pendingEmail = address
        sending = true
        actionError = nil
        defer { sending = false }
        do {
            let id = brandId
            let k = key
            let result = try await admin.call { try await AdminAPI.issueClaimLink(brandId: id, email: address, key: k) }
            issued = result
            key = AdminKey.make()
            pendingEmail = nil
            needsReauth = false
            await load(admin: admin)
            admin.bumpData()
            return true
        } catch {
            if AdminReauth.isRequired(error) {
                needsReauth = true
            } else {
                actionError = APIError.message(for: error)
            }
            return false
        }
    }

    func retryAfterReauth(admin: AdminStore) async -> Bool {
        needsReauth = false
        guard let email = pendingEmail else { return false }
        return await send(email: email, admin: admin)
    }

    func cancelReauth() {
        needsReauth = false
        pendingEmail = nil
    }

    func revoke(admin: AdminStore) async -> Bool {
        revoking = true
        actionError = nil
        defer { revoking = false }
        do {
            let id = brandId
            try await admin.call { try await AdminAPI.revokeClaimLink(brandId: id) }
            issued = nil
            await load(admin: admin)
            admin.bumpData()
            return true
        } catch {
            actionError = APIError.message(for: error)
            return false
        }
    }
}

/// A founding brand's claim link: its status, then send (Yard emails it) and share the link it
/// returns — copy, the share sheet (Instagram DM, WhatsApp, X, Messages…) and a QR code drawn on
/// the device. Resend and New link issue a fresh link; the old one stops working.
@MainActor
struct AdminClaimLinkView: View {
    let brandId: String

    @Environment(AdminStore.self) private var admin
    @Environment(ToastCenter.self) private var toast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var model: AdminClaimModel
    @State private var email: String = ""
    @State private var composerOpen = false

    init(brandId: String) {
        self.brandId = brandId
        _model = State(initialValue: AdminClaimModel(brandId: brandId))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.l) {
                if let brand = model.brand, let state = model.state {
                    header(brand, state)
                    if let issued = model.issued {
                        shareCard(issued)
                            .transition(.opacity.combined(with: .move(edge: .top)))
                    }
                    if model.needsReauth {
                        AdminReauthPanel {
                            Task { @MainActor in
                                if await model.retryAfterReauth(admin: admin) { sent() } else if !model.needsReauth { Haptics.error() }
                            }
                        } onCancel: {
                            model.cancelReauth()
                        }
                    }
                    if let error = model.actionError {
                        AdminErrorLine(message: error)
                    }
                    if let title = state.actionTitle {
                        actions(brand, title: title)
                    }
                } else if let error = model.error {
                    EmptyState.error(message: error) { await model.load(admin: admin) }
                } else {
                    Skeleton(cornerRadius: Radius.card).frame(height: 120)
                    StudioRowsSkeleton(count: 2)
                }
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.vertical, Spacing.l)
            .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: model.issued?.url)
            .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: composerOpen)
        }
        .scrollDismissesKeyboard(.interactively)
        .yardScreenBackground()
        .navigationTitle(model.brand?.name ?? "Claim link")
        .navigationBarTitleDisplayMode(.inline)
        .yardTopChrome()
        .refreshable { await model.load(admin: admin) }
        .task {
            await model.load(admin: admin)
            if email.isEmpty { email = model.brand?.claimLink?.email ?? "" }
            // A brand just created has no link yet: open the composer straight away.
            if model.brand?.claimLink == nil, model.brand?.claimStatus != "claimed" { composerOpen = true }
        }
        .sensoryFeedback(.error, trigger: model.actionError) { _, new in new != nil }
    }

    private func header(_ brand: AdminFoundingBrand, _ state: AdminClaimState) -> some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            HStack(spacing: Spacing.m) {
                AdminBrandMark(name: brand.name, logoPath: brand.logo?.src, size: 56)
                VStack(alignment: .leading, spacing: 4) {
                    Text(brand.name)
                        .font(.yardTitle)
                        .foregroundStyle(Color.yard.ink)
                        .lineLimit(1)
                    Text("@\(brand.handle) · \(brand.city)")
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink2)
                }
                Spacer(minLength: 0)
                Tag(state.label, style: state.style.tag)
            }
            Text(state.detail)
                .font(.yardCallout)
                .foregroundStyle(Color.yard.ink2)
                .fixedSize(horizontal: false, vertical: true)
            if let link = brand.claimLink, let expires = YardDate.parse(link.expiresAt) {
                Label {
                    Text("\(link.status == "expired" ? "Expired" : "Expires") \(Formatters.dateTime(expires)) · single use")
                } icon: {
                    YardIconView(.clock, size: 16, scalesWithText: true)
                }
                .font(.yardCaption)
                .foregroundStyle(Color.yard.ink3)
            }
        }
        .padding(Spacing.l)
        .yardCard()
    }

    @ViewBuilder
    private func actions(_ brand: AdminFoundingBrand, title: String) -> some View {
        HStack(spacing: Spacing.s) {
            YardButton(title, icon: .paperPlaneTilt, style: composerOpen ? .inverted : .secondary, size: .medium) {
                Haptics.selection()
                composerOpen.toggle()
            }
            if brand.claimLink?.status == "pending" {
                YardButton("Revoke link", icon: .xBold, style: .destructive, size: .medium, isLoading: model.revoking) {
                    Haptics.impact(.medium)
                    Task { @MainActor in
                        if await model.revoke(admin: admin) {
                            Haptics.success()
                            toast.show("Claim link revoked", style: .success)
                        } else {
                            Haptics.error()
                        }
                    }
                }
            }
        }
        if composerOpen {
            VStack(alignment: .leading, spacing: Spacing.m) {
                AdminField("Owner's email", text: $email, icon: .envelopeSimple)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Text("Yard emails the owner a single-use link that works for 7 days and only for this address. Any earlier link stops working.")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
                    .fixedSize(horizontal: false, vertical: true)
                YardButton("Email the claim link", icon: .envelopeSimple, isLoading: model.sending) {
                    Haptics.impact(.light)
                    Task { @MainActor in
                        if await model.send(email: email, admin: admin) { sent() } else if !model.needsReauth { Haptics.error() }
                    }
                }
            }
            .padding(Spacing.l)
            .yardCard()
            .transition(.opacity.combined(with: .move(edge: .top)))
        }
    }

    private func sent() {
        Haptics.success()
        composerOpen = false
        if let issued = model.issued {
            toast.show(issued.created ? "Claim link sent to \(issued.link.email)" : "That link was already sent", style: .success)
        }
    }

    private func shareCard(_ issued: AdminClaimLinkResult) -> some View {
        AdminClaimShareCard(url: issued.url, email: issued.link.email, brandName: model.brand?.name ?? "your brand")
    }
}

/// The link just issued: copy, share, QR. Shown once (Yard keeps only the link's hash).
@MainActor
struct AdminClaimShareCard: View {
    let url: String
    let email: String
    let brandName: String

    @Environment(ToastCenter.self) private var toast
    @State private var qr: UIImage?

    init(url: String, email: String, brandName: String) {
        self.url = url
        self.email = email
        self.brandName = brandName
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            Label { Text("Emailed to \(email)") } icon: { YardIconView(.checkCircleFill, size: 22, scalesWithText: true) }
                .font(.yardHeadline)
                .foregroundStyle(Color.yard.success)
            Text("Share it yourself too. This is the only time Yard shows the link; sending again replaces it.")
                .font(.yardCallout)
                .foregroundStyle(Color.yard.ink2)
                .fixedSize(horizontal: false, vertical: true)
            Text(url)
                .font(.yardCaption.monospaced())
                .foregroundStyle(Color.yard.ink)
                .lineLimit(2)
                .truncationMode(.middle)
                .textSelection(.enabled)
                .padding(Spacing.m)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
            HStack(spacing: Spacing.s) {
                Button {
                    // This device only (no Universal Clipboard), gone after 10 minutes.
                    UIPasteboard.general.setItems(
                        [[UTType.plainText.identifier: url]],
                        options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(10 * 60)]
                    )
                    Haptics.success()
                    toast.show("Link copied", style: .success)
                } label: {
                    StudioQuickActionLabel(title: "Copy", icon: .copy)
                }
                .buttonStyle(PressableButtonStyle(scale: Motion.pressScale))
                if let link = URL(string: url) {
                    ShareLink(item: link, message: Text("Your \(brandName) shop on Yard is ready. Claim it here:")) {
                        StudioQuickActionLabel(title: "Share", icon: .export)
                    }
                    .buttonStyle(PressableButtonStyle(scale: Motion.pressScale))
                    .simultaneousGesture(TapGesture().onEnded { Haptics.impact(.light) })
                }
            }
            if let qr {
                VStack(spacing: Spacing.s) {
                    Image(uiImage: qr)
                        .interpolation(.none)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 200, height: 200)
                        .padding(Spacing.m)
                        .background(Color.yard.onPhoto, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                        .accessibilityLabel(Text("QR code for the claim link"))
                    Text("Scan to claim \(brandName)")
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink3)
                }
                .frame(maxWidth: .infinity)
                .transition(.opacity)
            }
        }
        .padding(Spacing.l)
        .yardCard()
        .task(id: url) { qr = AdminQR.image(for: url) }
    }
}
