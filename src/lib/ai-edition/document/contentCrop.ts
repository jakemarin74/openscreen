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
const FULL_FRAME: ContentCrop = { x: 0, y: 0, width: 1, height: 1 };

function sameCrop(a: ContentCrop | null | undefined, b: ContentCrop | null | undefined): boolean {
	const [p, q] = [a ?? FULL_FRAME, b ?? FULL_FRAME];
	return (["x", "y", "width", "height"] as const).every((k) => Math.abs(p[k] - q[k]) < EPSILON);
}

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
 * Gives the clips `clipIds` a new crop (`null`: the whole frame), and keeps everything placed on
 * their footage on the same content: zoom focus points and footage annotations are stored
 * relative to the cropped picture, so they are carried from the old crop to the new one. A blur
 * is trimmed to what stays in the picture, and goes away with content that is cropped out
 * entirely. Does not fold or relay the clips. Pure.
 */
export function recropClips(
	document: AxcutDocument,
	clipIds: ReadonlySet<string>,
	crop: ContentCrop | null,
): AxcutDocument {
	const targets = new Map(
		document.timeline.clips
			.filter((clip) => clipIds.has(clip.id))
			.map((clip) => [clip.id, clip] as const),
	);
	const to = crop ?? FULL_FRAME;
	const region = crop
		? { x: crop.x, y: crop.y, width: crop.width, height: crop.height }
		: undefined;
	const moves = (clip: AxcutClip) => !sameCrop(clip.cropRegion, to);

	const zoomRanges = document.zoomRanges.map((zoom) => {
		const clip = zoom.clipId ? targets.get(zoom.clipId) : undefined;
		if (!clip || !moves(clip)) return zoom;
		const from = clip.cropRegion ?? FULL_FRAME;
		// A turned clip stores the focus where the viewer sees it: mirrored, in the crop's frame.
		const turned = clip.rotation === 180;
		const seen = turned ? { cx: 1 - zoom.focus.cx, cy: 1 - zoom.focus.cy } : zoom.focus;
		const source = { cx: from.x + seen.cx * from.width, cy: from.y + seen.cy * from.height };
		const cropped = pointInCrop(source, to);
		const viewed = turned ? { cx: 1 - cropped.cx, cy: 1 - cropped.cy } : cropped;
		return { ...zoom, focus: { ...zoom.focus, cx: clamp01(viewed.cx), cy: clamp01(viewed.cy) } };
	});

	const annotations = document.annotations.flatMap((annotation) => {
		const clip = annotation.clipId ? targets.get(annotation.clipId) : undefined;
		if (!clip || annotation.space === "frame" || !moves(clip)) return [annotation];
		const from = clip.cropRegion ?? FULL_FRAME;
		const turned = clip.rotation === 180;
		const { position, size } = annotation;
		// Percent of the cropped picture, top-left corner; a turned clip's box is mirrored.
		const carry = (x: number, y: number) => {
			const [u, v] = turned ? [100 - x, 100 - y] : [x, y];
			const cropped = {
				x: (from.x * 100 + u * from.width - to.x * 100) / to.width,
				y: (from.y * 100 + v * from.height - to.y * 100) / to.height,
			};
			return turned ? { x: 100 - cropped.x, y: 100 - cropped.y } : cropped;
		};
		const start = carry(position.x, position.y);
		const end = carry(position.x + size.width, position.y + size.height);
		if (annotation.type === "blur") {
			const x0 = clampPercent(start.x);
			const y0 = clampPercent(start.y);
			const width = clampPercent(end.x) - x0;
			const height = clampPercent(end.y) - y0;
			if (width < EPSILON || height < EPSILON) return [];
			const freehandPoints = annotation.blurData?.freehandPoints?.map((p) => {
				const point = carry(p.x, p.y);
				return { x: clampPercent(point.x), y: clampPercent(point.y) };
			});
			return [
				{
					...annotation,
					position: { x: x0, y: y0 },
					size: { width, height },
					...(annotation.blurData && freehandPoints
						? { blurData: { ...annotation.blurData, freehandPoints } }
						: {}),
				},
			];
		}
		const figure = annotation.type === "figure";
		return [
			{
				...annotation,
				position: {
					x: figure ? Math.min(start.x, 100) : clampPercent(start.x),
					y: figure ? Math.min(start.y, 100) : clampPercent(start.y),
				},
				size: { width: end.x - start.x, height: end.y - start.y },
			},
		];
	});

	return {
		...document,
		timeline: {
			...document.timeline,
			clips: document.timeline.clips.map((clip) =>
				targets.has(clip.id) ? { ...clip, cropRegion: region } : clip,
			),
		},
		zoomRanges,
		annotations,
	};
}

/**
 * The clips one crop fits as well as `clipId`, itself included: the same recording, or another
 * of the same picture size, cropped the same way and the same way up today.
 */
export function clipsSharingCrop(document: AxcutDocument, clipId: string): string[] {
	const clips = document.timeline.clips;
	const clip = clips.find((c) => c.id === clipId);
	if (!clip) return [];
	const sizeOf = (assetId: string) => document.assets.find((a) => a.id === assetId)?.video;
	const size = sizeOf(clip.assetId);
	return clips
		.filter((c) => {
			const other = sizeOf(c.assetId);
			const samePicture =
				c.assetId === clip.assetId ||
				(!!size?.width && size.width === other?.width && size.height === other?.height);
			return (
				samePicture &&
				sameCrop(c.cropRegion, clip.cropRegion) &&
				(c.rotation ?? 0) === (clip.rotation ?? 0)
			);
		})
		.map((c) => c.id);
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
	const clipIds = clipsAwaitingContentCrop(document, assetId).map((clip) => clip.id);
	if (clipIds.length === 0) return { document, clipIds };
	return { document: recropClips(document, new Set(clipIds), crop), clipIds };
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
