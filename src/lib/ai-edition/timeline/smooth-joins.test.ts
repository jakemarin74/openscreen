import { describe, expect, it } from "vitest";
import type { CursorTelemetryPoint } from "@/components/video-editor/types";
import { type AxcutClip, type AxcutDocument, createEmptyDocument } from "../schema";
import type { IdleSignals } from "./idle-stretches";
import type { Interval } from "./intervals";
import {
	analyzeHead,
	analyzeJoins,
	analyzeTail,
	isNaturalPause,
	JOIN_SPEECH_MARGIN_SEC,
	JOIN_TARGET_PAUSE_SEC,
	joinContent,
	smoothJoins,
	smoothJoinsAround,
	splitPause,
} from "./smooth-joins";

const words = (...spans: [number, number][]): Interval[] =>
	spans.map(([startSec, endSec]) => ({ startSec, endSec }));

const click = (sec: number): CursorTelemetryPoint => ({
	timeMs: sec * 1000,
	cx: 0.5,
	cy: 0.5,
	interactionType: "click",
});

function clip(
	id: string,
	assetId: string,
	sourceStartSec: number,
	sourceEndSec: number,
	at = 0,
): AxcutClip {
	return {
		id,
		assetId,
		sourceStartSec,
		sourceEndSec,
		timelineStartSec: at,
		timelineEndSec: at + (sourceEndSec - sourceStartSec),
		wordRefs: [],
		origin: "system",
		reason: "",
	};
}

/** Takes laid back to back; each entry is [assetId, in, out, asset duration]. */
function documentWith(takes: [string, number, number, number][]): AxcutDocument {
	const doc = createEmptyDocument({ projectId: "p1", title: "Demo" });
	let at = 0;
	const clips = takes.map(([assetId, inSec, outSec], i) => {
		const c = clip(`clip_${i + 1}`, assetId, inSec, outSec, at);
		at = c.timelineEndSec;
		return c;
	});
	const assets = [...new Map(takes.map((t) => [t[0], t[3]])).entries()].map(([id, dur]) => ({
		id,
		kind: "video" as const,
		label: `${id}.mp4`,
		originalPath: `/${id}.mp4`,
		cameraTrack: null,
		durationSec: dur,
	}));
	return { ...doc, assets, timeline: { ...doc.timeline, clips } };
}

const signals = (entries: Record<string, IdleSignals>) => new Map(Object.entries(entries));

describe("joinContent", () => {
	it("uses words when there is a transcript and ignores the audio", () => {
		const peaks = new Float32Array([-0.9, 0.9, -0.9, 0.9]);
		const content = joinContent({ words: words([1, 2]), peaks, durationSec: 10 }, 10);
		expect(content).toEqual([{ startSec: 1, endSec: 2 }]);
	});

	it("falls back to the audio level without a transcript", () => {
		// 10 blocks over 10 s: loud from 3 to 5 s.
		const peaks = new Float32Array(20);
		for (const b of [3, 4]) {
			peaks[b * 2] = -0.8;
			peaks[b * 2 + 1] = 0.8;
		}
		expect(joinContent({ peaks, durationSec: 10 }, 10)).toEqual([{ startSec: 3, endSec: 5 }]);
	});

	it("counts clicks but not pointer movement, and drops the click on Stop", () => {
		const cursor: CursorTelemetryPoint[] = [
			{ timeMs: 500, cx: 0.1, cy: 0.1 },
			{ timeMs: 1500, cx: 0.9, cy: 0.9 },
			click(4),
			click(9.5),
		];
		expect(joinContent({ cursor, words: [] }, 10)).toEqual([{ startSec: 4, endSec: 4 }]);
	});
});

