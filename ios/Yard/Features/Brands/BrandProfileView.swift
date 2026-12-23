import SwiftUI
import UIKit

// A brand's profile (reference 02-brand-profile.jpg; website /brands/{handle}).
//
// Full-bleed hero from the storefront cover (else the first product photo) that stretches on
// pull-down and fades into a blurred copy of itself; huge name, @handle, founding badge and
// place; a wide white Follow pill, a round Message button and a "…" menu (Share, Report); real
// stats only (followers from /api/follows/counts, products from ProductsPage.total, drops when
// the drops list is complete); the story card; then Products / Collections / Drops.
//
// A shop with its own colours (`model.theme`, ShopTheme.swift) is drawn in them: the photo fades
// straight into the page colour (with no photo: a plain block of the button colour), the name and
// everything under it sits on that page in its own text colours, and Follow, the tabs and the
// announcement are filled with the shop's button colour. One without draws exactly as described above.
// Data: BrandProfileModel.

@MainActor
struct BrandProfileView: View {
    let handle: String

    @Environment(SessionStore.self) private var session
    @Environment(FollowStore.self) private var follows
    @Environment(Router.self) private var router
    @Environment(ToastCenter.self) private var toast
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var model: BrandProfileModel
    @State private var tab: BrandProfileTab = .products
    @State private var followBusy = false
    @State private var followTick = 0

    /// The shop's colours, or Yard's. Read from the model: this view hands them to the environment, so
    /// its own `\.yard` would still be its parent's.
    private var yard: YardPalette { model.theme.yard }
    /// Set only for a shop with its own colours.
    private var shop: ShopPalette? { model.theme.palette }

    /// False once the block a coloured shop with no photo starts with is scrolled off the clock.
    @State private var isBlockUnderClock = true

    /// What the clock sits on when that isn't the page: that block.
    private var clockColour: ShopHex? {
        guard isBlockUnderClock, model.heroURL == nil, !model.heroPending else { return nil }
        return shop?.main
    }

    private let heroHeight: CGFloat = 470
    private let logoSize: CGFloat = 64
    private let scrollSpace = "brandProfileScroll"

    init(handle: String) {
        self.handle = handle
        self._model = State(initialValue: BrandProfileModel(handle: handle))
    }

    /// Previews only.
    init(previewModel: BrandProfileModel) {
        self.handle = previewModel.handle
        self._model = State(initialValue: previewModel)
    }

