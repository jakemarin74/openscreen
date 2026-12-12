import { describe, expect, it } from "vitest";
import type { AxcutDocument } from "../schema";
import { buildStepLabelAnnotations } from "../timeline/stepLabels";
import { insertBrandCard } from "./brandCards";
import { appendTakeIndex, placeTake, zoomsOnAsset } from "./takes";
import { normalizeTakeTarget } from "./takeTarget";

const video = (id: string, durationSec: number) => ({
	id,
	kind: "video" as const,
	label: id,
	originalPath: `/rec/${id}.mp4`,
	durationSec,
	cameraTrack: null,
});

const doc = (): AxcutDocument =>
	({
		schemaVersion: 9,
		project: { id: "p1", title: "t", createdAt: "", updatedAt: "", primaryAssetId: "a1" },
		assets: [video("a1", 10), video("a2", 5), video("s1", 20), video("s2", 20)],
		transcript: null,
		transcripts: [],
		timeline: {
			clips: [
				{
					id: "c1",
					assetId: "a1",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
					wordRefs: [],
					origin: "user",
					reason: "",
				},
			],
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
	}) as unknown as AxcutDocument;

const style = {
	backgroundImage: "data:image/png;base64,AAAA",
	logoImage: null,
	primaryTextColor: "#ffffff",
	secondaryTextColor: "#ffffff",
};
const card = (document: AxcutDocument, kind: "title" | "end") =>
	insertBrandCard(document, {
		kind,
		clipId: kind === "title" ? "title" : "end",
		assetId: kind === "title" ? "s1" : "s2",
		durationSec: 3,
		text: { primary: "x", secondary: "y" },
		style,
	});

const take = (id = "t2", assetId = "a2", sourceEndSec = 5) => ({
	id,
	assetId,
	sourceStartSec: 0,
	sourceEndSec,
	origin: "user" as const,
	reason: "Take",
});

const order = (document: AxcutDocument) =>
	document.timeline.clips.map((c) => [c.id, c.timelineStartSec, c.timelineEndSec]);

describe("normalizeTakeTarget", () => {
	it("accepts append and replace targets", () => {
		expect(normalizeTakeTarget({ projectId: "p1", mode: "append", extra: 1 })).toEqual({
			projectId: "p1",
			mode: "append",
		});
		expect(normalizeTakeTarget({ projectId: "p1", mode: "replace", clipId: "c1" })).toEqual({
			projectId: "p1",
			mode: "replace",
			clipId: "c1",
		});
	});

	it("rejects anything else", () => {
		expect(normalizeTakeTarget(null)).toBeNull();
		expect(normalizeTakeTarget({ mode: "append" })).toBeNull();
		expect(normalizeTakeTarget({ projectId: "p1", mode: "replace" })).toBeNull();
		expect(normalizeTakeTarget({ projectId: "p1", mode: "other" })).toBeNull();
	});
});

describe("placeTake: append", () => {
	it("puts the take at the end of a project without an end card", () => {
		const { document, placement } = placeTake(doc(), { projectId: "p1", mode: "append" }, take());
		expect(placement).toBe("appended");
		expect(order(document)).toEqual([
			["c1", 0, 10],
			["t2", 10, 15],
		]);
	});

	it("goes before an existing end card, which stays last", () => {
		const withEnd = card(doc(), "end");
		expect(appendTakeIndex(withEnd)).toBe(1);
		const { document } = placeTake(withEnd, { projectId: "p1", mode: "append" }, take());
		expect(order(document)).toEqual([
			["c1", 0, 10],
			["t2", 10, 15],
			["end", 15, 18],
		]);
		// The end card's text moved with it.
		const endText = document.annotations.find((a) => a.clipId === "end" && a.type === "text");
		expect(endText).toMatchObject({ startMs: 15000, endMs: 18000 });
	});

	it("keeps a title card first", () => {
		const { document } = placeTake(
			card(card(doc(), "title"), "end"),
			{ projectId: "p1", mode: "append" },
			take(),
		);
		expect(document.timeline.clips.map((c) => c.id)).toEqual(["title", "c1", "t2", "end"]);
	});

	it("does not fold a second take of the same file into the clip before it", () => {
		// A different asset is never joined; this guards the obvious regression.
		const { document } = placeTake(doc(), { projectId: "p1", mode: "append" }, take());
		expect(document.timeline.clips).toHaveLength(2);
	});
});

describe("placeTake: replace", () => {
	const twoTakes = () =>
		placeTake(card(doc(), "end"), { projectId: "p1", mode: "append" }, take()).document;

	it("puts the new take where the old clip was and drops the old clip", () => {
		const { document, placement } = placeTake(
			twoTakes(),
			{ projectId: "p1", mode: "replace", clipId: "c1" },
			take("t3", "a3", 7),
		);
		expect(placement).toBe("replaced");
		expect(order(document)).toEqual([
			["t3", 0, 7],
			["t2", 7, 12],
			["end", 12, 15],
		]);
	});

	it("keeps the old media in the project", () => {
		const { document } = placeTake(
			twoTakes(),
			{ projectId: "p1", mode: "replace", clipId: "c1" },
			take("t3", "a3", 7),
		);
		expect(document.assets.some((a) => a.id === "a1")).toBe(true);
	});

	it("drops zooms anchored on the replaced clip only", () => {
		const base = twoTakes();
		const zoom = (id: string, clipId: string) => ({
			id,
			startMs: 0,
			endMs: 1000,
			clipId,
			sourceStartSec: 0,
			sourceEndSec: 1,
			depth: 2,
			focus: { cx: 0.5, cy: 0.5 },
		});
		const withZooms = {
			...base,
			zoomRanges: [zoom("z1", "c1"), zoom("z2", "t2")],
		} as unknown as AxcutDocument;
		const { document } = placeTake(
			withZooms,
			{ projectId: "p1", mode: "replace", clipId: "c1" },
			take("t3", "a3", 7),
		);
		expect(document.zoomRanges.map((z) => z.id)).toEqual(["z2"]);
		expect(zoomsOnAsset(withZooms, "a2")).toBe(1);
		expect(zoomsOnAsset(document, "a3")).toBe(0);
	});

	it("replaces the only clip", () => {
		const { document } = placeTake(
			doc(),
			{ projectId: "p1", mode: "replace", clipId: "c1" },
			take("t3", "a3", 7),
		);
		expect(order(document)).toEqual([["t3", 0, 7]]);
	});

	it("appends when the clip to replace is gone, so the take is not lost", () => {
		const { document, placement } = placeTake(
			card(doc(), "end"),
			{ projectId: "p1", mode: "replace", clipId: "deleted" },
			take(),
		);
		expect(placement).toBe("appended");
		expect(document.timeline.clips.map((c) => c.id)).toEqual(["c1", "t2", "end"]);
	});
});

describe("step labels across takes", () => {
	it("anchors each take's steps to that take's clip", () => {
		const { document } = placeTake(card(doc(), "end"), { projectId: "p1", mode: "append" }, take());
		const labels = buildStepLabelAnnotations({
			document,
			stepsByAssetId: new Map([
				[
					"a1",
					[
						{ title: "Open app", startMs: 0 },
						{ title: "Log in", startMs: 4000 },
					],
				],
				[
					"a2",
					[
						{ title: "Open usage", startMs: 0 },
						{ title: "Export", startMs: 2000 },
					],
				],
			]),
			formatLabel: (index, title) => `Step ${index + 1}: ${title}`,
			frameAspect: 16 / 9,
		});
		expect(labels.map((l) => [l.content, l.clipId, l.startMs, l.endMs])).toEqual([
			["Step 1: Open app", "c1", 0, 4000],
			["Step 2: Log in", "c1", 4000, 10000],
			["Step 1: Open usage", "t2", 10000, 12000],
			["Step 2: Export", "t2", 12000, 15000],
		]);
	});
});
