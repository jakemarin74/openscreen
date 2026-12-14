// A ripple cut takes the stretch out of the timeline: the clip is cut at both ends, the
// middle leaves, later footage and everything anchored to it slides left.

import { describe, expect, it } from "vitest";
import type { AxcutAsset, AxcutAudioTrack, AxcutClip, AxcutDocument } from "../schema";
import { anchorRegionsWithDerivedMs } from "../timeline/timelineMap";
import { anchorAudioTrackFragments, collapseTracksToPills } from "./audioTracks";
import {
	canEdgeTrimClip,
	clipEdgeTrimBounds,
	draggedClipEdge,
	rippleDeleteRawSpan,
	rippleDeleteRawSpans,
} from "./rippleCut";
import { resolvePlaybackSegments, setClipSourceRange } from "./timeline";

const clip = (over: Partial<AxcutClip> & Pick<AxcutClip, "id">): AxcutClip => ({
	assetId: "a1",
	sourceStartSec: 0,
	sourceEndSec: 20,
	timelineStartSec: 0,
	timelineEndSec: 20,
	wordRefs: [],
	origin: "user",
	reason: "",
	...over,
});

const asset = (over: Partial<AxcutAsset> & Pick<AxcutAsset, "id">): AxcutAsset => ({
	kind: "video",
	label: "take",
	originalPath: `/rec/${over.id}.mp4`,
	durationSec: 20,
	video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
	cameraTrack: null,
	...over,
});

const doc = (over: Partial<AxcutDocument> = {}): AxcutDocument =>
	({
		schemaVersion: 7,
		project: { id: "p1", title: "t", createdAt: "", updatedAt: "", primaryAssetId: "a1" },
		assets: [asset({ id: "a1" })],
		transcript: null,
		transcripts: [],
		timeline: {
			clips: [clip({ id: "c1" })],
			gaps: [],
			trimRanges: [],
			muteRanges: [],
			speedRanges: [],
			captionRanges: [],
		},
		annotations: [],
		zoomRanges: [],
		audioTracks: [],
		legacyEditor: null,
		...over,
	}) as unknown as AxcutDocument;

let n = 0;
const makeId = () => `id${++n}`;

const zoom = (d: AxcutDocument, id: string, startSec: number, endSec: number) =>
	anchorRegionsWithDerivedMs(
		[
			{
				id,
				startMs: startSec * 1000,
				endMs: endSec * 1000,
				depth: 3 as const,
				focus: { cx: 0.5, cy: 0.5 },
			},
		],
		d.timeline.clips,
		makeId,
	) as AxcutDocument["zoomRanges"];

const voice = (startSec: number, endSec: number): AxcutAudioTrack => ({
	id: "vo",
	trackId: "vo",
	assetId: "aud",
	kind: "voiceover",
	startMs: startSec * 1000,
	endMs: endSec * 1000,
	durationSec: endSec - startSec,
	offsetMs: 0,
	gainDb: 0,
	loop: false,
	fadeInMs: 0,
	fadeOutMs: 0,
	muted: false,
	label: "",
	origin: "user",
});

const rulerEnd = (d: AxcutDocument) => Math.max(...d.timeline.clips.map((c) => c.timelineEndSec));

