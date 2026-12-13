// "Smooth joins": make two takes laid side by side play like one recording.
//
// A demo recorded in several takes has a seam at every join: the take before it ends with
// silence while the presenter reaches for Stop, the take after it starts with silence while
// they reach for the mouse, or starts talking the instant it begins. This module measures the
// dead air on each side of every join between two recordings and moves the clips' own in and
// out points (the same source range the Edit clip dialog sets) so the pause across the join
// is a natural breath, about `JOIN_TARGET_PAUSE_SEC` in total.
//
// What counts as content, read from the same signals as "speed up dead time"
// (`idle-stretches.ts`): speech (transcript word timings when the recording has a
// transcript, otherwise the audio level) and clicks. Pointer movement is NOT content here:
// at the edge of a take it is exactly the reach for the mouse or for Stop that we remove.
// The click on Stop itself (the last `STOP_CLICK_GUARD_SEC` of a recording) is ignored too.
// A voiceover laid over a clip is content as well: the recording under a narration (a
// "Record face + voice" take above all) is often muted or silent, and a take is mixed at 1x
// as one piece, so moving an edge under it would cut the picture away from the voice.
// A zoom whose camera move would be cut by the new edge also holds the edge back, so a
// zoom never jumps at a join.
//
// Rules:
//   - Never cut into content: an edge stays at least `JOIN_SPEECH_MARGIN_SEC` from it.
//   - Adding pause only restores footage the clip already trimmed away, never past the
//     recording's ends and never into content; no frame is invented.
//   - A join whose pause is already natural (`JOIN_NATURAL_MIN_SEC`..`JOIN_NATURAL_MAX_SEC`)
//     is left alone.
//   - Skipped: joins touching a title or end card, joins between two clips of ONE recording
//     (that is a cut inside a take, the user's own edit), joins whose recording gives no
//     signal or has no content at all (nothing says where it starts), and the side of a join
//     where the user has drawn a cut (a trim region) near the edge.
//
// Pure: document in, document out. The caller saves it as one undo step.

import { zoomTransitionMs } from "../../zoomMath/constants";
import { setClipSourceRange } from "../document/timeline";
import type { AxcutClip, AxcutDocument, AxcutTrimRange, AxcutZoomRegion } from "../schema";
import {
	hasIdleSignal,
	type IdleSignals,
	narrationSpans,
	rulerSpansOnClipSource,
	speechActivityFromPeaks,
	speechActivityFromWords,
} from "./idle-stretches";
import type { Interval } from "./intervals";
import { trimAppliesToClip } from "./trim-mapping";
import { effectiveZoomScale } from "./zoom-scale";

/** The pause a join aims for, tail and head together. */
export const JOIN_TARGET_PAUSE_SEC = 0.6;
/** Air always kept between an edge and the speech or click next to it. */
export const JOIN_SPEECH_MARGIN_SEC = 0.15;
/** A join whose pause falls in this range already sounds natural and is left alone. */
export const JOIN_NATURAL_MIN_SEC = 0.4;
export const JOIN_NATURAL_MAX_SEC = 1.0;
/** Clicks this close to a recording's end are the click on Stop, not content. */
export const STOP_CLICK_GUARD_SEC = 1.0;
/** Edge moves smaller than this (about a frame) are not worth an edit. */
const MIN_EDGE_MOVE_SEC = 0.04;
const EPS = 1e-6;

const CLICK_TYPES: ReadonlySet<string> = new Set([
	"click",
	"double-click",
	"right-click",
	"middle-click",
	"mouseup",
]);

export type JoinSkipReason =
	/** One side is a title or end card. */
	| "card"
	/** Both clips come from one recording: a cut inside a take. */
	| "same-recording"
	/** A recording has no transcript, audio or cursor to read. */
	| "no-signal"
	/** A clip has no speech and no click at all: nothing says where its content is. */
	| "no-content";

export type JoinStatus = "fixed" | "natural" | "unfixable" | "skipped";

export interface JoinSide {
	clipId: string;
	/** The clip's current out point (tail) or in point (head), source seconds. */
	edgeSec: number;
	/** The end of the last content (tail) or the start of the first content (head). */
	contentSec: number;
	/** Seconds of dead air between the edge and the content. */
	deadAirSec: number;
	/** The range of dead air this side can be given without cutting content or inventing
	 *  footage. Equal ends: the side cannot move. */
	minDeadAirSec: number;
	maxDeadAirSec: number;
}

