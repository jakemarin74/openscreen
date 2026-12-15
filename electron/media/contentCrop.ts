/**
 * The part of a recording's frame that holds real content, when the rest is blank padding.
 *
 * A macOS window take of a window in a full-screen Space is drawn by ScreenCaptureKit scaled to
 * fit a buffer sized for the window's own frame, so the frame carries a strip of exact black on
 * the right (Chrome on a MacBook Air 15": 3420x1902 frame, 3032x1902 content). See
 * `electron/native-bridge/cursor/recording/macWindowCaptureGeometry.ts`. The editor crops such a
 * clip to its content with the clip's ordinary crop, so framing, zooms and the cursor only ever
 * see the content.
 *
 * Two sources, in order:
 * - The capture sidecar (`<video>.capture.json`), written when a native macOS take stops, from
 *   the frame geometry ScreenCaptureKit reported. Exact.
 * - For a recording made before that: the frames themselves, sampled by ffmpeg. Deliberately
 *   conservative: a strip only counts when it is black in every sampled frame, sits on the
 *   right or the bottom edge only, and is mostly exact black (SCK's padding), never a dark page.
 *
 * Pure (no imports), so its tests run anywhere; the ffmpeg runner is `recordingContentCrop.ts`.
 */

/** A rectangle in frame pixels, top-left origin. */
export interface PixelBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** A crop in fractions (0-1) of the full frame: the clip's `cropRegion` shape. */
export interface CropFractions {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** One sampled frame, reduced to the brightest luma of each column and of each row. */
export interface FrameEdgeProfile {
	columnMax: Uint8Array;
	rowMax: Uint8Array;
}

/**
 * At or below this (full-range luma) a column counts as blank. Above 0 because the encoder rings
 * next to a sharp content edge: measured 1-2 on the few columns right of Chrome's content.
 */
export const BLANK_LUMA = 8;
/** Past the ringing next to the content, a padding strip is exact black (0, measured). */
export const PURE_BLACK_LUMA = 2;
/** How many columns (or rows) next to the content may ring above `PURE_BLACK_LUMA`. */
export const RINGING_MARGIN_PX = 16;
/** A strip narrower than this share of the frame is not worth a crop. */
export const MIN_STRIP_FRACTION = 0.02;
/** A strip wider than this share is not padding: something else is going on. */
export const MAX_STRIP_FRACTION = 0.5;
/** Fewer frames with any content than this, and the picture says nothing reliable. */
export const MIN_CONTENT_FRAMES = 2;

/** Brightest value of each column and of each row of a gray (one byte per pixel) frame. */
export function frameEdgeProfile(
	gray: Uint8Array,
	width: number,
	height: number,
): FrameEdgeProfile {
	const columnMax = new Uint8Array(width);
	const rowMax = new Uint8Array(height);
	for (let y = 0; y < height; y++) {
		const row = y * width;
		let best = 0;
		for (let x = 0; x < width; x++) {
			const value = gray[row + x];
			if (value > best) best = value;
			if (value > columnMax[x]) columnMax[x] = value;
		}
		rowMax[y] = best;
	}
	return { columnMax, rowMax };
}

/** How many values at the end of `values` are at or below `level`. */
function trailingAtMost(values: Uint8Array, level: number): number {
	let count = 0;
	for (let i = values.length - 1; i >= 0 && values[i] <= level; i--) count++;
	return count;
}

/** How many values at the start of `values` are at or below `level`. */
function leadingAtMost(values: Uint8Array, level: number): number {
	let count = 0;
	while (count < values.length && values[count] <= level) count++;
	return count;
}

/** Whether the outer part of a trailing strip of `strip` values is exact black. */
function outerStripIsPure(values: Uint8Array, strip: number): boolean {
	const end = values.length;
	for (let i = end - strip + Math.min(RINGING_MARGIN_PX, strip); i < end; i++) {
		if (values[i] > PURE_BLACK_LUMA) return false;
	}
	return true;
}

/**
 * The content box of a frame with a blank strip on its right or bottom edge, from a few sampled
 * frames, or null when there is no such strip or the evidence is not conclusive.
 *
 * Conservative by construction:
 * - frames with no content at all (a black frame at the start) say nothing and are skipped, and
 *   at least `MIN_CONTENT_FRAMES` must remain;
 * - the strip is the narrowest blank run over ALL those frames, so content reaching the edge in
 *   any one of them cancels the crop;
 * - the opposite edge (left for a right strip, top for a bottom strip) must show content in
 *   some frame: blank on both sides is a dark page or a letterboxed video, not padding;
 * - only one axis may be padded (scale-to-fit pads one), between `MIN_STRIP_FRACTION` and
 *   `MAX_STRIP_FRACTION` of the frame;
 * - past the ringing margin next to the content, every sampled value in the strip is exact black.
 */
export function detectPaddingContentBox(
	width: number,
	height: number,
	frames: readonly FrameEdgeProfile[],
): PixelBox | null {
	if (width <= 0 || height <= 0) return null;
	const usable = frames.filter(
		(frame) =>
			frame.columnMax.length === width &&
			frame.rowMax.length === height &&
			frame.columnMax.some((value) => value > BLANK_LUMA),
	);
	if (usable.length < MIN_CONTENT_FRAMES) return null;

	const right = Math.min(...usable.map((frame) => trailingAtMost(frame.columnMax, BLANK_LUMA)));
	const bottom = Math.min(...usable.map((frame) => trailingAtMost(frame.rowMax, BLANK_LUMA)));
	const left = Math.min(...usable.map((frame) => leadingAtMost(frame.columnMax, BLANK_LUMA)));
	const top = Math.min(...usable.map((frame) => leadingAtMost(frame.rowMax, BLANK_LUMA)));

	const counts = (strip: number, size: number) =>
		strip >= size * MIN_STRIP_FRACTION && strip <= size * MAX_STRIP_FRACTION;
	const rightStrip = counts(right, width);
	const bottomStrip = counts(bottom, height);
	if (rightStrip === bottomStrip) return null;

	if (rightStrip) {
		if (left > 0) return null;
		if (!usable.every((frame) => outerStripIsPure(frame.columnMax, right))) return null;
		return { x: 0, y: 0, width: width - right, height };
	}
	if (top > 0) return null;
	if (!usable.every((frame) => outerStripIsPure(frame.rowMax, bottom))) return null;
	return { x: 0, y: 0, width, height: height - bottom };
}

/** A ScreenCaptureKit frame's geometry, as the helper reports it (points, see `MacCaptureFrameGeometry`). */
export interface FrameGeometryLike {
	outputWidth: number;
	outputHeight: number;
	scaleFactor: number;
	contentRect: { x: number; y: number; width: number; height: number };
}

/**
 * The content box, in output pixels, of every frame geometry a take reported: the union of their
 * drawn rects, rounded outward so no content pixel is ever cropped. Null when there is none or
 * the output size changed mid-take (it cannot, but then nothing would be safe to crop).
 */
export function contentBoxFromFrameGeometries(
	geometries: readonly FrameGeometryLike[],
): { width: number; height: number; contentBox: PixelBox } | null {
	const first = geometries[0];
	if (!first) return null;
	const { outputWidth, outputHeight } = first;
	let x0 = Number.POSITIVE_INFINITY;
	let y0 = Number.POSITIVE_INFINITY;
	let x1 = Number.NEGATIVE_INFINITY;
	let y1 = Number.NEGATIVE_INFINITY;
	for (const geometry of geometries) {
		if (geometry.outputWidth !== outputWidth || geometry.outputHeight !== outputHeight) return null;
		const { contentRect, scaleFactor } = geometry;
		x0 = Math.min(x0, contentRect.x * scaleFactor);
		y0 = Math.min(y0, contentRect.y * scaleFactor);
		x1 = Math.max(x1, (contentRect.x + contentRect.width) * scaleFactor);
		y1 = Math.max(y1, (contentRect.y + contentRect.height) * scaleFactor);
	}
	// Half a pixel of float slack, then outward.
	const left = Math.max(0, Math.floor(x0 + 0.5));
	const top = Math.max(0, Math.floor(y0 + 0.5));
	const right = Math.min(outputWidth, Math.ceil(x1 - 0.5));
	const bottom = Math.min(outputHeight, Math.ceil(y1 - 0.5));
	if (right <= left || bottom <= top) return null;
	return {
		width: outputWidth,
		height: outputHeight,
		contentBox: { x: left, y: top, width: right - left, height: bottom - top },
	};
}

/**
 * The crop that shows only `box` of a `width` x `height` frame, or null when the padding around
 * it is under `MIN_STRIP_FRACTION` on every side (not worth a crop, and within measuring noise).
 */
export function cropForContentBox(
	box: PixelBox,
	width: number,
	height: number,
): CropFractions | null {
	if (width <= 0 || height <= 0 || box.width <= 0 || box.height <= 0) return null;
	const x = Math.max(0, Math.min(box.x, width));
	const y = Math.max(0, Math.min(box.y, height));
	const w = Math.min(box.width, width - x);
	const h = Math.min(box.height, height - y);
	if (w <= 0 || h <= 0) return null;
	const sides = [x / width, y / height, (width - x - w) / width, (height - y - h) / height];
	if (sides.every((side) => side < MIN_STRIP_FRACTION)) return null;
	return { x: x / width, y: y / height, width: w / width, height: h / height };
}

/** `<video>.capture.json`: what a native take's frames really show. */
export const CAPTURE_SIDECAR_SUFFIX = ".capture.json";

export interface CaptureSidecar {
	version: 1;
	/** The video frame size the box is measured in; 0 when unknown (no box). */
	width: number;
	height: number;
	/** The drawn content, in frame pixels; null when the whole frame is content (a display take). */
	contentBox: PixelBox | null;
}

function isNonNegativeFinite(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Validates a parsed capture sidecar; null when it is not one this build understands. */
export function readCaptureSidecar(value: unknown): CaptureSidecar | null {
	if (!value || typeof value !== "object") return null;
	const sidecar = value as Record<string, unknown>;
	if (sidecar.version !== 1) return null;
	if (!isNonNegativeFinite(sidecar.width) || !isNonNegativeFinite(sidecar.height)) return null;
	if (sidecar.contentBox === null) {
		return { version: 1, width: sidecar.width, height: sidecar.height, contentBox: null };
	}
	if (sidecar.width === 0 || sidecar.height === 0) return null;
	const box = sidecar.contentBox as Record<string, unknown> | undefined;
	if (
		!box ||
		!isNonNegativeFinite(box.x) ||
		!isNonNegativeFinite(box.y) ||
		!isNonNegativeFinite(box.width) ||
		!isNonNegativeFinite(box.height)
	) {
		return null;
	}
	return {
		version: 1,
		width: sidecar.width,
		height: sidecar.height,
		contentBox: { x: box.x, y: box.y, width: box.width, height: box.height },
	};
}

/** Size and length of the first video stream, from ffmpeg's listing of its input (`ffmpeg -i`). */
export function parseVideoListing(
	listing: string,
): { width: number; height: number; durationSec: number | null } | null {
	const stream = listing.match(/^\s*Stream #0:\d+\S*: Video:.*?, (\d{2,5})x(\d{2,5})(?=[\s,[]|$)/m);
	if (!stream) return null;
	const width = Number(stream[1]);
	const height = Number(stream[2]);
	const duration = listing.match(/Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/);
	const durationSec = duration
		? Math.round(
				(Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3])) * 1000,
			) / 1000
		: null;
	return { width, height, durationSec };
}

/** When to sample a recording of `durationSec`: spread over it, away from both ends. */
export function sampleTimesSec(durationSec: number | null | undefined): number[] {
	if (!durationSec || !Number.isFinite(durationSec) || durationSec <= 0) return [0.5, 2, 5];
	return [0.1, 0.3, 0.5, 0.7, 0.9].map((share) => Math.round(durationSec * share * 1000) / 1000);
}
