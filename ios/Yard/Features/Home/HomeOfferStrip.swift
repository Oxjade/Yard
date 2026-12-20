import SwiftUI

/// The offer strip at the top of Home's feed: what `HomeOfferRules.visible` allows for this person
/// right now (not dismissed here, not past its end, not a non-sellers offer for someone who
/// already sells). × hides it on this device until an admin edits it (a new id). The link is
/// handled by `HomeView` (`onOpen`), which presents the seller application or the web page.
@MainActor
struct HomeOfferStrip: View {
    let store: HomeOfferStore
    let onOpen: (HomeAnnouncement.Link) -> Void

    init(store: HomeOfferStore, onOpen: @escaping (HomeAnnouncement.Link) -> Void) {
        self.store = store
        self.onOpen = onOpen
    }

    @Environment(SessionStore.self) private var session
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage(HomeOfferRules.dismissedIdKey) private var dismissedId: String = ""

    private var visible: HomeAnnouncement? {
        HomeOfferRules.visible(
            store.announcement,
            dismissedId: dismissedId,
            isSeller: HomeOfferRules.isSeller(sessionLoaded: session.hasLoaded, shopper: session.shopper),
            now: Date()
        )
    }

    var body: some View {
        if let offer = visible {
            OfferStripView(
                message: offer.message,
                linkLabel: offer.link?.label,
                onOpen: {
                    if let link = offer.link { onOpen(link) }
                },
                onDismiss: { dismiss(offer) }
            )
            .transition(.opacity)
        }
    }

    private func dismiss(_ offer: HomeAnnouncement) {
        Haptics.selection()
        withAnimation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion)) {
            dismissedId = offer.id
        }
    }
}

/// The strip's look, without the store (previews): one acid line, edge to edge, with the words,
/// the link (underlined, with an arrow) and ×. On a phone it stays on one line and the words
/// truncate first, so the link stays whole; at accessibility text sizes the words wrap and the
/// link goes under them.
struct OfferStripView: View {
    let message: String
    /// Nil: the words alone, nothing to tap but ×.
    let linkLabel: String?
    var onOpen: () -> Void
    var onDismiss: () -> Void

    init(message: String, linkLabel: String?, onOpen: @escaping () -> Void, onDismiss: @escaping () -> Void) {
        self.message = message
        self.linkLabel = linkLabel
        self.onOpen = onOpen
        self.onDismiss = onDismiss
    }

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        HStack(spacing: Spacing.xs) {
            if linkLabel != nil {
                Button(action: onOpen) {
                    words
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            } else {
                words
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .combine)
            }
            Button(action: onDismiss) {
                Image(systemName: "xmark")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Color.yard.onAcid)
                    .frame(width: 32, height: 32)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("Dismiss offer"))
        }
        .padding(.leading, Spacing.gutter)
        .padding(.trailing, Spacing.s)
        .padding(.vertical, Spacing.xxs)
        .frame(maxWidth: .infinity)
        .background(Color.yard.acid)
        .accessibilityElement(children: .contain)
    }

    private var words: some View {
        let large: Bool = dynamicTypeSize.isAccessibilitySize
        let layout: AnyLayout = large
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Spacing.xxs))
            : AnyLayout(HStackLayout(spacing: Spacing.s))
        return layout {
            Text(message)
                .font(.yardCaptionEmphasis)
                .foregroundStyle(Color.yard.onAcid)
                .lineLimit(large ? 3 : 1)
                .truncationMode(.tail)
                .multilineTextAlignment(.leading)
            if let linkLabel {
                HStack(spacing: Spacing.xxs) {
                    Text(linkLabel)
                        .underline()
                    Image(systemName: "arrow.right")
                        .accessibilityHidden(true)
                }
                .font(.yardCaption.weight(.bold))
                .foregroundStyle(Color.yard.onAcid)
                .lineLimit(large ? 2 : 1)
                // On one line the link keeps its full width; the words truncate instead.
                .fixedSize(horizontal: !large, vertical: false)
                .layoutPriority(1)
            }
        }
    }
}

#Preview("Offer strip — dark") {
    OfferStripPreview().preferredColorScheme(.dark)
}

#Preview("Offer strip — light") {
    OfferStripPreview().preferredColorScheme(.light)
}

#Preview("Offer strip — accessibility text") {
    OfferStripPreview()
        .preferredColorScheme(.dark)
        .dynamicTypeSize(.accessibility2)
}

private struct OfferStripPreview: View {
    var body: some View {
        VStack(spacing: Spacing.l) {
            OfferStripView(message: "Your first 3 months on us.", linkLabel: "Start selling now", onOpen: {}, onDismiss: {})
            OfferStripView(message: "Free delivery on every order from independent Lagos brands this weekend only.", linkLabel: "Shop the brands", onOpen: {}, onDismiss: {})
            OfferStripView(message: "Yard is closed for repairs on Sunday morning.", linkLabel: nil, onOpen: {}, onDismiss: {})
            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.yard.bg)
    }
}
