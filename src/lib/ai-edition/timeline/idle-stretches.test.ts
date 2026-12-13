import { describe, expect, it } from "vitest";
import type { CursorTelemetryPoint } from "@/components/video-editor/types";
import type { AxcutClip, AxcutTrimRange } from "../schema";
import {
	activityFromSignals,
	buildIdleSuggestions,
	cursorActivity,
	findIdleGaps,
	hasIdleSignal,
	type IdleSignals,
	idleTimeSavedSec,
	narrationSpans,
	padIdleGap,
	speechActivityFromPeaks,
	speechActivityFromWords,
} from "./idle-stretches";

/** A pointer parked at one spot, sampled every 100 ms over [fromSec, toSec]. */
function parked(fromSec: number, toSec: number, cx = 0.5, cy = 0.5): CursorTelemetryPoint[] {
	const out: CursorTelemetryPoint[] = [];
	for (let t = fromSec * 1000; t <= toSec * 1000; t += 100) out.push({ timeMs: t, cx, cy });
	return out;
}

const click = (sec: number, cx = 0.5, cy = 0.5): CursorTelemetryPoint => ({
	timeMs: sec * 1000,
	cx,
	cy,
	interactionType: "click",
});

function clip(over: Partial<AxcutClip> = {}): AxcutClip {
	return {
		id: "c1",
		assetId: "a1",
		sourceStartSec: 0,
		sourceEndSec: 20,
		timelineStartSec: 0,
		timelineEndSec: 20,
		wordRefs: [],
		origin: "system",
		reason: "",
		...over,
	};
}

function trim(over: Partial<AxcutTrimRange>): AxcutTrimRange {
	return {
		id: "t1",
		assetId: "a1",
		startSec: 0,
		endSec: 0,
		reason: "",
		origin: "user",
		...over,
	};
}

const spans = (xs: { startSec: number; endSec: number }[]) =>
	xs.map((x) => [Number(x.startSec.toFixed(3)), Number(x.endSec.toFixed(3))]);

describe("cursorActivity", () => {
	it("ignores a parked pointer and sub-threshold jitter", () => {
		const samples = parked(0, 5).map((s, i) => ({ ...s, cx: s.cx + (i % 2) * 0.004 }));
		expect(cursorActivity(samples)).toEqual([]);
	});

	it("counts clicks, releases and real moves", () => {
		const samples = [
			...parked(0, 1),
			click(2),
			{ timeMs: 2100, cx: 0.5, cy: 0.5, interactionType: "mouseup" as const },
			{ timeMs: 4000, cx: 0.6, cy: 0.5 },
		];
		expect(spans(cursorActivity(samples))).toEqual([
			[2, 2],
			[2.1, 2.1],
			[4, 4],
		]);
	});

	it("counts slow drift once it adds up to a real move", () => {
		const samples = Array.from({ length: 30 }, (_, i) => ({
			timeMs: i * 100,
			cx: 0.5 + i * 0.001,
			cy: 0.5,
		}));
		// 0.001 per sample: crosses 0.01 from its anchor on the 11th sample, then every 11.
		expect(cursorActivity(samples).length).toBe(2);
	});

	it("counts the pointer hiding or reappearing (typing)", () => {
		const samples = [
			{ timeMs: 0, cx: 0.5, cy: 0.5 },
			{ timeMs: 1000, cx: 0.5, cy: 0.5, visible: false },
			{ timeMs: 2000, cx: 0.5, cy: 0.5, visible: false },
			{ timeMs: 3000, cx: 0.5, cy: 0.5, visible: true },
		];
		expect(spans(cursorActivity(samples))).toEqual([
			[1, 1],
			[3, 3],
		]);
	});

	it("sorts samples and skips non-finite ones", () => {
		const samples = [{ timeMs: Number.NaN, cx: 0, cy: 0 }, click(3), click(1)];
		expect(spans(cursorActivity(samples))).toEqual([
			[1, 1],
			[3, 3],
		]);
	});
});

