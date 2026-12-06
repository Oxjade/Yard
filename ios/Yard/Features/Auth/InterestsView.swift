import SwiftUI

/// The rules and words of Your interests (pure; unit-tested in YardTests/HomeInterestsTests.swift).
/// Mirrored by the Android `InterestsEditing` (InterestsView.kt).
enum InterestsEditing {
    static let title: String = "Your interests"
    static let intro: String = "Pick the categories and looks you shop for. They shape For you and the brands we suggest. Kept on this iPhone."
    static let categoriesTitle: String = "What do you shop for?"
    static let looksTitle: String = "Which vibes feel like you?"

    /// Whether the chips differ from what is saved (order doesn't count).
    static func hasChanges(categories: [String], looks: [String], storedInterests: String, storedLooks: String) -> Bool {
        Set(categories) != Set(AuthOnboarding.split(storedInterests)) || Set(looks) != Set(AuthOnboarding.split(storedLooks))
    }

    /// The toast after Save.
    static func savedMessage(picks: Int) -> String {
        picks > 0 ? "Saved. For you now leads with what you picked." : "Saved. For you shows a bit of everything for now."
    }

    /// The Settings row's value: how many picks are saved.
    static func rowValue(storedInterests: String, storedLooks: String) -> String {
        let count: Int = Set(AuthOnboarding.split(storedInterests)).count + Set(AuthOnboarding.split(storedLooks)).count
        if count == 0 { return "Not set" }
        return count == 1 ? "1 pick" : "\(count) picks"
    }
}

/// You › Settings › Your interests, also opened by "Pick" on Home's "Make For You yours" card: the
/// Welcome flow's first two steps on one page — what you shop for (GET /api/catalog/categories)
/// and the looks — pre-filled with this device's picks. Save writes the same `AuthOnboarding` keys
/// as Welcome; Home's For you then starts over with them. Works signed in or out (the picks live on
/// this device, as on the website).
@MainActor
struct InterestsView: View {
    init() {}

    @Environment(ToastCenter.self) private var toast
    @Environment(\.dismiss) private var dismiss

    @AppStorage(AuthOnboarding.interestsKey) private var storedInterests: String = ""
    @AppStorage(AuthOnboarding.aestheticsKey) private var storedAesthetics: String = ""

    @State private var model: WelcomeModel = WelcomeModel()
    @State private var cats: [String] = []
    @State private var looks: [String] = []
    @State private var didSeed: Bool = false
    @State private var pickTick: Int = 0
    @State private var savedTick: Int = 0

    fileprivate init(model: WelcomeModel) {
        _model = State(initialValue: model)
    }

    private var hasChanges: Bool {
        InterestsEditing.hasChanges(categories: cats, looks: looks, storedInterests: storedInterests, storedLooks: storedAesthetics)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.xl) {
                Text(InterestsEditing.intro)
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                VStack(alignment: .leading, spacing: Spacing.m) {
                    sectionTitle(InterestsEditing.categoriesTitle)
                    WelcomeCategoriesStep(model: model, selection: cats, onToggle: { slug in toggle(slug, in: &cats) })
                }
                VStack(alignment: .leading, spacing: Spacing.m) {
                    sectionTitle(InterestsEditing.looksTitle)
                    WelcomeLooksStep(selection: looks, onToggle: { slug in toggle(slug, in: &looks) })
                }
            }
            .yardScrollEdgeProbe()
            .padding(.horizontal, Spacing.gutter)
            .padding(.top, Spacing.m)
            .padding(.bottom, Spacing.xl)
        }
        .safeAreaInset(edge: .bottom) { saveBar }
        .yardScreenBackground()
        .navigationTitle(InterestsEditing.title)
        .navigationBarTitleDisplayMode(.inline)
        .yardTopChrome()
        .sensoryFeedback(.selection, trigger: pickTick)
        .sensoryFeedback(.success, trigger: savedTick)
        .onAppear(perform: seed)
        .task {
            if !model.categoriesLoaded { await model.loadCategories() }
        }
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title)
            .yardDisplay(28)
            .foregroundStyle(Color.yard.ink)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
    }

    private var saveBar: some View {
        WelcomeBarChrome {
            YardButton("Save") { save() }
                .disabled(!hasChanges)
        }
    }

    // MARK: Actions

    private func seed() {
        guard !didSeed else { return }
        didSeed = true
        cats = AuthOnboarding.split(storedInterests)
        looks = AuthOnboarding.split(storedAesthetics)
    }

    private func toggle(_ value: String, in list: inout [String]) {
        if let index = list.firstIndex(of: value) {
            list.remove(at: index)
        } else {
            list.append(value)
        }
        pickTick += 1
    }

    private func save() {
        storedInterests = AuthOnboarding.join(cats)
        storedAesthetics = AuthOnboarding.join(looks)
        savedTick += 1
        toast.show(InterestsEditing.savedMessage(picks: cats.count + looks.count), style: .success)
        dismiss()
    }
}

// MARK: - Previews

#Preview("InterestsView — dark") {
    NavigationStack {
        InterestsView(
            model: WelcomeModel(
                previewCategories: [
                    WelcomeCategory(slug: "tops", name: "Tops"),
                    WelcomeCategory(slug: "outerwear", name: "Outerwear"),
                    WelcomeCategory(slug: "bottoms", name: "Bottoms"),
                    WelcomeCategory(slug: "accessories", name: "Accessories"),
                ],
                suggestions: nil
            )
        )
    }
    .yardPreviewEnvironment()
    .preferredColorScheme(.dark)
}

#Preview("InterestsView — light") {
    NavigationStack {
        InterestsView(model: WelcomeModel(previewCategories: [WelcomeCategory(slug: "tops", name: "Tops")], suggestions: nil))
    }
    .yardPreviewEnvironment(signedIn: false)
    .preferredColorScheme(.light)
}