describe("rippleDeleteRawSpan", () => {
	it("removes the stretch from the middle of a clip and shortens the ruler", () => {
		const out = rippleDeleteRawSpan(doc(), 5, 8);
		expect(rulerEnd(out)).toBeCloseTo(17);
		const clips = out.timeline.clips;
		expect(clips).toHaveLength(2);
		expect(clips[0]).toMatchObject({ id: "c1", sourceStartSec: 0, sourceEndSec: 5 });
		expect(clips[1]).toMatchObject({ sourceStartSec: 8, sourceEndSec: 20, timelineStartSec: 5 });
		// No overlay cut is written: playback plays every clip whole.
		expect(out.timeline.trimRanges).toEqual([]);
		expect(resolvePlaybackSegments(clips, [])).toHaveLength(2);
	});

	it("leaves the source media alone", () => {
		const before = doc();
		const out = rippleDeleteRawSpan(before, 5, 8);
		expect(out.assets).toEqual(before.assets);
	});

	it("cuts across a clip boundary", () => {
		const d = doc({
			assets: [asset({ id: "a1" }), asset({ id: "a2" })],
			timeline: {
				...doc().timeline,
				clips: [
					clip({ id: "c1", sourceEndSec: 10, timelineEndSec: 10 }),
					clip({
						id: "c2",
						assetId: "a2",
						sourceEndSec: 10,
						timelineStartSec: 10,
						timelineEndSec: 20,
					}),
				],
			},
		});
		const out = rippleDeleteRawSpan(d, 8, 12);
		expect(rulerEnd(out)).toBeCloseTo(16);
		expect(out.timeline.clips.map((c) => [c.assetId, c.sourceStartSec, c.sourceEndSec])).toEqual([
			["a1", 0, 8],
			["a2", 2, 10],
		]);
	});

	it("removes a whole clip the stretch covers", () => {
		const d = doc({
			assets: [asset({ id: "a1" }), asset({ id: "a2" })],
			timeline: {
				...doc().timeline,
				clips: [
					clip({ id: "c1", sourceEndSec: 10, timelineEndSec: 10 }),
					clip({
						id: "c2",
						assetId: "a2",
						sourceEndSec: 5,
						timelineStartSec: 10,
						timelineEndSec: 15,
					}),
				],
			},
		});
		const out = rippleDeleteRawSpan(d, 10, 15);
		expect(out.timeline.clips.map((c) => c.id)).toEqual(["c1"]);
	});

	it("refuses to cut the whole timeline away, or a stretch over nothing", () => {
		const d = doc();
		expect(rippleDeleteRawSpan(d, 0, 20)).toBe(d);
		expect(rippleDeleteRawSpan(d, 25, 30)).toBe(d);
		expect(rippleDeleteRawSpan(d, 5, 5.001)).toBe(d);
	});

	it("never cuts into a title or end card", () => {
		const d = doc({
			assets: [asset({ id: "a1" }), asset({ id: "card", originalPath: "/x/card.still.mp4" })],
			timeline: {
				...doc().timeline,
				clips: [
					clip({ id: "cardclip", assetId: "card", sourceEndSec: 3, timelineEndSec: 3 }),
					clip({ id: "c1", sourceEndSec: 10, timelineStartSec: 3, timelineEndSec: 13 }),
				],
			},
			annotations: [
				{
					id: "brandcard:title:bg",
					clipId: "cardclip",
					sourceStartSec: 0,
					sourceEndSec: 3,
					startMs: 0,
					endMs: 3000,
				},
			] as unknown as AxcutDocument["annotations"],
		});
		const out = rippleDeleteRawSpan(d, 0, 5);
		expect(out.timeline.clips.map((c) => [c.id, c.sourceStartSec])).toEqual([
			["cardclip", 0],
			["c1", 2],
		]);
	});

	it("drops a zoom inside the stretch, slides a later one left, clamps one across an end", () => {
		const base = doc();
		const d = {
			...base,
			zoomRanges: [
				...zoom(base, "inside", 6, 7),
				...zoom(base, "after", 12, 14),
				...zoom(base, "across", 4, 6),
			],
		};
		const out = rippleDeleteRawSpan(d, 5, 8);
		const byId = new Map(out.zoomRanges.map((z) => [z.id, z]));
		expect(byId.has("inside")).toBe(false);
		expect(byId.get("after")).toMatchObject({ startMs: 9000, endMs: 11000 });
		expect(byId.get("across")).toMatchObject({ startMs: 4000, endMs: 5000 });
	});

	it("slides an annotation and a speed region after the cut left with their footage", () => {
		const base = doc();
		const ann = anchorRegionsWithDerivedMs(
			[{ id: "ann", startMs: 10_000, endMs: 12_000 }],
			base.timeline.clips,
			makeId,
		);
		const speed = anchorRegionsWithDerivedMs(
			[{ id: "sp", startMs: 15_000, endMs: 18_000, speed: 2 }],
			base.timeline.clips,
			makeId,
		);
		const d = {
			...base,
			annotations: ann as unknown as AxcutDocument["annotations"],
			legacyEditor: { speedRegions: speed },
		} as AxcutDocument;
		const out = rippleDeleteRawSpan(d, 2, 4);
		expect(out.annotations[0]).toMatchObject({ startMs: 8000, endMs: 10_000 });
		const sp = (out.legacyEditor as { speedRegions: Array<{ startMs: number }> }).speedRegions;
		expect(sp[0]).toMatchObject({ startMs: 13_000, endMs: 16_000 });
	});

	it("slides a voiceover after the cut left", () => {
		const base = doc();
		const d = {
			...base,
			audioTracks: anchorAudioTrackFragments(voice(10, 14), base.timeline.clips, makeId),
		};
		const out = rippleDeleteRawSpan(d, 2, 5);
		const pills = collapseTracksToPills(out.audioTracks);
		expect(pills).toHaveLength(1);
		expect(pills[0]).toMatchObject({ startMs: 7000, endMs: 11_000, offsetMs: 0 });
	});

	it("drops a voiceover entirely inside the stretch", () => {
		const base = doc();
		const d = {
			...base,
			audioTracks: anchorAudioTrackFragments(voice(6, 7), base.timeline.clips, makeId),
		};
		const out = rippleDeleteRawSpan(d, 5, 8);
		expect(out.audioTracks).toEqual([]);
	});

	it("removes the part of a voiceover under the cut and keeps the rest in sync", () => {
		const base = doc();
		const d = {
			...base,
			audioTracks: anchorAudioTrackFragments(voice(2, 12), base.timeline.clips, makeId),
		};
		const out = rippleDeleteRawSpan(d, 5, 8);
		const pills = collapseTracksToPills(out.audioTracks).sort((a, b) => a.startMs - b.startMs);
		// Before the cut: 2..5 plays the file from 0. After it: what was at ruler 8 now sits at
		// 5 and still plays file second 6, the audio that was spoken over that footage.
		expect(pills.map((p) => [p.startMs, p.endMs, p.offsetMs])).toEqual([
			[2000, 5000, 0],
			[5000, 9000, 6000],
		]);
	});

	it("drops an old overlay cut inside the stretch and keeps one after it", () => {
		const base = doc();
		const d = {
			...base,
			timeline: {
				...base.timeline,
				trimRanges: [
					{
						id: "in",
						assetId: "a1",
						clipId: "c1",
						startSec: 6,
						endSec: 7,
						reason: "",
						origin: "user",
					},
					{
						id: "out",
						assetId: "a1",
						clipId: "c1",
						startSec: 15,
						endSec: 16,
						reason: "",
						origin: "user",
					},
				],
			},
		} as AxcutDocument;
		const out = rippleDeleteRawSpan(d, 5, 8);
		expect(out.timeline.trimRanges.map((t) => [t.id, t.startSec, t.endSec])).toEqual([
			["out", 15, 16],
		]);
		const right = out.timeline.clips[1];
		expect(out.timeline.trimRanges[0].clipId).toBe(right.id);
	});

	it("cuts several stretches in one pass, each where it was", () => {
		const out = rippleDeleteRawSpans(doc(), [
			{ startSec: 2, endSec: 4 },
			{ startSec: 10, endSec: 12 },
		]);
		expect(rulerEnd(out)).toBeCloseTo(16);
		expect(out.timeline.clips.map((c) => [c.sourceStartSec, c.sourceEndSec])).toEqual([
			[0, 2],
			[4, 10],
			[12, 20],
		]);
	});

	it("keeps a face take's camera in sync on both pieces", () => {
		const base = doc();
		const d = {
			...base,
			timeline: {
				...base.timeline,
				clips: [clip({ id: "c1", camera: { sourcePath: "/f.webm", offsetMs: 1000 } })],
			},
		};
		const out = rippleDeleteRawSpan(d, 5, 8);
		expect(out.timeline.clips.map((c) => c.camera?.offsetMs)).toEqual([1000, 1000]);
	});
});

