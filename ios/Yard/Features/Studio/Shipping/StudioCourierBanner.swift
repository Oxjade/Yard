import SwiftUI

/// Studio Home and Orders: "Add your pickup address so shoppers get live courier prices at
/// checkout." while couriers are on and the brand isn't courier-ready; on Yard's city pickup point
/// a softer ask for the brand's exact spot (website `courier-ready-banner.tsx`). Shown to members
/// who can change shipping settings; it reads the store's courier settings (the screen hosting it
/// calls `studio.loadCourier()`). Dismissed until the app restarts; gone once the address is verified.
@MainActor
struct StudioCourierReadyBanner: View {
    @Environment(StudioStore.self) private var studio

    var body: some View {
        if let brandId = studio.activeBrandId,
           canManage,
           !studio.dismissedCourierBanners.contains(brandId),
           let kind = StudioCourierBannerKind.pick(studio.activeCourier) {
            StudioCourierBannerCard(
                kind: kind,
                onOpen: {
                    Haptics.selection()
                    studio.push(.courierPickup)
                },
                onDismiss: {
                    Haptics.selection()
                    _ = studio.dismissedCourierBanners.insert(brandId)
                }
            )
            .transition(.opacity.combined(with: .move(edge: .top)))
        }
    }

    /// Only once the brand session says so (the banner never flashes for a viewer).
    private var canManage: Bool {
        guard let profile = studio.profile, profile.brand.id == studio.activeBrandId else { return false }
        return profile.can(StudioPermissionShipping.manage)
    }
}

/// The banner's look, without the store (previews).
struct StudioCourierBannerCard: View {
    let kind: StudioCourierBannerKind
    var onOpen: () -> Void
    var onDismiss: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: Spacing.m) {
            Image(systemName: icon)
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(isCityPoint ? Color.yard.ink2 : Color.yard.violet)
                .frame(width: 40, height: 40)
                .background(isCityPoint ? Color.yard.surface2 : Color.yard.purple.opacity(0.2), in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Spacing.xs) {
                Text(title)
                    .font(.yardCallout.weight(.semibold))
                    .foregroundStyle(Color.yard.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if !detail.isEmpty {
                    Text(detail)
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                YardButton(cta, style: .secondary, size: .small, fullWidth: false, action: onOpen)
                    .padding(.top, Spacing.xs)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: onDismiss) {
                Image(systemName: "xmark")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Color.yard.ink3)
                    .frame(width: 32, height: 32)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("Dismiss for now"))
        }
        .padding(Spacing.l)
        .background(Color.yard.surface, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                .strokeBorder(isCityPoint ? Color.yard.line : Color.yard.purple, lineWidth: 1)
        )
        .accessibilityElement(children: .contain)
    }

    private var isCityPoint: Bool {
        if case .cityPoint = kind { return true }
        return false
    }

    private var icon: String { isCityPoint ? "mappin.and.ellipse" : "truck.box" }

    private var title: String {
        switch kind {
        case .needsAddress:
            return "Add your pickup address so shoppers get live courier prices at checkout."
        case .cityPoint(let city, _):
            return "Your deliveries start from Yard's \(city) pickup point. Set your exact pickup spot so riders collect from you."
        }
    }

    private var detail: String {
        switch kind {
        case .needsAddress(let blocker):
            return blocker.isEmpty ? "Until then, checkout shows your own delivery prices." : "\(blocker) Until then, checkout shows your own delivery prices."
        case .cityPoint(_, let address):
            return "Shoppers already get live delivery prices. Until you set your spot, riders collect at \(address), so take parcels there."
        }
    }

    private var cta: String {
        switch kind {
        case .needsAddress: return "Add pickup address"
        case .cityPoint: return "Set my pickup spot"
        }
    }
}

#Preview("Banner — dark") {
    VStack(spacing: Spacing.m) {
        StudioCourierBannerCard(kind: .needsAddress(detail: ""), onOpen: {}, onDismiss: {})
        StudioCourierBannerCard(kind: .cityPoint(city: "Lagos", address: "12 Bode Thomas Street, Surulere"), onOpen: {}, onDismiss: {})
    }
    .padding()
    .yardScreenBackground()
    .preferredColorScheme(.dark)
}

#Preview("Banner — light") {
    StudioCourierBannerCard(kind: .needsAddress(detail: "Your pickup address isn't verified yet."), onOpen: {}, onDismiss: {})
        .padding()
        .yardScreenBackground()
        .preferredColorScheme(.light)
}