export interface JoinAnalysis {
	/** Position of the outgoing clip in `timeline.clips`. */
	index: number;
	outgoingClipId: string;
	incomingClipId: string;
	status: JoinStatus;
	skipReason?: JoinSkipReason;
	/** Present unless skipped. */
	tail?: JoinSide;
	head?: JoinSide;
	/** Pause across the join now, and after the fix (equal unless fixed). */
	pauseSec?: number;
	newPauseSec?: number;
	/** The new source out point of the outgoing clip and in point of the incoming one. */
	newOutSec?: number;
	newInSec?: number;
}

export interface SmoothJoinsOptions {
	/** Recording signals by asset id, as `buildIdleSuggestions` takes them. */
	signalsByAssetId: ReadonlyMap<string, IdleSignals>;
	/** Clips that are title or end cards (`brandCardClipIds`). */
	cardClipIds?: ReadonlySet<string>;
	/** Only the joins on either side of this clip (a freshly added take). */
	aroundClipId?: string;
	targetPauseSec?: number;
	marginSec?: number;
}

function clipSourceEnd(clip: AxcutClip): number {
	return clip.sourceEndSec ?? clip.sourceStartSec + (clip.timelineEndSec - clip.timelineStartSec);
}

function clamp(n: number, lo: number, hi: number): number {
	return Math.min(hi, Math.max(lo, n));
}

/**
 * What a recording says is content, in its source seconds: speech (words when it has a
 * transcript, else the audio level) and clicks, each click a zero-length interval. Clicks in
 * the last `STOP_CLICK_GUARD_SEC` of the recording are the click on Stop and are dropped.
 */
export function joinContent(signals: IdleSignals, assetDurationSec?: number): Interval[] {
	const out: Interval[] = [];
	if (Array.isArray(signals.words)) {
		out.push(...speechActivityFromWords(signals.words));
	} else if (signals.peaks && signals.durationSec) {
		out.push(...speechActivityFromPeaks(signals.peaks, signals.durationSec));
	}
	const end = assetDurationSec ?? signals.durationSec;
	for (const sample of signals.cursor ?? []) {
		if (!sample.interactionType || !CLICK_TYPES.has(sample.interactionType)) continue;
		if (!Number.isFinite(sample.timeMs)) continue;
		const t = sample.timeMs / 1000;
		if (end !== undefined && end > 0 && t >= end - STOP_CLICK_GUARD_SEC) continue;
		out.push({ startSec: t, endSec: t });
	}
	return out.sort((a, b) => a.startSec - b.startSec);
}

/** The source span a zoom's camera moves need kept around it, for the zooms anchored to
 *  `clip` that end (or start) inside it. A zoom running past the clip's edge continues across
 *  the join and needs nothing. */
function zoomMoves(
	clip: AxcutClip,
	zooms: readonly AxcutZoomRegion[],
): { endsAt: Interval[]; startsAt: Interval[] } {
	const srcStart = clip.sourceStartSec;
	const srcEnd = clipSourceEnd(clip);
	const endsAt: Interval[] = [];
	const startsAt: Interval[] = [];
	for (const zoom of zooms) {
		if (zoom.clipId !== clip.id) continue;
		if (zoom.sourceStartSec === undefined || zoom.sourceEndSec === undefined) continue;
		const moveSec = zoomTransitionMs(effectiveZoomScale(zoom)) / 1000;
		if (zoom.sourceEndSec < srcEnd - EPS) {
			endsAt.push({ startSec: zoom.sourceStartSec, endSec: zoom.sourceEndSec + moveSec });
		}
		if (zoom.sourceStartSec > srcStart + EPS) {
			startsAt.push({ startSec: zoom.sourceStartSec - moveSec, endSec: zoom.sourceEndSec });
		}
	}
	return { endsAt, startsAt };
}

function trimsOn(clip: AxcutClip, trims: readonly AxcutTrimRange[]): Interval[] {
	return trims
		.filter((t) => trimAppliesToClip(t, clip))
		.map((t) => ({ startSec: t.startSec, endSec: t.endSec }));
}