    var body: some View {
        ZStack(alignment: .top) {
            yard.bg.ignoresSafeArea()
            content
                .yardCrossfade(model.phase)
            topBar
        }
        .shopColours(model.theme)
        .shopStatusBar(shop, top: clockColour)
        .toolbar(.hidden, for: .navigationBar)
        .activityScreen(.brand)
        .task {
            if model.storefront == nil { await model.load(follows: follows) }
        }
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .loading:
            loadingView
        case .notFound(let message):
            EmptyState(
                title: "Brand not found",
                message: message.isEmpty ? "That brand isn't on Yard." : message,
                systemImage: "storefront",
                actionTitle: "Browse brands"
            ) {
                router.push(.brandsDirectory)
            }
            .padding(.top, 60)
        case .failed(let message):
            EmptyState.error(message: message) {
                await model.load(follows: follows)
            }
            .padding(.top, 60)
        case .loaded:
            if let brand = model.brand {
                loaded(brand)
            } else {
                loadingView
            }
        }
    }

    // MARK: - Top bar (× and …)

    private var topBar: some View {
        HStack {
            GlassIconButton(systemImage: "xmark", accessibilityLabel: "Close") {
                dismiss()
            }
            Spacer()
            if let brand = model.brand {
                Menu {
                    Button {
                        share(brand)
                    } label: {
                        Label("Share", systemImage: "square.and.arrow.up")
                    }
                    Button {
                        UIPasteboard.general.url = Config.webURL("/brands/\(brand.handle)")
                        toast.show("Link copied", style: .success, systemImage: "link")
                    } label: {
                        Label("Copy link", systemImage: "link")
                    }
                    Divider()
                    Button(role: .destructive) {
                        // POST /api/reports only accepts messages, conversations, posts and places
                        // (no brand subject), so brand reports go to Yard support.
                        openURL(Config.webURL("/support"))
                    } label: {
                        Label("Report brand", systemImage: "flag")
                    }
                } label: {
                    BrandsGlassCircle(systemImage: "ellipsis")
                }
                .accessibilityLabel("More")
            }
        }
        .padding(.horizontal, Spacing.gutter)
        .padding(.top, Spacing.xs)
    }

    private func share(_ brand: StorefrontBrand) {
        let event = ActivityEvent.shareBrand(brand.id)
        YardShareSheet.present(
            url: Config.webURL("/brands/\(brand.handle)"),
            subject: brand.name,
            message: "\(brand.name) on Yard",
            onShared: { ActivityRecorder.shared.record(event) }
        )
    }

    // MARK: - Loaded

    private func loaded(_ brand: StorefrontBrand) -> some View {
        ScrollView {
            VStack(spacing: 0) {
                identity(brand)
                    // On the photo; or, in a shop's own colours, the logo across the edge of its block.
                    .padding(.top, shop == nil ? heroHeight - 150 : BrandHeroBackdrop.blockHeight - logoSize / 2)
                    .padding(.bottom, 64)
                    .frame(maxWidth: .infinity)
                    .background(alignment: .top) {
                        BrandHeroBackdrop(
                            url: model.heroURL,
                            pending: model.heroPending,
                            heroHeight: heroHeight,
                            scrollSpace: scrollSpace,
                            isBlockUnderClock: $isBlockUnderClock
                        )
                    }

                sections(brand)
                    .padding(.bottom, Spacing.xxxl)
            }
        }
        .coordinateSpace(name: scrollSpace)
        .ignoresSafeArea(edges: .top)
        .refreshable { await model.load(follows: follows) }
    }

    // MARK: Identity block (on the photo)

    /// The name and numbers: white on the photo, or the shop's own text on its page.
    private var heroInk: Color { shop == nil ? Color.yard.onPhoto : yard.ink }

    /// Quieter words there: white at `opacity`, or the shop's second text.
    private func heroInk2(_ opacity: Double) -> Color {
        shop == nil ? Color.yard.onPhoto.opacity(opacity) : yard.ink2
    }

    /// The soft shadow that lifts white text off a photo; a flat page doesn't need one.
    private var heroShadow: Color { Color.yard.scrim.opacity(shop == nil ? 0.35 : 0) }

    /// A ring of the page around the logo, where it crosses into a coloured shop's photo or block.
    @ViewBuilder
    private var logoRing: some View {
        if shop != nil {
            RoundedRectangle(cornerRadius: BrandLogo.cornerRadius(logoSize) + 4, style: .continuous)
                .fill(yard.bg)
                .padding(-4)
        }
    }

    private func identity(_ brand: StorefrontBrand) -> some View {
        VStack(spacing: Spacing.m) {
            VStack(spacing: Spacing.xs) {
                BrandLogo(name: brand.name, logoURL: brand.logoURL, size: logoSize)
                    .background { logoRing }
                    .shadow(color: heroShadow, radius: 12, y: 2)
                    .padding(.bottom, Spacing.xs)
                    .accessibilityHidden(true)
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(brand.name)
                        .yardDisplay(58)
                        .foregroundStyle(heroInk)
                        .multilineTextAlignment(.center)
                        .lineLimit(2)
                        .minimumScaleFactor(0.5)
                    if brand.verified {
                        Image(systemName: "checkmark.seal.fill")
                            .font(.system(size: 22, weight: .semibold))
                            .foregroundStyle(shop == nil ? heroInk : yard.violet)
                            .accessibilityLabel("Verified brand")
                    }
                }
                .shadow(color: heroShadow, radius: 12, y: 2)

                Text("@\(brand.handle)")
                    .font(.yardCallout)
                    .foregroundStyle(heroInk2(0.72))

                metaLine(brand)
                    .padding(.top, Spacing.xxs)
            }
            .padding(.horizontal, Spacing.gutter)

            actions(brand)
                .padding(.horizontal, Spacing.gutter)

            stats
                .padding(.horizontal, Spacing.gutter)

            if !brand.forSale {
                openingSoon(brand)
                    .padding(.horizontal, Spacing.gutter)
            }

            if let story = model.story {
                storyCard(story)
                    .padding(.horizontal, Spacing.gutter)
            }
        }
    }

    @ViewBuilder
    private func metaLine(_ brand: StorefrontBrand) -> some View {
        let place = BrandsPlace.text(city: brand.city, country: brand.country)
        let category = BrandsCategory.firstName(in: brand.categories)
        HStack(spacing: Spacing.s) {
            if brand.foundingBadge {
                BrandsFoundingBadge(onPhoto: shop == nil)
            }
            if !place.isEmpty {
                Label(place, systemImage: "mappin.and.ellipse")
                    .labelStyle(BrandsCompactLabelStyle())
            }
            if let category {
                Label(category, systemImage: "tag")
                    .labelStyle(BrandsCompactLabelStyle())
            }
        }
        .font(.yardCaption)
        .foregroundStyle(heroInk2(0.8))
        .lineLimit(1)
        .minimumScaleFactor(0.8)
    }

    private func actions(_ brand: StorefrontBrand) -> some View {
        let following = follows.isFollowing(brand.id)
        return HStack(spacing: Spacing.m) {
            Button {
                toggleFollow(brand)
            } label: {
                HStack(spacing: Spacing.s) {
                    if followBusy {
                        ProgressView().tint(shop == nil ? yard.onPhotoInk : (following ? yard.ink : yard.onAcid))
                    } else if following {
                        Image(systemName: "checkmark")
                            .font(.system(size: 15, weight: .bold))
                            .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.scale(scale: 0.4).combined(with: .opacity))
                    }
                    Text(following ? "Following" : "Follow")
                        .font(.yardBodyEmphasis)
                }
                .foregroundStyle(followInk(following))
                .frame(maxWidth: .infinity)
                .frame(height: 54)
                .background { followPill(following) }
                .contentShape(Capsule())
            }
            .buttonStyle(PressableButtonStyle(scale: Motion.pressScale))
            .disabled(followBusy)
            .sensoryFeedback(.success, trigger: followTick)
            .accessibilityLabel(following ? "Following \(brand.name). Double-tap to unfollow." : "Follow \(brand.name)")
            .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: following)

            Button {
                guard session.isSignedIn else {
                    router.present(.signIn)
                    return
                }
                router.push(.messageBrand(brandId: brand.id))
            } label: {
                Image(systemName: "bubble.left.and.bubble.right.fill")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(heroInk)
                    .frame(width: 54, height: 54)
                    .background { messageCircle }
                    .contentShape(Circle())
            }
            .buttonStyle(PressableButtonStyle(scale: Motion.pressScale))
            .accessibilityLabel("Message \(brand.name)")
        }
    }

    private func followInk(_ following: Bool) -> Color {
        guard shop != nil else { return following ? yard.onPhoto : yard.onPhotoInk }
        return following ? yard.ink : yard.onAcid
    }

    @ViewBuilder
    private func followPill(_ following: Bool) -> some View {
        if shop != nil {
            if following {
                Capsule().fill(yard.surface2)
                    .overlay(Capsule().strokeBorder(yard.line, lineWidth: 1))
            } else {
                Capsule().fill(yard.acid)
                    .shopButtonEdge(Capsule())
            }
        } else if following {
            // Following: the pill turns to dark glass so the photo shows through.
            Color.clear.yardGlass(Capsule(), onPhoto: true)
        } else {
            Capsule().fill(Color.yard.onPhoto)
        }
    }

    @ViewBuilder
    private var messageCircle: some View {
        if shop != nil {
            Circle().fill(yard.surface2)
                .overlay(Circle().strokeBorder(yard.line, lineWidth: 1))
        } else {
            Color.clear.yardGlass(Circle(), onPhoto: true)
        }
    }

    private func toggleFollow(_ brand: StorefrontBrand) {
        guard !followBusy else { return }
        followBusy = true
        Task { @MainActor in
            let result = await BrandsFollow.toggle(brandId: brand.id, brandName: brand.name, session: session, follows: follows, router: router, toast: toast)
            if let result {
                model.apply(result)
                followTick += 1
            }
            followBusy = false
        }
    }

    // MARK: Stats (real numbers only)

    private struct Stat: Identifiable {
        let id: String
        let value: Int
        let label: String
    }

    private var statItems: [Stat] {
        var items: [Stat] = []
        if let followers = model.followers {
            items.append(Stat(id: "followers", value: followers, label: followers == 1 ? "Follower" : "Followers"))
        }
        if let total = model.productsTotal {
            items.append(Stat(id: "products", value: total, label: total == 1 ? "Product" : "Products"))
        }
        if let drops = model.dropsCount, drops > 0 {
            items.append(Stat(id: "drops", value: drops, label: drops == 1 ? "Drop" : "Drops"))
        }
        return items
    }

    @ViewBuilder
    private var stats: some View {
        let items = statItems
        if !items.isEmpty {
            HStack(spacing: 0) {
                ForEach(items) { item in
                    VStack(spacing: 2) {
                        Text(Formatters.count(item.value))
                            .font(.yardNumber(28))
                            .foregroundStyle(heroInk)
                            .yardNumericTransition(Double(item.value))
                        Text(item.label)
                            .font(.yardCaption)
                            .foregroundStyle(heroInk2(0.68))
                    }
                    .frame(maxWidth: .infinity)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(item.label), \(Formatters.grouped(item.value))")
                }
            }
            .padding(.vertical, Spacing.xs)
            .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: model.followers)
        }
    }

    // MARK: Opening soon

    private func openingSoon(_ brand: StorefrontBrand) -> some View {
        let following = follows.isFollowing(brand.id)
        return HStack(alignment: .center, spacing: Spacing.m) {
            Image(systemName: "bell.badge")
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(yard.onAcid)
                .frame(width: 40, height: 40)
                .background(Circle().fill(yard.acid).shopButtonEdge(Circle()))
            VStack(alignment: .leading, spacing: 2) {
                Text("Opening soon on Yard")
                    .font(.yardBodyEmphasis)
                    .foregroundStyle(heroInk)
                Text(following ? "You'll hear the day they open." : "Pieces aren't for sale yet. Get notified the day they open.")
                    .font(.yardCaption)
                    .foregroundStyle(heroInk2(0.72))
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            if !following {
                Button {
                    toggleFollow(brand)
                } label: {
                    Text("Notify me")
                        .font(.yardCaptionEmphasis)
                        .foregroundStyle(yard.onAcid)
                        .padding(.horizontal, Spacing.m)
                        .frame(height: 34)
                        .background(Capsule().fill(yard.acid).shopButtonEdge(Capsule()))
                }
                .buttonStyle(PressableButtonStyle())
                .disabled(followBusy)
            }
        }
        .padding(Spacing.m)
        .brandHeroCard()
    }

    // MARK: Story card

    private func storyCard(_ story: String) -> some View {
        BrandStoryCard(text: story)
    }

    // MARK: - Sections

    private func sections(_ brand: StorefrontBrand) -> some View {
        VStack(alignment: .leading, spacing: Spacing.l) {
            if let announcement = model.storefront?.storefront?.config.announcement, !announcement.text.isEmpty {
                announcementRow(announcement)
                    .padding(.horizontal, Spacing.gutter)
            }

            SegmentedPill(selection: $tab, options: BrandProfileTab.allCases) { $0.title }
                .padding(.horizontal, Spacing.gutter)

            switch tab {
            case .products:
                productsSection(brand)
            case .collections:
                collectionsSection(brand)
            case .drops:
                dropsSection(brand)
            }
        }
        .padding(.top, Spacing.xs)
    }

    private func announcementRow(_ announcement: StorefrontConfig.Announcement) -> some View {
        // An empty href is no link: no chevron, not tappable.
        let hasLink: Bool = !(announcement.href ?? "").trimmingCharacters(in: .whitespaces).isEmpty
        return Button {
            guard hasLink, let href = announcement.href else { return }
            if let route = Route(path: href) {
                router.push(route)
            } else if let url = Config.url(for: href) {
                openURL(url)
            }
        } label: {
            HStack(spacing: Spacing.s) {
                Image(systemName: "megaphone.fill")
                    .foregroundStyle(shop == nil ? yard.violet : yard.onAcid)
                Text(announcement.text)
                    .font(.yardCallout)
                    .foregroundStyle(shop == nil ? yard.ink : yard.onAcid)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                if hasLink {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(shop == nil ? yard.ink3 : yard.onAcid)
                }
            }
            .padding(Spacing.m)
            // On a shop's own colours: a solid bar like its buttons, as on the website.
            .yardCard(background: shop == nil ? yard.surface : yard.acid)
            .shopButtonEdge(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        }
        .buttonStyle(PressableButtonStyle())
        .disabled(!hasLink)
    }

    // MARK: Products

    @ViewBuilder
    private func productsSection(_ brand: StorefrontBrand) -> some View {
        if model.productsLoading && model.products.isEmpty {
            MasonrySkeleton(count: 6)
                .padding(.horizontal, Spacing.gridGap)
        } else if let error = model.productsError, model.products.isEmpty {
            EmptyState.error(message: error) {
                await model.loadProducts(brandId: brand.id)
            }
            .frame(minHeight: 240)
        } else if model.products.isEmpty {
            EmptyState(
                title: brand.forSale ? "No pieces yet" : "Opening soon",
                message: brand.forSale ? "\(brand.name) hasn't listed anything yet. Follow to hear when they do." : "\(brand.name) is setting up. Follow to hear the day they open.",
                systemImage: "hanger"
            )
            .frame(minHeight: 240)
        } else {
            let products: [Product] = model.visibleProducts
            MasonryGrid(products) { product in
                NavigationLink(value: Route.product(slug: product.slug, from: .brand)) {
                    ProductTile(product: product, showsBrand: false)
                }
                .buttonStyle(PressableButtonStyle())
                .onAppear {
                    if product.id == products.last?.id {
                        Task { @MainActor in await model.loadMoreProducts() }
                    }
                }
            }
            .padding(.horizontal, Spacing.gridGap)

            if model.productsLoadingMore {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, Spacing.l)
            } else if model.productsLoadMoreFailed {
                YardButton("Load more", style: .secondary, size: .medium, fullWidth: false) {
                    Task { @MainActor in await model.loadMoreProducts() }
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, Spacing.l)
            }
        }
    }

    // MARK: Collections

    @ViewBuilder
    private func collectionsSection(_ brand: StorefrontBrand) -> some View {
        if model.collections.isEmpty {
            EmptyState(
                title: "No collections yet",
                message: "\(brand.name) hasn't published a collection.",
                systemImage: "square.stack"
            )
            .frame(minHeight: 240)
        } else {
            LazyVStack(spacing: Spacing.l) {
                ForEach(model.collections) { collection in
                    NavigationLink(value: Route.collection(brand: brand.handle, handle: collection.handle)) {
                        BrandCollectionCard(collection: collection, fallbackURL: model.heroURL)
                    }
                    .buttonStyle(PressableButtonStyle())
                }
            }
            .padding(.horizontal, Spacing.gutter)
        }
    }

    // MARK: Drops

    @ViewBuilder
    private func dropsSection(_ brand: StorefrontBrand) -> some View {
        let drops = model.visibleDrops
        if model.dropsLoading && drops.isEmpty {
            VStack(spacing: Spacing.m) {
                ForEach(0..<3, id: \.self) { _ in
                    Skeleton(cornerRadius: Radius.card).frame(height: 96)
                }
            }
            .padding(.horizontal, Spacing.gutter)
        } else if let error = model.dropsError, drops.isEmpty {
            EmptyState.error(message: error) {
                await model.loadDrops(brandId: brand.id)
            }
            .frame(minHeight: 240)
        } else if drops.isEmpty {
            EmptyState(
                title: "No drops yet",
                message: "Follow \(brand.name) to hear about their next drop.",
                systemImage: "flame"
            )
            .frame(minHeight: 240)
        } else {
            LazyVStack(spacing: Spacing.m) {
                ForEach(drops) { drop in
                    NavigationLink(value: Route.drop(id: drop.slug.isEmpty ? drop.id : drop.slug)) {
                        BrandDropRow(drop: drop)
                    }
                    .buttonStyle(PressableButtonStyle())
                }
            }
            .padding(.horizontal, Spacing.gutter)
        }
    }

    // MARK: - Loading

    private var loadingView: some View {
        ScrollView {
            VStack(spacing: Spacing.m) {
                Skeleton(cornerRadius: 0)
                    .frame(height: heroHeight)
                Skeleton(cornerRadius: 8).frame(width: 220, height: 40)
                Skeleton(cornerRadius: 6).frame(width: 120, height: 16)
                Skeleton(shape: .capsule)
                    .frame(height: 54)
                    .padding(.horizontal, Spacing.gutter)
                Skeleton(cornerRadius: Radius.card)
                    .frame(height: 80)
                    .padding(.horizontal, Spacing.gutter)
            }
        }
        .scrollDisabled(true)
        .ignoresSafeArea(edges: .top)
        .accessibilityLabel("Loading brand")
    }
}

