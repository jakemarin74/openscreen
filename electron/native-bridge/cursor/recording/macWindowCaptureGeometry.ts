/**
 * Where a macOS window take's pixels really come from, so the cursor can be normalized against
 * the region the video shows instead of the region the window server says the window covers.
 *
 * # Why the window's frame is not enough
 *
 * The ScreenCaptureKit helper sizes its output from the filter's `contentRect` and reports the
 * window's `kCGWindowBounds` as the capture rect. For an ordinary window those agree with what
 * ScreenCaptureKit draws. For a window in a macOS full-screen Space they do not: AppKit moves the
 * title bar and toolbar into a separate full-screen toolbar window, the browser window's own
 * frame shrinks to the area below it, and ScreenCaptureKit still draws the whole composite,
 * toolbar included. With `scalesToFit` it shrinks that taller picture into the buffer sized for
 * the shorter frame, keeping its aspect, which leaves black on the right.
 *
 * Measured on a MacBook Air 15" (1710x1112 pt), Chrome full screen with its toolbar shown:
 * window frame (0, 161, 1710, 951) pt, output 3420x1902 px, but the frame holds the screen from
 * y = 39.3 to 1112 (1710x1072.7 pt) drawn at 0.8866, 1516 pt wide, with 194 pt of black on the
 * right. Normalized against the window frame, every cursor sample sat above and right of the
 * pointer, by up to 108 pt (the toolbar) at the top of the page.
 *
 * ScreenCaptureKit says what it drew in each frame's attachments: `contentRect` (where in the
 * buffer, in points) and `contentScale` (drawn size over source size). That gives the source's
 * size exactly. Its position on screen is not reported, so it is anchored to the window: centred
 * horizontally and sharing its bottom edge, which is where the full-screen toolbar leaves it
 * (the extra region is above the window). When the source and the window are the same size,
 * which is every ordinary window, the anchor makes no difference and the result is the window.
 *
 * No imports on purpose: `scripts/remap-mac-window-cursor.mts` runs this file directly in Node.
 */

export interface CaptureRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** What one ScreenCaptureKit frame says about how its content was drawn. */
export interface MacCaptureFrameGeometry {
	/** Output buffer size, pixels. */
	outputWidth: number;
	outputHeight: number;
	/** Buffer pixels per point (`SCStreamFrameInfo.scaleFactor`). */
	scaleFactor: number;
	/** Where the content was drawn in the buffer, points (`SCStreamFrameInfo.contentRect`). */
	contentRect: CaptureRect;
	/** Drawn size over source size (`SCStreamFrameInfo.contentScale`); 1 when not scaled. */
	contentScale: number;
}

/** Below this, in points, a computed rect is treated as equal to the window frame. */
const SAME_RECT_TOLERANCE_PT = 0.5;

function isPositive(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

export function readCaptureRect(value: unknown): CaptureRect | null {
	if (!value || typeof value !== "object") {
		return null;
	}
	const rect = value as Record<string, unknown>;
	if (
		!isFiniteNumber(rect.x) ||
		!isFiniteNumber(rect.y) ||
		!isPositive(rect.width) ||
		!isPositive(rect.height)
	) {
		return null;
	}
	return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

/** Validates a helper's `frameGeometry` payload; null when anything needed is missing. */
export function readMacCaptureFrameGeometry(value: unknown): MacCaptureFrameGeometry | null {
	if (!value || typeof value !== "object") {
		return null;
	}
	const geometry = value as Record<string, unknown>;
	const contentRect = readCaptureRect(geometry.contentRect);
	if (
		!contentRect ||
		!isPositive(geometry.outputWidth) ||
		!isPositive(geometry.outputHeight) ||
		!isPositive(geometry.scaleFactor)
	) {
		return null;
	}
	return {
		outputWidth: geometry.outputWidth,
		outputHeight: geometry.outputHeight,
		scaleFactor: geometry.scaleFactor,
		contentRect,
		contentScale: isPositive(geometry.contentScale) ? geometry.contentScale : 1,
	};
}

function sameRect(a: CaptureRect, b: CaptureRect) {
	return (
		Math.abs(a.x - b.x) < SAME_RECT_TOLERANCE_PT &&
		Math.abs(a.y - b.y) < SAME_RECT_TOLERANCE_PT &&
		Math.abs(a.width - b.width) < SAME_RECT_TOLERANCE_PT &&
		Math.abs(a.height - b.height) < SAME_RECT_TOLERANCE_PT
	);
}

/**
 * The screen rect (points, top-left origin) that maps onto the WHOLE output frame, black
 * padding included, for a window take. Normalizing a screen point against it gives the point's
 * position in the video. Returns `window` itself when the frame shows exactly the window.
 */
export function macWindowVideoBounds(
	window: CaptureRect,
	geometry: MacCaptureFrameGeometry,
): CaptureRect {
	const { contentRect, contentScale, scaleFactor } = geometry;
	const sourceWidth = contentRect.width / contentScale;
	const sourceHeight = contentRect.height / contentScale;
	const sourceX = window.x + (window.width - sourceWidth) / 2;
	const sourceY = window.y + window.height - sourceHeight;
	const bounds = {
		x: sourceX - contentRect.x / contentScale,
		y: sourceY - contentRect.y / contentScale,
		width: geometry.outputWidth / scaleFactor / contentScale,
		height: geometry.outputHeight / scaleFactor / contentScale,
	};
	return sameRect(bounds, window) ? window : bounds;
}

/** Re-expresses a point normalized against `from` as normalized against `to`. */
export function renormalizePoint(
	point: { cx: number; cy: number },
	from: CaptureRect,
	to: CaptureRect,
): { cx: number; cy: number } {
	const x = from.x + point.cx * from.width;
	const y = from.y + point.cy * from.height;
	return { cx: (x - to.x) / to.width, cy: (y - to.y) / to.height };
}

/**
 * For a recording made before the helper reported frame geometry: the geometry implied by the
 * picture itself. Such a window take's output was sized from the window frame, so the frame in
 * points IS the rect its cursor was normalized against, and the content box (the frame minus
 * its black padding, in pixels, drawn from the top-left) gives the scale: the source is as wide
 * as the window, so `contentScale = drawn width / window width`.
 */
export function legacyWindowTakeGeometry(
	outputWidth: number,
	outputHeight: number,
	scaleFactor: number,
	contentWidthPx: number,
	contentHeightPx: number,
): { window: CaptureRect; geometry: MacCaptureFrameGeometry } {
	const window = {
		x: 0,
		y: 0,
		width: outputWidth / scaleFactor,
		height: outputHeight / scaleFactor,
	};
	const contentRect = {
		x: 0,
		y: 0,
		width: contentWidthPx / scaleFactor,
		height: contentHeightPx / scaleFactor,
	};
	return {
		window,
		geometry: {
			outputWidth,
			outputHeight,
			scaleFactor,
			contentRect,
			contentScale: contentRect.width / window.width,
		},
	};
}
