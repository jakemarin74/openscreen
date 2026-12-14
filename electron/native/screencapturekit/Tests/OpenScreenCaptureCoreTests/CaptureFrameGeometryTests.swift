import CoreGraphics
import Foundation
import XCTest

import OpenScreenCaptureCore

/// The payload the app maps the cursor with, and the change test that decides when a window
/// take re-reports it. The mapping itself is tested in TypeScript
/// (`macWindowCaptureGeometry.test.ts`), with the numbers of the take that found the bug.
final class CaptureFrameGeometryTests: XCTestCase {
	/// Chrome full screen on a MacBook Air 15": a 1710x951 pt window drawn with its toolbar.
	private let chromeFullScreen = CaptureFrameGeometry(
		outputWidth: 3420,
		outputHeight: 1902,
		scaleFactor: 2,
		contentRect: CGRect(x: 0, y: 0, width: 1516, height: 951),
		contentScale: 1516.0 / 1710.0
	)

	func testPayloadCarriesWhatTheAppReads() {
		let payload = chromeFullScreen.payload
		XCTAssertEqual(payload["outputWidth"] as? Int, 3420)
		XCTAssertEqual(payload["outputHeight"] as? Int, 1902)
		XCTAssertEqual(payload["scaleFactor"] as? Double, 2)
		XCTAssertEqual(payload["contentScale"] as? Double ?? 0, 0.8865, accuracy: 0.0001)
		XCTAssertEqual(
			payload["contentRect"] as? [String: Double],
			["x": 0, "y": 0, "width": 1516, "height": 951]
		)
		XCTAssertTrue(JSONSerialization.isValidJSONObject(payload))
	}

	func testSubPointJitterIsNotAChange() {
		let jittered = CaptureFrameGeometry(
			outputWidth: 3420,
			outputHeight: 1902,
			scaleFactor: 2,
			contentRect: CGRect(x: 0, y: 0, width: 1516.2, height: 950.9),
			contentScale: 1516.2 / 1710.0
		)
		XCTAssertTrue(chromeFullScreen.isClose(to: jittered))
	}

	func testLeavingFullScreenIsAChange() {
		let windowed = CaptureFrameGeometry(
			outputWidth: 3420,
			outputHeight: 1902,
			scaleFactor: 2,
			contentRect: CGRect(x: 0, y: 0, width: 1710, height: 951),
			contentScale: 1
		)
		XCTAssertFalse(chromeFullScreen.isClose(to: windowed))
	}

	func testRectsAreCloseWithinHalfAPoint() {
		let rect = CGRect(x: 0, y: 161, width: 1710, height: 951)
		XCTAssertTrue(rectsAreClose(rect, CGRect(x: 0.4, y: 161.4, width: 1710, height: 951)))
		XCTAssertFalse(rectsAreClose(rect, CGRect(x: 0, y: 39, width: 1710, height: 1073)))
	}
}
