// "Speed up dead time": find the stretches of a demo where nothing happens (a page
// loading, a download, a wait) so the editor can offer to play them fast or cut them.
// Pure, no DOM/IPC.
//
// A stretch is idle when, for longer than `IDLE_MIN_SEC`, there is:
//   - no click and no meaningful cursor movement (cursor telemetry recorded with the take),
//   - no typing: no recorder captures keystrokes, but the OS hides the pointer while the
//     user types, so a change in the pointer's visibility counts as activity,
//   - no speech: the transcript's word timings when the asset has a transcript, otherwise
//     the audio level (waveform peaks),
//   - no narration: a voiceover laid over the stretch (recorded or a "Record face + voice"
//     take) is speech the recording's own audio cannot see, often because it is muted.
//
// Each signal is optional. A missing one contributes no activity; an asset with no signal
// at all gets no suggestion, since nothing says it is idle.
//
// Everything below the "timeline" heading maps per-asset SOURCE time onto the RAW timeline
// ruler the same way `zoom-suggestions.ts` does: a raw clip is identity between source and
// raw-virtual time, so it is a plain shift per clip. Two clips over one recording each get
// their own suggestions. Existing trims and speed regions are never overridden: a
// suggestion keeps only the part of an idle stretch neither already covers.

import type { CursorTelemetryPoint } from "@/components/video-editor/types";
import type { AxcutAudioTrack, AxcutClip, AxcutTrimRange } from "../schema";
import { type Interval, subtractInterval } from "./intervals";
import { trimAppliesToClip } from "./trim-mapping";

/** A stretch must last longer than this to count as dead time. */
export const IDLE_MIN_SEC = 3;
/** Normal-speed time kept at each end of a stretch, so the speed-up or cut feels natural. */
export const IDLE_EDGE_PAD_SEC = 0.5;
/** The speed "Speed up" and "Apply all" use. */
export const IDLE_SPEED = 4;
/** What is left of a stretch after existing edits must be at least this long to suggest. */
export const MIN_SUGGESTION_SEC = 1;
/** Pointer travel, as a fraction of the captured surface, that counts as moving it. */
export const CURSOR_MOVE_THRESHOLD = 0.01;
/** Audio below this peak amplitude is silence whatever the recording's noise floor. */
export const AUDIO_SILENCE_FLOOR = 0.02;
/** Sound closer together than this is one utterance (the gaps between syllables). */
export const AUDIO_MERGE_GAP_SEC = 0.3;

const CLICK_TYPES: ReadonlySet<string> = new Set([
	"click",
	"double-click",
	"right-click",
	"middle-click",
	"mouseup",
]);

/**
 * The moments the pointer did something, in source seconds: a click (press or release), a
 * move of more than `CURSOR_MOVE_THRESHOLD` from where it last counted as active, or a
 * change in its visibility (the OS hides it while the user types). Each is a zero-length
 * interval: activity is a point in time, idleness the gaps between points.
 */
export function cursorActivity(samples: readonly CursorTelemetryPoint[]): Interval[] {
	const sorted = samples
		.filter((s) => Number.isFinite(s.timeMs) && Number.isFinite(s.cx) && Number.isFinite(s.cy))
		.sort((a, b) => a.timeMs - b.timeMs);
	const out: Interval[] = [];
	let anchor: { cx: number; cy: number } | null = null;
	let visible: boolean | undefined;
	for (const sample of sorted) {
		const t = sample.timeMs / 1000;
		const sampleVisible = sample.visible !== false;
		let active = false;
		if (sample.interactionType && CLICK_TYPES.has(sample.interactionType)) active = true;
		if (anchor === null) {
			anchor = { cx: sample.cx, cy: sample.cy };
		} else if (Math.hypot(sample.cx - anchor.cx, sample.cy - anchor.cy) > CURSOR_MOVE_THRESHOLD) {
			active = true;
		}
		if (visible !== undefined && visible !== sampleVisible) active = true;
		visible = sampleVisible;
		if (active) {
			anchor = { cx: sample.cx, cy: sample.cy };
			out.push({ startSec: t, endSec: t });
		}
	}
	return out;
}