describe("analyzeTail", () => {
	it("measures the dead air after the last word and how far the out point may move", () => {
		const side = analyzeTail(clip("a", "A", 0, 10), words([1, 6]), { assetDurationSec: 10 });
		expect(side?.contentSec).toBe(6);
		expect(side?.deadAirSec).toBeCloseTo(4);
		expect(side?.minDeadAirSec).toBeCloseTo(JOIN_SPEECH_MARGIN_SEC);
		expect(side?.maxDeadAirSec).toBeCloseTo(4);
	});

	it("can restore trimmed footage up to the next word, keeping the margin", () => {
		const side = analyzeTail(clip("a", "A", 0, 6.05), words([1, 6], [8, 9]), {
			assetDurationSec: 10,
		});
		expect(side?.deadAirSec).toBeCloseTo(0.05);
		expect(side?.minDeadAirSec).toBeCloseTo(0.05);
		expect(side?.maxDeadAirSec).toBeCloseTo(2 - JOIN_SPEECH_MARGIN_SEC);
	});

	it("never restores past the recording's end", () => {
		const side = analyzeTail(clip("a", "A", 0, 6.05), words([1, 6]), { assetDurationSec: 6.2 });
		expect(side?.maxDeadAirSec).toBeCloseTo(0.2);
	});

	it("locks a clip that ends mid-word", () => {
		const side = analyzeTail(clip("a", "A", 0, 5), words([1, 6]), { assetDurationSec: 10 });
		expect(side).toMatchObject({ deadAirSec: 0, minDeadAirSec: 0, maxDeadAirSec: 0 });
	});

	it("returns null with no content before the out point", () => {
		expect(analyzeTail(clip("a", "A", 0, 10), [], { assetDurationSec: 10 })).toBeNull();
	});

	it("locks the side when the user cut inside the dead air", () => {
		const side = analyzeTail(clip("a", "A", 0, 10), words([1, 6]), {
			assetDurationSec: 10,
			trims: [
				{ id: "t", assetId: "A", clipId: "a", startSec: 7, endSec: 8, reason: "", origin: "user" },
			],
		});
		expect(side?.minDeadAirSec).toBeCloseTo(4);
		expect(side?.maxDeadAirSec).toBeCloseTo(4);
	});

	it("keeps a zoom's zoom-out that ends in the tail", () => {
		const side = analyzeTail(clip("a", "A", 0, 10), words([1, 6]), {
			assetDurationSec: 10,
			zooms: [
				{
					id: "z",
					startMs: 0,
					endMs: 0,
					clipId: "a",
					sourceStartSec: 4,
					sourceEndSec: 6.5,
					depth: 2,
					focus: { cx: 0.5, cy: 0.5 },
				},
			],
		});
		// The zoom-out runs past 6.5 s, so the out point cannot come back to 6.15 s.
		expect(side?.minDeadAirSec).toBeGreaterThan(0.5);
	});
});

describe("analyzeHead", () => {
	it("measures the dead air before the first word", () => {
		const side = analyzeHead(clip("b", "B", 0, 10), words([3, 5]));
		expect(side?.contentSec).toBe(3);
		expect(side?.deadAirSec).toBe(3);
		expect(side?.minDeadAirSec).toBeCloseTo(JOIN_SPEECH_MARGIN_SEC);
		expect(side?.maxDeadAirSec).toBe(3);
	});

	it("counts a click as content", () => {
		const content = joinContent({ cursor: [click(2)], words: words([3, 5]) }, 10);
		expect(analyzeHead(clip("b", "B", 0, 10), content)?.contentSec).toBe(2);
	});

	it("can restore trimmed head footage back to the start of the recording", () => {
		const side = analyzeHead(clip("b", "B", 1, 10), words([1.05, 2]));
		expect(side?.deadAirSec).toBeCloseTo(0.05);
		expect(side?.maxDeadAirSec).toBeCloseTo(1.05);
	});

	it("does not restore over an earlier word", () => {
		const side = analyzeHead(clip("b", "B", 3, 10), words([1, 2.5], [3.05, 4]));
		expect(side?.maxDeadAirSec).toBeCloseTo(3.05 - 2.5 - JOIN_SPEECH_MARGIN_SEC);
	});
});

describe("splitPause", () => {
	it("splits the target half and half when both sides can take it", () => {
		const r = splitPause(
			{ minDeadAirSec: 0.15, maxDeadAirSec: 3 },
			{ minDeadAirSec: 0.15, maxDeadAirSec: 2 },
		);
		expect(r.tailSec).toBeCloseTo(0.3);
		expect(r.headSec).toBeCloseTo(0.3);
	});

	it("gives the other side what one side cannot take", () => {
		const r = splitPause(
			{ minDeadAirSec: 0.15, maxDeadAirSec: 3 },
			{ minDeadAirSec: 0, maxDeadAirSec: 0.05 },
		);
		expect(r.headSec).toBeCloseTo(0.05);
		expect(r.tailSec).toBeCloseTo(JOIN_TARGET_PAUSE_SEC - 0.05);
	});
});

