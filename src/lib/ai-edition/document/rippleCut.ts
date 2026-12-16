// A ripple cut: the stretch is taken OUT of the timeline, not skipped over.
//
// The overlay cut (`timeline.trimRanges`) leaves the ruler at full length and has playback
// jump the gap. A ripple cut does what an editor's scissors do: the clip under each end of the
// stretch is cut there, the piece in between leaves the timeline, and everything after slides
// left to close the hole. The recording itself is untouched; the pieces either side simply play
// less of it, and pulling a clip's edge back out restores what was cut.
//
// Nothing here moves a region by hand. Every modifier (zoom, annotation, step label, speed,
// layout, Full Camera, shader effect) and every audio take is anchored to a clip by source time,
// so the existing clip pass does it all: the split hands each row to the piece it sits on
// (`handOutAnchors`), the removed piece takes its rows with it, rows straddling an end are
// clamped to what is left, and the derived ruler positions are refreshed against the shorter
// timeline (`withClipsChanged` -> `rederiveRegionMs`). An audio take that ran across the cut
// loses the stretch under it and goes on playing its own audio over the footage after it, the
// same way a cut silences the words under it (`reanchorAudioTracks` splits it there).
//
// Title and end cards are never cut into or removed; an inserted word or an imported still is
// removed only when the whole of it is inside the stretch. Pure.

import type { AxcutAsset, AxcutClip, AxcutDocument, AxcutTrimRange } from "../schema";
import { isGeneratedAssetId, isStillAsset } from "../timeline/clip-parts";
import { removedRawSpans } from "../timeline/programme-time";
import { dropUnusedGeneratedMedia } from "./audioTracks";
import { brandCardClipIds } from "./brandCardIds";
import { createId } from "./ids";
import { mapAllRegionCollections, resequenceClips, withClipsChanged } from "./timeline";

/** A cut end closer than this to a clip's edge lands on the edge: no sliver of a clip is made. */
const EDGE_SEC = 0.01;
/** A stretch shorter than this is not a cut. */
export const MIN_RIPPLE_CUT_SEC = 0.02;

export interface RawSpan {
	startSec: number;
	endSec: number;
}

function canSplit(clip: AxcutClip, asset: AxcutAsset | undefined, cards: Set<string>): boolean {
	if (cards.has(clip.id) || isGeneratedAssetId(clip.assetId)) return false;
	if (!asset || asset.kind !== "video" || isStillAsset(asset)) return false;
	return clip.sourceEndSec !== undefined && clip.sourceEndSec > clip.sourceStartSec;
}

type AnchoredRow = {
	id: string;
	clipId?: string;
	sourceStartSec?: number;
	sourceEndSec?: number;
	startSec?: number;
	endSec?: number;
};

/**
 * Hand every row anchored to clip `from` to the half it sits on: wholly left of the cut it
 * stays on `from`, wholly right it moves to `to` (same id), across the cut it is copied onto
 * both and the clip pass clamps each copy to its half. `insertion.ts#fanOutAnchors` copies
 * every row onto both halves, which is right for a cut nobody removes; here one half is about
 * to leave, and a row that only ever sat on the other half must keep its id (selection,
 * step labels and the undo diff all key on it).
 */
function handOutAnchors(
	document: AxcutDocument,
	from: string,
	to: string,
	cutSourceSec: number,
	keep: "left" | "right",
): AxcutDocument {
	const leftId = keep === "left" ? from : to;
	const rightId = keep === "left" ? to : from;
	const hand = <T extends AnchoredRow>(rows: readonly T[] | undefined): T[] =>
		(rows ?? []).flatMap((row) => {
			if (row.clipId !== from) return [row];
			const lo = row.sourceStartSec ?? row.startSec;
			const hi = row.sourceEndSec ?? row.endSec;
			if (lo === undefined || hi === undefined) {
				return [
					{ ...row, clipId: leftId },
					{ ...row, id: createId("frag"), clipId: rightId },
				];
			}
			if (hi <= cutSourceSec + 1e-6) return [{ ...row, clipId: leftId }];
			if (lo >= cutSourceSec - 1e-6) return [{ ...row, clipId: rightId }];
			return keep === "left"
				? [
						{ ...row, clipId: leftId },
						{ ...row, id: createId("frag"), clipId: rightId },
					]
				: [
						{ ...row, id: createId("frag"), clipId: leftId },
						{ ...row, clipId: rightId },
					];
		});
	// Audio is kept out of the shared walk and handed out on its own: that walk also re-anchors
	// the takes, which is the final clip pass's job once every split is in.
	const handed = mapAllRegionCollections({ ...document, audioTracks: [] }, hand);
	return {
		...handed,
		timeline: { ...handed.timeline, trimRanges: hand(handed.timeline.trimRanges) },
		audioTracks: hand(document.audioTracks),
	};
}

/** Cut the clip playing ruler second `atSec` in two. `keep` says which half keeps the clip's
 *  id: the one that stays on the timeline. Returns the ids of both halves, so the caller can
 *  tidy what the split handed to each. */
