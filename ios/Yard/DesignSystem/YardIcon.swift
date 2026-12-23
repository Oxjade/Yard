import SwiftUI

// Written by scripts/app-icons/generate.mjs from icons.json. Don't edit by hand.

/// Studio's and Admin's icon set: Phosphor Icons (MIT, Resources/LICENSE-phosphor-icons.txt), the
/// family the website uses, as template images in Assets.xcassets/Icons. Draw one with `YardIconView`.
enum YardIcon: String, CaseIterable, Hashable, Sendable {
    case arrowCounterClockwise = "arrow-counter-clockwise"
    case arrowRightBold = "arrow-right-bold"
    case arrowSquareOut = "arrow-square-out"
    case arrowUpBold = "arrow-up-bold"
    case arrowsLeftRight = "arrows-left-right"
    case at
    case bank
    case barcode
    case bell
    case bellRinging = "bell-ringing"
    case calendarBlank = "calendar-blank"
    case camera
    case caretDownBold = "caret-down-bold"
    case caretDoubleRightBold = "caret-double-right-bold"
    case caretLeftBold = "caret-left-bold"
    case caretRightBold = "caret-right-bold"
    case caretUpDownBold = "caret-up-down-bold"
    case chartLineUp = "chart-line-up"
    case chatCircleDots = "chat-circle-dots"
    case chatText = "chat-text"
    case chatsCircle = "chats-circle"
    case checkBold = "check-bold"
    case checkCircle = "check-circle"
    case checkCircleFill = "check-circle-fill"
    case checksBold = "checks-bold"
    case circle
    case clock
    case clockCounterClockwise = "clock-counter-clockwise"
    case copy
    case envelopeSimple = "envelope-simple"
    case export
    case eye
    case eyeBold = "eye-bold"
    case eyeSlash = "eye-slash"
    case eyeSlashBold = "eye-slash-bold"
    case fileText = "file-text"
    case flask
    case globeSimple = "globe-simple"
    case hourglass
    case house
    case houseFill = "house-fill"
    case identificationCard = "identification-card"
    case image
    case images
    case info
    case instagramLogo = "instagram-logo"
    case key
    case lifebuoy
    case lifebuoyFill = "lifebuoy-fill"
    case linkSimple = "link-simple"
    case lockSimple = "lock-simple"
    case lockSimpleFill = "lock-simple-fill"
    case magnifyingGlass = "magnifying-glass"
    case mapPin = "map-pin"
    case minusBold = "minus-bold"
    case navigationArrowFill = "navigation-arrow-fill"
    case notePencil = "note-pencil"
    case package
    case packageFill = "package-fill"
    case palette
    case paperPlaneTilt = "paper-plane-tilt"
    case pauseCircleFill = "pause-circle-fill"
    case pencilSimple = "pencil-simple"
    case phone
    case plus
    case plusBold = "plus-bold"
    case plusCircle = "plus-circle"
    case plusSquare = "plus-square"
    case sealCheck = "seal-check"
    case sealCheckFill = "seal-check-fill"
    case shieldCheck = "shield-check"
    case shieldCheckFill = "shield-check-fill"
    case shoppingBag = "shopping-bag"
    case signOut = "sign-out"
    case sparkle
    case squaresFour = "squares-four"
    case squaresFourFill = "squares-four-fill"
    case storefront
    case tag
    case ticket
    case tiktokLogo = "tiktok-logo"
    case trash
    case trayArrowDown = "tray-arrow-down"
    case truck
    case user
    case userFill = "user-fill"
    case users
    case usersFill = "users-fill"
    case wallet
    case walletFill = "wallet-fill"
    case warning
    case warningFill = "warning-fill"
    case warningCircle = "warning-circle"
    case warningCircleFill = "warning-circle-fill"
    case wifiSlashBold = "wifi-slash-bold"
    case x
    case xBold = "x-bold"
    case xCircleFill = "x-circle-fill"

    /// The image set's name.
    var assetName: String { "ph-" + rawValue }

    /// The glyph as a template image (takes the foreground style).
    var image: Image { Image(assetName).renderingMode(.template) }
}

/// One icon at `size` points, in the foreground style. Decorative: the control around it carries
/// the label. A `scalesWithText` icon grows with Dynamic Type, for a glyph set beside body text.
/// On a text baseline (a `Label`, a baseline-aligned row) it sits centred on the capitals, as a symbol does.
struct YardIconView: View {
    let icon: YardIcon
    var size: CGFloat
    var scalesWithText: Bool
    @ScaledMetric(relativeTo: .body) private var textScale: CGFloat = 1

    init(_ icon: YardIcon, size: CGFloat = 20, scalesWithText: Bool = false) {
        self.icon = icon
        self.size = size
        self.scalesWithText = scalesWithText
    }

    var body: some View {
        let side = scalesWithText ? size * min(textScale, 1.8) : size
        icon.image
            .resizable()
            .scaledToFit()
            .frame(width: side, height: side)
            .alignmentGuide(.firstTextBaseline) { dimensions in dimensions.height * 0.8 }
            .alignmentGuide(.lastTextBaseline) { dimensions in dimensions.height * 0.8 }
            .accessibilityHidden(true)
    }
}