// MARK: - Hero backdrop

/// The sharp cover on top (stretches when pulled down, parallax when scrolled), fading into a
/// blurred copy of itself that fills the identity block, then into the page background. A shop with
/// its own colours has no blurred copy: the cover fades straight into its page, and without a cover
/// it starts with a plain block of its button colour.
@MainActor
struct BrandHeroBackdrop: View {
    /// The block a coloured shop without a photo starts with.
    static let blockHeight: CGFloat = 356
    /// Where the clock is, from the top of the screen.
    private static let clockLevel: CGFloat = 30

    let url: URL?
    /// A piece may still bring a photo.
    let pending: Bool
    let heroHeight: CGFloat
    let scrollSpace: String
    @Binding var isBlockUnderClock: Bool

    @Environment(\.yard) private var yard
    @Environment(\.shopPalette) private var shop

    var body: some View {
        if let shop {
            if url == nil {
                block
            } else {
                onOwnPage(shop)
            }
        } else {
            onBlurredCopy
        }
    }

    // MARK: A shop's own colours

    /// No photo at all: the button colour, flat, with a straight edge and no shade, as in the film (the
    /// clock follows this colour, see `shopStatusBar`). Until the pieces have answered it waits in the
    /// page's quiet shade, so a photo never replaces a flash of colour.
    private var block: some View {
        GeometryReader { geo in
            let place = geo.frame(in: .named(scrollSpace))
            let pull = max(place.minY, 0)
            let colour = pending ? yard.surface2 : yard.acid
            colour
                .frame(width: geo.size.width, height: Self.blockHeight + pull)
                .offset(y: -pull)
                .onChange(of: place.maxY > Self.clockLevel, initial: true) { _, isUnder in
                    isBlockUnderClock = isUnder
                }
        }
        .frame(height: Self.blockHeight)
        .accessibilityHidden(true)
    }

