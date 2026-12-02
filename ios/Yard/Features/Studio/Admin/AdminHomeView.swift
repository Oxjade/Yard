import SwiftUI
import Observation

/// One "needs attention" row on Admin Home.
struct AdminAttentionItem: Identifiable, Equatable, Sendable {
    enum Target: Equatable, Sendable {
        case page(AdminPage)
        case web(String)
    }
    let id: String
    let icon: String
    let title: String
    let detail: String
    let count: Int
    let target: Target
}

/// What Admin Home lists as needing attention today, from the counts the role may see (unit-tested).
enum AdminAttention {
    static func items(payoutsWaiting: Int?, brandsWaiting: Int?, supportOpen: Int?, deliveryProblems: Int?, claimedNotLive: Int?) -> [AdminAttentionItem] {
        var out: [AdminAttentionItem] = []
        if let n = payoutsWaiting, n > 0 {
            out.append(AdminAttentionItem(id: "payouts", icon: "banknote", title: "Payouts waiting", detail: "Waiting for an approval", count: n, target: .page(.payouts)))
        }
        if let n = brandsWaiting, n > 0 {
            out.append(AdminAttentionItem(id: "review", icon: "checkmark.seal", title: "Brands waiting for review", detail: "Applications to approve or send back", count: n, target: .page(.review)))
        }
        if let n = supportOpen, n > 0 {
            out.append(AdminAttentionItem(id: "support", icon: "lifepreserver", title: "Open support tickets", detail: "Shoppers and brands waiting on Yard", count: n, target: .page(.support)))
        }
        if let n = deliveryProblems, n > 0 {
            out.append(AdminAttentionItem(id: "delivery", icon: "shippingbox", title: "Problem deliveries", detail: "Complaints, late orders and held notes", count: n, target: .web("/admin/delivery")))
        }
        if let n = claimedNotLive, n > 0 {
            out.append(AdminAttentionItem(id: "golive", icon: "storefront", title: "Claimed, not live yet", detail: "Brands that claimed but haven't published", count: n, target: .web("/admin/brands")))
        }
        return out
    }
}

@Observable
@MainActor
final class AdminHomeModel {
    private(set) var counts: AdminQueueCounts?
    private(set) var overview: AdminOverview?
    private(set) var payoutsWaiting: Int?
    private(set) var brandsWaiting: Int?
    private(set) var supportOpen: Int?
    private(set) var loaded = false
    private(set) var error: String?

    func load(admin: AdminStore) async {
        do {
            counts = try await admin.call { try await AdminAPI.queueCounts() }
            error = nil
        } catch {
            if (error as? APIError)?.isCancelled != true { self.error = APIError.message(for: error) }
        }
        // Each figure only when the role may read it; one failing doesn't hide the others.
        if admin.profile?.permissions.contains("abuse.view") == true {
            overview = try? await admin.call { try await AdminAPI.overview() }
        }
        if admin.can(.payouts) {
            if let page = try? await admin.call({ try await AdminAPI.payouts(statuses: AdminPayoutRules.waiting, before: nil) }) {
                payoutsWaiting = page.payouts.count
            }
        }
        if admin.can(.review) {
            if let list = try? await admin.call({ try await AdminAPI.onboardings() }) {
                brandsWaiting = list.filter { $0.status == "submitted" }.count
            }
        } else if let overview {
            brandsWaiting = overview.brands.pendingReview
        }
        if admin.can(.support) {
            if let list = try? await admin.call({ try await AdminAPI.supportCases(filter: "open") }) {
                supportOpen = list.counts?.open ?? list.items.count
            }
        }
        loaded = true
    }

    var attention: [AdminAttentionItem] {
        AdminAttention.items(payoutsWaiting: payoutsWaiting, brandsWaiting: brandsWaiting, supportOpen: supportOpen, deliveryProblems: counts?.delivery, claimedNotLive: counts?.golive)
    }
}

