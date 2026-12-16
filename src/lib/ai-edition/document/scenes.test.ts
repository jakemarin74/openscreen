import { describe, expect, it } from "vitest";
import { buildSceneDescription } from "@/native/sceneDescription";
import { type AxcutDocument, axcutSchemaVersion, documentSchema } from "../schema";
import { BRAND_CARD_ID_PREFIX } from "./brandCardIds";
import { rippleDeleteRawSpan } from "./rippleCut";
import {
	documentOfScenes,
	joinSceneToPrevious,
	listScenes,
	moveClipRun,
	renameScene,
	sceneFileName,
	startSceneAt,
} from "./scenes";
import { placeTake } from "./takes";
import { moveClip } from "./timeline";

/** Recordings a, b and c, ten seconds each, one after another. */
function project(): AxcutDocument {
	const ids = ["a", "b", "c"];
	return documentSchema.parse({
		schemaVersion: axcutSchemaVersion,
		project: {
			id: "p",
			title: "Demo",
			createdAt: "2026-12-16T10:00:00Z",
			updatedAt: "2026-12-16T10:00:00Z",
			primaryAssetId: "a",
		},
		assets: [
			...ids.map((id) => ({
				id,
				kind: "video",
				label: id,
				originalPath: `/tmp/${id}.mp4`,
				durationSec: 10,
				cameraTrack: null,
				video: { codec: "h264", width: 1920, height: 1080, fps: 60 },
			})),
			{
				id: "music",
				kind: "audio",
				label: "music",
				originalPath: "/tmp/m.mp3",
				durationSec: 30,
				cameraTrack: null,
			},
		],
		transcript: null,
		transcripts: [],
		timeline: {
			clips: ids.map((id, i) => ({
				id: `clip-${id}`,
				assetId: id,
				sourceStartSec: 0,
				sourceEndSec: 10,
				timelineStartSec: i * 10,
				timelineEndSec: (i + 1) * 10,
				origin: "user",
			})),
		},
		annotations: [],
		zoomRanges: [],
		audioTracks: [],
		legacyEditor: { aspectRatio: "16:9" },
	});
}

const zoom = (id: string, clipId: string, at: number, ruler: number) =>
	({
		id,
		clipId,
		sourceStartSec: at,
		sourceEndSec: at + 2,
		startMs: ruler * 1000,
		endMs: (ruler + 2) * 1000,
		depth: 3,
		focus: { cx: 0.5, cy: 0.5 },
	}) as unknown as AxcutDocument["zoomRanges"][number];

const names = (doc: AxcutDocument) => listScenes(doc).map((s) => s.name ?? `#${s.number}`);

describe("scenes", () => {
	it("is one per recording, and a cut leaves the pieces in it", () => {
		const cut = rippleDeleteRawSpan(project(), 13, 15);
		expect(cut.timeline.clips).toHaveLength(4);
		expect(listScenes(cut).map((s) => [s.id, s.clipIds.length, s.durationSec])).toEqual([
			["a", 1, 10],
			["b", 2, 8],
			["c", 1, 10],
		]);
	});

	it("keeps a name through a save, a cut and a reorder, and an empty one clears it", () => {
		let doc = renameScene(project(), "b", "  Log in ");
		doc = documentSchema.parse(JSON.parse(JSON.stringify(doc)));
		doc = moveClip(rippleDeleteRawSpan(doc, 13, 15), "clip-a", 3);
		expect(names(doc)).toEqual(["Log in", "#2", "#3"]);
		expect(names(renameScene(doc, "b", " "))).toEqual(["#1", "#2", "#3"]);
		expect(renameScene(doc, "b", "Log in")).toBe(doc);
	});

	it("divides a recording at the playhead, and joining puts it back as it was", () => {
		const named = renameScene(project(), "b", "Log in");
		const divided = startSceneAt(named, 14) as AxcutDocument;
		expect(documentSchema.safeParse(divided).success).toBe(true);
		expect(names(divided)).toEqual(["#1", "Log in", "#3", "#4"]);
		expect(listScenes(divided).map((s) => s.durationSec)).toEqual([10, 4, 6, 10]);
		const later = listScenes(divided)[2].id;
		const joined = joinSceneToPrevious(divided, later);
		expect(names(joined)).toEqual(["#1", "Log in", "#3"]);
		expect(joined.timeline.clips).toHaveLength(3);
	});

	it("has nothing to divide at the start of a scene or past the end", () => {
		expect(startSceneAt(project(), 10)).toBeNull();
		expect(startSceneAt(project(), 0)).toBeNull();
		expect(startSceneAt(project(), 30)).toBeNull();
	});

	it("starts a scene on an existing cut without dividing a clip", () => {
		const cut = rippleDeleteRawSpan(project(), 13, 15);
		const divided = startSceneAt(cut, 13) as AxcutDocument;
		expect(divided.timeline.clips).toHaveLength(4);
		expect(listScenes(divided).map((s) => s.durationSec)).toEqual([10, 3, 5, 10]);
	});

	it("a re-recorded take stays in its scene", () => {
		const named = renameScene(project(), "b", "Log in");
		const { document } = placeTake(
			{ ...named, assets: [...named.assets, { ...named.assets[0], id: "d" }] },
			{ projectId: "p", mode: "replace", clipId: "clip-b" },
			{
				id: "take",
				assetId: "d",
				sourceStartSec: 0,
				sourceEndSec: 5,
				origin: "system",
				reason: "",
			},
		);
		expect(names(document)).toEqual(["#1", "Log in", "#3"]);
	});

	it("moves every piece of a scene together", () => {
		const cut = rippleDeleteRawSpan(project(), 13, 15);
		const pieces = listScenes(cut)[1].clipIds;
		const order = (doc: AxcutDocument) => doc.timeline.clips.map((c) => c.assetId).join("");
		expect(order(moveClipRun(cut, pieces, 0))).toBe("bbac");
		expect(order(moveClipRun(cut, pieces, 2))).toBe("acbb");
		expect(moveClipRun(cut, pieces, 1)).toBe(cut);
	});

	it("does not count a title card as a scene", () => {
		const doc = project();
		const card = {
			id: `${BRAND_CARD_ID_PREFIX}title:primary`,
			clipId: "clip-a",
		} as AxcutDocument["annotations"][number];
		expect(listScenes({ ...doc, annotations: [card] }).map((s) => s.id)).toEqual(["b", "c"]);
	});
});

