import XCTest
import UIKit
@testable import Yard

/// Every icon in the set has its template image in the app's asset catalogue.
final class YardIconTests: XCTestCase {
    func testEveryIconHasItsImage() {
        for icon in YardIcon.allCases {
            let image = UIImage(named: icon.assetName)
            XCTAssertNotNil(image, "\(icon.assetName) is missing from Assets.xcassets/Icons")
            XCTAssertEqual(image?.renderingMode, .alwaysTemplate, "\(icon.assetName) should be a template image")
        }
    }
}
