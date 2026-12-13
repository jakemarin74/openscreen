// Where a take recorded over the EDITED film (cuts skipped, 1x) lands on the raw ruler.

import { describe, expect, it } from "vitest";
import { buildSceneDescription } from "@/native/sceneDescription";
import type { AxcutAsset, AxcutClip, AxcutDocument, AxcutTrimRange } from "../schema";
import { createEmptyDocument } from "../schema";
import { projectRawTimelineSecToPlayback } from "./timeline";
import { keptSecBetween, placeVoiceTake, takePlacement } from "./voiceTake";

const clip = (over: Partial<AxcutClip> & Pick<AxcutClip, "id">): AxcutClip => ({
	assetId: "screen",
	sourceStartSec: 0,
	sourceEndSec: 10,
	timelineStartSec: 0,
	timelineEndSec: 10,
	wordRefs: [],
	origin: "user",
	reason: "",
	...over,
});

const trim = (startSec: number, endSec: number, clipId = "c1"): AxcutTrimRange => ({
	id: `trim_${startSec}`,
	assetId: "screen",
	clipId,
	startSec,
	endSec,
	reason: "",
	origin: "user",
});

describe("keptSecBetween", () => {
	it("counts only footage that plays", () => {
		const clips = [clip({ id: "c1" })];
		expect(keptSecBetween(clips, [], 2, 8)).toBeCloseTo(6);
		expect(keptSecBetween(clips, [trim(3, 5)], 2, 8)).toBeCloseTo(4);
		expect(keptSecBetween(clips, [trim(3, 5)], 2, 10)).toBeCloseTo(6);
	});
});

describe("takePlacement", () => {
	it("is one piece from the start when nothing is cut", () => {
		expect(takePlacement([clip({ id: "c1" })], [], 2, 4)).toEqual([
			{ rawStartSec: 2, rawEndSec: 6, fileStartSec: 0 },
		]);
	});

	it("jumps a cut, continuing the file where it stopped", () => {
		expect(takePlacement([clip({ id: "c1" })], [trim(3, 5)], 2, 4)).toEqual([
			{ rawStartSec: 2, rawEndSec: 3, fileStartSec: 0 },
			{ rawStartSec: 5, rawEndSec: 8, fileStartSec: 1 },
		]);
	});

	it("starts after a cut when recording began inside it", () => {
		expect(takePlacement([clip({ id: "c1" })], [trim(3, 5)], 4, 2)).toEqual([
			{ rawStartSec: 5, rawEndSec: 7, fileStartSec: 0 },
		]);
	});

	it("stays one piece across a clip boundary with no cut", () => {
		const clips = [
			clip({ id: "c1", sourceEndSec: 5, timelineEndSec: 5 }),
			clip({ id: "c2", sourceStartSec: 7, sourceEndSec: 12, timelineStartSec: 5 }),
		];
		expect(takePlacement(clips, [], 3, 4)).toEqual([
			{ rawStartSec: 3, rawEndSec: 7, fileStartSec: 0 },
		]);
	});

	it("lines every file second up with the output second it was spoken over", () => {
		const clips = [
			clip({ id: "c1" }),
			clip({ id: "c2", assetId: "screen2", timelineStartSec: 10, timelineEndSec: 20 }),
		];
		const trims = [trim(1, 2), trim(4, 6.5), { ...trim(3, 4, "c2"), assetId: "screen2" }];
		const start = 0.5;
		const outStart = projectRawTimelineSecToPlayback(clips, trims, start);
		const pieces = takePlacement(clips, trims, start, 12);
		for (const piece of pieces) {
			for (const at of [piece.rawStartSec, (piece.rawStartSec + piece.rawEndSec) / 2]) {
				const fileSec = piece.fileStartSec + (at - piece.rawStartSec);
				expect(projectRawTimelineSecToPlayback(clips, trims, at) - outStart).toBeCloseTo(fileSec);
			}
		}
		const total = pieces.reduce((sum, p) => sum + p.rawEndSec - p.rawStartSec, 0);
		expect(total).toBeCloseTo(12);
	});

	it("runs on past the end of the programme for whatever is left", () => {
		expect(takePlacement([clip({ id: "c1" })], [trim(8, 9)], 7, 3)).toEqual([
			{ rawStartSec: 7, rawEndSec: 8, fileStartSec: 0 },
			{ rawStartSec: 9, rawEndSec: 11, fileStartSec: 1 },
		]);
	});
});

describe("placeVoiceTake", () => {
	const document = (): AxcutDocument => {
		const doc = createEmptyDocument({ projectId: "p", title: "t" });
		const screen: AxcutAsset = {
			id: "screen",
			kind: "video",
			label: "screen",
			originalPath: "/screen.mp4",
			durationSec: 10,
			cameraTrack: null,
		};
		const voice: AxcutAsset = {
			id: "voice",
			kind: "audio",
			label: "voice",
			originalPath: "/voice.webm",
			durationSec: 4,
			cameraTrack: null,
		};
		doc.assets = [screen, voice];
		doc.project.primaryAssetId = "screen";
		doc.timeline.clips = [clip({ id: "c1" })];
		doc.timeline.trimRanges = [trim(3, 5)];
		return doc;
	};

	it("exports the take whole, on the film as cut", () => {
		const doc = document();
		const placed = placeVoiceTake(doc, {
			assetId: "voice",
			durationSec: 4,
			pieces: takePlacement(doc.timeline.clips, doc.timeline.trimRanges, 2, 4),
		});
		if (!placed) throw new Error("not placed");
		expect(placed.document.audioTracks).toHaveLength(2);
		expect(buildSceneDescription(placed.document).audioTracks).toMatchObject([
			{ startSec: 2, trimStartSec: 0, trimEndSec: 1 },
			{ startSec: 3, trimStartSec: 1, trimEndSec: 4 },
		]);
	});

	it("loses only the words under a cut drawn later", () => {
		const doc = document();
		const placed = placeVoiceTake(doc, {
			assetId: "voice",
			durationSec: 4,
			pieces: takePlacement(doc.timeline.clips, doc.timeline.trimRanges, 2, 4),
		});
		if (!placed) throw new Error("not placed");
		const later = {
			...placed.document,
			timeline: {
				...placed.document.timeline,
				trimRanges: [...placed.document.timeline.trimRanges, trim(6, 7)],
			},
		};
		// Words over 6..7 (file 2..3) go with the picture; the rest stays on its picture.
		expect(buildSceneDescription(later).audioTracks).toMatchObject([
			{ startSec: 2, trimStartSec: 0, trimEndSec: 1 },
			{ startSec: 3, trimStartSec: 1, trimEndSec: 2 },
			{ startSec: 4, trimStartSec: 3, trimEndSec: 4 },
		]);
	});

	it("returns null when there is nothing to place", () => {
		expect(placeVoiceTake(document(), { assetId: "voice", durationSec: 0, pieces: [] })).toBeNull();
	});
});
