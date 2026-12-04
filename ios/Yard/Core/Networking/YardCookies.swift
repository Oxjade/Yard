import Foundation

/// Cookie names the app treats specially (unit-tested). Mirrors CookieStore.kt.
///
/// - `yard_a` / `__Host-yard_a`: the admin session. It lives only in `AdminAPI`'s in-memory jar,
///   never in `HTTPCookieStorage.shared` (which is written to disk).
/// - `yard_b` / `__Host-yard_b`: the brand (Studio) session.
enum YardCookies {
    static let adminNames: Set<String> = ["yard_a", "__Host-yard_a"]
    static let brandNames: Set<String> = ["yard_b", "__Host-yard_b"]

    static func isAdmin(_ name: String) -> Bool { adminNames.contains(name) }

    /// Deletes the cookies called `names` from `storage` (every domain and path), leaving every other
    /// cookie in place. Returns how many were deleted.
    @discardableResult
    static func delete(named names: Set<String>, from storage: HTTPCookieStorage) -> Int {
        let doomed = (storage.cookies ?? []).filter { names.contains($0.name) }
        for cookie in doomed { storage.deleteCookie(cookie) }
        return doomed.count
    }
}
