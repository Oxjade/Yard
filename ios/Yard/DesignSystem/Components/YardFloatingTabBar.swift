import SwiftUI

/// The floating tab bar of the Studio and Admin shells, lifted from Studio's bar (itself the shopper
/// `TabPill`'s look): a glass capsule with a 5pt inset, 58×48 icon buttons 6pt apart, 22pt icons and
/// no visible labels, an acid pill that slides to the selected tab with its icon in `onAcid`, `ink`
/// icons elsewhere, and the Bag-style count badge ("99+" above 99, hidden at 0).
///
///   YardFloatingTabBar(tabs: [.home, .orders], selected: tab,
///                      title: { $0.title }, icon: { $0.icon }, selectedIcon: { $0.selectedIcon },
///                      badge: { $0 == .orders ? toShip : 0 }, onSelect: { store.select($0) })
///
/// Each button reads "Title, N" with the selected trait, and shows the Large Content Viewer
/// (icon and title) when pressed at accessibility text sizes.
struct YardFloatingTabBar<Tab: Hashable>: View {
    let tabs: [Tab]
    let selected: Tab
    let title: (Tab) -> String
    let icon: (Tab) -> YardIcon
    /// The filled icon of the selected tab.
    let selectedIcon: (Tab) -> YardIcon
    var badge: (Tab) -> Int
    var onSelect: (Tab) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var namespace

    init(
        tabs: [Tab],
        selected: Tab,
        title: @escaping (Tab) -> String,
        icon: @escaping (Tab) -> YardIcon,
        selectedIcon: @escaping (Tab) -> YardIcon,
        badge: @escaping (Tab) -> Int = { _ in 0 },
        onSelect: @escaping (Tab) -> Void = { _ in }
    ) {
        self.tabs = tabs
        self.selected = selected
        self.title = title
        self.icon = icon
        self.selectedIcon = selectedIcon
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
                YardIconView(isSelected ? selectedIcon(tab) : icon(tab), size: 22)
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
            Label { Text(name) } icon: { icon(tab).image }
        }
    }
}

/// The canvas behind the floating bar, so what scrolls under it dissolves instead of colliding with
/// it: 118pt from the bottom of the screen, clear at its top and solid from 22%. Drawn once per shell,
/// under the bar; it takes no taps.
struct YardTabBarFade: View {
    static let height: CGFloat = 118

    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 0)
            LinearGradient(
                stops: [
                    .init(color: Color.yard.bg.opacity(0), location: 0),
                    .init(color: Color.yard.bg, location: 0.22),
                    .init(color: Color.yard.bg, location: 1),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: Self.height)
        }
        .ignoresSafeArea(.container, edges: .bottom)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