/** Spoken words as activity. Words with no duration (typed in by hand) carry no audio. */
export function speechActivityFromWords(words: readonly Interval[]): Interval[] {
	return words
		.filter(
			(w) => Number.isFinite(w.startSec) && Number.isFinite(w.endSec) && w.endSec > w.startSec,
		)
		.map((w) => ({ startSec: w.startSec, endSec: w.endSec }));
}

function percentile(sorted: Float32Array | number[], p: number): number {
	if (sorted.length === 0) return 0;
	const i = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
	return sorted[i];
}

/**
 * Sound as activity, from the waveform peaks (`useAudioPeaks`: [min, max] pairs evenly
 * spread over `durationSec`). The threshold adapts to the recording: 15% of the way from
 * its noise floor (10th percentile) to its loud level (95th percentile), never below
 * `AUDIO_SILENCE_FLOOR`. A recording whose loud level is under that floor has no speech.
 */
export function speechActivityFromPeaks(peaks: Float32Array, durationSec: number): Interval[] {
	const blocks = Math.floor(peaks.length / 2);
	if (blocks === 0 || !(durationSec > 0)) return [];
	const amplitude = new Float32Array(blocks);
	for (let b = 0; b < blocks; b++) {
		amplitude[b] = Math.max(Math.abs(peaks[b * 2] ?? 0), Math.abs(peaks[b * 2 + 1] ?? 0));
	}
	const sorted = amplitude.slice().sort();
	const noise = percentile(sorted, 0.1);
	const loud = percentile(sorted, 0.95);
	if (loud < AUDIO_SILENCE_FLOOR) return [];
	const threshold = Math.max(AUDIO_SILENCE_FLOOR, noise + 0.15 * (loud - noise));
	const blockSec = durationSec / blocks;
	const out: Interval[] = [];
	for (let b = 0; b < blocks; b++) {
		if (amplitude[b] < threshold) continue;
		const startSec = b * blockSec;
		const endSec = (b + 1) * blockSec;
		const last = out[out.length - 1];
		if (last && startSec - last.endSec <= AUDIO_MERGE_GAP_SEC) last.endSec = endSec;
		else out.push({ startSec, endSec });
	}
	return out;
}

/**
 * The gaps between `activity` inside `[windowStartSec, windowEndSec]` that last longer than
 * `minIdleSec`. Activity may overlap and come in any order. The window's own edges bound a
 * gap: dead time at the very start or end of a recording counts.
 */
export function findIdleGaps(
	activity: readonly Interval[],
	windowStartSec: number,
	windowEndSec: number,
	minIdleSec = IDLE_MIN_SEC,
): Interval[] {
	if (!(windowEndSec > windowStartSec)) return [];
	const sorted = [...activity].sort((a, b) => a.startSec - b.startSec);
	const gaps: Interval[] = [];
	let cursor = windowStartSec;
	const pushGap = (endSec: number) => {
		if (endSec - cursor > minIdleSec) gaps.push({ startSec: cursor, endSec });
	};
	for (const a of sorted) {
		if (a.endSec < windowStartSec) continue;
		if (a.startSec > windowEndSec) break;
		if (a.startSec > cursor) pushGap(a.startSec);
		cursor = Math.max(cursor, a.endSec);
	}
	pushGap(windowEndSec);
	return gaps;
}

/** What one recording offers to tell activity from idleness. Every field is optional. */
export interface IdleSignals {
	/** Cursor telemetry, in the asset's source ms. Null or absent: none was recorded. */
	cursor?: readonly CursorTelemetryPoint[] | null;
	/** Transcript words, in source seconds. Absent: no transcript yet (audio is used). */
	words?: readonly Interval[] | null;
	/** Waveform peaks over the whole asset. Used only when there is no transcript. */
	peaks?: Float32Array | null;
	/** The asset's duration, which the peaks are spread over. */
	durationSec?: number;
}

