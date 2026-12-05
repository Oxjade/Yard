import SwiftUI
import Observation

// Studio › Me › Add (or Change) payout account, the way a Nigerian banking app does it: pick the
// bank from a searchable list, type the 10-digit account number, the bank confirms the name on the
// account, save. Server: GET /api/studio/payouts/banks, POST /api/studio/payouts/account/lookup,
// PUT /api/studio/payouts/account (owner only; a 403 `fields.reauth` asks for a re-confirmation
// with the same inline panel as the money actions, then the save is retried).

// MARK: - Pure rules (unit-tested)

/// A bank + account number pair: what the bank is asked about (and what was already answered).
struct StudioPayoutLookupKey: Hashable, Sendable {
    let bankCode: String
    let accountNumber: String
}

/// The decisions behind the payout account flow: digits, grouping, when to ask the bank, what an
/// error means, when Save is allowed, who may change the account, the cooldown copy.
enum StudioPayoutAccountLogic {
    /// A NUBAN (Nigerian bank account number) has 10 digits.
    static let accountNumberLength = 10
    /// The shortest account name the server takes.
    static let minNameLength = 2
    /// Wait this long after the 10th digit before asking the bank (cancelled if it changes).
    static let lookupDebounceNanos: UInt64 = 300_000_000
    /// Shown in the flow before saving.
    static let cooldownExplainer = "To keep your money safe, payout requests pause for 24 hours after the payout account changes."

    /// ASCII digits only, at most 10 ("0123-456 789" → "0123456789"). Pasted text works too.
    static func digits(_ text: String) -> String {
        String(text.filter { $0.isASCII && $0.isNumber }.prefix(accountNumberLength))
    }

    /// "0123456789" → "0123 456 789" (4-3-3, as banking apps show a NUBAN); partial input groups
    /// as it grows ("01234" → "0123 4").
    static func grouped(_ digits: String) -> String {
        var out = ""
        for (index, character) in digits.enumerated() {
            if index == 4 || index == 7 { out.append(" ") }
            out.append(character)
        }
        return out
    }

    /// Exactly 10 ASCII digits.
    static func isComplete(_ digits: String) -> Bool {
        digits.count == accountNumberLength && digits.allSatisfy { $0.isASCII && $0.isNumber }
    }

    /// Ask the bank only with a bank chosen, all 10 digits in, checks available, and a pair that
    /// wasn't answered already (the lookup is rate limited: 10 per 10 minutes, 30 a day).
    static func shouldLookUp(bankCode: String?, digits: String, lookupAvailable: Bool, checked: Set<StudioPayoutLookupKey>) -> Bool {
        guard lookupAvailable, let bankCode, !bankCode.isEmpty, isComplete(digits) else { return false }
        return !checked.contains(StudioPayoutLookupKey(bankCode: bankCode, accountNumber: digits))
    }

    /// What a failed lookup means for the screen.
    enum LookupFailure: Equatable {
        /// The bank (or the server) said no for this pair: show it under the number, don't ask again.
        case invalid(String)
        /// This deployment can't ask banks for names (409): type the name instead.
        case unavailable
        /// Couldn't ask right now (offline, 5xx, too many checks): show it with Try again.
        case retry(String)
        /// The check was cancelled (the number or bank changed): show nothing.
        case cancelled
    }

    static func lookupFailure(_ error: Error) -> LookupFailure {
        guard let api = error as? APIError else { return .retry(APIError.message(for: error)) }
        if api.isCancelled { return .cancelled }
        switch api.status {
        case 400, 422:
            return .invalid(fieldMessage(api) ?? api.message)
        case 403:
            return .invalid(api.message)
        case 404:
            if let message = fieldMessage(api) { return .invalid(message) }
            return .unavailable
        case 409:
            return .unavailable
        default:
            return .retry(api.message)
        }
    }

    /// What a failed save means for the screen.
    enum SaveFailure: Equatable {
        /// 403 `fields.reauth = "required"`: confirm it's you, then the save is retried.
        case reauth(StudioReauthRequest)
        /// A problem with the account number (shown under it).
        case number(String)
        /// A problem with the typed name (shown under it).
        case name(String)
        /// Anything else (the server's sentence).
        case message(String)
        case cancelled
    }

    static func saveFailure(_ error: Error) -> SaveFailure {
        if let request = StudioReauthRequest(error) { return .reauth(request) }
        guard let api = error as? APIError else { return .message(APIError.message(for: error)) }
        if api.isCancelled { return .cancelled }
        if api.status == 400 || api.status == 422 {
            if let message = api.fields["accountNumber"], !message.isEmpty { return .number(message) }
            if let message = api.fields["accountName"], !message.isEmpty { return .name(message) }
        }
        return .message(api.message)
    }

