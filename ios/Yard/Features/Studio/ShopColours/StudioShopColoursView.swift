import SwiftUI
import UIKit

/// Studio › Me › Shop colours (website: the storefront editor's Colours): the shop drawn small, the
/// looks as dots, two colours of the seller's own, and Save. A save changes only the colours, on the
/// live shop straight away. Leaving with an unsaved choice drops it.
@MainActor
struct StudioShopColoursView: View {
    @Environment(StudioStore.self) private var studio
    @Environment(ToastCenter.self) private var toast

    @State private var model: StudioShopColoursModel

    init() {
        _model = State(initialValue: StudioShopColoursModel())
    }

    /// Previews and snapshots only.
    init(previewModel: StudioShopColoursModel) {
        _model = State(initialValue: previewModel)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.xl) {
                if let palette = model.palette {
                    StudioShopPreview(palette: palette, name: shopName, cover: model.cover, pieces: model.pieces)
                        .padding(.horizontal, Spacing.gutter)
                    StudioShopLooksRow(model: model)
                    ownColours(palette)
                        .padding(.horizontal, Spacing.gutter)
                } else if let message = model.loadError {
                    EmptyState.error(message: message) { await model.load(studio: studio) }
                } else {
                    skeleton
                }
            }
            .yardScrollEdgeProbe()
            .padding(.vertical, Spacing.l)
        }
        .scrollIndicators(.hidden)
        .yardScreenBackground()
        .navigationTitle("Shop colours")
        .navigationBarTitleDisplayMode(.inline)
        .yardTopChrome()
        .safeAreaInset(edge: .bottom) {
            if model.palette != nil { saveBar }
        }
        .task { await model.load(studio: studio) }
    }

    private var shopName: String {
        let name = studio.activeBrand?.name ?? ""
        return name.isEmpty ? "Your shop" : name
    }

    // MARK: Their own two colours

    private func ownColours(_ palette: ShopPalette) -> some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            StudioGroup("Your own colours") {
                well("Page", hint: "The colour behind everything in your shop.", selection: pageColour)
                Divider().overlay(Color.yard.line).padding(.leading, Spacing.l)
                well("Buttons", hint: "Shop, Follow and everything shoppers tap.", selection: mainColour)
            }
            .disabled(model.saving)
            if palette.mainEdge != nil {
                Text("Your buttons get an outline so shoppers can see them.")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, Spacing.xs)
            }
        }
    }

    private func well(_ title: String, hint: String, selection: Binding<Color>) -> some View {
        ColorPicker(selection: selection, supportsOpacity: false) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.yardBody)
                    .foregroundStyle(Color.yard.ink)
                Text(hint)
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, Spacing.l)
        .padding(.vertical, Spacing.s)
        .frame(minHeight: 60)
    }

    private var pageColour: Binding<Color> {
        Binding<Color>(
            get: { (model.pair?.page ?? ShopHex.black).color },
            set: { model.mix(page: ShopHex($0), studio: studio) }
        )
    }

    private var mainColour: Binding<Color> {
        Binding<Color>(
            get: { (model.pair?.main ?? ShopHex.white).color },
            set: { model.mix(main: ShopHex($0), studio: studio) }
        )
    }

    // MARK: Save

    private var saveBar: some View {
        YardButton("Save", isLoading: model.saving) {
            save()
        }
        .disabled(!model.isDirty)
        .padding(.horizontal, Spacing.gutter)
        .padding(.top, Spacing.s)
        .padding(.bottom, Spacing.s)
        .studioFlowFooter()
    }

    private func save() {
        Haptics.impact(.medium)
        Task { @MainActor in
            guard let outcome = await model.save(studio: studio) else { return }
            switch outcome {
            case .success(let line):
                Haptics.success()
                toast.show(line, style: .success)
            case .failure(let error):
                Haptics.error()
                toast.show(error)
            }
        }
    }

    // MARK: Loading

    private var skeleton: some View {
        VStack(alignment: .leading, spacing: Spacing.xl) {
            Skeleton(cornerRadius: Radius.card)
                .frame(height: 340)
            HStack(spacing: Spacing.m) {
                ForEach(0..<6, id: \.self) { _ in
                    Skeleton(shape: .circle).frame(width: 40, height: 40)
                }
            }
            Skeleton(cornerRadius: Radius.card)
                .frame(height: 128)
        }
        .padding(.horizontal, Spacing.gutter)
        .accessibilityLabel(Text("Loading"))
    }
}

