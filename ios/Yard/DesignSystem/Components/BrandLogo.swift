import SwiftUI

/// A brand's logo, the same everywhere: a rounded square at every size, the logo filling the tile
/// (scaled to fill, clipped) with a hairline edge. No logo, or one that fails to load: the
/// brand's initials in acid on Yard black. Optional verified tick at the bottom right. `round` draws a
/// circle instead: only for the account button on Studio Home's violet card.
///
///   BrandLogo(name: brand.name, logoURL: brand.logoURL, size: 44, verified: brand.verified)
///   BrandLogo(name: "Acme")                                  // "AC" in acid on black
///   BrandLogo(name: brand.name, initials: brand.initials)   // a set mark instead of the default
///   BrandLogo(name: group.brandName, brandId: group.brandId) // no logo in the data: look it up
struct BrandLogo: View {
    let name: String
    var logoURL: URL? = nil
    var size: CGFloat = 40
    var verified: Bool = false
    var initials: String? = nil
    /// When `logoURL` is nil: the brand's id, to find its logo in `BrandLogoDirectory`.
    var brandId: String? = nil
    var round: Bool = false

    @Environment(\.yardIconSet) private var iconSet

    init(name: String, logoURL: URL? = nil, size: CGFloat = 40, verified: Bool = false, initials: String? = nil, brandId: String? = nil, round: Bool = false) {
        self.name = name
        self.logoURL = logoURL
        self.size = size
        self.verified = verified
        self.initials = initials
        self.brandId = brandId
        self.round = round
    }

    /// The tile's corner radius at `size` (same proportion at every size).
    static func cornerRadius(_ size: CGFloat) -> CGFloat { max(6, size * 0.26) }

    var body: some View {
        let shape = round
            ? RoundedRectangle(cornerRadius: size / 2, style: .circular)
            : RoundedRectangle(cornerRadius: Self.cornerRadius(size), style: .continuous)
        let url: URL? = logoURL ?? (brandId == nil ? nil : BrandLogoDirectory.shared.logoURL(for: brandId))
        ZStack {
            if let url {
                RemoteImage(url: url, contentMode: .fill, maxPixelSize: size * 3) {
                    initialsTile
                }
            } else {
                initialsTile
            }
        }
        .frame(width: size, height: size)
        .clipShape(shape)
        .overlay(shape.strokeBorder(Color.yard.line, lineWidth: 0.5))
        .overlay(alignment: .bottomTrailing) {
            if verified {
                YardGlyphView(glyph: iconSet == .yard ? .icon(.sealCheckFill) : .symbol("checkmark.seal.fill"), size: max(12, size * 0.34))
                    .font(.system(size: max(10, size * 0.3)))
                    .foregroundStyle(Color.yard.violet)
                    .background(Circle().fill(Color.yard.bg).padding(1))
                    .offset(x: size * 0.08, y: size * 0.08)
                    .accessibilityLabel(Text("Verified"))
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(name.isEmpty ? "Brand" : name))
        .task(id: lookupKey) {
            guard logoURL == nil, let brandId else { return }
            await BrandLogoDirectory.shared.want(brandId)
        }
    }

    /// Re-runs the directory lookup only when there is something to look up.
    private var lookupKey: String {
        logoURL == nil ? (brandId ?? "") : ""
    }

    private var initialsText: String {
        if let initials {
            let trimmed = initials.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { return String(trimmed.prefix(3)).uppercased() }
        }
        return BrandCard.monogram(for: name)
    }

    private var initialsTile: some View {
        ZStack {
            Color.yard.logoTile
            Text(initialsText)
                .font(.system(size: size * 0.38, weight: .black).width(.compressed))
                .foregroundStyle(Color.yard.acid)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .padding(.horizontal, size * 0.08)
        }
    }
}

#Preview("BrandLogo — dark") {
    HStack(spacing: 16) {
        BrandLogo(name: "Acme Studio", size: 56, verified: true)
        BrandLogo(name: "Lagos Thread")
        BrandLogo(name: "Ø", size: 32)
        BrandLogo(name: "Tiny", size: 24)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Color.yard.bg)
    .preferredColorScheme(.dark)
}

#Preview("BrandLogo — light") {
    BrandLogo(name: "Acme Studio", size: 72, verified: true)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.yard.bg)
        .preferredColorScheme(.light)
}
