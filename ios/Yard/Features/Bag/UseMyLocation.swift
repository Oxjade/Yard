import SwiftUI
import CoreLocation
import Observation

/// "Use my current location" for address forms (website `use-my-location.tsx`). Location is asked
/// for only on a tap, never on load. The fix is turned into address words on the device
/// (`CLGeocoder`: free, no Yard request); when the device geocoder fails or finds nothing, Yard's
/// own `POST /api/geo/reverse?as=…` answers instead. The form fills its empty fields only (see
/// `AddressLocate`) and keeps the coordinates with the address for the courier.

enum LocateState: Equatable {
    case idle
    case asking
    case locating
    case lookingUp
    case denied
    case failed(String)
    case done(String)

    var isBusy: Bool { self == .asking || self == .locating || self == .lookingUp }
}

/// One position, on a tap (when-in-use permission, asked the first time).
@MainActor
final class CurrentLocationFinder: NSObject, CLLocationManagerDelegate {
    enum Outcome {
        case fix(CLLocation)
        case denied
        case timeout
        case failed
    }

    private let manager = CLLocationManager()
    private var authContinuation: CheckedContinuation<CLAuthorizationStatus, Never>?
    private var fixContinuation: CheckedContinuation<Outcome, Never>?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
    }

    /// True while the system prompt hasn't been answered yet.
    var needsPrompt: Bool { manager.authorizationStatus == .notDetermined }

    /// Shows the system prompt if it was never answered; returns the answer.
    func requestAuthorization() async -> CLAuthorizationStatus {
        let status = manager.authorizationStatus
        guard status == .notDetermined else { return status }
        return await withCheckedContinuation { (c: CheckedContinuation<CLAuthorizationStatus, Never>) in
            authContinuation = c
            manager.requestWhenInUseAuthorization()
        }
    }

    /// A fix no older than a minute (the website's `maximumAge`), else a new one within `timeout` seconds.
    func currentLocation(timeout: Double = 10) async -> Outcome {
        if let last = manager.location, -last.timestamp.timeIntervalSinceNow < 60, last.horizontalAccuracy >= 0, last.horizontalAccuracy < 500 {
            return .fix(last)
        }
        finishFix(.failed) // never two requests at once
        return await withCheckedContinuation { (c: CheckedContinuation<Outcome, Never>) in
            fixContinuation = c
            manager.requestLocation()
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
                self?.finishFix(.timeout)
            }
        }
    }

    private func finishFix(_ outcome: Outcome) {
        guard let c = fixContinuation else { return }
        fixContinuation = nil
        c.resume(returning: outcome)
    }

    // MARK: CLLocationManagerDelegate (called on the main thread: the manager was made there)

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let status = manager.authorizationStatus
        Task { @MainActor in
            // The first call arrives when the delegate is set, still undetermined: wait for the answer.
            guard status != .notDetermined, let c = self.authContinuation else { return }
            self.authContinuation = nil
            c.resume(returning: status)
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let last = locations.last else { return }
        Task { @MainActor in self.finishFix(.fix(last)) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        let denied = (error as? CLError)?.code == .denied
        Task { @MainActor in self.finishFix(denied ? .denied : .failed) }
    }
}

/// The address words for a point: the device's geocoder first, Yard's when that fails or finds nothing.
enum LocationLookup {
    private struct Coordinates: Encodable {
        let lat: Double
        let lng: Double
    }

    /// The device geocoder (Apple's), in English; nil when it fails or finds nothing.
    static func onDevice(_ location: CLLocation) async -> GeoAddress? {
        guard let placemarks = try? await CLGeocoder().reverseGeocodeLocation(location, preferredLocale: Locale(identifier: "en_GB")),
              let p = placemarks.first else { return nil }
        return AddressLocate.fromPlacemark(GeoPlacemark(
            subThoroughfare: p.subThoroughfare,
            thoroughfare: p.thoroughfare,
            subLocality: p.subLocality,
            locality: p.locality,
            subAdministrativeArea: p.subAdministrativeArea,
            administrativeArea: p.administrativeArea,
            postalCode: p.postalCode,
            isoCountryCode: p.isoCountryCode
        ))
    }

    /// `POST /api/geo/reverse?as=shopper|brand` (docs/APP.md).
    static func onServer(lat: Double, lng: Double, actor: String) async throws -> GeoAddress {
        try await APIClient.shared.post(
            "/api/geo/reverse",
            body: Coordinates(lat: lat, lng: lng),
            query: [URLQueryItem(name: "as", value: actor)],
            as: GeoAddress.self
        )
    }
}

/// Runs one "Use my current location" tap: permission, fix, address words, then the form's fill.
@Observable
@MainActor
final class UseMyLocationModel {
    private(set) var state: LocateState = .idle
    let actor: String
    @ObservationIgnored private var finder: CurrentLocationFinder?
    @ObservationIgnored private var run: Int = 0

    init(actor: String = "shopper", state: LocateState = .idle) {
        self.actor = actor
        self.state = state
    }