describe("clip edge trim", () => {
	const twoPieces = () => rippleDeleteRawSpan(doc(), 5, 8);

	it("pulls an edge out to restore cut footage, stopping where the neighbour picks up", () => {
		const d = twoPieces();
		const [left] = d.timeline.clips;
		expect(clipEdgeTrimBounds(d, left.id)).toMatchObject({ minStartSec: 0, maxEndSec: 8 });
		expect(draggedClipEdge(d, left.id, "end", 10)).toEqual({ sourceStartSec: 0, sourceEndSec: 8 });
		// Pulled all the way out, the two pieces are one clip again: the cut is undone.
		const restored = setClipSourceRange(d, left.id, 0, 8);
		expect(restored.timeline.clips.map((c) => [c.sourceStartSec, c.sourceEndSec])).toEqual([
			[0, 20],
		]);
	});

	it("pulls the right piece's left edge back to the cut, not past it", () => {
		const d = twoPieces();
		const right = d.timeline.clips[1];
		expect(draggedClipEdge(d, right.id, "start", -10)).toEqual({
			sourceStartSec: 5,
			sourceEndSec: 20,
		});
	});

	it("stops at the ends of the file and at a sliver of a clip", () => {
		const d = doc({
			timeline: {
				...doc().timeline,
				clips: [clip({ id: "c1", sourceStartSec: 2, sourceEndSec: 10, timelineEndSec: 8 })],
			},
		});
		expect(draggedClipEdge(d, "c1", "start", -5)?.sourceStartSec).toBe(0);
		expect(draggedClipEdge(d, "c1", "end", 50)?.sourceEndSec).toBe(20);
		expect(draggedClipEdge(d, "c1", "end", -50)?.sourceEndSec).toBeCloseTo(2.1);
		expect(draggedClipEdge(d, "c1", "start", 50)?.sourceStartSec).toBeCloseTo(9.9);
	});

	it("trimming the head ripples later clips left and keeps their regions with them", () => {
		const base = doc({
			assets: [asset({ id: "a1" }), asset({ id: "a2" })],
			timeline: {
				...doc().timeline,
				clips: [
					clip({ id: "c1", sourceEndSec: 10, timelineEndSec: 10 }),
					clip({
						id: "c2",
						assetId: "a2",
						sourceEndSec: 10,
						timelineStartSec: 10,
						timelineEndSec: 20,
					}),
				],
			},
		});
		const d = { ...base, zoomRanges: zoom(base, "z", 12, 14) };
		const edge = draggedClipEdge(d, "c1", "start", 3);
		expect(edge).toEqual({ sourceStartSec: 3, sourceEndSec: 10 });
		const out = setClipSourceRange(d, "c1", edge!.sourceStartSec, edge!.sourceEndSec);
		expect(out.zoomRanges[0]).toMatchObject({ startMs: 9000, endMs: 11_000 });
	});

	it("shows no handles on a title card or an inserted word", () => {
		const d = doc({
			timeline: {
				...doc().timeline,
				clips: [
					clip({ id: "card", sourceEndSec: 3, timelineEndSec: 3 }),
					clip({ id: "w", assetId: "ext:synth_1", sourceEndSec: 0.4, timelineStartSec: 3 }),
					clip({ id: "c1", timelineStartSec: 3.4 }),
				],
			},
			annotations: [
				{ id: "brandcard:title:bg", clipId: "card" },
			] as unknown as AxcutDocument["annotations"],
		});
		expect(canEdgeTrimClip(d, "card")).toBe(false);
		expect(canEdgeTrimClip(d, "w")).toBe(false);
		expect(canEdgeTrimClip(d, "c1")).toBe(true);
	});
});