describe("speech activity", () => {
	it("keeps only words with a duration", () => {
		expect(
			speechActivityFromWords([
				{ startSec: 1, endSec: 2 },
				{ startSec: 3, endSec: 3 },
			]),
		).toEqual([{ startSec: 1, endSec: 2 }]);
	});

	/** Peaks at 10 blocks/s for `durationSec`, loud inside `loud` spans, quiet hiss elsewhere. */
	function peaksWith(durationSec: number, loud: [number, number][], hiss = 0.005) {
		const blocks = durationSec * 10;
		const peaks = new Float32Array(blocks * 2);
		for (let b = 0; b < blocks; b++) {
			const t = b / 10;
			const amp = loud.some(([s, e]) => t >= s && t < e) ? 0.5 : hiss;
			peaks[b * 2] = -amp;
			peaks[b * 2 + 1] = amp;
		}
		return peaks;
	}

	it("finds loud stretches above the noise floor", () => {
		const out = speechActivityFromPeaks(
			peaksWith(20, [
				[2, 4],
				[10, 11],
			]),
			20,
		);
		expect(spans(out)).toEqual([
			[2, 4],
			[10, 11],
		]);
	});

	it("bridges the short gaps between syllables", () => {
		const out = speechActivityFromPeaks(
			peaksWith(10, [
				[1, 2],
				[2.2, 3],
			]),
			10,
		);
		expect(spans(out)).toEqual([[1, 3]]);
	});

	it("treats a quiet recording, empty peaks or no duration as no speech", () => {
		expect(speechActivityFromPeaks(peaksWith(10, [], 0.01), 10)).toEqual([]);
		expect(speechActivityFromPeaks(new Float32Array(0), 10)).toEqual([]);
		expect(speechActivityFromPeaks(peaksWith(10, [[1, 2]]), 0)).toEqual([]);
	});
});

describe("findIdleGaps", () => {
	it("returns gaps longer than the minimum, including the window's start and end", () => {
		const gaps = findIdleGaps(
			[
				{ startSec: 4, endSec: 5 },
				{ startSec: 7, endSec: 7 },
				{ startSec: 12, endSec: 13 },
			],
			0,
			20,
		);
		expect(spans(gaps)).toEqual([
			[0, 4],
			[7, 12],
			[13, 20],
		]);
	});

	it("drops gaps of exactly the minimum or shorter", () => {
		expect(
			findIdleGaps(
				[
					{ startSec: 3, endSec: 3 },
					{ startSec: 6, endSec: 6 },
				],
				0,
				8,
			),
		).toEqual([]);
	});

	it("merges overlapping and unsorted activity", () => {
		const gaps = findIdleGaps(
			[
				{ startSec: 6, endSec: 9 },
				{ startSec: 1, endSec: 8 },
				{ startSec: 2, endSec: 3 },
			],
			0,
			20,
		);
		expect(spans(gaps)).toEqual([[9, 20]]);
	});

	it("clips to the window and ignores activity outside it", () => {
		const gaps = findIdleGaps(
			[
				{ startSec: 0, endSec: 11 },
				{ startSec: 30, endSec: 31 },
			],
			10,
			20,
		);
		expect(spans(gaps)).toEqual([[11, 20]]);
	});

	it("is the whole window when nothing happens, and nothing for an empty window", () => {
		expect(spans(findIdleGaps([], 2, 9))).toEqual([[2, 9]]);
		expect(findIdleGaps([], 5, 5)).toEqual([]);
	});
});

describe("padIdleGap", () => {
	it("keeps half a second of normal speed at each end", () => {
		expect(padIdleGap({ startSec: 2, endSec: 6 })).toEqual({ startSec: 2.5, endSec: 5.5 });
	});
	it("returns null when the pads would meet", () => {
		expect(padIdleGap({ startSec: 2, endSec: 3 })).toBeNull();
	});
});