describe("isNaturalPause", () => {
	it("accepts pauses between 0.4 and 1 s", () => {
		expect(isNaturalPause(0.2)).toBe(false);
		expect(isNaturalPause(0.6)).toBe(true);
		expect(isNaturalPause(1)).toBe(true);
		expect(isNaturalPause(3)).toBe(false);
	});
});

describe("smoothJoins", () => {
	it("trims the silence at the end of one take and the start of the next", () => {
		const doc = documentWith([
			["A", 0, 10, 10],
			["B", 0, 12, 12],
		]);
		const result = smoothJoins(doc, {
			signalsByAssetId: signals({ A: { words: words([1, 7]) }, B: { words: words([3, 11]) } }),
		});
		expect(result.fixedCount).toBe(1);
		const [a, b] = result.document.timeline.clips;
		expect(a.sourceEndSec).toBeCloseTo(7.3);
		expect(b.sourceStartSec).toBeCloseTo(2.7);
		// Laid back to back again.
		expect(b.timelineStartSec).toBeCloseTo(a.timelineEndSec);
		expect(result.joins[0].newPauseSec).toBeCloseTo(0.6);
	});

	it("treats a voiceover over the join as content: no edge moves under narration", () => {
		// Same takes as above, but a voiceover (a face take's voice, say) runs across the
		// join: cutting A's silent tail or B's silent head would cut the picture away from it.
		const doc = documentWith([
			["A", 0, 10, 10],
			["B", 0, 12, 12],
		]);
		const narrated: AxcutDocument = {
			...doc,
			audioTracks: [
				{
					id: "vo",
					startMs: 8000,
					endMs: 12000,
					assetId: "voice",
					kind: "voiceover",
					durationSec: 4,
					offsetMs: 0,
					gainDb: 0,
					loop: false,
					fadeInMs: 0,
					fadeOutMs: 0,
					muted: false,
					label: "",
					origin: "user",
				},
			],
		};
		const result = smoothJoins(narrated, {
			signalsByAssetId: signals({ A: { words: words([1, 7]) }, B: { words: words([3, 11]) } }),
		});
		expect(result.fixedCount).toBe(0);
		expect(result.document).toBe(narrated);
	});

	it("restores trimmed footage when the next take starts talking instantly", () => {
		// B was trimmed to start right on its first word; 1 s of silence exists before it.
		const doc = documentWith([
			["A", 0, 7.1, 10],
			["B", 1, 12, 12],
		]);
		const result = smoothJoins(doc, {
			signalsByAssetId: signals({ A: { words: words([1, 7]) }, B: { words: words([1.02, 11]) } }),
		});
		expect(result.fixedCount).toBe(1);
		const [a, b] = result.document.timeline.clips;
		expect(a.sourceEndSec).toBeCloseTo(7.3);
		expect(b.sourceStartSec).toBeCloseTo(0.72);
	});

	it("never invents footage: a tight join with nothing to restore is left as it is", () => {
		const doc = documentWith([
			["A", 0, 7.05, 7.05],
			["B", 0, 12, 12],
		]);
		const result = smoothJoins(doc, {
			signalsByAssetId: signals({ A: { words: words([1, 7]) }, B: { words: words([0.05, 11]) } }),
		});
		expect(result.fixedCount).toBe(0);
		expect(result.document).toBe(doc);
		expect(result.joins[0].status).toBe("unfixable");
	});

	it("leaves a natural join alone", () => {
		const doc = documentWith([
			["A", 0, 7.3, 10],
			["B", 0, 12, 12],
		]);
		const result = smoothJoins(doc, {
			signalsByAssetId: signals({ A: { words: words([1, 7]) }, B: { words: words([0.4, 11]) } }),
		});
		expect(result.joins[0].status).toBe("natural");
		expect(result.document).toBe(doc);
	});

	it("never cuts into a click at the head of a take", () => {
		const doc = documentWith([
			["A", 0, 10, 10],
			["B", 0, 12, 12],
		]);
		const result = smoothJoins(doc, {
			signalsByAssetId: signals({
				A: { words: words([1, 7]) },
				B: { words: words([5, 11]), cursor: [click(2)] },
			}),
		});
		const b = result.document.timeline.clips[1];
		expect(b.sourceStartSec).toBeLessThanOrEqual(2 - JOIN_SPEECH_MARGIN_SEC + 1e-9);
	});

	it("ignores the click on Stop at the end of a take", () => {
		const doc = documentWith([
			["A", 0, 10, 10],
			["B", 0, 12, 12],
		]);
		const result = smoothJoins(doc, {
			signalsByAssetId: signals({
				A: { words: words([1, 7]), cursor: [click(9.8)] },
				B: { words: words([3, 11]) },
			}),
		});
		expect(result.document.timeline.clips[0].sourceEndSec).toBeCloseTo(7.3);
	});

	it("works from the audio level when there is no transcript", () => {
		// 100 blocks over 10 s: speech from 1 to 7 s in A, 3 to 10 s in B.
		const loud = (from: number, to: number) => {
			const p = new Float32Array(200);
			for (let b = 0; b < 100; b++) {
				const v = b >= from * 10 && b < to * 10 ? 0.8 : 0.005;
				p[b * 2] = -v;
				p[b * 2 + 1] = v;
			}
			return p;
		};
		const doc = documentWith([
			["A", 0, 10, 10],
			["B", 0, 10, 10],
		]);
		const result = smoothJoins(doc, {
			signalsByAssetId: signals({
				A: { peaks: loud(1, 7), durationSec: 10 },
				B: { peaks: loud(3, 10), durationSec: 10 },
			}),
		});
		expect(result.fixedCount).toBe(1);
		expect(result.document.timeline.clips[0].sourceEndSec).toBeCloseTo(7.3);
		expect(result.document.timeline.clips[1].sourceStartSec).toBeCloseTo(2.7);
	});

	it("skips title and end cards, cuts inside one recording, and silent or unread takes", () => {
		const doc = documentWith([
			["CARD", 0, 3, 3],
			["A", 0, 10, 10],
			["A", 12, 20, 20],
			["B", 0, 10, 10],
			["C", 0, 10, 10],
		]);
		const joins = analyzeJoins(doc, {
			signalsByAssetId: signals({
				A: { words: words([1, 7], [13, 15]) },
				B: { words: [] },
			}),
			cardClipIds: new Set(["clip_1"]),
		});
		expect(joins.map((j) => j.skipReason)).toEqual([
			"card",
			"same-recording",
			"no-content",
			"no-signal",
		]);
	});

	it("fixes every join of a three-take timeline in one pass", () => {
		const doc = documentWith([
			["A", 0, 10, 10],
			["B", 0, 10, 10],
			["C", 0, 10, 10],
		]);
		const result = smoothJoins(doc, {
			signalsByAssetId: signals({
				A: { words: words([1, 7]) },
				B: { words: words([2, 8]) },
				C: { words: words([3, 9]) },
			}),
		});
		expect(result.fixedCount).toBe(2);
		const [a, b, c] = result.document.timeline.clips;
		expect(a.sourceEndSec).toBeCloseTo(7.3);
		expect(b.sourceStartSec).toBeCloseTo(1.7);
		expect(b.sourceEndSec).toBeCloseTo(8.3);
		expect(c.sourceStartSec).toBeCloseTo(2.7);
		expect(c.timelineStartSec).toBeCloseTo(b.timelineEndSec);
	});
});

