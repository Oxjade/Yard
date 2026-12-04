import SwiftUI

/// The floating tab bar of the Studio and Admin shells, lifted from Studio's bar (itself the shopper
/// `TabPill`'s look): a glass capsule with a 5pt inset, 58×48 icon buttons 6pt apart, 19pt icons and
/// no visible labels, an acid pill that slides to the selected tab with its icon in `onAcid`, `ink`
/// icons elsewhere, and the Bag-style count badge ("99+" above 99, hidden at 0).
///
///   YardFloatingTabBar(tabs: [.home, .orders], selected: tab,
///                      title: { $0.title }, image: { $0.systemImage }, selectedImage: { $0.selectedSystemImage },
///                      badge: { $0 == .orders ? toShip : 0 }, onSelect: { store.select($0) })
///
/// Each button reads "Title, N" with the selected trait, and shows the Large Content Viewer
/// (icon and title) when pressed at accessibility text sizes.
struct YardFloatingTabBar<Tab: Hashable>: View {
    let tabs: [Tab]
    let selected: Tab
    let title: (Tab) -> String
    let image: (Tab) -> String
    let selectedImage: (Tab) -> String
    var badge: (Tab) -> Int
    var onSelect: (Tab) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var namespace

    init(
        tabs: [Tab],
        selected: Tab,
        title: @escaping (Tab) -> String,
        image: @escaping (Tab) -> String,
        selectedImage: @escaping (Tab) -> String,
        badge: @escaping (Tab) -> Int = { _ in 0 },
        onSelect: @escaping (Tab) -> Void = { _ in }
    ) {
        self.tabs = tabs
        self.selected = selected
        self.title = title
        self.image = image
        self.selectedImage = selectedImage
        self.badge = badge
        self.onSelect = onSelect
    }

    var body: some View {
        HStack(spacing: 6) {
            ForEach(tabs, id: \.self) { tab in
                tabButton(tab)
            }
        }
        .padding(5)
        .yardGlass(Capsule(), elevation: .floating)
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: selected)
        .sensoryFeedback(.selection, trigger: selected)
    }

    private func tabButton(_ tab: Tab) -> some View {
        let isSelected = selected == tab
        let count = badge(tab)
        let name = title(tab)
        return Button {
            onSelect(tab)
        } label: {
            ZStack(alignment: .topTrailing) {
                Image(systemName: isSelected ? selectedImage(tab) : image(tab))
                    .font(.system(size: 19, weight: isSelected ? .semibold : .regular))
                    .foregroundStyle(isSelected ? Color.yard.onAcid : Color.yard.ink)
                    .frame(width: 58, height: 48)
                    .background {
                        if isSelected {
                            Capsule()
                                .fill(Color.yard.acid)
                                .matchedGeometryEffect(id: "yard-tab-selection", in: namespace)
                        }
                    }
                if count > 0 {
                    // The shopper pill's Bag count badge.
                    Text(count > 99 ? "99+" : "\(count)")
                        .font(.yardMicro)
                        .monospacedDigit()
                        .foregroundStyle(Color.yard.bg)
                        .padding(.horizontal, 5)
                        .frame(minWidth: 18, minHeight: 18)
                        .background(Color.yard.ink, in: Capsule())
                        .offset(x: -6, y: 4)
                        .contentTransition(.numericText())
                        .transition(.scale.combined(with: .opacity))
                }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(count > 0 ? "\(name), \(count)" : name))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityShowsLargeContentViewer {
            Label(name, systemImage: image(tab))
        }
    }
}