function splitAt(
	document: AxcutDocument,
	atSec: number,
	cards: Set<string>,
	keep: "left" | "right",
): { document: AxcutDocument; pieces: string[] } {
	const clip = document.timeline.clips.find(
		(c) => atSec > c.timelineStartSec + EDGE_SEC && atSec < c.timelineEndSec - EDGE_SEC,
	);
	const asset = clip && document.assets.find((a) => a.id === clip.assetId);
	if (!clip || !canSplit(clip, asset, cards)) return { document, pieces: [] };
	const cut = clip.sourceStartSec + (atSec - clip.timelineStartSec);
	const freshId = createId("clip");
	const left: AxcutClip = {
		...clip,
		id: keep === "left" ? clip.id : freshId,
		sourceEndSec: cut,
		timelineEndSec: atSec,
		...(keep === "left" ? {} : { wordRefs: [] }),
	};
	const right: AxcutClip = {
		...clip,
		id: keep === "left" ? freshId : clip.id,
		sourceStartSec: cut,
		timelineStartSec: atSec,
		...(keep === "left" ? { wordRefs: [] } : {}),
	};
	const clips = document.timeline.clips.flatMap((c) => (c.id === clip.id ? [left, right] : [c]));
	const next: AxcutDocument = {
		...document,
		timeline: { ...document.timeline, clips: resequenceClips(clips) },
	};
	return {
		document: handOutAnchors(next, clip.id, freshId, cut, keep),
		pieces: [clip.id, freshId],
	};
}

/** A split hands every trim on the clip to both halves; keep each one only where it still
 *  overlaps its half, so no row names footage its clip no longer plays. */
function clampTrims(
	trims: AxcutTrimRange[],
	clips: AxcutClip[],
	touched: Set<string>,
): AxcutTrimRange[] {
	const byId = new Map(clips.map((c) => [c.id, c]));
	return trims.flatMap((trim) => {
		if (!trim.clipId || !touched.has(trim.clipId)) return [trim];
		const clip = byId.get(trim.clipId);
		if (!clip || clip.sourceEndSec === undefined) return [];
		const startSec = Math.max(trim.startSec, clip.sourceStartSec);
		const endSec = Math.min(trim.endSec, clip.sourceEndSec);
		return endSec - startSec > 1e-3 ? [{ ...trim, startSec, endSec }] : [];
	});
}

/**
 * The document with ruler seconds `startSec`..`endSec` taken out of the timeline. Returns the
 * same document when nothing there can be removed (a gap, a card, the whole timeline).
 */
export function rippleDeleteRawSpan(
	document: AxcutDocument,
	startSec: number,
	endSec: number,
): AxcutDocument {
	return rippleDeleteRawSpans(document, [{ startSec, endSec }]);
}

/** Several stretches in one pass, so the caller saves them as one undo step. Spans are in
 *  ruler seconds of the document as given; they are cut from the last to the first, so each
 *  one still names the footage it named before the others moved anything. */
export function rippleDeleteRawSpans(
	document: AxcutDocument,
	spans: readonly RawSpan[],
): AxcutDocument {
	const ordered = spans
		.map((s) => ({
			startSec: Math.max(0, Math.min(s.startSec, s.endSec)),
			endSec: Math.max(s.startSec, s.endSec),
		}))
		.filter((s) => s.endSec - s.startSec >= MIN_RIPPLE_CUT_SEC)
		.sort((a, b) => b.startSec - a.startSec);
	if (ordered.length === 0) return document;
	const cards = brandCardClipIds(document);
	let doc = document;
	const touched = new Set<string>();
	const doomed = new Set<string>();
	for (const span of ordered) {
		const atStart = splitAt(doc, span.startSec, cards, "left");
		const atEnd = splitAt(atStart.document, span.endSec, cards, "right");
		doc = atEnd.document;
		for (const id of [...atStart.pieces, ...atEnd.pieces]) touched.add(id);
		for (const clip of doc.timeline.clips) {
			if (cards.has(clip.id)) continue;
			if (
				clip.timelineStartSec >= span.startSec - EDGE_SEC &&
				clip.timelineEndSec <= span.endSec + EDGE_SEC
			) {
				doomed.add(clip.id);
			}
		}
		// Later (earlier-on-the-ruler) spans are measured on the uncut ruler: drop nothing yet,
		// so the positions they name still hold. The splits above do not move anything.
	}
	if (doomed.size === 0) return document;
	const survivors = doc.timeline.clips.filter((clip) => !doomed.has(clip.id));
	// Cutting everything away would leave nothing to edit: that is a delete, not a cut.
	if (survivors.length === 0) return document;
	const trimmed: AxcutDocument = {
		...doc,
		timeline: {
			...doc.timeline,
			trimRanges: clampTrims(
				doc.timeline.trimRanges.filter((t) => !(t.clipId && doomed.has(t.clipId))),
				doc.timeline.clips,
				touched,
			),
		},
	};
	return dropUnusedGeneratedMedia(withClipsChanged(trimmed, survivors));
}