    /// Save needs a bank, 10 digits and a name: the bank's confirmed one when it can be asked,
    /// otherwise a typed one of 2+ characters.
    static func canSave(bankChosen: Bool, digits: String, lookupAvailable: Bool, confirmedName: String?, typedName: String) -> Bool {
        guard bankChosen, isComplete(digits) else { return false }
        if lookupAvailable {
            return !(confirmedName ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        return typedName.trimmingCharacters(in: .whitespacesAndNewlines).count >= minNameLength
    }

    /// Only the brand owner adds or changes the payout account (the server refuses others).
    static func canChangeAccount(role: String?) -> Bool {
        role == "owner"
    }

    /// Banks whose name matches `query` (case and accent blind): names starting with it (or with a
    /// word starting with it) first, then names containing it; a bank code matches exactly.
    static func filter(_ banks: [StudioBank], query: String) -> [StudioBank] {
        let q = fold(query.trimmingCharacters(in: .whitespacesAndNewlines))
        guard !q.isEmpty else { return banks }
        var leading: [StudioBank] = []
        var rest: [StudioBank] = []
        for bank in banks {
            let name = fold(bank.name)
            if name.hasPrefix(q) || name.contains(" " + q) {
                leading.append(bank)
            } else if name.contains(q) || bank.code == q {
                rest.append(bank)
            }
        }
        return leading + rest
    }

    /// Two letters for a bank's disc: "GTBank" → "GT", "Access Bank" → "AB".
    static func monogram(_ bankName: String) -> String {
        let words = bankName.split(whereSeparator: { !$0.isLetter && !$0.isNumber })
        guard let first = words.first else { return "?" }
        if words.count == 1 { return String(first.prefix(2)).uppercased() }
        return (String(first.prefix(1)) + String(words[1].prefix(1))).uppercased()
    }

    /// "GTBank •••• 6789".
    static func masked(bankName: String?, last4: String?) -> String {
        let bank = bankName.flatMap { $0.isEmpty ? nil : $0 } ?? "Bank"
        let tail = last4 ?? ""
        return tail.isEmpty ? bank : "\(bank) •••• \(tail)"
    }

    /// The note under a recently changed account, while payout requests are paused (nil after).
    static func cooldownNote(until: Date?, now: Date = Date()) -> String? {
        guard let until, until > now else { return nil }
        return "Payout requests pause for 24 hours after a change. They open again \(Formatters.dateTime(until))."
    }

    private static func fieldMessage(_ error: APIError) -> String? {
        for key in ["accountNumber", "bankCode"] {
            if let message = error.fields[key], !message.isEmpty { return message }
        }
        return nil
    }

    private static func fold(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
    }
}

// MARK: - Service

/// How the flow talks to the server (swapped in tests and previews). Every call runs through
/// `StudioStore.call`, which opens the brand session first.
struct StudioPayoutAccountService {
    var banks: () async throws -> StudioPayoutBanks
    var lookup: (_ bankCode: String, _ accountNumber: String) async throws -> StudioPayoutLookup
    var save: (_ body: StudioPayoutAccountBody) async throws -> StudioPayoutAccount?

    static var live: StudioPayoutAccountService {
        StudioPayoutAccountService(
            banks: { try await StudioAPI.payoutBanks() },
            lookup: { bankCode, accountNumber in try await StudioAPI.lookupPayoutAccount(bankCode: bankCode, accountNumber: accountNumber) },
            save: { body in try await StudioAPI.savePayoutAccount(body) }
        )
    }
}

// MARK: - Model

/// State and actions for the payout account flow.
@Observable
@MainActor
final class StudioPayoutAccountModel {
    enum Step: Int, CaseIterable, Sendable {
        case bank
        case account
    }

    enum Lookup: Equatable {
        case idle
        /// Waiting for the debounce or the bank's answer.
        case checking(bankName: String)
        /// The bank's name on the account.
        case confirmed(StudioPayoutLookup)
        /// The bank said no for this pair (shown under the number).
        case failed(String)
        /// Couldn't ask right now (shown with Try again).
        case retryable(String)
    }

    /// The account being replaced (Change), or nil (Add).
    let existing: StudioPayoutAccount?

    var step: Step = .bank
    var query: String = ""
    /// The name typed when the bank can't be asked.
    var typedName: String = ""
    var nameError: String?

    private(set) var banks: [StudioBank] = []
    private(set) var banksLoading: Bool = false
    private(set) var banksError: String?
    private(set) var country: String = "NG"
    private(set) var currency: String = "NGN"
    /// The bank can be asked for the name (banks `lookup`, and no 409 since).
    private(set) var lookupAvailable: Bool = true
    /// Why the name has to be typed after a lookup answered 409.
    private(set) var lookupUnavailableNote: String?
    private(set) var bank: StudioBank?
    private(set) var digits: String = ""
    private(set) var lookup: Lookup = .idle
    private(set) var saving: Bool = false
    private(set) var saveError: String?
    /// A save waiting for "Confirm it's you".
    private(set) var reauth: StudioReauthRequest?
    /// The saved account (after a successful save).
    private(set) var saved: StudioPayoutAccount?
    private var saveNumberError: String?

    private let service: StudioPayoutAccountService
    private let debounceNanos: UInt64
    @ObservationIgnored private var resolved: [StudioPayoutLookupKey: StudioPayoutLookup] = [:]
    @ObservationIgnored private var rejected: [StudioPayoutLookupKey: String] = [:]
    @ObservationIgnored private var lookupTask: Task<Void, Never>?
    @ObservationIgnored private var lookupGeneration: Int = 0
    @ObservationIgnored private var pendingSave: StudioPayoutAccountBody?

    init(existing: StudioPayoutAccount? = nil, service: StudioPayoutAccountService = .live, debounceNanos: UInt64 = StudioPayoutAccountLogic.lookupDebounceNanos) {
        self.existing = existing
        self.service = service
        self.debounceNanos = debounceNanos
    }

    // MARK: Derived

    var isChange: Bool { existing != nil }
    var filteredBanks: [StudioBank] { StudioPayoutAccountLogic.filter(banks, query: query) }

    var confirmed: StudioPayoutLookup? {
        if case .confirmed(let result) = lookup { return result }
        return nil
    }

    var confirmedName: String? { confirmed?.accountName }

    /// The message under the number field (the bank's "not found", or the save's field error).
    var numberError: String? {
        if case .failed(let message) = lookup { return message }
        return saveNumberError
    }

    var canSave: Bool {
        reauth == nil && StudioPayoutAccountLogic.canSave(
            bankChosen: bank != nil,
            digits: digits,
            lookupAvailable: lookupAvailable,
            confirmedName: confirmedName,
            typedName: typedName
        )
    }

    // MARK: Banks

    func loadBanks(studio: StudioStore) async {
        guard banks.isEmpty, !banksLoading else { return }
        banksLoading = true
        banksError = nil
        defer { banksLoading = false }
        let service = self.service
        do {
            let result = try await studio.call { try await service.banks() }
            country = result.country
            currency = result.currency
            lookupAvailable = result.lookup
            banks = result.banks
            if result.banks.isEmpty {
                banksError = "No banks are available for payouts right now. Try again later."
            }
        } catch {
            if (error as? APIError)?.isCancelled != true {
                banksError = APIError.message(for: error)
            }
        }
    }

    func choose(_ bank: StudioBank, studio: StudioStore) {
        let changed = self.bank?.code != bank.code
        self.bank = bank
        step = .account
        if changed {
            saveError = nil
            saveNumberError = nil
            refreshLookup(studio: studio)
        }
    }

    func back() {
        guard step == .account else { return }
        step = .bank
    }

    // MARK: Account number

    /// Takes what's in the field, keeps 10 digits, re-checks with the bank when needed, and
    /// returns the grouped text to show.
    @discardableResult
    func setNumber(_ text: String, studio: StudioStore) -> String {
        let next = StudioPayoutAccountLogic.digits(text)
        if next != digits {
            digits = next
            saveError = nil
            saveNumberError = nil
            refreshLookup(studio: studio)
        }
        return StudioPayoutAccountLogic.grouped(next)
    }

    /// Cancels any check in flight, then shows a known answer or schedules a new check (after the
    /// debounce) when the pair is complete and new.
    func refreshLookup(studio: StudioStore) {
        cancelLookup()
        guard let bank, StudioPayoutAccountLogic.isComplete(digits) else {
            lookup = .idle
            return
        }
        let key = StudioPayoutLookupKey(bankCode: bank.code, accountNumber: digits)
        if let known = resolved[key] {
            lookup = .confirmed(known)
            return
        }
        if let message = rejected[key] {
            lookup = .failed(message)
            return
        }
        let checked = Set(resolved.keys).union(rejected.keys)
        guard StudioPayoutAccountLogic.shouldLookUp(bankCode: bank.code, digits: digits, lookupAvailable: lookupAvailable, checked: checked) else {
            lookup = .idle
            return
        }
        lookup = .checking(bankName: bank.name)
        let generation = lookupGeneration
        let delay = debounceNanos
        lookupTask = Task { @MainActor [weak self] in
            if delay > 0 {
                try? await Task.sleep(nanoseconds: delay)
            }
            guard !Task.isCancelled, let self else { return }
            await self.performLookup(key, generation: generation, studio: studio)
        }
    }

    /// Try again after a failure that wasn't the bank's "no".
    func retryLookup(studio: StudioStore) {
        refreshLookup(studio: studio)
    }

    /// Cancels the check in flight; its answer, if it still comes, is ignored.
    func cancelLookup() {
        lookupTask?.cancel()
        lookupTask = nil
        lookupGeneration += 1
    }

    /// Waits for the scheduled check (tests).
    func waitForLookup() async {
        if let task = lookupTask {
            await task.value
        }
    }

    private func performLookup(_ key: StudioPayoutLookupKey, generation: Int, studio: StudioStore) async {
        let service = self.service
        do {
            let result = try await studio.call { try await service.lookup(key.bankCode, key.accountNumber) }
            guard generation == lookupGeneration else { return }
            if result.accountName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                lookup = .retryable("Your bank didn't share the name on this account. Try again.")
                return
            }
            resolved[key] = result
            lookup = .confirmed(result)
        } catch {
            guard generation == lookupGeneration else { return }
            switch StudioPayoutAccountLogic.lookupFailure(error) {
            case .invalid(let message):
                rejected[key] = message
                lookup = .failed(message)
            case .unavailable:
                lookupAvailable = false
                lookupUnavailableNote = "Yard can't check names with banks right now. Type the name exactly as your bank shows it."
                lookup = .idle
            case .retry(let message):
                lookup = .retryable(message)
            case .cancelled:
                lookup = .idle
            }
        }
    }

    // MARK: Save

    /// PUT /api/studio/payouts/account. True when saved; on a 403 re-confirmation `reauth` is set
    /// and `retryAfterReauth` sends the same body again.
    func save(studio: StudioStore) async -> Bool {
        guard !saving, canSave, let bank else { return false }
        let name: String
        if lookupAvailable {
            name = confirmedName ?? ""
        } else {
            name = typedName.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let body = StudioPayoutAccountBody(
            country: country,
            currency: currency,
            bankCode: bank.code,
            bankName: bank.name,
            accountNumber: digits,
            accountName: name.isEmpty ? nil : name
        )
        pendingSave = body
        return await send(body, studio: studio)
    }

    /// After "Confirm it's you": the waiting save, again.
    func retryAfterReauth(studio: StudioStore) async -> Bool {
        reauth = nil
        guard let body = pendingSave else { return false }
        return await send(body, studio: studio)
    }

    func dismissReauth() {
        reauth = nil
        pendingSave = nil
    }

    private func send(_ body: StudioPayoutAccountBody, studio: StudioStore) async -> Bool {
        saving = true
        saveError = nil
        nameError = nil
        saveNumberError = nil
        defer { saving = false }
        let service = self.service
        do {
            let account = try await studio.call { try await service.save(body) }
            pendingSave = nil
            saved = account
            studio.bumpData()
            return true
        } catch {
            switch StudioPayoutAccountLogic.saveFailure(error) {
            case .reauth(let request):
                reauth = request
            case .number(let message):
                saveNumberError = message
            case .name(let message):
                nameError = message
            case .message(let message):
                saveError = message
            case .cancelled:
                break
            }
            return false
        }
    }
}

// MARK: - View

/// The full-screen flow (Studio's multi-step pattern, like the short application): close and back
/// buttons, step progress, a big question, the step, and a footer on the screen's own background.
/// 1. Which bank? (search on top, the list below; tapping a bank moves on)
/// 2. What's the account number? (number pad, grouped digits; at 10 digits the bank is asked
///    for the name and it shows in a confirmation card; Save account)
@MainActor
struct StudioPayoutAccountView: View {
    /// Called after a successful save, before the flow closes.
    let onSaved: (StudioPayoutAccount?) -> Void

    @Environment(StudioStore.self) private var studio
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var model: StudioPayoutAccountModel
    @State private var numberText: String = ""
    @FocusState private var focus: Field?

    private enum Field: Hashable { case search, number, name }
    private static let reauthAnchor = "payout-reauth"

    init(existing: StudioPayoutAccount? = nil, service: StudioPayoutAccountService = .live, onSaved: @escaping (StudioPayoutAccount?) -> Void = { _ in }) {
        self.onSaved = onSaved
        _model = State(initialValue: StudioPayoutAccountModel(existing: existing, service: service))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            Group {
                switch model.step {
                case .bank: bankStep
                case .account: accountStep
                }
            }
            .frame(maxHeight: .infinity, alignment: .top)
            .id(model.step)
            .transition(.asymmetric(
                insertion: reduceMotion ? .opacity : .move(edge: .trailing).combined(with: .opacity),
                removal: .opacity
            ))
            if model.step == .account {
                footer
            }
        }
        .animation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion), value: model.step)
        .yardScreenBackground()
        .toolbar(.hidden, for: .navigationBar)
        .task { await model.loadBanks(studio: studio) }
        .onDisappear { model.cancelLookup() }
        .onChange(of: model.typedName) { _, _ in
            model.nameError = nil
        }
        .sensoryFeedback(.success, trigger: model.confirmedName) { _, new in new != nil }
        .sensoryFeedback(.error, trigger: model.numberError) { _, new in new != nil }
    }

    // MARK: Header

    private var header: some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            HStack(spacing: Spacing.s) {
                GlassIconButton(systemImage: "xmark", accessibilityLabel: "Close", size: 40) {
                    Haptics.impact(.light)
                    close()
                }
                if model.step != .bank {
                    GlassIconButton(systemImage: "chevron.left", accessibilityLabel: "Back", size: 40) {
                        Haptics.selection()
                        focus = nil
                        withAnimation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion)) { model.back() }
                    }
                }
                Spacer()
                Text("\(model.step.rawValue + 1) of \(StudioPayoutAccountModel.Step.allCases.count)")
                    .font(.yardCaptionEmphasis)
                    .monospacedDigit()
                    .foregroundStyle(Color.yard.ink2)
            }
            HStack(spacing: 4) {
                ForEach(StudioPayoutAccountModel.Step.allCases, id: \.rawValue) { s in
                    Capsule()
                        .fill(s.rawValue <= model.step.rawValue ? Color.yard.acid : Color.yard.surface2)
                        .frame(height: 5)
                }
            }
            .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: model.step)
            .accessibilityElement()
            .accessibilityLabel(Text("Step \(model.step.rawValue + 1) of \(StudioPayoutAccountModel.Step.allCases.count)"))
        }
        .padding(.horizontal, Spacing.gutter)
        .padding(.top, Spacing.s)
    }

    private func question(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Text(model.isChange ? "Change payout account" : "Payout account")
                .font(.yardMicro)
                .tracking(1.2)
                .textCase(.uppercase)
                .foregroundStyle(Color.yard.studio)
            Text(text)
                .yardDisplay(40)
                .foregroundStyle(Color.yard.ink)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
        }
    }

    // MARK: Step 1: bank

    private var bankStep: some View {
        VStack(alignment: .leading, spacing: Spacing.m) {
            question("Which bank?")
                .padding(.top, Spacing.l)
            searchField
            ScrollView {
                bankList
                    .padding(.bottom, Spacing.xxl)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .padding(.horizontal, Spacing.gutter)
    }

    private var searchField: some View {
        HStack(spacing: Spacing.s) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(Color.yard.ink3)
                .accessibilityHidden(true)
            TextField("Search banks", text: $model.query)
                .font(.yardBody)
                .foregroundStyle(Color.yard.ink)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .focused($focus, equals: .search)
                .accessibilityLabel(Text("Search banks"))
            if !model.query.isEmpty {
                Button {
                    Haptics.selection()
                    model.query = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 17))
                        .foregroundStyle(Color.yard.ink3)
                        .frame(width: 32, height: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("Clear search"))
            }
        }
        .padding(.leading, Spacing.m)
        .padding(.trailing, Spacing.xs)
        .frame(minHeight: 48)
        .background(Color.yard.surface2, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
    }

    @ViewBuilder
    private var bankList: some View {
        if model.banks.isEmpty && model.banksError == nil {
            bankSkeleton
        } else if let error = model.banksError, model.banks.isEmpty {
            EmptyState.error(message: error) { await model.loadBanks(studio: studio) }
        } else {
            let banks = model.filteredBanks
            if banks.isEmpty {
                Text("No bank matches “\(model.query)”.")
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, Spacing.l)
            } else {
                LazyVStack(spacing: 0) {
                    ForEach(banks) { bank in
                        bankRow(bank, showsDivider: bank.id != banks.first?.id)
                    }
                }
                .padding(.vertical, Spacing.xs)
                .yardCard()
            }
        }
    }

    private var bankSkeleton: some View {
        VStack(spacing: 0) {
            ForEach(0..<8, id: \.self) { i in
                HStack(spacing: Spacing.m) {
                    Skeleton(shape: .circle).frame(width: 40, height: 40)
                    Skeleton(cornerRadius: 4).frame(width: CGFloat(110 + (i % 3) * 40), height: 14)
                    Spacer()
                }
                .padding(.horizontal, Spacing.m)
                .frame(height: 60)
            }
        }
        .padding(.vertical, Spacing.xs)
        .yardCard()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Loading banks"))
    }

    private func bankRow(_ bank: StudioBank, showsDivider: Bool) -> some View {
        let selected = model.bank?.code == bank.code
        let current = model.existing?.bankCode == bank.code
        return Button {
            focus = nil
            Haptics.selection()
            withAnimation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion)) {
                model.choose(bank, studio: studio)
            }
        } label: {
            HStack(spacing: Spacing.m) {
                Text(StudioPayoutAccountLogic.monogram(bank.name))
                    .font(.system(size: 14, weight: .black).width(.compressed))
                    .foregroundStyle(Color.yard.ink)
                    .frame(width: 40, height: 40)
                    .background(Color.yard.surface2, in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(bank.name)
                        .font(.yardBody)
                        .foregroundStyle(Color.yard.ink)
                        .multilineTextAlignment(.leading)
                    if current {
                        Text("Current payout bank")
                            .font(.yardCaption)
                            .foregroundStyle(Color.yard.ink3)
                    }
                }
                Spacer(minLength: Spacing.s)
                if selected {
                    Image(systemName: "checkmark")
                        .font(.system(size: 12, weight: .black))
                        .foregroundStyle(Color.yard.onAcid)
                        .frame(width: 26, height: 26)
                        .background(Color.yard.acid, in: Circle())
                        .accessibilityHidden(true)
                } else {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Color.yard.ink3)
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, Spacing.m)
            .padding(.vertical, Spacing.s)
            .frame(minHeight: 60)
            .contentShape(Rectangle())
            .overlay(alignment: .top) {
                if showsDivider {
                    Rectangle()
                        .fill(Color.yard.line)
                        .frame(height: 0.5)
                        .padding(.leading, 64)
                }
            }
        }
        .buttonStyle(PressableButtonStyle(scale: 0.99))
        .accessibilityLabel(Text(current ? "\(bank.name), current payout bank" : bank.name))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    // MARK: Step 2: account number

    private var accountStep: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: Spacing.l) {
                    question("What's the account number?")
                    if let bank = model.bank {
                        bankChip(bank)
                    }
                    numberCard
                    lookupStatus
                    if !model.lookupAvailable {
                        nameField
                    }
                    if let reauth = model.reauth {
                        StudioReauthPanel(request: reauth, message: "Changing where your payouts go needs a fresh confirmation.") {
                            retryAfterReauth()
                        } onCancel: {
                            model.dismissReauth()
                        }
                        .id(Self.reauthAnchor)
                        .transition(.opacity)
                    }
                    if let error = model.saveError {
                        errorLabel(error)
                    }
                    Label(StudioPayoutAccountLogic.cooldownExplainer, systemImage: "lock.shield")
                        .font(.yardCaption)
                        .foregroundStyle(Color.yard.ink3)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, Spacing.gutter)
                .padding(.top, Spacing.l)
                .padding(.bottom, Spacing.xxl)
                .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: model.lookup)
                .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: model.reauth)
                .animation(Motion.resolved(Motion.snappy, reduceMotion: reduceMotion), value: model.lookupAvailable)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: model.reauth) { _, request in
                guard request != nil else { return }
                withAnimation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion)) {
                    proxy.scrollTo(Self.reauthAnchor, anchor: .bottom)
                }
            }
        }
    }

    private func bankChip(_ bank: StudioBank) -> some View {
        Button {
            Haptics.selection()
            focus = nil
            withAnimation(Motion.resolved(Motion.spring, reduceMotion: reduceMotion)) { model.back() }
        } label: {
            HStack(spacing: Spacing.s) {
                Text(StudioPayoutAccountLogic.monogram(bank.name))
                    .font(.system(size: 11, weight: .black).width(.compressed))
                    .foregroundStyle(Color.yard.onAcid)
                    .frame(width: 28, height: 28)
                    .background(Color.yard.acid, in: Circle())
                Text(bank.name)
                    .font(.yardCallout.weight(.semibold))
                    .foregroundStyle(Color.yard.ink)
                    .lineLimit(1)
                Image(systemName: "chevron.down")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(Color.yard.ink3)
            }
            .padding(.leading, Spacing.xs)
            .padding(.trailing, Spacing.m)
            .frame(minHeight: 36)
            .background(Color.yard.surface2, in: Capsule())
        }
        .buttonStyle(PressableButtonStyle(scale: Motion.pressScale))
        .accessibilityLabel(Text("Bank: \(bank.name)"))
        .accessibilityHint(Text("Choose another bank"))
    }

    private var numberCard: some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            Text("Account number")
                .font(.yardCaptionEmphasis)
                .foregroundStyle(Color.yard.ink2)
                .accessibilityHidden(true)
            TextField("0000 000 000", text: $numberText)
                .font(.system(.largeTitle, design: .default, weight: .bold).monospacedDigit())
                .foregroundStyle(Color.yard.ink)
                .keyboardType(.numberPad)
                .autocorrectionDisabled()
                .focused($focus, equals: .number)
                .accessibilityLabel(Text("Account number"))
                .accessibilityHint(Text("10 digits"))
                .onChange(of: numberText) { _, new in
                    let grouped = model.setNumber(new, studio: studio)
                    if grouped != new { numberText = grouped }
                }
            HStack {
                Text("10-digit NUBAN")
                Spacer()
                Text("\(model.digits.count)/\(StudioPayoutAccountLogic.accountNumberLength)")
                    .monospacedDigit()
            }
            .font(.yardCaption)
            .foregroundStyle(Color.yard.ink3)
            .accessibilityHidden(true)
        }
        .padding(Spacing.l)
        .yardCard()
        .overlay(
            RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                .strokeBorder(model.numberError != nil ? Color.yard.danger : Color.clear, lineWidth: 1.5)
        )
        .onAppear {
            if numberText != StudioPayoutAccountLogic.grouped(model.digits) {
                numberText = StudioPayoutAccountLogic.grouped(model.digits)
            }
            if !StudioPayoutAccountLogic.isComplete(model.digits) {
                focus = .number
            }
        }
    }

    @ViewBuilder
    private var lookupStatus: some View {
        switch model.lookup {
        case .idle:
            if let error = model.numberError {
                errorLabel(error)
            }
        case .checking(let bankName):
            HStack(spacing: Spacing.s) {
                ProgressView()
                    .controlSize(.small)
                    .tint(Color.yard.ink2)
                Text("Checking with \(bankName)…")
                    .font(.yardCallout)
                    .foregroundStyle(Color.yard.ink2)
            }
            .accessibilityElement(children: .combine)
            .transition(.opacity)
        case .confirmed(let result):
            VStack(alignment: .leading, spacing: Spacing.s) {
                confirmationCard(result)
                Text("Not the right name? Check the bank and the number.")
                    .font(.yardCaption)
                    .foregroundStyle(Color.yard.ink3)
            }
            .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.opacity.combined(with: .scale(scale: 0.96, anchor: .top)))
        case .failed(let message):
            errorLabel(message)
        case .retryable(let message):
            VStack(alignment: .leading, spacing: Spacing.s) {
                errorLabel(message)
                YardButton("Try again", systemImage: "arrow.clockwise", style: .secondary, size: .small, fullWidth: false) {
                    Haptics.impact(.light)
                    model.retryLookup(studio: studio)
                }
            }
        }
    }

    /// The bank's answer: check seal, the name on the account, "GTBank •••• 6789".
    private func confirmationCard(_ result: StudioPayoutLookup) -> some View {
        let bankName = result.bankName.isEmpty ? (model.bank?.name ?? "Your bank") : result.bankName
        let last4 = result.accountLast4.isEmpty ? String(model.digits.suffix(4)) : result.accountLast4
        return StudioInkCard {
            VStack(alignment: .leading, spacing: Spacing.m) {
                HStack(spacing: Spacing.s) {
                    Image(systemName: "checkmark.seal.fill")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(Color.yard.acid)
                    Text("Confirmed by \(bankName)")
                        .font(.yardCaptionEmphasis)
                        .foregroundStyle(Color.yard.acid)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                }
                Text(result.accountName)
                    .font(.yardDisplay(.title))
                    .textCase(.uppercase)
                    .foregroundStyle(Color.yard.onPhoto)
                    .lineLimit(2)
                    .minimumScaleFactor(0.7)
                    .fixedSize(horizontal: false, vertical: true)
                Text(StudioPayoutAccountLogic.masked(bankName: bankName, last4: last4))
                    .font(.yardCallout.monospacedDigit())
                    .foregroundStyle(Color.yard.onPhoto.opacity(0.7))
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("\(bankName) confirmed the name on this account: \(result.accountName). Account ending \(last4)."))
    }

    private var nameField: some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            Text("Name on the account")
                .font(.yardHeadline)
                .foregroundStyle(Color.yard.ink)
            Text(model.lookupUnavailableNote ?? "Type it exactly as your bank shows it.")
                .font(.yardCallout)
                .foregroundStyle(Color.yard.ink2)
                .fixedSize(horizontal: false, vertical: true)
            TextField("Name on the account", text: $model.typedName)
                .font(.yardBody)
                .foregroundStyle(Color.yard.ink)
                .textContentType(.name)
                .textInputAutocapitalization(.words)
                .autocorrectionDisabled()
                .submitLabel(.done)
                .focused($focus, equals: .name)
                .onSubmit { focus = nil }
                .padding(.horizontal, Spacing.l)
                .frame(minHeight: 56)
                .yardCard()
                .overlay(
                    RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                        .strokeBorder(model.nameError != nil ? Color.yard.danger : Color.clear, lineWidth: 1.5)
                )
            if let error = model.nameError {
                errorLabel(error)
            }
        }
        .transition(.opacity)
    }

    private func errorLabel(_ message: String) -> some View {
        Label(message, systemImage: "exclamationmark.circle.fill")
            .font(.yardCallout)
            .foregroundStyle(Color.yard.danger)
            .fixedSize(horizontal: false, vertical: true)
    }

    // MARK: Footer

    private var footer: some View {
        YardButton("Save account", isLoading: model.saving) {
            save()
        }
        .disabled(!model.canSave)
        .padding(.horizontal, Spacing.gutter)
        .padding(.top, Spacing.s)
        .padding(.bottom, Spacing.s)
        .studioFlowFooter()
        .transition(.opacity)
    }

    // MARK: Actions

    private func save() {
        focus = nil
        Haptics.impact(.medium)
        Task { @MainActor in
            if await model.save(studio: studio) {
                finish()
            } else if model.reauth != nil {
                Haptics.warning()
            } else if model.numberError == nil {
                // (A number error buzzes through the view's sensoryFeedback.)
                Haptics.error()
            }
        }
    }

    private func retryAfterReauth() {
        Task { @MainActor in
            if await model.retryAfterReauth(studio: studio) {
                finish()
            } else if model.reauth == nil {
                Haptics.error()
            }
        }
    }

    private func finish() {
        Haptics.success()
        onSaved(model.saved)
        dismiss()
    }

    private func close() {
        focus = nil
        model.cancelLookup()
        dismiss()
    }
}