const overlaps = (a: Interval, lo: number, hi: number) => a.endSec > lo && a.startSec < hi;

/**
 * The outgoing clip's tail: where its content ends, and how far its out point may move.
 * Null when the clip has no content before its out point.
 */
export function analyzeTail(
	clip: AxcutClip,
	content: readonly Interval[],
	options: {
		assetDurationSec?: number;
		zooms?: readonly AxcutZoomRegion[];
		trims?: readonly AxcutTrimRange[];
		marginSec?: number;
	} = {},
): JoinSide | null {
	const margin = options.marginSec ?? JOIN_SPEECH_MARGIN_SEC;
	const inSec = clip.sourceStartSec;
	const outSec = clipSourceEnd(clip);
	const before = content.filter((c) => c.startSec < outSec && c.endSec >= inSec);
	if (before.length === 0) return null;
	const contentEnd = Math.max(...before.map((c) => c.endSec));
	// Content running through the out point: the user ended the clip mid-word. Leave it.
	if (contentEnd > outSec + EPS) {
		return side(clip.id, outSec, outSec, 0, 0, 0);
	}
	const deadAir = outSec - contentEnd;
	let lo = Math.min(outSec, contentEnd + margin);
	for (const move of zoomMoves(clip, options.zooms ?? []).endsAt) {
		if (move.startSec < contentEnd) lo = Math.max(lo, Math.min(outSec, move.endSec));
	}
	const nextContent = content.find((c) => c.startSec >= outSec - EPS && c.startSec > contentEnd);
	let hi = outSec;
	if (options.assetDurationSec !== undefined && options.assetDurationSec > outSec) {
		hi = Math.max(
			outSec,
			Math.min(options.assetDurationSec, (nextContent?.startSec ?? Infinity) - margin),
		);
	}
	// A cut the user drew in the dead air (or in the footage we would restore): theirs.
	if (
		trimsOn(clip, options.trims ?? []).some((t) => overlaps(t, contentEnd, Math.max(hi, outSec)))
	) {
		lo = outSec;
		hi = outSec;
	}
	return side(clip.id, outSec, contentEnd, deadAir, lo - contentEnd, hi - contentEnd);
}

/**
 * The incoming clip's head: where its content starts, and how far its in point may move.
 * Null when the clip has no content after its in point.
 */
export function analyzeHead(
	clip: AxcutClip,
	content: readonly Interval[],
	options: {
		zooms?: readonly AxcutZoomRegion[];
		trims?: readonly AxcutTrimRange[];
		marginSec?: number;
	} = {},
): JoinSide | null {
	const margin = options.marginSec ?? JOIN_SPEECH_MARGIN_SEC;
	const inSec = clip.sourceStartSec;
	const outSec = clipSourceEnd(clip);
	const after = content.filter((c) => c.endSec > inSec && c.startSec <= outSec);
	// A click is zero-length: one exactly on the in point still counts.
	const at = content.filter((c) => c.startSec === c.endSec && Math.abs(c.startSec - inSec) < EPS);
	const inside = [...after, ...at];
	if (inside.length === 0) return null;
	const contentStart = Math.min(...inside.map((c) => c.startSec));
	if (contentStart < inSec - EPS) {
		return side(clip.id, inSec, inSec, 0, 0, 0);
	}
	const deadAir = contentStart - inSec;
	let hi = Math.max(inSec, contentStart - margin);
	for (const move of zoomMoves(clip, options.zooms ?? []).startsAt) {
		if (move.endSec > contentStart) hi = Math.min(hi, Math.max(inSec, move.startSec));
	}
	const previous = content.filter((c) => c.endSec <= inSec + EPS && c.endSec < contentStart);
	const prevEnd = previous.length > 0 ? Math.max(...previous.map((c) => c.endSec)) : -Infinity;
	const lo = Math.min(inSec, Math.max(0, prevEnd + margin));
	let loEdge = lo;
	let hiEdge = hi;
	if (
		trimsOn(clip, options.trims ?? []).some((t) => overlaps(t, Math.min(lo, inSec), contentStart))
	) {
		loEdge = inSec;
		hiEdge = inSec;
	}
	// In point at `hiEdge` leaves the least dead air, at `loEdge` the most.
	return side(clip.id, inSec, contentStart, deadAir, contentStart - hiEdge, contentStart - loEdge);
}