/** True when the signals can say anything about activity at all. */
export function hasIdleSignal(signals: IdleSignals | undefined): boolean {
	if (!signals) return false;
	return (
		(signals.cursor?.length ?? 0) > 0 ||
		Array.isArray(signals.words) ||
		(signals.peaks != null && (signals.durationSec ?? 0) > 0)
	);
}

/** Every activity interval the signals carry, in source seconds. */
export function activityFromSignals(signals: IdleSignals): Interval[] {
	const activity: Interval[] = [];
	if (signals.cursor?.length) activity.push(...cursorActivity(signals.cursor));
	if (Array.isArray(signals.words)) {
		activity.push(...speechActivityFromWords(signals.words));
	} else if (signals.peaks && signals.durationSec) {
		activity.push(...speechActivityFromPeaks(signals.peaks, signals.durationSec));
	}
	return activity;
}

/**
 * The part of an idle gap to speed up or cut: `IDLE_EDGE_PAD_SEC` kept at normal speed at
 * each end. Null when the gap is too short to keep both pads.
 */
export function padIdleGap(gap: Interval, padSec = IDLE_EDGE_PAD_SEC): Interval | null {
	const startSec = gap.startSec + padSec;
	const endSec = gap.endSec - padSec;
	return endSec > startSec ? { startSec, endSec } : null;
}

// ── timeline ───────────────────────────────────────────────────────────────

/** One suggestion, on the RAW timeline ruler (seconds). */
export interface IdleSuggestion {
	/** Stable across recomputes for the same stretch, so a dismissal sticks. */
	id: string;
	clipId: string;
	/** The span to speed up or cut, padding already removed. */
	startSec: number;
	endSec: number;
}

/**
 * The stretches a voiceover plays over, on the RAW ruler (seconds). Muted takes count too:
 * a speed-up or a cut under one would put it out of step the moment it is unmuted, and a
 * face take keeps talking on screen whatever its sound does.
 */
export function narrationSpans(audioTracks: readonly AxcutAudioTrack[] | undefined): Interval[] {
	return (audioTracks ?? [])
		.filter((track) => track.kind === "voiceover" && track.endMs > track.startMs)
		.map((track) => ({ startSec: track.startMs / 1000, endSec: track.endMs / 1000 }));
}

/** Ruler spans moved onto `clip`'s source clock (a raw clip is a plain shift). */
export function rulerSpansOnClipSource(
	spans: readonly Interval[],
	clip: Pick<AxcutClip, "sourceStartSec" | "timelineStartSec">,
): Interval[] {
	const shift = clip.timelineStartSec - clip.sourceStartSec;
	return spans.map((s) => ({ startSec: s.startSec - shift, endSec: s.endSec - shift }));
}

/** A speed region as the store keeps it: raw timeline ms. */
export interface ExistingSpeedSpan {
	startMs: number;
	endMs: number;
}

function clipSourceEnd(clip: AxcutClip): number {
	return clip.sourceEndSec ?? clip.sourceStartSec + (clip.timelineEndSec - clip.timelineStartSec);
}

/** The raw-timeline spans the trims on `clip` cover. */
function trimSpansOnClip(clip: AxcutClip, trims: readonly AxcutTrimRange[]): Interval[] {
	const srcStart = clip.sourceStartSec;
	const srcEnd = clipSourceEnd(clip);
	const toRaw = (s: number) => clip.timelineStartSec + (s - srcStart);
	const spans: Interval[] = [];
	for (const trim of trims) {
		if (!trimAppliesToClip(trim, clip)) continue;
		const startSec = Math.max(trim.startSec, srcStart);
		const endSec = Math.min(trim.endSec, srcEnd);
		if (endSec > startSec) spans.push({ startSec: toRaw(startSec), endSec: toRaw(endSec) });
	}
	return spans;
}