    /// `fill` sees the form as it is when the address arrives (the person may have typed meanwhile).
    func start(fill: @escaping @MainActor (GeoFix) -> LocateFill) async {
        run += 1
        let id = run
        let finder = self.finder ?? CurrentLocationFinder()
        self.finder = finder
        if finder.needsPrompt {
            state = .asking
            let status = await finder.requestAuthorization()
            guard id == run else { return }
            guard status == .authorizedWhenInUse || status == .authorizedAlways else {
                state = .denied
                return
            }
        } else {
            let status = await finder.requestAuthorization()
            guard id == run else { return }
            if status == .denied || status == .restricted {
                state = .denied
                return
            }
        }
        state = .locating
        let outcome = await finder.currentLocation()
        guard id == run else { return }
        let location: CLLocation
        switch outcome {
        case .fix(let l):
            location = l
        case .denied:
            state = .denied
            return
        case .timeout:
            state = .failed(AddressLocate.timeout)
            return
        case .failed:
            state = .failed(AddressLocate.failed)
            return
        }
        let lat = location.coordinate.latitude
        let lng = location.coordinate.longitude
        // The position is in (so permission was given): never "Allow location…" from here on.
        state = .lookingUp
        var address: GeoAddress? = await LocationLookup.onDevice(location)
        guard id == run else { return }
        if address == nil {
            do {
                address = try await LocationLookup.onServer(lat: lat, lng: lng, actor: actor)
            } catch let e as APIError {
                guard id == run else { return }
                if e.isCancelled {
                    state = .idle
                    return
                }
                state = .failed(e.isNotFound ? AddressLocate.notFound : e.isRateLimited ? AddressLocate.rateLimited : AddressLocate.failed)
                return
            } catch {
                guard id == run else { return }
                state = .failed(AddressLocate.failed)
                return
            }
            guard id == run else { return }
        }
        guard let found = address else {
            state = .failed(AddressLocate.notFound)
            return
        }
        switch fill(GeoFix(lat: lat, lng: lng, address: found)) {
        case .filled(_, _, _, let message):
            state = .done(message)
        case .refused(let message):
            state = .failed(message)
        }
    }
}

/// The button and its status line, in the form's own field styles.
struct UseMyLocationRow: View {
    let state: LocateState
    var isEnabled: Bool = true
    let onStart: () -> Void

    @Environment(\.yardIconSet) private var iconSet

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            startButton
                .disabled(!isEnabled)
            if let line {
                HStack(alignment: .firstTextBaseline, spacing: Spacing.xs) {
                    switch line.tone {
                    case .warn:
                        mark(.warningCircle, symbol: "exclamationmark.circle")
                            .foregroundStyle(Color.yard.danger)
                    case .ok:
                        mark(.checkCircle, symbol: "checkmark.circle")
                            .foregroundStyle(Color.yard.violet)
                    case .muted:
                        EmptyView()
                    }
                    Text(line.text)
                        .foregroundStyle(line.tone == .warn ? Color.yard.ink : Color.yard.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .font(.yardCaption)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.updatesFrequently)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(Motion.snappy, value: state)
    }

    private var startButton: YardButton {
        let title = "Use my current location"
        if iconSet == .yard {
            return YardButton(title, icon: .navigationArrowFill, style: .secondary, size: .small, isLoading: state.isBusy, fullWidth: false, action: onStart)
        }
        return YardButton(title, systemImage: "location", style: .secondary, size: .small, isLoading: state.isBusy, fullWidth: false, action: onStart)
    }

    @ViewBuilder
    private func mark(_ icon: YardIcon, symbol: String) -> some View {
        if iconSet == .yard {
            YardIconView(icon, size: 16, scalesWithText: true)
        } else {
            Image(systemName: symbol)
        }
    }

    private enum Tone { case muted, warn, ok }

    private var line: (tone: Tone, text: String)? {
        switch state {
        case .idle: return nil
        case .asking: return (.muted, AddressLocate.asking)
        case .locating: return (.muted, AddressLocate.locating)
        case .lookingUp: return (.muted, AddressLocate.lookingUp)
        case .denied: return (.warn, AddressLocate.off)
        case .failed(let m): return (.warn, m)
        case .done(let m): return (.ok, m)
        }
    }
}

/// The stateful button for a form: `fill` applies a fix to the form and says what happened.
struct UseMyLocationButton: View {
    let actor: String
    var isEnabled: Bool = true
    let fill: @MainActor (GeoFix) -> LocateFill

    @State private var model: UseMyLocationModel

    init(actor: String = "shopper", isEnabled: Bool = true, initialState: LocateState = .idle, fill: @escaping @MainActor (GeoFix) -> LocateFill) {
        self.actor = actor
        self.isEnabled = isEnabled
        self.fill = fill
        _model = State(initialValue: UseMyLocationModel(actor: actor, state: initialState))
    }

    var body: some View {
        UseMyLocationRow(state: model.state, isEnabled: isEnabled) {
            Task { @MainActor in await model.start(fill: fill) }
        }
        .sensoryFeedback(.success, trigger: model.state) { _, new in
            if case .done = new { return true }
            return false
        }
    }
}