/**
 * Turn overlay cuts (`timeline.trimRanges`) into ripple cuts: the stretch each one skips is taken
 * out and the timeline closes up. `trimIds` says which; all of them when absent. A cut that cannot
 * ripple (on a title card or an inserted word) stays as it is. Pure.
 */
export function closeTrims(document: AxcutDocument, trimIds?: ReadonlySet<string>): AxcutDocument {
	const cards = brandCardClipIds(document);
	const fixed = new Set(
		document.timeline.clips
			.filter((clip) => cards.has(clip.id) || isGeneratedAssetId(clip.assetId))
			.map((clip) => clip.id),
	);
	const closing = document.timeline.trimRanges.filter(
		(trim) => (!trimIds || trimIds.has(trim.id)) && !(trim.clipId && fixed.has(trim.clipId)),
	);
	if (closing.length === 0) return document;
	const spans = removedRawSpans(document.timeline.clips, closing).filter(
		(span) => span.trimIds.length > 0,
	);
	const gone = new Set(closing.map((trim) => trim.id));
	const open: AxcutDocument = {
		...document,
		timeline: {
			...document.timeline,
			trimRanges: document.timeline.trimRanges.filter((trim) => !gone.has(trim.id)),
		},
	};
	const closed = rippleDeleteRawSpans(open, spans);
	return closed === open ? document : closed;
}

/** The shortest a clip can be trimmed to by dragging its edge. */
export const MIN_EDGE_TRIM_CLIP_SEC = 0.1;

/**
 * Whether a clip shows edge-trim handles: recorded footage and imported media, not a title or
 * end card (its length lives in its own dialog) or an inserted word (it is as long as the word).
 */
export function canEdgeTrimClip(document: AxcutDocument, clipId: string): boolean {
	const clip = document.timeline.clips.find((c) => c.id === clipId);
	if (!clip || isGeneratedAssetId(clip.assetId)) return false;
	if (brandCardClipIds(document).has(clipId)) return false;
	return clip.sourceEndSec !== undefined && clip.sourceEndSec > clip.sourceStartSec;
}

/**
 * How far each edge of a clip may be dragged, in its media's own seconds. Outward, to the ends
 * of the file, or to where the neighbour on that side picks up the same recording: a ripple cut
 * leaves `[0..5] [8..20]`, and pulling the first clip's right edge out stops at 8, where it
 * meets the second and the two become one clip again. Going past would play that footage twice.
 * Inward, to a sliver of a clip.
 */
export function clipEdgeTrimBounds(
	document: AxcutDocument,
	clipId: string,
): { minStartSec: number; maxStartSec: number; minEndSec: number; maxEndSec: number } | null {
	const clips = document.timeline.clips;
	const index = clips.findIndex((c) => c.id === clipId);
	const clip = clips[index];
	if (!clip || clip.sourceEndSec === undefined) return null;
	const asset = document.assets.find((a) => a.id === clip.assetId);
	const fileEnd = Math.max(clip.sourceEndSec, asset?.durationSec ?? clip.sourceEndSec);
	const prev = clips[index - 1];
	const next = clips[index + 1];
	let minStartSec = 0;
	if (
		prev &&
		prev.assetId === clip.assetId &&
		prev.sourceEndSec !== undefined &&
		prev.sourceEndSec <= clip.sourceStartSec + 1e-6
	) {
		minStartSec = Math.max(minStartSec, prev.sourceEndSec);
	}
	let maxEndSec = fileEnd;
	if (next && next.assetId === clip.assetId && next.sourceStartSec >= clip.sourceEndSec - 1e-6) {
		maxEndSec = Math.min(maxEndSec, next.sourceStartSec);
	}
	return {
		minStartSec,
		maxStartSec: Math.max(minStartSec, clip.sourceEndSec - MIN_EDGE_TRIM_CLIP_SEC),
		minEndSec: Math.min(maxEndSec, clip.sourceStartSec + MIN_EDGE_TRIM_CLIP_SEC),
		maxEndSec,
	};
}

/**
 * The clip's new in or out point when its `edge` is dragged by `deltaSec` of ruler (one ruler
 * second is one media second on a clip), clamped to {@link clipEdgeTrimBounds}. Null when the
 * clip cannot be edge-trimmed.
 */
export function draggedClipEdge(
	document: AxcutDocument,
	clipId: string,
	edge: "start" | "end",
	deltaSec: number,
): { sourceStartSec: number; sourceEndSec: number } | null {
	const clip = document.timeline.clips.find((c) => c.id === clipId);
	const bounds = clipEdgeTrimBounds(document, clipId);
	if (!clip || !bounds || clip.sourceEndSec === undefined) return null;
	if (edge === "start") {
		const start = Math.min(
			bounds.maxStartSec,
			Math.max(bounds.minStartSec, clip.sourceStartSec + deltaSec),
		);
		return { sourceStartSec: start, sourceEndSec: clip.sourceEndSec };
	}
	const end = Math.min(bounds.maxEndSec, Math.max(bounds.minEndSec, clip.sourceEndSec + deltaSec));
	return { sourceStartSec: clip.sourceStartSec, sourceEndSec: end };
}