    /// The cover dissolves into the page above the name, so the name and everything under it sits on
    /// the flat page colour. No parallax: the cover would slide under the text.
    private func onOwnPage(_ shop: ShopPalette) -> some View {
        ZStack(alignment: .top) {
            GeometryReader { geo in
                let pull = max(geo.frame(in: .named(scrollSpace)).minY, 0)
                RemoteImage(url: url, maxPixelSize: 1600)
                    .frame(width: geo.size.width, height: heroHeight + pull)
                    .clipped()
                    .mask {
                        LinearGradient(
                            stops: [
                                Gradient.Stop(color: Color.yard.scrim, location: 0),
                                Gradient.Stop(color: Color.yard.scrim, location: 0.58),
                                Gradient.Stop(color: Color.yard.scrim.opacity(0), location: 0.82),
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    }
                    .offset(y: -pull)
            }
            .frame(height: heroHeight)

            // Lightens or darkens the very top the way the page does, so the clock and battery read.
            let shade = shop.tone == .light ? Color.yard.onPhoto : Color.yard.scrim
            LinearGradient(colors: [shade.opacity(0.45), shade.opacity(0)], startPoint: .top, endPoint: .bottom)
                .frame(height: 110)
                .allowsHitTesting(false)
        }
        .accessibilityHidden(true)
    }

    // MARK: Yard's own look

    private var onBlurredCopy: some View {
        ZStack(alignment: .top) {
            // Blurred fill behind the whole identity block.
            Group {
                if url != nil {
                    Color.yard.scrim
                        .overlay {
                            RemoteImage(url: url, maxPixelSize: 300)
                                .blur(radius: 48, opaque: true)
                                .scaleEffect(1.4)
                        }
                        .overlay(Color.yard.scrim.opacity(0.38))
                } else {
                    LinearGradient(
                        colors: [Color.yard.purple, Color.yard.scrim.opacity(0.92)],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                }
            }
            .clipped()

            // Sharp, stretchy hero.
            GeometryReader { geo in
                let minY = geo.frame(in: .named(scrollSpace)).minY
                let pull = max(minY, 0)
                let offset = minY > 0 ? -minY : -minY * 0.35
                Group {
                    if url != nil {
                        RemoteImage(url: url, maxPixelSize: 1600)
                    } else {
                        Color.clear
                    }
                }
                .frame(width: geo.size.width, height: heroHeight + pull)
                .clipped()
                .mask {
                    LinearGradient(
                        stops: [
                            Gradient.Stop(color: Color.yard.scrim, location: 0),
                            Gradient.Stop(color: Color.yard.scrim, location: 0.55),
                            Gradient.Stop(color: Color.yard.scrim.opacity(0), location: 1),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                }
                .offset(y: offset)
            }
            .frame(height: heroHeight)

            // Top scrim so the glass buttons and status bar read on bright photos.
            LinearGradient(colors: [Color.yard.scrim.opacity(0.35), Color.yard.scrim.opacity(0)], startPoint: .top, endPoint: .bottom)
                .frame(height: 140)
                .allowsHitTesting(false)
        }
        .overlay(alignment: .bottom) {
            // Fade into the page background (light or dark).
            LinearGradient(colors: [Color.yard.bg.opacity(0), Color.yard.bg], startPoint: .top, endPoint: .bottom)
                .frame(height: 56)
                .allowsHitTesting(false)
        }
        .accessibilityHidden(true)
    }
}

// MARK: - Story card

/// The brand's story in a frosted card on the photo; long stories expand on tap.
@MainActor
struct BrandStoryCard: View {
    let text: String
    @State private var expanded = false
    @Environment(\.yard) private var yard
    @Environment(\.shopPalette) private var shop

    private var isLong: Bool { text.count > 180 }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Text(text)
                .font(.yardCallout)
                .foregroundStyle(shop == nil ? yard.onPhoto : yard.ink)
                .lineLimit(expanded ? nil : 4)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            if isLong {
                Button(expanded ? "Show less" : "Read more") {
                    withAnimation(Motion.spring) { expanded.toggle() }
                }
                .font(.yardCaptionEmphasis)
                .foregroundStyle(shop == nil ? yard.onPhoto.opacity(0.75) : yard.violet)
            }
        }
        .padding(Spacing.l)
        .brandHeroCard()
    }
}

/// A card in the identity block: white at 10% on the photo, or the shop's own card on its page.
private struct BrandHeroCardModifier: ViewModifier {
    @Environment(\.yard) private var yard
    @Environment(\.shopPalette) private var shop

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
        content
            .background(shape.fill(shop == nil ? yard.onPhoto.opacity(0.1) : yard.surface))
            .overlay(shape.strokeBorder(shop == nil ? yard.onPhoto.opacity(0.18) : yard.line, lineWidth: 1))
    }
}

private extension View {
    func brandHeroCard() -> some View { modifier(BrandHeroCardModifier()) }
}

// MARK: - Collection card

@MainActor
struct BrandCollectionCard: View {
    let collection: StorefrontCollection
    let fallbackURL: URL?
    @Environment(\.yard) private var yard

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            yard.surface2
                .aspectRatio(16.0 / 10.0, contentMode: .fit)
                .overlay {
                    if let url = collection.imageURL ?? fallbackURL {
                        RemoteImage(url: url, maxPixelSize: 1000)
                    }
                }
                .overlay(alignment: .bottomLeading) {
                    Text(collection.name)
                        .yardDisplay(30)
                        .foregroundStyle(Color.yard.onPhoto)
                        .lineLimit(2)
                        .padding(Spacing.l)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            LinearGradient(colors: [Color.yard.scrim.opacity(0), Color.yard.scrim.opacity(0.6)], startPoint: .top, endPoint: .bottom)
                        )
                }
                .clipShape(.yardImage)

            HStack(alignment: .firstTextBaseline) {
                if !collection.description.isEmpty {
                    Text(collection.description)
                        .font(.yardCaption)
                        .foregroundStyle(yard.ink2)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
                Spacer(minLength: Spacing.s)
                let count = collection.productIds.count
                Text("\(count) \(count == 1 ? "piece" : "pieces")")
                    .font(.yardCaptionEmphasis)
                    .foregroundStyle(yard.ink3)
            }
            .padding(.horizontal, Spacing.xxs)
        }
    }
}

