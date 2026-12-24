import Foundation

/// The words of a report: short, and with nothing in them that somebody typed or that names anyone.
enum QualityWords {
    static let gone = "…"
    static let maxMessage: Int = 200
    static let maxCode: Int = 40
    static let maxApi: Int = 160
    static let maxApp: Int = 24

    // MARK: What the program said

    /// What is taken out, in this order. Nil if one of them can't be read: then nothing is sent at all.
    private static let rules: [(find: NSRegularExpression, with: String)]? = {
        let patterns: [(String, String)] = [
            // From the first quote to the last one, else to the end: the text may have been cut there.
            (#"["“”„«»`].*["“”„«»`]"#, gone),
            (#"["“”„«»`].*"#, gone),
            // An apostrophe has a letter in front of it (can't): it opens nothing.
            (#"(?<![\p{L}\p{N}])['‘].*['’](?![\p{L}\p{N}])"#, gone),
            (#"(?<![\p{L}\p{N}])['‘].*"#, gone),
            (#"\S*@\S*"#, gone),
            // A file on the phone or on a developer's Mac.
            (#"(?:file://)?/(?:private|var|Users|Library|Applications|System|Volumes|tmp)/\S*"#, gone),
            (#"((?:[A-Za-z][A-Za-z0-9+.-]*://|/)[^\s?#]*)[?#]\S*"#, "$1" + gone),
            (#"\b0[xX][0-9a-fA-F]+\b"#, gone),
            (#"\b\d{1,3}(?:\.\d{1,3}){3}\b"#, gone),
            (#"(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{16,}"#, gone),
            (#"[A-Za-z0-9+/_=-]{40,}"#, gone),
            // Four digits or more, a phone number written with spaces or dashes too.
            (#"\+?\d(?:[ .,()_-]{0,2}\d){3,}"#, gone),
            (#"…(?:[\s,;:/-]*…)+"#, gone),
        ]
        var made: [(find: NSRegularExpression, with: String)] = []
        for (pattern, with) in patterns {
            guard let regex = try? NSRegularExpression(pattern: pattern) else { return nil }
            made.append((find: regex, with: with))
        }
        return made
    }()

    /// An exception's own text without what is in quotes, e-mail addresses, phone and other long
    /// numbers, queries, files, memory addresses and long tokens. Nil when no words are left.
    static func message(_ raw: String?) -> String? {
        guard let raw, let rules else { return nil }
        var text: String = raw.prefix(1000).split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        for rule in rules {
            text = rule.find.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: rule.with)
        }
        let short: String = text.prefix(maxMessage).trimmingCharacters(in: .whitespaces)
        return short.contains(where: { $0.isLetter }) ? short : nil
    }

    // MARK: Codes

    /// "NSInvalidArgumentException" → "ns_invalid_argument_exception".
    static func code(_ name: String) -> String? {
        let letters: [Character] = Array(name)
        var out: String = ""
        for (index, letter) in letters.enumerated() {
            guard letter.isASCII, letter.isLetter || letter.isNumber else {
                if !out.isEmpty, out.last != "_" { out.append("_") }
                continue
            }
            if letter.isUppercase, index > 0, !out.isEmpty, out.last != "_" {
                let before: Character = letters[index - 1]
                let startsWord: Bool = index + 1 < letters.count && letters[index + 1].isLowercase
                if !before.isUppercase || startsWord { out.append("_") }
            }
            out.append(letter.lowercased())
        }
        let code: String = String(out.prefix(maxCode)).trimmingCharacters(in: CharacterSet(charactersIn: "_"))
        return code.isEmpty ? nil : code
    }

    // MARK: Requests

    /// "PATCH /api/cart/lines/[id]": the method and Yard's own path, with the parts that aren't words
    /// as "[id]" (an account's id is never sent). Nil for anything that isn't one of Yard's calls.
    static func api(method: String, path: String) -> String? {
        let parts: [Substring] = path.split(separator: "/")
        guard parts.first == "api" else { return nil }
        let words: [String] = parts.map { isWord($0) ? String($0) : "[id]" }
        return String("\(method.uppercased()) /\(words.joined(separator: "/"))".prefix(maxApi))
    }

    /// Yard's own path parts are short words in small letters, some with a dash.
    private static func isWord(_ part: Substring) -> Bool {
        guard part.count <= 32, let first = part.first, first != "-", part.last != "-" else { return false }
        return part.allSatisfy { ("a"..."z").contains($0) || $0 == "-" }
    }

    // MARK: Version

    /// "1.4.0 (12)".
    static func app(version: String, build: String) -> String {
        let kept: String = "\(version) (\(build))".filter { character in
            character.isASCII && (character.isLetter || character.isNumber || " .()_-".contains(character))
        }
        return String(kept.prefix(maxApp))
    }

    static let thisApp: String = {
        let info: [String: Any] = Bundle.main.infoDictionary ?? [:]
        let version: String = info["CFBundleShortVersionString"] as? String ?? "0"
        let build: String = info["CFBundleVersion"] as? String ?? "0"
        return app(version: version, build: build)
    }()
}
