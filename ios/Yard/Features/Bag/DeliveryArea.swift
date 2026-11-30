import Foundation

// Where Yard delivers, ported from the website's src/lib/delivery-area.ts.
//
// The server decides it (YARD_DELIVERY_COUNTRIES, default NG) and says so in
// GET /api/checkout/options `deliveryCountries`; an older server leaves it out, which means
// Nigeria. Browsing, the bag, wishlists and follows work for every market: only the checkout
// address has to be inside the area. Outside it the bag and product page read "Delivers within
// Nigeria only for now" (never "Doesn't ship to United States"), and the checkout's country picker
// offers only the area (one country: a fixed "Nigeria" with "Yard delivers within Nigeria only for
// now." under it). A brand's own gap inside the area keeps "doesn't ship to Nigeria".

enum DeliveryArea {
    /// Yard's delivery area until the server says otherwise.
    static let defaultCountries: [String] = ["NG"]

    /// The server's list, checked against Yard's markets: upper-cased, de-duplicated, in order;
    /// missing, empty or nothing valid means Nigeria.
    static func countries(from list: [String]?) -> [String] {
        var out: [String] = []
        for raw in list ?? [] {
            let c = raw.trimmingCharacters(in: .whitespaces).uppercased()
            if BagMarkets.isSupported(c), !out.contains(c) { out.append(c) }
        }
        return out.isEmpty ? defaultCountries : out
    }

    /// Whether Yard delivers to this country.
    static func delivers(to country: String, area: [String]) -> Bool {
        countries(from: area).contains(country.uppercased())
    }

    /// The country checkout delivers to: the shopper's own when Yard delivers there, else the first in the area.
    static func checkoutCountry(_ country: String, area: [String]) -> String {
        let list = countries(from: area)
        return list.contains(country.uppercased()) ? country.uppercased() : list[0]
    }

    private static func inSentence(_ code: String) -> String {
        let name = BagMarkets.country(code).name
        return code == "GB" || code == "US" ? "the \(name)" : name
    }

    private static func join(_ names: [String], _ last: String) -> String {
        names.count <= 1 ? (names.first ?? "") : names.dropLast().joined(separator: ", ") + " \(last) " + names[names.count - 1]
    }

    /// "within Nigeria" for one country, "to Nigeria and Ghana" for several.
    static func phrase(_ area: [String]) -> String {
        let names = countries(from: area).map(inSentence)
        return names.count == 1 ? "within \(names[0])" : "to \(join(names, "and"))"
    }

    /// "Yard delivers within Nigeria only for now." (the server's refusal, word for word).
    static func reason(_ area: [String]) -> String {
        "Yard delivers \(phrase(area)) only for now."
    }

    /// "Delivers within Nigeria only for now": the bag's and product page's delivery line.
    static func line(_ area: [String]) -> String {
        "Delivers \(phrase(area)) only for now"
    }

    /// "Nigeria", "Nigeria or Ghana": where a checkout address has to be.
    static func names(_ area: [String]) -> String {
        join(countries(from: area).map(inSentence), "or")
    }

    /// The bag's and product page's line for a shopper country outside the area, else nil.
    static func outsideLine(country: String, area: [String]) -> String? {
        delivers(to: country, area: area) ? nil : line(area)
    }

    /// The checkout's Country field: one country is a fixed value; several are a picker of just those.
    static func countryField(_ area: [String]) -> (options: [String], fixed: String?, note: String) {
        let list = countries(from: area)
        if list.count == 1 { return (list, list[0], reason(list)) }
        return (list, nil, "\(reason(list)) Changing the country updates shipping prices and payment options.")
    }

    /// A brand that doesn't ship to the checkout's country inside the area.
    static func brandGapMessage(brand: String, countryName: String, area: [String]) -> String {
        countries(from: area).count > 1
            ? "\(brand) doesn't ship to \(countryName). Remove its pieces or change the delivery country."
            : "\(brand) doesn't ship to \(countryName). Remove its pieces to continue."
    }
}