extension ShopHex {
    /// What the system colour picker answers, as the nearest "#rrggbb" (its wide-gamut colours are
    /// brought inside sRGB).
    init(_ color: Color) {
        var red: CGFloat = 0
        var green: CGFloat = 0
        var blue: CGFloat = 0
        var alpha: CGFloat = 0
        _ = UIColor(color).getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        func byte(_ value: CGFloat) -> UInt32 {
            UInt32((min(max(value, 0), 1) * 255).rounded())
        }
        self.init(rgb: (byte(red) << 16) | (byte(green) << 8) | byte(blue))
    }
}

// MARK: - The shop, small

/// Their shop as shoppers will see it: the photo, the name, the Shop button and two pieces, in the
/// colours being picked. Its own pieces and photo, never samples; missing ones are plain blocks.
@MainActor
struct StudioShopPreview: View {
    let palette: ShopPalette
    let name: String
    let cover: URL?
    let pieces: [StudioProduct]

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let theme = ShopTheme(palette)
        VStack(alignment: .leading, spacing: 0) {
            photo(theme.yard)
            HStack(spacing: Spacing.m) {
                Text(name)
                    .yardDisplay(28)
                    .foregroundStyle(theme.yard.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                shopButton(theme.yard)
            }
            .padding(.horizontal, Spacing.m)
            .padding(.top, Spacing.s)
            HStack(alignment: .top, spacing: Spacing.s) {
                ForEach(0..<2, id: \.self) { index in
                    piece(index < pieces.count ? pieces[index] : nil, theme.yard)
                }
            }
            .padding(Spacing.m)
        }
        .background(theme.yard.bg)
        .clipShape(.yardCard)
        .shopColours(theme)
        // On Studio's own page: a hairline, so a shop the same colour still has an edge.
        .overlay(RoundedRectangle.yardCard.strokeBorder(Color.yard.line, lineWidth: 1))
        .animation(Motion.resolved(Motion.crossfade, reduceMotion: reduceMotion), value: palette)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("\(name) in these colours"))
    }

    private func photo(_ yard: YardPalette) -> some View {
        ZStack(alignment: .bottom) {
            yard.acid
            if let url = cover ?? pieces.first?.imageURL {
                RemoteImage(url: url, maxPixelSize: 1000) { yard.acid }
                LinearGradient(colors: [yard.bg.opacity(0), yard.bg], startPoint: .top, endPoint: .bottom)
                    .frame(height: 44)
            }
        }
        .frame(height: 140)
        .frame(maxWidth: .infinity)
        .clipped()
    }

    private func shopButton(_ yard: YardPalette) -> some View {
        Text("Shop")
            .font(.yardCaptionEmphasis)
            .foregroundStyle(yard.onAcid)
            .padding(.horizontal, 18)
            .padding(.vertical, 10)
            .background(yard.acid, in: Capsule())
            .shopButtonEdge(Capsule())
    }

    private func piece(_ product: StudioProduct?, _ yard: YardPalette) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            yard.surface2
                .aspectRatio(1.3, contentMode: .fit)
                .overlay {
                    if let url = product?.imageURL {
                        RemoteImage(url: url, maxPixelSize: 500) { yard.surface2 }
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                .padding(.bottom, Spacing.xs)
            if let product {
                Text(product.title)
                    .font(.yardCaptionEmphasis)
                    .foregroundStyle(yard.ink)
                    .lineLimit(1)
                Text(product.price)
                    .font(.yardCaption)
                    .monospacedDigit()
                    .foregroundStyle(yard.ink2)
                    .lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity)
    }
}

// MARK: - The looks

/// The looks in a row, the seller's own mix first: the outer ring is the buttons, the centre is the
/// page. The picked one is bigger, with a ring around it and its name under it, and stays in the middle.
@MainActor
private struct StudioShopLooksRow: View {
    let model: StudioShopColoursModel