describe("signals", () => {
	it("knows when there is nothing to judge by", () => {
		expect(hasIdleSignal(undefined)).toBe(false);
		expect(hasIdleSignal({ cursor: [] })).toBe(false);
		expect(hasIdleSignal({ peaks: new Float32Array(2) })).toBe(false);
		expect(hasIdleSignal({ words: [] })).toBe(true);
		expect(hasIdleSignal({ cursor: [click(1)] })).toBe(true);
		expect(hasIdleSignal({ peaks: new Float32Array(0), durationSec: 5 })).toBe(true);
	});

	it("prefers the transcript over the audio level", () => {
		const loud = new Float32Array(200).fill(0.5);
		const signals: IdleSignals = {
			words: [{ startSec: 1, endSec: 2 }],
			peaks: loud,
			durationSec: 10,
		};
		expect(activityFromSignals(signals)).toEqual([{ startSec: 1, endSec: 2 }]);
	});

	it("falls back to the audio level with no transcript", () => {
		const peaks = new Float32Array(200);
		for (let b = 0; b < 100; b++) {
			const amp = b >= 10 && b < 20 ? 0.5 : 0.001;
			peaks[b * 2] = -amp;
			peaks[b * 2 + 1] = amp;
		}
		expect(spans(activityFromSignals({ peaks, durationSec: 10 }))).toEqual([[1, 2]]);
	});
});

