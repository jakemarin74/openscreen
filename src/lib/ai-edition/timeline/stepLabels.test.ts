import { describe, expect, it } from "vitest";
import { formatStepLabel, type RecordingStep } from "@/lib/recordingSteps";
import { type AxcutClip, type AxcutDocument, createEmptyDocument, documentSchema } from "../schema";
import {
	buildStepLabelAnnotations,
	collectStepsByAssetId,
	isStepLabel,
	stepSourceSpans,
} from "./stepLabels";

const STEPS: RecordingStep[] = [
	{ title: "Log in", startMs: 0 },
	{ title: "Open usage", startMs: 4_000 },
	{ title: "", startMs: 7_000 },
];

function clip(id: string, sourceStartSec: number, sourceEndSec: number, at: number): AxcutClip {
	return {
		id,
		assetId: "asset_1",
		sourceStartSec,
		sourceEndSec,
		timelineStartSec: at,
		timelineEndSec: at + (sourceEndSec - sourceStartSec),
		wordRefs: [],
		origin: "system",
		reason: "",
	};
}

function documentWith(clips: AxcutClip[]): AxcutDocument {
	const doc = createEmptyDocument({ projectId: "p1", title: "Demo" });
	return {
		...doc,
		assets: [
			{
				id: "asset_1",
				kind: "video",
				label: "rec.mp4",
				originalPath: "/rec.mp4",
				cameraTrack: null,
				durationSec: 10,
			},
		],
		timeline: { ...doc.timeline, clips },
	};
}

let counter = 0;
const build = (document: AxcutDocument) =>
	buildStepLabelAnnotations({
		document,
		stepsByAssetId: new Map([["asset_1", STEPS]]),
		formatLabel: (index, title) => formatStepLabel(`Step ${index + 1}`, title),
		frameAspect: 16 / 9,
		makeId: () => `step_${++counter}`,
		measure: (content, style) => ({ width: content.length * style.fontSize * 0.5, height: 30 }),
	});

describe("stepSourceSpans", () => {
	it("runs each step to the next mark and the last to the end", () => {
		expect(stepSourceSpans(STEPS, 10)).toEqual([
			{ index: 0, title: "Log in", startSec: 0, endSec: 4 },
			{ index: 1, title: "Open usage", startSec: 4, endSec: 7 },
			{ index: 2, title: "", startSec: 7, endSec: 10 },
		]);
	});

	it("drops a step that starts after the end", () => {
		expect(stepSourceSpans([{ title: "a", startMs: 12_000 }], 10)).toEqual([]);
	});
});

describe("buildStepLabelAnnotations", () => {
	it("makes one top-left text label per step, anchored to the clip", () => {
		const labels = build(documentWith([clip("clip_1", 0, 10, 0)]));
		expect(labels.map((l) => [l.content, l.clipId, l.sourceStartSec, l.sourceEndSec])).toEqual([
			["Step 1: Log in", "clip_1", 0, 4],
			["Step 2: Open usage", "clip_1", 4, 7],
			["Step 3", "clip_1", 7, 10],
		]);
		expect(labels.map((l) => [l.startMs, l.endMs])).toEqual([
			[0, 4_000],
			[4_000, 7_000],
			[7_000, 10_000],
		]);
		for (const label of labels) {
			expect(isStepLabel(label)).toBe(true);
			expect(label.type).toBe("text");
			expect(label.space).toBe("frame");
			expect(label.position).toEqual({ x: 3, y: 4 });
			expect(label.size.width).toBeGreaterThan(0);
		}
	});

	it("labels the part of each step a trimmed or moved clip still shows", () => {
		const labels = build(documentWith([clip("clip_a", 5, 10, 0), clip("clip_b", 0, 2, 5)]));
		expect(labels.map((l) => [l.content, l.clipId, l.startMs, l.endMs])).toEqual([
			["Step 2: Open usage", "clip_a", 0, 2_000],
			["Step 3", "clip_a", 2_000, 5_000],
			["Step 1: Log in", "clip_b", 5_000, 7_000],
		]);
	});

	it("passes the document schema", () => {
		const document = documentWith([clip("clip_1", 0, 10, 0)]);
		const next = { ...document, annotations: build(document) };
		expect(() => documentSchema.parse(next)).not.toThrow();
	});

	it("makes nothing for a recording without steps", () => {
		const labels = buildStepLabelAnnotations({
			document: documentWith([clip("clip_1", 0, 10, 0)]),
			stepsByAssetId: new Map(),
			formatLabel: () => "x",
			frameAspect: 16 / 9,
		});
		expect(labels).toEqual([]);
	});
});

describe("isStepLabel", () => {
	it("tells step labels from other annotations", () => {
		expect(isStepLabel({ id: "step_abc" })).toBe(true);
		expect(isStepLabel({ id: "ann_abc" })).toBe(false);
		expect(isStepLabel({ id: "stepper" })).toBe(false);
	});
});

describe("collectStepsByAssetId", () => {
	it("reads each recording on the timeline and keeps those with steps", async () => {
		const document = documentWith([clip("clip_1", 0, 10, 0)]);
		const paths: string[] = [];
		const byAsset = await collectStepsByAssetId(document, async (path) => {
			paths.push(path);
			return { version: 1, steps: STEPS };
		});
		expect(paths).toEqual(["/rec.mp4"]);
		expect(byAsset.get("asset_1")).toEqual(STEPS);
		expect((await collectStepsByAssetId(document, async () => null)).size).toBe(0);
	});
});
