import Foundation
import MetricKit

// How a crash is told: the app can't do it while it dies, so it leaves a note for the next start. An
// Objective-C exception is caught on its way out (`CrashWatch`); every other crash, and the times the
// app hung, iOS keeps itself and hands over later (`QualityDiagnostics`).

// MARK: - On disk

/// The screen in front, written down while it is: found at the next start, the app died on it.
struct ScreenNote: Codable, Equatable, Sendable {
    let app: String
    let path: String
}

/// What an exception left behind.
struct CrashNote: Codable, Equatable, Sendable {
    let app: String
    /// Nil when no screen was in front.
    let path: String?
    let code: String?
    let message: String?
    let place: String?
}

/// The only two things kept on disk, in the caches folder (it is never backed up).
struct QualityNotes: Sendable {
    let folder: URL

    static let standard: QualityNotes = {
        let caches: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
        return QualityNotes(folder: caches.appendingPathComponent("quality", isDirectory: true))
    }()

    init(folder: URL) {
        self.folder = folder
    }

    private var screenFile: URL { folder.appendingPathComponent("screen.json") }
    private var crashFile: URL { folder.appendingPathComponent("crash.json") }

    func screen() -> ScreenNote? { read(ScreenNote.self, from: screenFile) }
    func crash() -> CrashNote? { read(CrashNote.self, from: crashFile) }
    func write(_ note: ScreenNote) { write(note, to: screenFile) }
    func write(_ note: CrashNote) { write(note, to: crashFile) }
    func removeScreen() { try? FileManager.default.removeItem(at: screenFile) }
    func removeCrash() { try? FileManager.default.removeItem(at: crashFile) }

    private func read<T: Decodable>(_ type: T.Type, from file: URL) -> T? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    private func write<T: Encodable>(_ note: T, to file: URL) {
        guard let data = try? JSONEncoder().encode(note) else { return }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? data.write(to: file, options: .atomic)
    }
}

// MARK: - Yard's own code

/// Where in Yard's own code something happened. An App Store build has no names in it, so a place is
/// how far into the app's code it is ("Yard.x1a2b3c", hexadecimal): the same on every phone, and with
/// that build's dSYM it gives the file and line (Docs/quality.md).
enum QualityPlace {
    static let maxPlaces: Int = 3
    /// The app's own program.
    static let program: String = Bundle.main.executableURL?.lastPathComponent ?? "Yard"

    /// Nil for the system's code. (Xcode keeps a debug build's code in "Yard.debug.dylib".)
    static func name(binary: String, offset: UInt64) -> String? {
        guard binary == program || binary == program + ".debug.dylib" else { return nil }
        return "\(program).x\(String(offset, radix: 16))"
    }

    /// The first three, the innermost first; nil when there is none.
    static func joined(_ places: [String]) -> String? {
        var kept: [String] = []
        for place in places where kept.last != place {
            kept.append(place)
            if kept.count == maxPlaces { break }
        }
        return kept.isEmpty ? nil : kept.joined(separator: ", ")
    }

    /// The own places in a call stack of this run.
    static func own(_ addresses: [UInt]) -> String? {
        joined(addresses.compactMap { (address: UInt) -> String? in
            var info = Dl_info()
            guard let pointer = UnsafeRawPointer(bitPattern: address), dladdr(pointer, &info) != 0,
                  let file = info.dli_fname, let base = info.dli_fbase else { return nil }
            let start = UInt(bitPattern: base)
            guard address >= start, let binary = String(cString: file).split(separator: "/").last else { return nil }
            return name(binary: String(binary), offset: UInt64(address - start))
        })
    }
}

// MARK: - Exceptions

/// Hears of an exception nobody caught, notes it and passes it on: the app dies as it would have.
enum CrashWatch {
    private static var notes: QualityNotes?
    private static var previous: (@convention(c) (NSException) -> Void)?

    static func install(notes: QualityNotes) {
        // Looked up now: there is no time for it then.
        _ = QualityWords.thisApp
        _ = QualityPlace.program
        self.notes = notes
        previous = NSGetUncaughtExceptionHandler()
        NSSetUncaughtExceptionHandler { exception in
            CrashWatch.note(exception)
            CrashWatch.previous?(exception)
        }
    }

    private static func note(_ exception: NSException) {
        guard let notes else { return }
        notes.write(crash(
            name: exception.name.rawValue,
            reason: exception.reason,
            place: QualityPlace.own(exception.callStackReturnAddresses.map { $0.uintValue }),
            path: notes.screen()?.path
        ))
    }