function side(
	clipId: string,
	edgeSec: number,
	contentSec: number,
	deadAirSec: number,
	minDeadAirSec: number,
	maxDeadAirSec: number,
): JoinSide {
	return {
		clipId,
		edgeSec,
		contentSec,
		deadAirSec,
		minDeadAirSec: Math.min(minDeadAirSec, deadAirSec),
		maxDeadAirSec: Math.max(maxDeadAirSec, deadAirSec),
	};
}

/**
 * How to split `targetSec` of pause between a tail and a head: half each, and whatever one
 * side cannot take goes to the other. Each side stays inside its own feasible range.
 */
export function splitPause(
	tail: Pick<JoinSide, "minDeadAirSec" | "maxDeadAirSec">,
	head: Pick<JoinSide, "minDeadAirSec" | "maxDeadAirSec">,
	targetSec = JOIN_TARGET_PAUSE_SEC,
): { tailSec: number; headSec: number } {
	let tailSec = clamp(targetSec / 2, tail.minDeadAirSec, tail.maxDeadAirSec);
	const headSec = clamp(targetSec - tailSec, head.minDeadAirSec, head.maxDeadAirSec);
	tailSec = clamp(targetSec - headSec, tail.minDeadAirSec, tail.maxDeadAirSec);
	return { tailSec, headSec };
}

/** Pause across a join is natural when it falls inside the natural range. */
export function isNaturalPause(pauseSec: number): boolean {
	return pauseSec >= JOIN_NATURAL_MIN_SEC - EPS && pauseSec <= JOIN_NATURAL_MAX_SEC + EPS;
}

/** Analyse every join between two adjacent clips (or only those around `aroundClipId`). */
export function analyzeJoins(document: AxcutDocument, options: SmoothJoinsOptions): JoinAnalysis[] {
	const clips = document.timeline.clips;
	const target = options.targetPauseSec ?? JOIN_TARGET_PAUSE_SEC;
	const margin = options.marginSec ?? JOIN_SPEECH_MARGIN_SEC;
	const durationOf = (assetId: string): number | undefined =>
		document.assets.find((a) => a.id === assetId)?.durationSec ??
		options.signalsByAssetId.get(assetId)?.durationSec;
	const contentCache = new Map<string, Interval[] | null>();
	const contentOf = (assetId: string): Interval[] | null => {
		if (!contentCache.has(assetId)) {
			const signals = options.signalsByAssetId.get(assetId);
			contentCache.set(
				assetId,
				signals && hasIdleSignal(signals) ? joinContent(signals, durationOf(assetId)) : null,
			);
		}
		return contentCache.get(assetId) ?? null;
	};
	const trims = document.timeline.trimRanges;
	const zooms = document.zoomRanges ?? [];
	const narration = narrationSpans(document.audioTracks);
	const withNarration = (content: Interval[], clip: AxcutClip): Interval[] =>
		narration.length === 0
			? content
			: [...content, ...rulerSpansOnClipSource(narration, clip)].sort(
					(x, y) => x.startSec - y.startSec,
				);

	const out: JoinAnalysis[] = [];
	for (let i = 0; i + 1 < clips.length; i++) {
		const a = clips[i];
		const b = clips[i + 1];
		if (options.aroundClipId && a.id !== options.aroundClipId && b.id !== options.aroundClipId) {
			continue;
		}
		const base = { index: i, outgoingClipId: a.id, incomingClipId: b.id };
		const skip = (skipReason: JoinSkipReason): JoinAnalysis => ({
			...base,
			status: "skipped",
			skipReason,
		});
		if (options.cardClipIds?.has(a.id) || options.cardClipIds?.has(b.id)) {
			out.push(skip("card"));
			continue;
		}
		if (a.assetId === b.assetId) {
			out.push(skip("same-recording"));
			continue;
		}
		const ownA = contentOf(a.assetId);
		const ownB = contentOf(b.assetId);
		if (!ownA || !ownB) {
			out.push(skip("no-signal"));
			continue;
		}
		const contentA = withNarration(ownA, a);
		const contentB = withNarration(ownB, b);
		const tail = analyzeTail(a, contentA, {
			assetDurationSec: durationOf(a.assetId),
			zooms,
			trims,
			marginSec: margin,
		});
		const head = analyzeHead(b, contentB, { zooms, trims, marginSec: margin });
		if (!tail || !head) {
			out.push(skip("no-content"));
			continue;
		}
		// Around a freshly placed take, the clips next to it are the user's earlier edits: they
		// may lose dead air, but footage the user trimmed from them is not given back.
		if (options.aroundClipId) {
			if (a.id !== options.aroundClipId) tail.maxDeadAirSec = tail.deadAirSec;
			if (b.id !== options.aroundClipId) head.maxDeadAirSec = head.deadAirSec;
		}
		const pauseSec = tail.deadAirSec + head.deadAirSec;
		const common = { ...base, tail, head, pauseSec };
		if (isNaturalPause(pauseSec)) {
			out.push({ ...common, status: "natural", newPauseSec: pauseSec });
			continue;
		}
		const { tailSec, headSec } = splitPause(tail, head, target);
		const newOutSec = tail.contentSec + tailSec;
		const newInSec = head.contentSec - headSec;
		const moved =
			Math.abs(newOutSec - tail.edgeSec) >= MIN_EDGE_MOVE_SEC ||
			Math.abs(newInSec - head.edgeSec) >= MIN_EDGE_MOVE_SEC;
		if (!moved) {
			out.push({ ...common, status: "unfixable", newPauseSec: pauseSec });
			continue;
		}
		const keepOut = Math.abs(newOutSec - tail.edgeSec) < MIN_EDGE_MOVE_SEC;
		const keepIn = Math.abs(newInSec - head.edgeSec) < MIN_EDGE_MOVE_SEC;
		const finalOut = keepOut ? tail.edgeSec : newOutSec;
		const finalIn = keepIn ? head.edgeSec : newInSec;
		out.push({
			...common,
			status: "fixed",
			newOutSec: finalOut,
			newInSec: finalIn,
			newPauseSec: finalOut - tail.contentSec + (head.contentSec - finalIn),
		});
	}
	return out;
}

