import XCTest
import SwiftUI
import UIKit
@testable import Yard

/// The screens that came with personal picks and feedback, in a real window, dark and light: "More
/// like this" and "Not for me" on a product's screen (and each answer), the two rows in Settings,
/// "How is it?" on a delivered order, and Send feedback from You (signed in and out) and Studio. CI
/// publishes the frames (`TEST_RUNNER_SNAPSHOT_DIR`); locally they go to the temporary directory.
@MainActor
final class PersonalPicksSnapshotTests: XCTestCase {
    private let schemes: [(name: String, scheme: ColorScheme)] = [
        (name: "dark", scheme: .dark), (name: "light", scheme: .light),
    ]

    private func outputDirectory() throws -> URL {
        let raw = ProcessInfo.processInfo.environment["SNAPSHOT_DIR"] ?? ""
        let dir = raw.isEmpty
            ? FileManager.default.temporaryDirectory.appendingPathComponent("yard-personal-picks", isDirectory: true)
            : URL(fileURLWithPath: raw, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    /// A part of a screen on Yard's page, with the shopper app's icons.
    private func page<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: Spacing.xl) { content() }
            .padding(Spacing.gutter)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .background(Color.yard.bg.ignoresSafeArea())
            .environment(\.yardIconSet, .symbols)
    }

    // MARK: Product

    private func product() -> Product {
        Product(
            id: "prd_picks",
            slug: "picks-tee",
            brandId: PreviewFixtures.brand.id,
            title: "Boxy heavyweight tee",
            description: "Soft heavyweight jersey with a relaxed, boxy cut.",
            details: ["100% cotton, 280 gsm", "Boxy fit, true to size", "Made in Lagos"],
            category: "tops",
            priceMinor: 1_850_000,
            currency: "NGN",
            images: [ProductImage(id: "img_picks", src: "/media/missing.svg", alt: "", width: 800, height: 1000)],
            variants: [ProductVariant(id: "var_picks", label: "Size M", priceMinor: 1_850_000, available: 5, inStock: true)],
            available: 5,
            brand: PreviewFixtures.brand
        )
    }

    func testOpinionOnAProduct() throws {
        let dir = try outputDirectory()
        for (name, scheme) in schemes {
            let screen = NavigationStack { ProductDetailView(previewProduct: product()) }
                .environment(\.yardIconSet, .symbols)
            let frame = try WindowSnapshot.frame(screen, scheme: scheme, scrolledBy: 620)
            try frame.write("personal-picks-product-\(name)", to: dir)
        }
    }

    func testEachAnswerToAnOpinion() throws {
        let dir = try outputDirectory()
        for (name, scheme) in schemes {
            let screen = NavigationStack {
                page {
                    PieceOpinion(productId: "p_1", model: PieceOpinionModel(previewSaid: nil))
                    PieceOpinion(productId: "p_1", model: PieceOpinionModel(previewSaid: .more))
                    PieceOpinion(productId: "p_1", model: PieceOpinionModel(previewSaid: .less))
                    PieceOpinion(productId: "p_1", model: PieceOpinionModel(previewSaid: .off))
                }
            }
            let frame = try WindowSnapshot.frame(screen, scheme: scheme)
            try frame.write("personal-picks-answers-\(name)", to: dir)
        }
    }

    // MARK: Settings

    func testSettingsRows() throws {
        let dir = try outputDirectory()
        for (name, scheme) in schemes {
            let signedOut = SessionStore.preview(signedIn: false)
            let screen = page {
                YouSettingsGroup("Signed in") {
                    PersonalPicksRows(model: PersonalPicksModel(previewIsOn: true))
                }
                YouSettingsGroup("Switched off") {
                    PersonalPicksRows(model: PersonalPicksModel(previewIsOn: false))
                }
                YouSettingsGroup("Signed out") {
                    PersonalPicksRows(model: PersonalPicksModel(previewIsOn: true))
                }
                .environment(signedOut)
            }
            let frame = try WindowSnapshot.frame(screen, scheme: scheme)
            try frame.write("personal-picks-settings-\(name)", to: dir)
        }
    }

    // MARK: Order

    private func deliveredOrder() -> OrderDetail {
        let sample = OrderPreviewData.detail
        let summary = OrderSummary(
            id: sample.summary.id,
            reference: sample.summary.reference,
            groupReference: sample.summary.groupReference,
            checkoutId: sample.summary.checkoutId,
            brand: sample.summary.brand,
            shipToPreview: sample.summary.shipToPreview,
            placedAt: sample.summary.placedAt,
            currency: sample.summary.currency,
            subtotalMinor: sample.summary.subtotalMinor,
            shippingMinor: sample.summary.shippingMinor,
            totalMinor: sample.summary.totalMinor,
            itemCount: sample.summary.itemCount,
            previewItems: sample.summary.previewItems,
            states: OrderStates(merchant: "delivered", payment: "paid", fulfilment: "delivered")
        )
        return OrderDetail(
            summary: summary,
            lines: sample.lines,
            shipTo: sample.shipTo,
            paidAt: sample.paidAt,
            deliveredAt: "2026-11-18T11:20:00.000Z",
            timeline: sample.timeline + [OrderEvent(id: "e5", kind: "fulfilment.delivered", at: "2026-11-18T11:20:00.000Z")],
            actions: sample.actions,
            delivery: sample.delivery
        )
    }

    func testHowIsItOnADeliveredOrder() throws {
        let dir = try outputDirectory()
        for (name, scheme) in schemes {
            let model = OrderDetailModel(previewOrder: deliveredOrder(), brandCity: "Lagos")
            let screen = NavigationStack { OrderDetailView(previewModel: model, feedback: OrderFeedbackModel.preview) }
                .environment(\.yardIconSet, .symbols)
            // To the end of the page, where the card is.
            let frame = try WindowSnapshot.frame(screen, scheme: scheme, scrolledBy: 4_000)
            try frame.write("personal-picks-how-is-it-\(name)", to: dir)
        }
    }

    // MARK: Send feedback

    func testSendFeedback() throws {
        let dir = try outputDirectory()
        for (name, scheme) in schemes {
            let written = SendFeedbackModel()
            written.choose(.problem)
            written.write(message: "The size guide on this jacket opens a blank page.")
            let signedIn = SendFeedbackSheet(sender: .shopper, model: written, post: { _ in })
                .environment(\.yardIconSet, .symbols)
            try WindowSnapshot.frame(signedIn, scheme: scheme).write("personal-picks-feedback-\(name)", to: dir)

            // Send tapped with nothing filled in: what is missing, and the email signed out.
            let empty = SendFeedbackModel()
            XCTAssertNil(empty.checked(isSignedOut: true))
            let signedOut = SendFeedbackSheet(sender: .shopper, model: empty, post: { _ in })
                .environment(SessionStore.preview(signedIn: false))
                .environment(\.yardIconSet, .symbols)
            try WindowSnapshot.frame(signedOut, scheme: scheme).write("personal-picks-feedback-signed-out-\(name)", to: dir)

            let studio = SendFeedbackSheet(sender: .brand, model: SendFeedbackModel(), post: { _ in })
            try WindowSnapshot.frame(studio, scheme: scheme).write("personal-picks-feedback-studio-\(name)", to: dir)
        }
    }
}