// MARK: - Drop row

@MainActor
struct BrandDropRow: View {
    let drop: Drop
    @Environment(\.yard) private var yard

    private var statusText: String {
        if drop.isLive {
            if let end = drop.endDate { return "Live now · ends \(Formatters.future(end))" }
            return "Live now"
        }
        if drop.isEnded { return drop.phase == "cancelled" ? "Cancelled" : "Ended" }
        if let start = drop.startDate { return "Starts \(Formatters.future(start))" }
        return "Upcoming"
    }

    var body: some View {
        HStack(spacing: Spacing.m) {
            yard.surface2
                .frame(width: 72, height: 72)
                .overlay {
                    if drop.imageURL != nil {
                        RemoteImage(url: drop.imageURL, maxPixelSize: 300)
                    } else {
                        Image(systemName: "flame.fill")
                            .foregroundStyle(yard.ink3)
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: Radius.small, style: .continuous))

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: Spacing.xs) {
                    if drop.isLive {
                        Tag("Live", style: .acid)
                    }
                    Tag(drop.accessLabel, style: .neutral)
                }
                Text(drop.name)
                    .font(.yardBodyEmphasis)
                    .foregroundStyle(yard.ink)
                    .lineLimit(1)
                Text(statusText)
                    .font(.yardCaption)
                    .foregroundStyle(drop.isLive ? yard.success : yard.ink2)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(yard.ink3)
        }
        .padding(Spacing.m)
        .yardCard(background: yard.surface)
        .opacity(drop.isEnded ? 0.7 : 1)
    }
}