    static func crash(name: String, reason: String?, place: String?, path: String?, app: String = QualityWords.thisApp) -> CrashNote {
        CrashNote(app: app, path: path, code: QualityWords.code(name), message: QualityWords.message(reason), place: place)
    }
}

// MARK: - What iOS keeps

struct CrashReport: Equatable, Sendable {
    let app: String
    /// The signal, or the kind of fault.
    let code: String?
    let place: String?
    /// An Objective-C exception: `CrashWatch` told it already.
    let isException: Bool
}

struct FreezeReport: Hashable, Sendable {
    let app: String
    let place: String?
}

/// MetricKit hands these over at a later start, usually the next one.
final class QualityDiagnostics: NSObject, MXMetricManagerSubscriber {
    private let recorder: QualityRecorder

    init(recorder: QualityRecorder) {
        self.recorder = recorder
        super.init()
    }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        var crashes: [CrashReport] = []
        var freezes: [FreezeReport] = []
        for payload in payloads {
            for crash in payload.crashDiagnostics ?? [] {
                crashes.append(CrashReport(
                    app: QualityDiagnostics.app(crash),
                    code: QualityDiagnostics.code(signal: crash.signal?.intValue, exception: crash.exceptionType?.intValue),
                    place: CallStack.own(crash.callStackTree.jsonRepresentation()),
                    isException: crash.exceptionReason != nil
                ))
            }
            for hang in payload.hangDiagnostics ?? [] {
                freezes.append(FreezeReport(app: QualityDiagnostics.app(hang), place: CallStack.own(hang.callStackTree.jsonRepresentation())))
            }
        }
        recorder.tell(crashes: crashes, freezes: freezes)
    }

    private static func app(_ diagnostic: MXDiagnostic) -> String {
        QualityWords.app(version: diagnostic.applicationVersion, build: diagnostic.metaData.applicationBuildVersion)
    }

    static func code(signal: Int?, exception: Int?) -> String? {
        switch signal {
        case 4?: return "sigill"
        case 5?: return "sigtrap"
        case 6?: return "sigabrt"
        case 8?: return "sigfpe"
        case 9?: return "sigkill"
        case 10?: return "sigbus"
        case 11?: return "sigsegv"
        case let other?: return "signal_\(other)"
        case nil: break
        }
        switch exception {
        case 1?: return "exc_bad_access"
        case 2?: return "exc_bad_instruction"
        case 3?: return "exc_arithmetic"
        case 6?: return "exc_breakpoint"
        case 10?: return "exc_crash"
        case 11?: return "exc_resource"
        case 12?: return "exc_guard"
        default: return nil
        }
    }
}

/// The part of MetricKit's call stacks that is needed: each frame holds the next one.
struct CallStack: Decodable {
    struct Thread: Decodable {
        let threadAttributed: Bool?
        let callStackRootFrames: [Frame]?
    }

    struct Frame: Decodable {
        let binaryName: String?
        let offsetIntoBinaryTextSegment: UInt64?
        let sampleCount: Int?
        let subFrames: [Frame]?
    }

    let callStacks: [Thread]?

    /// The own places in the thread that crashed or hung.
    static func own(_ json: Data) -> String? {
        guard let stack = try? JSONDecoder().decode(CallStack.self, from: json), let threads = stack.callStacks else { return nil }
        let thread: Thread? = threads.first { $0.threadAttributed == true } ?? threads.first
        var frames: [Frame] = []
        // Where a hang was sampled several times, the way most samples went.
        var next: Frame? = busiest(thread?.callStackRootFrames)
        while let frame = next {
            frames.append(frame)
            next = busiest(frame.subFrames)
        }
        // A crash starts at the innermost frame, a hang at the outermost.
        if let first = frames.first?.binaryName, first == "dyld" || first.hasPrefix("libsystem_pthread") { frames.reverse() }
        return QualityPlace.joined(frames.compactMap { (frame: Frame) -> String? in
            guard let binary = frame.binaryName, let offset = frame.offsetIntoBinaryTextSegment else { return nil }
            return QualityPlace.name(binary: binary, offset: offset)
        })
    }

    private static func busiest(_ frames: [Frame]?) -> Frame? {
        frames?.max { ($0.sampleCount ?? 0) < ($1.sampleCount ?? 0) }
    }
}
