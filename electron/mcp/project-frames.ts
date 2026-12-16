// A project's frames, composed as its export would compose them, without exporting: what the MCP
// server's getFrames shows of an edited project, and the eyes of the in-app chat.

import {
	projectRawTimelineSecToPlayback,
	readSpeedRegions,
} from "../../src/lib/ai-edition/document/timeline";
import type { AxcutDocument } from "../../src/lib/ai-edition/schema";
import type { CompositorClipInput } from "../../src/native/contracts";
import { buildNativeClipList, buildSceneDescription } from "../../src/native/sceneDescription";

/** exportVideo's frame rate when none is asked: the grid frames are rendered on. */
export const EXPORT_FPS = 60;
// A seek to the exact end shows no frame in Chromium; stop one frame short of it.
const END_MARGIN_SEC = 1 / 60;

/** Frames of a timeline composed as its export would compose them: the addon's `renderFrames`
 *  (`frames` are indices on the `fps` grid, JPEG at most `maxWidth` wide). `null` when the addon
 *  cannot. */
export type RenderFrames = (
	clips: CompositorClipInput[],
	sceneJson: string,
	fps: number,
	frames: number[],
	maxWidth: number,
) => Promise<Array<{ index: number; width: number; height: number; jpeg: Buffer }> | null>;

/** The stretch of a video a client asks to see frames of; an open end is the video's own. */
export interface FrameSpan {
	startSec?: number;
	endSec?: number;
}

/** One moment looked at: what is said before its picture, and the picture when there is one. */
export interface Shot {
	caption: string;
	/** The moment, in the seconds the client asked in. */
	sec: number;
	jpeg: Buffer | null;
	/** The picture's size in pixels, when the renderer says it. */
	size?: { width: number; height: number };
}

/**
 * The times to grab: `atSec` clamped inside the video, else `count` of them. Over a `span`
 * they run from one of its ends to the other, both shown: a transition is read from its first
 * frame to its last. Over the whole video they sit centred in equal slices, clear of a black
 * first frame.
 */
export function frameTimes(
	durationSec: number,
	atSec: number[] | null,
	count: number,
	span: FrameSpan = {},
): number[] {
	const last = Math.max(0, durationSec - END_MARGIN_SEC);
	if (atSec) return atSec.map((t) => Math.min(t, last));
	if (span.startSec === undefined && span.endSec === undefined) {
		return Array.from({ length: count }, (_, i) =>
			Math.min(((i + 0.5) * durationSec) / count, last),
		);
	}
	const from = Math.min(span.startSec ?? 0, last);
	const to = Math.max(from, Math.min(span.endSec ?? last, last));
	if (count === 1) return [(from + to) / 2];
	return Array.from({ length: count }, (_, i) => from + ((to - from) * i) / (count - 1));
}

/**
 * Where a ruler second plays in the export: the exporter's own projection, through the trims
 * (holes in the ruler that the export skips) and the speed regions (spans it plays faster).
 */
export function programmeSecOf(document: AxcutDocument, rulerSec: number): number {
	return projectRawTimelineSecToPlayback(
		document.timeline.clips,
		document.timeline.trimRanges,
		rulerSec,
		readSpeedRegions(document),
	);
}

/**
 * The frames at `atSec` ruler seconds, or `count` of them over `span`, on the export's default
 * frame grid. A string is why there are none; `null` when the addon cannot render them.
 */
export async function renderProjectShots(
	renderFrames: RenderFrames,
	document: AxcutDocument,
	query: FrameSpan & { atSec?: number[] },
	count: number,
	maxWidth: number,
): Promise<Shot[] | string | null> {
	// The frame grid below counts every clip, the render only those with media: past a clip
	// without one, the two would disagree on which frame a moment is.
	const paths = new Map(document.assets.map((asset) => [asset.id, asset.originalPath]));
	if (document.timeline.clips.some((clip) => !paths.get(clip.assetId))) {
		return "A clip on this timeline has no media file: its frames cannot be placed.";
	}
	const clips = buildNativeClipList(document);
	if (clips.length === 0) return "This project's timeline has no clip to show.";
	const rulerEndSec = Math.max(0, ...document.timeline.clips.map((clip) => clip.timelineEndSec));
	// Asked times are kept as asked up to the end: the clamp to the last frame is made on the
	// output's frames below, where a slowed end does not stretch it.
	const times = query.atSec
		? query.atSec.map((sec) => Math.min(sec, rulerEndSec))
		: frameTimes(rulerEndSec, null, count, query);
	const lastIndex = Math.max(
		0,
		Math.ceil(programmeSecOf(document, rulerEndSec) * EXPORT_FPS - 1e-6) - 1,
	);
	// The output frame showing at that moment: the last one that starts at or before it.
	const indices = times.map((sec) =>
		Math.min(Math.floor(programmeSecOf(document, sec) * EXPORT_FPS + 1e-6), lastIndex),
	);
	let frames: Awaited<ReturnType<RenderFrames>>;
	try {
		const scene = JSON.stringify(buildSceneDescription(document));
		frames = await renderFrames(clips, scene, EXPORT_FPS, indices, maxWidth);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return `The frames could not be rendered: ${message}`;
	}
	if (!frames) return null;
	const byIndex = new Map(frames.map((frame) => [frame.index, frame]));
	return times.map((sec, i) => {
		const frame = byIndex.get(indices[i]);
		return {
			caption: `${sec.toFixed(2)}s on the ruler`,
			sec,
			jpeg: frame?.jpeg ?? null,
			...(frame ? { size: { width: frame.width, height: frame.height } } : {}),
		};
	});
}
