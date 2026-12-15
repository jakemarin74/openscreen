// Cropping a recording to its real content: a macOS window take of a window in a full-screen
// Space carries a strip of black padding on the right (electron/media/contentCrop.ts finds it).
// The crop is the clip's ordinary `cropRegion`, the one the Edit clip dialog sets, so preview,
// export, framing and the cursor (mapped through the crop by the compositor) all follow.
//
// Applying it to clips that already have zooms or footage-placed annotations moves those into
// the cropped frame, so they stay on the same content: a zoom focus and a footage annotation are
// stored relative to the cropped picture, and before the crop that was the full frame.

import type { AxcutClip, AxcutDocument } from "../schema";

export type ContentCrop = { x: number; y: number; width: number; height: number };

const EPSILON = 1e-6;

export function isFullFrameCrop(crop: ContentCrop | null | undefined): boolean {
	return (
		!crop ||
		(Math.abs(crop.x) < EPSILON &&
			Math.abs(crop.y) < EPSILON &&
			Math.abs(crop.width - 1) < EPSILON &&
			Math.abs(crop.height - 1) < EPSILON)
	);
}

/** A crop that is usable as a `cropRegion`: inside the frame, not empty, not the full frame. */
export function isUsableContentCrop(crop: ContentCrop | null | undefined): crop is ContentCrop {
	if (!crop || isFullFrameCrop(crop)) return false;
	const values = [crop.x, crop.y, crop.width, crop.height];
	if (!values.every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) return false;
	if (crop.width <= 0 || crop.height <= 0) return false;
	return crop.x + crop.width <= 1 + EPSILON && crop.y + crop.height <= 1 + EPSILON;
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/** A point in fractions of the full frame, in fractions of `crop` (unclamped). */
export function pointInCrop(
	point: { cx: number; cy: number },
	crop: ContentCrop | null | undefined,
): { cx: number; cy: number } {
	if (!crop || isFullFrameCrop(crop)) return point;
	return {
		cx: (point.cx - crop.x) / Math.max(crop.width, EPSILON),
		cy: (point.cy - crop.y) / Math.max(crop.height, EPSILON),
	};
}

/** The clips of `assetId` that show its whole frame, i.e. that a content crop would change. */
export function clipsAwaitingContentCrop(document: AxcutDocument, assetId: string): AxcutClip[] {
	return document.timeline.clips.filter(
		(clip) => clip.assetId === assetId && isFullFrameCrop(clip.cropRegion),
	);
}

/**
 * Crops every uncropped clip of `assetId` to `crop`, and moves the zooms and footage-placed
 * annotations anchored to those clips into the cropped frame. Clips the user cropped already
 * are left alone. Returns the same document when nothing changes.
 */
export function applyContentCropToAsset(
	document: AxcutDocument,
	assetId: string,
	crop: ContentCrop,
): { document: AxcutDocument; clipIds: string[] } {
	if (!isUsableContentCrop(crop)) return { document, clipIds: [] };
	const targets = new Map(
		clipsAwaitingContentCrop(document, assetId).map((clip) => [clip.id, clip] as const),
	);
	if (targets.size === 0) return { document, clipIds: [] };
	const region = { x: crop.x, y: crop.y, width: crop.width, height: crop.height };

	const zoomRanges = document.zoomRanges.map((zoom) => {
		const clip = zoom.clipId ? targets.get(zoom.clipId) : undefined;
		if (!clip) return zoom;
		// A turned clip stores the focus where the viewer sees it: mirrored, in the crop's frame.
		const turned = clip.rotation === 180;
		const source = turned ? { cx: 1 - zoom.focus.cx, cy: 1 - zoom.focus.cy } : zoom.focus;
		const cropped = pointInCrop(source, crop);
		const viewed = turned ? { cx: 1 - cropped.cx, cy: 1 - cropped.cy } : cropped;
		return { ...zoom, focus: { cx: clamp01(viewed.cx), cy: clamp01(viewed.cy) } };
	});

	const annotations = document.annotations.map((annotation) => {
		const clip = annotation.clipId ? targets.get(annotation.clipId) : undefined;
		if (!clip || annotation.space === "frame") return annotation;
		const turned = clip.rotation === 180;
		const { position, size } = annotation;
		// Percent of the footage box, top-left corner; a turned clip's box is mirrored.
		const sourceX = turned ? 100 - position.x - size.width : position.x;
		const sourceY = turned ? 100 - position.y - size.height : position.y;
		const width = size.width / crop.width;
		const height = size.height / crop.height;
		const x = (sourceX - crop.x * 100) / crop.width;
		const y = (sourceY - crop.y * 100) / crop.height;
		const viewedX = turned ? 100 - x - width : x;
		const viewedY = turned ? 100 - y - height : y;
		return {
			...annotation,
			position: {
				x: annotation.type === "figure" ? Math.min(viewedX, 100) : clampPercent(viewedX),
				y: annotation.type === "figure" ? Math.min(viewedY, 100) : clampPercent(viewedY),
			},
			size: { width, height },
		};
	});

	return {
		document: {
			...document,
			timeline: {
				...document.timeline,
				clips: document.timeline.clips.map((clip) =>
					targets.has(clip.id) ? { ...clip, cropRegion: region } : clip,
				),
			},
			zoomRanges,
			annotations,
		},
		clipIds: [...targets.keys()],
	};
}

function clampPercent(value: number): number {
	return Math.max(0, Math.min(100, value));
}

/** The video recordings of `document` with at least one uncropped clip: what a content crop
 *  could still apply to. */
export function assetsAwaitingContentCrop(
	document: AxcutDocument,
): Array<{ assetId: string; path: string; durationSec?: number }> {
	return document.assets
		.filter(
			(asset) =>
				asset.kind === "video" &&
				Boolean(asset.originalPath) &&
				clipsAwaitingContentCrop(document, asset.id).length > 0,
		)
		.map((asset) => ({
			assetId: asset.id,
			path: asset.originalPath,
			...(asset.durationSec ? { durationSec: asset.durationSec } : {}),
		}));
}