describe("smoothJoinsAround", () => {
	it("only touches the joins next to the given clip", () => {
		const doc = documentWith([
			["A", 0, 10, 10],
			["B", 0, 10, 10],
			["C", 0, 10, 10],
		]);
		const result = smoothJoinsAround(doc, "clip_3", {
			signalsByAssetId: signals({
				A: { words: words([1, 7]) },
				B: { words: words([2, 8]) },
				C: { words: words([3, 9]) },
			}),
		});
		expect(result.joins).toHaveLength(1);
		const [a, b, c] = result.document.timeline.clips;
		expect(a.sourceEndSec).toBe(10);
		expect(b.sourceStartSec).toBe(0);
		expect(b.sourceEndSec).toBeCloseTo(8.3);
		expect(c.sourceStartSec).toBeCloseTo(2.7);
	});

	it("never gives back footage trimmed from the neighbouring clip", () => {
		// A was trimmed right after its last word, with 3 s of silence left in the file; the
		// new take B starts talking at once, so only B's own side could move, and it cannot.
		const doc = documentWith([
			["A", 0, 7.05, 10],
			["B", 0, 12, 12],
		]);
		const result = smoothJoinsAround(doc, "clip_2", {
			signalsByAssetId: signals({ A: { words: words([1, 7]) }, B: { words: words([0.05, 11]) } }),
		});
		expect(result.document).toBe(doc);
		expect(result.joins[0].status).toBe("unfixable");
	});
});