export interface SmoothJoinsResult {
	document: AxcutDocument;
	joins: JoinAnalysis[];
	/** How many joins were changed. */
	fixedCount: number;
}

/**
 * Smooth every join between two takes. Returns the same document object when nothing
 * changed, so a caller can skip the save.
 */
export function smoothJoins(
	document: AxcutDocument,
	options: SmoothJoinsOptions,
): SmoothJoinsResult {
	const joins = analyzeJoins(document, options);
	const ranges = new Map<string, { startSec: number; endSec: number }>();
	const current = (id: string) => {
		const existing = ranges.get(id);
		if (existing) return existing;
		const clip = document.timeline.clips.find((c) => c.id === id);
		if (!clip) return null;
		const range = { startSec: clip.sourceStartSec, endSec: clipSourceEnd(clip) };
		ranges.set(id, range);
		return range;
	};
	const fixed = joins.filter((j) => j.status === "fixed");
	for (const join of fixed) {
		const out = current(join.outgoingClipId);
		const inc = current(join.incomingClipId);
		if (out && join.newOutSec !== undefined) out.endSec = join.newOutSec;
		if (inc && join.newInSec !== undefined) inc.startSec = join.newInSec;
	}
	let next = document;
	for (const [clipId, range] of ranges) {
		const clip = document.timeline.clips.find((c) => c.id === clipId);
		if (!clip) continue;
		if (
			Math.abs(range.startSec - clip.sourceStartSec) < EPS &&
			Math.abs(range.endSec - clipSourceEnd(clip)) < EPS
		) {
			continue;
		}
		// The Edit clip dialog's own mutator: re-lays the clips and clamps anchored regions.
		next = setClipSourceRange(next, clipId, range.startSec, range.endSec);
	}
	return { document: next, joins, fixedCount: next === document ? 0 : fixed.length };
}

/**
 * Smooth only the joins on either side of `clipId`: what to run right after a take is
 * appended (or re-recorded in place). Same rules and result as `smoothJoins`, except that
 * the neighbouring clips are only ever trimmed, never extended.
 */
export function smoothJoinsAround(
	document: AxcutDocument,
	clipId: string,
	options: Omit<SmoothJoinsOptions, "aroundClipId">,
): SmoothJoinsResult {
	return smoothJoins(document, { ...options, aroundClipId: clipId });
}