// MARK: - Previews

private extension StudioPayoutAccountService {
    /// Inline fixtures for previews only.
    static var preview: StudioPayoutAccountService {
        StudioPayoutAccountService(
            banks: {
                StudioPayoutBanks(country: "NG", currency: "NGN", lookup: true, banks: [
                    StudioBank(code: "044", name: "Access Bank"),
                    StudioBank(code: "011", name: "First Bank of Nigeria"),
                    StudioBank(code: "058", name: "GTBank"),
                    StudioBank(code: "50211", name: "Kuda Microfinance Bank"),
                    StudioBank(code: "033", name: "United Bank for Africa"),
                    StudioBank(code: "057", name: "Zenith Bank"),
                ])
            },
            lookup: { bankCode, accountNumber in
                try await Task.sleep(nanoseconds: 700_000_000)
                return StudioPayoutLookup(destinationId: "pd_preview", accountName: "ADA OBI", bankCode: bankCode, bankName: "GTBank", accountLast4: String(accountNumber.suffix(4)))
            },
            save: { _ in nil }
        )
    }
}

@MainActor
private func payoutPreviewStudio() -> StudioStore {
    let store = StudioStore(
        gate: StudioSessionGate(switcher: { _ in StudioSwitchResult(profile: nil) }),
        preferences: StudioPreferences(defaults: UserDefaults(suiteName: "yard.preview.payout") ?? .standard)
    )
    store.sync(shopper: Shopper(id: "usr_preview", name: "Ada Obi", email: "ada@example.com", brands: [
        ShopperBrand(id: "b_preview", handle: "kachi-studio", name: "Kachi Studio", role: "owner", status: "approved"),
    ]))
    store.enterStudio()
    return store
}

#Preview("Payout account — dark") {
    StudioPayoutAccountView(service: .preview)
        .environment(payoutPreviewStudio())
        .yardPreviewEnvironment()
        .preferredColorScheme(.dark)
}

#Preview("Payout account — light") {
    StudioPayoutAccountView(service: .preview)
        .environment(payoutPreviewStudio())
        .yardPreviewEnvironment()
        .preferredColorScheme(.light)
}