/**
 * Idle-stretch suggestions for a whole timeline. Each clip reads its recording's signals
 * inside its own source window, so no stretch spans a cut between clips. Activity inside a
 * trimmed-out part still breaks a stretch (the conservative reading). The padded span is
 * then reduced by the existing trims and speed regions, and pieces shorter than
 * `MIN_SUGGESTION_SEC` are dropped. Sorted by start.
 */
export function buildIdleSuggestions(options: {
	clips: readonly AxcutClip[];
	signalsByAssetId: ReadonlyMap<string, IdleSignals>;
	trims?: readonly AxcutTrimRange[];
	speedRegions?: readonly ExistingSpeedSpan[];
	/**
	 * Clips never to suggest on: title and end cards. A card is a still with no audio track and
	 * no cursor, which reads as one long idle stretch, yet it is meant to be watched.
	 */
	skipClipIds?: ReadonlySet<string>;
	/**
	 * Voiceovers on the RAW ruler (`narrationSpans`): activity like the recording's own
	 * speech. A take is mixed at 1x as one piece, so a speed-up under it would drift the
	 * picture (and a recorded face) away from the voice for the rest of the take.
	 */
	narration?: readonly Interval[];
	minIdleSec?: number;
	padSec?: number;
}): IdleSuggestion[] {
	const {
		clips,
		signalsByAssetId,
		trims = [],
		speedRegions = [],
		skipClipIds,
		narration = [],
		minIdleSec = IDLE_MIN_SEC,
		padSec = IDLE_EDGE_PAD_SEC,
	} = options;
	const speedSpans: Interval[] = speedRegions
		.filter((r) => Number.isFinite(r.startMs) && Number.isFinite(r.endMs))
		.map((r) => ({ startSec: r.startMs / 1000, endSec: r.endMs / 1000 }));
	const out: IdleSuggestion[] = [];
	for (const clip of clips) {
		if (skipClipIds?.has(clip.id)) continue;
		const signals = signalsByAssetId.get(clip.assetId);
		if (!signals || !hasIdleSignal(signals)) continue;
		const srcStart = clip.sourceStartSec;
		const srcEnd = clipSourceEnd(clip);
		if (!(srcEnd > srcStart)) continue;
		const activity = [...activityFromSignals(signals), ...rulerSpansOnClipSource(narration, clip)];
		const gaps = findIdleGaps(activity, srcStart, srcEnd, minIdleSec);
		const blocked = [...trimSpansOnClip(clip, trims), ...speedSpans];
		const shift = clip.timelineStartSec - srcStart;
		for (const gap of gaps) {
			const padded = padIdleGap(gap, padSec);
			if (!padded) continue;
			let pieces: Interval[] = [
				{ startSec: padded.startSec + shift, endSec: padded.endSec + shift },
			];
			for (const cut of blocked) pieces = subtractInterval(pieces, cut);
			for (const piece of pieces) {
				if (piece.endSec - piece.startSec < MIN_SUGGESTION_SEC) continue;
				out.push({
					id: `idle:${clip.id}:${Math.round(piece.startSec * 1000)}:${Math.round(piece.endSec * 1000)}`,
					clipId: clip.id,
					startSec: piece.startSec,
					endSec: piece.endSec,
				});
			}
		}
	}
	return out.sort((a, b) => a.startSec - b.startSec);
}

/** Seconds a set of suggestions would save played at `speed` (Infinity: cut). */
export function idleTimeSavedSec(
	suggestions: readonly Pick<IdleSuggestion, "startSec" | "endSec">[],
	speed: number,
): number {
	const factor = Number.isFinite(speed) && speed > 0 ? 1 - 1 / speed : 1;
	return suggestions.reduce((sum, s) => sum + (s.endSec - s.startSec) * factor, 0);
}
