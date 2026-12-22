import SwiftUI
import UIKit

/// Bundled Nigerian bank logos (Resources/BankLogos.xcassets, index in BankLogoIndex.swift).
/// Matching: the Paystack bank code first, then the normalised name.
enum BankLogos {
    struct Entry: Hashable, Sendable {
        let code: String
        let name: String
        let slug: String

        /// The asset catalog name.
        var assetName: String { "bank-" + slug }
    }

    /// Words that never tell two banks apart: "Zenith Bank PLC" and "Zenith Bank" are one bank.
    static let ignoredWords: Set<String> = ["plc", "limited", "ltd", "bank", "nigeria", "microfinance", "mfb"]

    /// Lowercased, punctuation to spaces, filler words dropped, single spaces.
    /// "Guaranty Trust Bank PLC." → "guaranty trust".
    static func normalise(_ name: String) -> String {
        let lowered = name.lowercased()
        var cleaned = ""
        cleaned.reserveCapacity(lowered.count)
        for ch in lowered {
            if ch.isLetter || ch.isNumber {
                cleaned.append(ch)
            } else {
                cleaned.append(" ")
            }
        }
        let words = cleaned.split(separator: " ").map { String($0) }.filter { !ignoredWords.contains($0) }
        return words.joined(separator: " ")
    }

    private static let byCode: [String: Entry] = {
        var out: [String: Entry] = [:]
        for entry in BankLogos.entries where out[entry.code] == nil {
            out[entry.code] = entry
        }
        return out
    }()

    private static let byName: [String: Entry] = {
        var out: [String: Entry] = [:]
        for entry in BankLogos.entries {
            let key = BankLogos.normalise(entry.name)
            if !key.isEmpty, out[key] == nil {
                out[key] = entry
            }
        }
        return out
    }()

    /// The bundled logo for a bank, by code and then by name; nil when there is none.
    static func entry(code: String?, name: String?) -> Entry? {
        if let code = code?.trimmingCharacters(in: .whitespacesAndNewlines), !code.isEmpty, let hit = byCode[code] {
            return hit
        }
        if let name {
            let key = normalise(name)
            if !key.isEmpty, let hit = byName[key] {
                return hit
            }
        }
        return nil
    }
}

/// A bank's logo on a rounded-square tile; the generic bank symbol on a neutral tile when the
/// bank has no bundled logo. Accessibility label: the bank's name.
///
///   BankLogo(code: bank.code, name: bank.name, size: 40)
///   BankLogo(code: account.bankCode, name: account.bankName, size: 36)
struct BankLogo: View {
    let code: String?
    let name: String?
    var size: CGFloat = 40

    @Environment(\.yardIconSet) private var iconSet

    init(code: String?, name: String?, size: CGFloat = 40) {
        self.code = code
        self.name = name
        self.size = size
    }

    private var cornerRadius: CGFloat { max(6, size * 0.26) }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        let entry = BankLogos.entry(code: code, name: name)
        let image: UIImage? = entry.flatMap { UIImage(named: $0.assetName) }
        ZStack {
            if let image {
                // Bank marks are drawn on white: a white tile keeps them true in both modes.
                shape.fill(Color.yard.onPhoto)
                Image(uiImage: image)
                    .resizable()
                    .interpolation(.high)
                    .scaledToFit()
                    .padding(size * 0.08)
            } else {
                shape.fill(Color.yard.surface2)
                YardGlyphView(glyph: iconSet == .yard ? .icon(.bank) : .symbol("building.columns.fill"), size: size * 0.5)
                    .font(.system(size: size * 0.42, weight: .semibold))
                    .foregroundStyle(Color.yard.ink2)
            }
        }
        .frame(width: size, height: size)
        .clipShape(shape)
        .overlay(shape.strokeBorder(Color.yard.line, lineWidth: 0.5))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(accessibilityName))
    }

    private var accessibilityName: String {
        if let name, !name.isEmpty { return name }
        return "Bank"
    }
}

#Preview("BankLogo") {
    HStack(spacing: 12) {
        BankLogo(code: "058", name: "Guaranty Trust Bank", size: 40)
        BankLogo(code: nil, name: "Access Bank PLC", size: 40)
        BankLogo(code: "000", name: "Unknown Bank", size: 40)
        BankLogo(code: "057", name: "Zenith Bank", size: 28)
    }
    .padding()
    .background(Color.yard.bg)
    .preferredColorScheme(.dark)
}