describe("buildIdleSuggestions", () => {
	const signals = (s: IdleSignals) => new Map([["a1", s]]);

	it("suggests the padded idle stretch between clicks and speech", () => {
		const out = buildIdleSuggestions({
			clips: [clip()],
			signalsByAssetId: signals({
				cursor: [...parked(0, 20), click(1), click(12)],
				words: [
					{ startSec: 0.5, endSec: 2 },
					{ startSec: 12, endSec: 19.5 },
				],
			}),
		});
		expect(out.map((s) => [s.startSec, s.endSec, s.clipId])).toEqual([[2.5, 11.5, "c1"]]);
	});

	it("counts a voiceover over the stretch as activity (a muted or silent recording under narration)", () => {
		// The recording is silent from 2 s to 19 s, but a voiceover talks over 8..14 on the
		// ruler; the clip starts 5 s into its source, so that is source 13..19.
		const shifted = clip({
			sourceStartSec: 5,
			sourceEndSec: 25,
			timelineStartSec: 0,
			timelineEndSec: 20,
		});
		const sig = signals({
			cursor: [...parked(0, 25), click(6)],
			words: [{ startSec: 24, endSec: 25 }],
		});
		const narration = narrationSpans([
			{
				id: "vo",
				startMs: 8000,
				endMs: 14000,
				assetId: "voice",
				kind: "voiceover",
				durationSec: 6,
				offsetMs: 0,
				gainDb: 0,
				loop: false,
				fadeInMs: 0,
				fadeOutMs: 0,
				muted: true,
				label: "",
				origin: "user",
			},
		]);
		const out = buildIdleSuggestions({ clips: [shifted], signalsByAssetId: sig, narration });
		for (const s of out) {
			expect(s.endSec <= 8 || s.startSec >= 14).toBe(true);
		}
		expect(out.map((s) => [s.startSec, s.endSec])).toEqual([
			[1.5, 7.5],
			[14.5, 18.5],
		]);
	});

	it("never suggests on a skipped clip (a title or end card: a silent still)", () => {
		const silentStill = signals({ peaks: new Float32Array(0), durationSec: 20 });
		expect(buildIdleSuggestions({ clips: [clip()], signalsByAssetId: silentStill })).not.toEqual(
			[],
		);
		expect(
			buildIdleSuggestions({
				clips: [clip()],
				signalsByAssetId: silentStill,
				skipClipIds: new Set(["c1"]),
			}),
		).toEqual([]);
	});

	it("needs every signal quiet: speech inside a cursor-idle stretch breaks it", () => {
		const out = buildIdleSuggestions({
			clips: [clip()],
			signalsByAssetId: signals({
				cursor: [click(1), click(19)],
				words: [{ startSec: 9, endSec: 10 }],
			}),
		});
		expect(out.map((s) => [s.startSec, s.endSec])).toEqual([
			[1.5, 8.5],
			[10.5, 18.5],
		]);
	});

	it("ignores gaps of three seconds or less", () => {
		const out = buildIdleSuggestions({
			clips: [clip({ sourceEndSec: 9, timelineEndSec: 9 })],
			signalsByAssetId: signals({ cursor: [click(0), click(3), click(6), click(9)] }),
		});
		expect(out).toEqual([]);
	});

	it("counts dead time at the very start and end of the recording", () => {
		const out = buildIdleSuggestions({
			clips: [clip()],
			signalsByAssetId: signals({ cursor: [click(5), click(15)] }),
		});
		expect(out.map((s) => [s.startSec, s.endSec])).toEqual([
			[0.5, 4.5],
			[5.5, 14.5],
			[15.5, 19.5],
		]);
	});

	it("suggests nothing for an asset with no signal", () => {
		expect(buildIdleSuggestions({ clips: [clip()], signalsByAssetId: new Map() })).toEqual([]);
		expect(
			buildIdleSuggestions({ clips: [clip()], signalsByAssetId: signals({ cursor: [] }) }),
		).toEqual([]);
	});

	it("maps source time onto the ruler per clip, so a shared recording gets one per clip", () => {
		const out = buildIdleSuggestions({
			clips: [
				clip({ id: "c1", sourceStartSec: 0, sourceEndSec: 10, timelineEndSec: 10 }),
				clip({
					id: "c2",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 10,
					timelineEndSec: 20,
				}),
			],
			signalsByAssetId: signals({ cursor: [click(1), click(9)] }),
		});
		expect(out.map((s) => [s.clipId, s.startSec, s.endSec])).toEqual([
			["c1", 1.5, 8.5],
			["c2", 11.5, 18.5],
		]);
	});

	it("reads only a clip's own source window", () => {
		const out = buildIdleSuggestions({
			clips: [clip({ sourceStartSec: 10, sourceEndSec: 20, timelineEndSec: 10 })],
			signalsByAssetId: signals({ cursor: [click(2), click(12), click(13)] }),
		});
		expect(out.map((s) => [s.startSec, s.endSec])).toEqual([[3.5, 9.5]]);
	});

	it("never covers an existing speed region", () => {
		const out = buildIdleSuggestions({
			clips: [clip()],
			signalsByAssetId: signals({ cursor: [click(1), click(19)] }),
			speedRegions: [{ startMs: 5000, endMs: 8000 }],
		});
		expect(out.map((s) => [s.startSec, s.endSec])).toEqual([
			[1.5, 5],
			[8, 18.5],
		]);
	});

	it("never covers an existing trim on that clip, and ignores a trim on another clip", () => {
		const out = buildIdleSuggestions({
			clips: [
				clip({ id: "c1", sourceEndSec: 10, timelineEndSec: 10 }),
				clip({ id: "c2", sourceEndSec: 10, timelineStartSec: 10, timelineEndSec: 20 }),
			],
			signalsByAssetId: signals({ cursor: [click(0), click(10)] }),
			trims: [trim({ clipId: "c1", startSec: 2, endSec: 9 })],
		});
		// c1: padded [0.5, 9.5] minus the trim [2, 9] leaves [0.5, 2] and a 0.5 s sliver.
		expect(out.map((s) => [s.clipId, s.startSec, s.endSec])).toEqual([
			["c1", 0.5, 2],
			["c2", 10.5, 19.5],
		]);
	});

	it("applies an un-anchored (asset-wide) trim to every clip of its asset", () => {
		const out = buildIdleSuggestions({
			clips: [clip()],
			signalsByAssetId: signals({ cursor: [click(0), click(20)] }),
			trims: [trim({ startSec: 0, endSec: 20 })],
		});
		expect(out).toEqual([]);
	});

	it("drops leftover slivers shorter than a second", () => {
		const out = buildIdleSuggestions({
			clips: [clip({ sourceEndSec: 10, timelineEndSec: 10 })],
			signalsByAssetId: signals({ cursor: [click(1), click(10)] }),
			speedRegions: [{ startMs: 2000, endMs: 9000 }],
		});
		expect(out).toEqual([]);
	});

	it("gives stable ids, so a dismissal survives a recompute", () => {
		const build = () =>
			buildIdleSuggestions({
				clips: [clip()],
				signalsByAssetId: signals({ cursor: [click(1), click(19)] }),
			});
		expect(build()[0].id).toBe(build()[0].id);
	});
});

describe("idleTimeSavedSec", () => {
	it("counts three quarters at 4x and the whole span for a cut", () => {
		const s = [{ startSec: 0, endSec: 8 }];
		expect(idleTimeSavedSec(s, 4)).toBe(6);
		expect(idleTimeSavedSec(s, Number.POSITIVE_INFINITY)).toBe(8);
	});
});