// MARK: - Label style

/// Icon + text tight together (meta line on the photo).
struct BrandsCompactLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 4) {
            configuration.icon
            configuration.title
        }
    }
}

// MARK: - Previews

@MainActor
private enum BrandProfilePreviewData {
    static func model() -> BrandProfileModel {
        let brand = StorefrontBrand(id: "brd_preview", handle: "acme", name: "Acme Studio", city: "Lagos", country: "NG", categories: ["streetwear"], verified: true, foundingBadge: true, forSale: true)
        let version = StorefrontVersion(version: 1, publishedAt: "2026-01-01T00:00:00Z", config: StorefrontConfig(intro: "Heavyweight basics cut in Lagos."))
        let storefront = PublicStorefront(
            brand: brand,
            storefront: version,
            collections: [StorefrontCollection(id: "c1", handle: "core", name: "Core", description: "The pieces we always make.", productIds: ["p1", "p2"])]
        )
        return BrandProfileModel(previewStorefront: storefront, story: "Heavyweight basics cut and sewn in Lagos, in small runs.", products: PreviewFixtures.products, followers: 1240)
    }
}

#Preview("BrandProfileView — dark") {
    NavigationStack { BrandProfileView(previewModel: BrandProfilePreviewData.model()) }
        .yardPreviewEnvironment()
        .preferredColorScheme(.dark)
}

#Preview("BrandProfileView — light") {
    NavigationStack { BrandProfileView(previewModel: BrandProfilePreviewData.model()) }
        .yardPreviewEnvironment()
        .preferredColorScheme(.light)
}

#Preview("BrandProfileView — live (light)") {
    NavigationStack { BrandProfileView(handle: "preview") }
        .yardPreviewEnvironment()
        .preferredColorScheme(.light)
}
