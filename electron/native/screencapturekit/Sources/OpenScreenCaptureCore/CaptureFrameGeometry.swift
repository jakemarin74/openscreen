import CoreGraphics
import Foundation

/// How ScreenCaptureKit drew one frame's content into the output buffer, from the frame's
/// `SCStreamFrameInfo` attachments, for a window take.
///
/// The helper sizes the buffer from the filter's `contentRect` and reports the window's frame as
/// the capture rect, which the app normalizes the cursor against. A window in a macOS full-screen
/// Space breaks that: its toolbar lives in a separate window above it, its own frame shrinks to
/// the area below, and ScreenCaptureKit still draws the composite, toolbar included, scaled to
/// fit the shorter buffer with black on the right. Measured on a MacBook Air 15" with Chrome full
/// screen: window frame 1710x951 pt, buffer 3420x1902 px, drawn source 1710x1072.7 pt at 0.8866,
/// and every cursor sample above and right of the pointer.
///
/// The helper reports this geometry and the window's frame; the app does the mapping
/// (`electron/native-bridge/cursor/recording/macWindowCaptureGeometry.ts`).
public struct CaptureFrameGeometry: Equatable {
	/// Output buffer size, pixels.
	public let outputWidth: Int
	public let outputHeight: Int
	/// Buffer pixels per point (`SCStreamFrameInfo.scaleFactor`).
	public let scaleFactor: CGFloat
	/// Where the content was drawn in the buffer, points (`SCStreamFrameInfo.contentRect`).
	public let contentRect: CGRect
	/// Drawn size over source size (`SCStreamFrameInfo.contentScale`).
	public let contentScale: CGFloat

	public init(
		outputWidth: Int,
		outputHeight: Int,
		scaleFactor: CGFloat,
		contentRect: CGRect,
		contentScale: CGFloat
	) {
		self.outputWidth = outputWidth
		self.outputHeight = outputHeight
		self.scaleFactor = scaleFactor
		self.contentRect = contentRect
		self.contentScale = contentScale
	}

	/// Close enough that re-reporting it would only churn the cursor mapping.
	public func isClose(to other: CaptureFrameGeometry) -> Bool {
		outputWidth == other.outputWidth &&
			outputHeight == other.outputHeight &&
			abs(scaleFactor - other.scaleFactor) < 0.001 &&
			abs(contentScale - other.contentScale) < 0.001 &&
			rectsAreClose(contentRect, other.contentRect)
	}

	public var payload: [String: Any] {
		[
			"outputWidth": outputWidth,
			"outputHeight": outputHeight,
			"scaleFactor": Double(scaleFactor),
			"contentScale": Double(contentScale),
			"contentRect": rectPayload(contentRect),
		]
	}
}

/// Within half a point on every edge.
public func rectsAreClose(_ a: CGRect, _ b: CGRect) -> Bool {
	abs(a.origin.x - b.origin.x) < 0.5 &&
		abs(a.origin.y - b.origin.y) < 0.5 &&
		abs(a.size.width - b.size.width) < 0.5 &&
		abs(a.size.height - b.size.height) < 0.5
}

public func rectPayload(_ rect: CGRect) -> [String: Double] {
	[
		"x": Double(rect.origin.x),
		"y": Double(rect.origin.y),
		"width": Double(rect.size.width),
		"height": Double(rect.size.height),
	]
}