/// Admin Home: who is signed in, the switch back to Studio, today's figures, what needs
/// attention today, then the pages this role may open.
@MainActor
struct AdminHomeView: View {
    @Environment(AdminStore.self) private var admin
    @Environment(ToastCenter.self) private var toast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var model = AdminHomeModel()
    @State private var webPage: YouWebPage?
    @State private var signingOut = false

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                hero
                VStack(alignment: .leading, spacing: Spacing.s) {
                    sectionTitle("Needs attention today")
                    attention
                    sectionTitle("Pages")
                    ForEach(admin.pages.filter { $0 != .home }) { page in
                        Button {
                            Haptics.selection()
                            admin.push(.page(page))
                        } label: {
                            StudioHomeRow(title: page.title, detail: nil, leading: .icon(page.systemImage), chevron: true)
                        }
                        .buttonStyle(PressableButtonStyle())
                    }
                    YardButton("Sign out of Admin", style: .ghost, size: .medium, isLoading: signingOut) {
                        signOut()
                    }
                    .padding(.top, Spacing.l)
                }
                .padding(.horizontal, Spacing.gutter)
                .padding(.top, Spacing.l)
                .padding(.bottom, Spacing.xl)
            }
            .yardScrollEdgeProbe()
        }
        .yardScreenBackground()
        .toolbar(.hidden, for: .navigationBar)
        .refreshable { await model.load(admin: admin) }
        .task(id: admin.dataVersion) { await model.load(admin: admin) }
        .youWebPage($webPage)
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: model.loaded)
    }

    // MARK: Hero

    private var hero: some View {
        let on = Color.yard.onStudioAccent
        return VStack(alignment: .leading, spacing: Spacing.l) {
            HStack(alignment: .center, spacing: Spacing.m) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(admin.profile.map { AdminRoleLabel.label($0.role) } ?? "Admin")
                        .font(.footnote)
                        .foregroundStyle(on.opacity(0.8))
                    Text(admin.profile?.name ?? "Yard admin")
                        .font(.headline)
                        .foregroundStyle(on)
                        .lineLimit(1)
                }
                Spacer(minLength: Spacing.s)
                AdminSideSwitch()
                    .frame(maxWidth: 190)
            }
            Text("Today")
                .font(.footnote)
                .foregroundStyle(on.opacity(0.8))
            if let overview = model.overview, let today = overview.today {
                HStack(alignment: .firstTextBaseline, spacing: Spacing.xl) {
                    figure(Formatters.grouped(today.orders), caption: today.orders == 1 ? "order" : "orders")
                    figure(Formatters.grouped(today.signups), caption: today.signups == 1 ? "sign-up" : "sign-ups")
                }
                if !overview.sales30.isEmpty {
                    Text("Paid sales, last 30 days: " + overview.sales30.map { Formatters.price(minor: $0.minor, currency: $0.currency) }.joined(separator: " · "))
                        .font(.caption)
                        .foregroundStyle(on.opacity(0.8))
                        .fixedSize(horizontal: false, vertical: true)
                }
            } else if model.loaded {
                Text(admin.profile?.permissions.contains("abuse.view") == true ? "Sales figures couldn't load. Pull to refresh." : "Your role doesn't include the sales figures.")
                    .font(.callout)
                    .foregroundStyle(on.opacity(0.8))
            } else {
                HStack(spacing: 10) {
                    RoundedRectangle(cornerRadius: 10, style: .continuous).fill(on.opacity(0.18)).frame(width: 120, height: 38)
                    RoundedRectangle(cornerRadius: 10, style: .continuous).fill(on.opacity(0.14)).frame(width: 96, height: 38)
                }
                .accessibilityLabel(Text("Loading today's figures"))
            }
        }
        .padding(.horizontal, Spacing.gutter)
        .padding(.top, Spacing.m)
        .padding(.bottom, Spacing.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            UnevenRoundedRectangle(bottomLeadingRadius: Radius.sheet, bottomTrailingRadius: Radius.sheet, style: .continuous)
                .fill(Color.yard.studioAccent)
                .ignoresSafeArea(edges: .top)
        }
    }

    private func figure(_ value: String, caption: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(value)
                .font(.system(size: 40, weight: .black).width(.compressed))
                .monospacedDigit()
                .foregroundStyle(Color.yard.onStudioAccent)
                .contentTransition(.numericText())
            Text(caption)
                .font(.caption)
                .foregroundStyle(Color.yard.onStudioAccent.opacity(0.8))
        }
        .accessibilityElement(children: .combine)
    }

    // MARK: Attention

    @ViewBuilder
    private var attention: some View {
        if !model.loaded {
            StudioRowsSkeleton(count: 3)
        } else if let error = model.error, model.counts == nil {
            EmptyState.error(message: error) { await model.load(admin: admin) }
        } else if model.attention.isEmpty {
            StudioHomeRow(title: "All caught up", detail: "Nothing is waiting on you right now", leading: .icon("checkmark.circle"))
        } else {
            ForEach(model.attention) { item in
                Button {
                    Haptics.selection()
                    switch item.target {
                    case .page(let page): admin.push(.page(page))
                    case .web(let path): webPage = YouWebPage(url: Config.webURL(path))
                    }
                } label: {
                    StudioHomeRow(title: item.title, detail: item.detail, leading: .icon(item.icon), value: Formatters.count(item.count), chevron: true)
                }
                .buttonStyle(PressableButtonStyle())
                .transition(.opacity)
            }
        }
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title)
            .font(.headline)
            .foregroundStyle(Color.yard.ink)
            .padding(.top, Spacing.m)
            .padding(.bottom, Spacing.xs)
            .padding(.leading, Spacing.xs)
            .accessibilityAddTraits(.isHeader)
    }

    private func signOut() {
        signingOut = true
        Haptics.impact(.medium)
        Task { @MainActor in
            await admin.signOut()
            signingOut = false
            toast.show("Signed out of Admin")
        }
    }
}
