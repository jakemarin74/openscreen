import { describe, expect, it } from "vitest";
import { readSpeedRegions, resolvePlaybackSegments } from "../document/timeline";
import { type AxcutDocument, createEmptyDocument } from "../schema";
import { applyIdleSuggestions, speedSpansOf } from "./apply-idle-suggestions";
import { buildIdleSuggestions } from "./idle-stretches";

function documentWithTwoClips(): AxcutDocument {
	const doc = createEmptyDocument({ projectId: "p1", title: "Recording" });
	const base = {
		assetId: "asset_1",
		wordRefs: [],
		origin: "system" as const,
		reason: "",
	};
	return {
		...doc,
		assets: [
			{
				id: "asset_1",
				kind: "video",
				label: "rec.mp4",
				originalPath: "/rec.mp4",
				cameraTrack: null,
				durationSec: 20,
			},
		],
		project: { ...doc.project, primaryAssetId: "asset_1" },
		timeline: {
			...doc.timeline,
			clips: [
				{
					...base,
					id: "clip_1",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
				},
				{
					...base,
					id: "clip_2",
					sourceStartSec: 10,
					sourceEndSec: 20,
					timelineStartSec: 10,
					timelineEndSec: 20,
				},
			],
		},
	};
}

let n = 0;
const ids = (prefix: string) => `${prefix}_${++n}`;

describe("applyIdleSuggestions", () => {
	it("adds a clip-anchored 4x speed region per suggestion", () => {
		const doc = documentWithTwoClips();
		const next = applyIdleSuggestions(
			doc,
			[
				{ startSec: 2, endSec: 6 },
				{ startSec: 12, endSec: 15 },
			],
			"speed",
			ids,
		);
		const regions = readSpeedRegions<{
			id: string;
			startMs: number;
			endMs: number;
			speed: number;
			clipId?: string;
			sourceStartSec?: number;
		}>(next);
		expect(regions.map((r) => [r.clipId, r.startMs, r.endMs, r.speed, r.sourceStartSec])).toEqual([
			["clip_1", 2000, 6000, 4, 2],
			["clip_2", 12000, 15000, 4, 12],
		]);
		// The input is untouched: the caller's undo base stays the pre-apply document.
		expect(readSpeedRegions(doc)).toEqual([]);
	});

	it("keeps existing speed regions", () => {
		const doc = applyIdleSuggestions(documentWithTwoClips(), [{ startSec: 1, endSec: 2 }], "speed");
		const next = applyIdleSuggestions(doc, [{ startSec: 4, endSec: 6 }], "speed");
		expect(speedSpansOf(next)).toEqual([
			{ startMs: 1000, endMs: 2000 },
			{ startMs: 4000, endMs: 6000 },
		]);
	});

	it("cuts with clip-anchored trims that playback skips", () => {
		const next = applyIdleSuggestions(
			documentWithTwoClips(),
			[{ startSec: 12, endSec: 15 }],
			"cut",
			ids,
		);
		expect(next.timeline.trimRanges).toEqual([
			expect.objectContaining({
				assetId: "asset_1",
				clipId: "clip_2",
				startSec: 12,
				endSec: 15,
				origin: "user",
			}),
		]);
		const kept = resolvePlaybackSegments(next.timeline.clips, next.timeline.trimRanges).map((s) => [
			s.sourceStartSec,
			s.sourceEndSec,
		]);
		expect(kept).toEqual([
			[0, 10],
			[10, 12],
			[15, 20],
		]);
	});

	it("returns the same document when there is nothing to apply", () => {
		const doc = documentWithTwoClips();
		expect(applyIdleSuggestions(doc, [], "speed")).toBe(doc);
		expect(applyIdleSuggestions(doc, [{ startSec: 3, endSec: 3 }], "cut")).toBe(doc);
	});

	it("leaves nothing to suggest once applied (the suggestions clear themselves)", () => {
		const doc = documentWithTwoClips();
		const signalsByAssetId = new Map([
			[
				"asset_1",
				{ cursor: [{ timeMs: 1000, cx: 0.5, cy: 0.5, interactionType: "click" as const }] },
			],
		]);
		const before = buildIdleSuggestions({ clips: doc.timeline.clips, signalsByAssetId });
		expect(before.length).toBeGreaterThan(0);
		const sped = applyIdleSuggestions(doc, before, "speed");
		expect(
			buildIdleSuggestions({
				clips: sped.timeline.clips,
				signalsByAssetId,
				speedRegions: speedSpansOf(sped),
			}),
		).toEqual([]);
		const cut = applyIdleSuggestions(doc, before, "cut");
		expect(
			buildIdleSuggestions({
				clips: cut.timeline.clips,
				signalsByAssetId,
				trims: cut.timeline.trimRanges,
			}),
		).toEqual([]);
	});
});