    @Environment(StudioStore.self) private var studio
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let picked = model.pickedDot
        ScrollViewReader { proxy in
            ScrollView(.horizontal) {
                HStack(alignment: .top, spacing: 0) {
                    ForEach(model.dots) { dot in
                        Button {
                            withAnimation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion)) { model.pick(dot, studio: studio) }
                        } label: {
                            StudioShopLookDot(name: dot.name, palette: dot.palette, isPicked: dot.id == picked)
                        }
                        .buttonStyle(.plain)
                        .id(dot.id)
                        .accessibilityLabel(Text(dot.name))
                        .accessibilityAddTraits(dot.id == picked ? .isSelected : [])
                    }
                }
                .padding(.horizontal, Spacing.gutter)
            }
            .scrollIndicators(.hidden)
            .onAppear {
                if let picked { proxy.scrollTo(picked, anchor: .center) }
            }
            .onChange(of: picked) { _, id in
                guard let id else { return }
                withAnimation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion)) {
                    proxy.scrollTo(id, anchor: .center)
                }
            }
        }
        .disabled(model.saving)
        .sensoryFeedback(.selection, trigger: picked)
    }
}

@MainActor
private struct StudioShopLookDot: View {
    let name: String
    let palette: ShopPalette
    let isPicked: Bool

    private static let ring: CGFloat = 70

    var body: some View {
        let size: CGFloat = isPicked ? 52 : 40
        VStack(spacing: Spacing.xs) {
            ZStack {
                Circle()
                    .strokeBorder(Color.yard.ink, lineWidth: 1.5)
                    .frame(width: Self.ring, height: Self.ring)
                    .scaleEffect(isPicked ? 1 : 0.8)
                    .opacity(isPicked ? 1 : 0)
                Circle()
                    .fill(palette.main.color)
                    // A hairline, so a black or white dot still shows on Studio's page.
                    .overlay(Circle().strokeBorder(Color.yard.ink.opacity(0.22), lineWidth: 1))
                    .overlay {
                        Circle()
                            .fill(palette.page.color)
                            .overlay {
                                if let edge = palette.mainEdge {
                                    Circle().strokeBorder(edge.color, lineWidth: 1)
                                }
                            }
                            .frame(width: size / 2, height: size / 2)
                    }
                    .frame(width: size, height: size)
            }
            .frame(height: Self.ring)
            Text(name)
                .font(.yardCaptionEmphasis)
                .foregroundStyle(Color.yard.ink)
                .lineLimit(1)
                .fixedSize()
                .opacity(isPicked ? 1 : 0)
        }
        .frame(width: isPicked ? 84 : 52)
        .contentShape(Rectangle())
    }
}

// MARK: - Previews

@MainActor
private func shopColoursPreviewModel() -> StudioShopColoursModel {
    func look(_ id: String, _ name: String, _ page: UInt32, _ main: UInt32) -> StudioShopLook {
        let colours = ShopColours(page: ShopHex(rgb: page), main: ShopHex(rgb: main))
        return StudioShopLook(id: id, name: name, accent: "violet", colours: colours, palette: ShopPalette.guess(colours))
    }
    let loud = look("loud", "Loud", 0xF5FF00, 0x6D19D9)
    return StudioShopColoursModel(preview: StudioShopColours(
        current: StudioShopColoursNow(accent: loud.accent, colours: loud.colours, palette: loud.palette),
        live: true,
        looks: [loud, look("paper", "Paper", 0xFFFFFF, 0x080808), look("forest", "Forest", 0x10291F, 0xC8FF3D)]
    ))
}

#Preview("Shop colours — dark") {
    NavigationStack { StudioShopColoursView(previewModel: shopColoursPreviewModel()) }
        .environment(StudioStore.preview())
        .yardPreviewEnvironment()
        .preferredColorScheme(.dark)
}

#Preview("Shop colours — light") {
    NavigationStack { StudioShopColoursView(previewModel: shopColoursPreviewModel()) }
        .environment(StudioStore.preview())
        .yardPreviewEnvironment()
        .preferredColorScheme(.light)
}