describe("documentOfScenes", () => {
	const full = (): AxcutDocument => ({
		...project(),
		zoomRanges: [
			zoom("za", "clip-a", 1, 1),
			zoom("zb", "clip-b", 3, 13),
			zoom("zc", "clip-c", 5, 25),
		],
	});

	it("holds the chosen scene alone, from zero, with its own zooms", () => {
		const doc = documentOfScenes(full(), new Set(["b"]));
		expect(doc.timeline.clips.map((c) => [c.id, c.timelineStartSec, c.timelineEndSec])).toEqual([
			["clip-b", 0, 10],
		]);
		expect(doc.zoomRanges).toHaveLength(1);
		expect(doc.zoomRanges[0]).toMatchObject({ id: "zb", startMs: 3000, endMs: 5000 });
		const scene = buildSceneDescription(doc);
		expect(scene.clips.map((c) => c.screenPath)).toEqual(["/tmp/b.mp4"]);
		expect(scene.zoomRegions).toHaveLength(1);
		expect(scene.zoomRegions[0]).toMatchObject({ clipIndex: 0, startSec: 3, endSec: 5 });
	});

	it("lays several scenes back to back in timeline order", () => {
		const doc = documentOfScenes(full(), new Set(["c", "a"]));
		expect(doc.timeline.clips.map((c) => [c.id, c.timelineStartSec])).toEqual([
			["clip-a", 0],
			["clip-c", 10],
		]);
		expect(doc.zoomRanges.map((z) => z.startMs)).toEqual([1000, 15000]);
	});

	it("keeps the stretch of music playing under the scene, and no more", () => {
		const base = full();
		const fragment = (clipId: string, i: number) => ({
			id: `m${i}`,
			trackId: "m",
			assetId: "music",
			kind: "music",
			label: "music",
			clipId,
			sourceStartSec: 0,
			sourceEndSec: 10,
			startMs: i * 10000,
			endMs: (i + 1) * 10000,
			offsetMs: i * 10000,
		});
		const doc = documentSchema.parse({
			...base,
			zoomRanges: [],
			audioTracks: ["clip-a", "clip-b", "clip-c"].map(fragment),
		});
		const tracks = buildSceneDescription(documentOfScenes(doc, new Set(["b"]))).audioTracks;
		expect(tracks).toHaveLength(1);
		expect(tracks[0]).toMatchObject({ startSec: 0, trimStartSec: 10, trimEndSec: 20 });
	});

	it("leaves the project itself untouched", () => {
		const doc = full();
		const before = JSON.stringify(doc);
		documentOfScenes(doc, new Set(["b"]));
		expect(JSON.stringify(doc)).toBe(before);
	});
});

it("makes a file name of a scene name", () => {
	expect(sceneFileName("1/3: Log in?")).toBe("1 3 Log in");
	expect(sceneFileName("../etc")).toBe("etc");
	expect(sceneFileName("Café 日本")).toBe("Café 日本");
	expect(sceneFileName("???")).toBe("");
});
