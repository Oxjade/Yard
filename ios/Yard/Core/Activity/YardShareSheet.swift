import LinkPresentation
import UIKit

/// The system's share sheet for a piece or a brand. `ShareLink` doesn't say whether anything was
/// shared; this one does, so only a share that happened is counted (Docs/activity.md).
@MainActor
enum YardShareSheet {
    /// `message` goes with the link where the other app takes text (nil: the link alone).
    static func present(url: URL, subject: String, message: String? = nil, onShared: @escaping @MainActor () -> Void) {
        guard let presenter = topController() else { return }
        var items: [Any] = [ShareItem(url: url, subject: subject)]
        if let message { items.append(ShareMessage(message)) }
        let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
        sheet.completionWithItemsHandler = { _, completed, _, _ in
            guard completed else { return }
            // UIKit calls this on the main thread.
            MainActor.assumeIsolated { onShared() }
        }
        presenter.present(sheet, animated: true)
    }

    /// The controller on top of whatever is open (a sheet, a full-screen cover).
    private static func topController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let window = scenes.flatMap { $0.windows }.first { $0.isKeyWindow }
        var top = window?.rootViewController
        while let next = top?.presentedViewController, !next.isBeingDismissed {
            top = next
        }
        return top
    }
}

/// The words next to the link; "Copy" takes the link alone.
private final class ShareMessage: NSObject, UIActivityItemSource {
    private let text: String

    init(_ text: String) {
        self.text = text
        super.init()
    }

    func activityViewControllerPlaceholderItem(_ activityViewController: UIActivityViewController) -> Any {
        text
    }

    func activityViewController(_ activityViewController: UIActivityViewController, itemForActivityType activityType: UIActivity.ActivityType?) -> Any? {
        activityType == .copyToPasteboard ? nil : text
    }
}

/// The link, with its title for mail subjects and the sheet's header.
private final class ShareItem: NSObject, UIActivityItemSource {
    private let url: URL
    private let subject: String

    init(url: URL, subject: String) {
        self.url = url
        self.subject = subject
        super.init()
    }

    func activityViewControllerPlaceholderItem(_ activityViewController: UIActivityViewController) -> Any {
        url
    }

    func activityViewController(_ activityViewController: UIActivityViewController, itemForActivityType activityType: UIActivity.ActivityType?) -> Any? {
        url
    }

    func activityViewController(_ activityViewController: UIActivityViewController, subjectForActivityType activityType: UIActivity.ActivityType?) -> String {
        subject
    }

    func activityViewControllerLinkMetadata(_ activityViewController: UIActivityViewController) -> LPLinkMetadata? {
        let metadata = LPLinkMetadata()
        metadata.originalURL = url
        metadata.url = url
        metadata.title = subject
        return metadata
    }
}
