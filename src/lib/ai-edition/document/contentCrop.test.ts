import { describe, expect, it } from "vitest";
import { type AxcutDocument, createEmptyDocument } from "../schema";
import {
	applyContentCropToAsset,
	assetsAwaitingContentCrop,
	clipsSharingCrop,
	isUsableContentCrop,
	pointInCrop,
	recropClips,
} from "./contentCrop";

// The evidence take: Chrome in a full-screen Space, a 3420x1902 frame whose content is 3032 px
// wide, then black padding.
const CROP = { x: 0, y: 0, width: 3032 / 3420, height: 1 };

const clip = (id: string, assetId: string, extra: Record<string, unknown> = {}) => ({
	id,
	assetId,
	sourceStartSec: 0,
	sourceEndSec: 10,
	timelineStartSec: 0,
	timelineEndSec: 10,
	wordRefs: [],
	origin: "system" as const,
	reason: "",
	...extra,
});

const video = (id: string) => ({
	id,
	kind: "video" as const,
	label: `${id}.mp4`,
	originalPath: `/rec/${id}.mp4`,
	durationSec: 10,
	cameraTrack: null,
});

function documentWith(
	clips: ReturnType<typeof clip>[],
	parts: Pick<Partial<AxcutDocument>, "zoomRanges" | "annotations"> = {},
): AxcutDocument {
	const doc = createEmptyDocument({ projectId: "p1", title: "Overview" });
	return {
		...doc,
		assets: [video("a1"), video("a2")],
		...parts,
		timeline: { ...doc.timeline, clips: clips as AxcutDocument["timeline"]["clips"] },
	};
}

const zoom = (id: string, clipId: string, cx: number, cy: number) => ({
	id,
	startMs: 1000,
	endMs: 3000,
	clipId,
	sourceStartSec: 1,
	sourceEndSec: 3,
	depth: 2 as const,
	focus: { cx, cy },
});

describe("pointInCrop", () => {
	it("maps a full-frame point into the crop", () => {
		// x = 3000 px of 3420 lands at 3000 of 3032 in the content.
		const point = pointInCrop({ cx: 3000 / 3420, cy: 0.4 }, CROP);
		expect(point.cx).toBeCloseTo(3000 / 3032, 9);
		expect(point.cy).toBeCloseTo(0.4, 9);
		expect(pointInCrop({ cx: 0.3, cy: 0.4 }, null)).toEqual({ cx: 0.3, cy: 0.4 });
	});
});

describe("isUsableContentCrop", () => {
	it("accepts a real crop and rejects the full frame or a broken one", () => {
		expect(isUsableContentCrop(CROP)).toBe(true);
		expect(isUsableContentCrop({ x: 0, y: 0, width: 1, height: 1 })).toBe(false);
		expect(isUsableContentCrop({ x: 0.5, y: 0, width: 0.7, height: 1 })).toBe(false);
		expect(isUsableContentCrop({ x: 0, y: 0, width: 0, height: 1 })).toBe(false);
		expect(isUsableContentCrop(null)).toBe(false);
	});
});

describe("applyContentCropToAsset", () => {
	it("crops every uncropped clip of the recording and leaves the rest alone", () => {
		const userCrop = { x: 0.1, y: 0.1, width: 0.5, height: 0.5 };
		const doc = documentWith(
			[
				clip("c1", "a1"),
				clip("c2", "a1", { cropRegion: userCrop }),
				clip("c3", "a2"),
				clip("c4", "a1", { cropRegion: { x: 0, y: 0, width: 1, height: 1 } }),
			],
			{},
		);
		const { document, clipIds } = applyContentCropToAsset(doc, "a1", CROP);
		expect(clipIds).toEqual(["c1", "c4"]);
		const crops = document.timeline.clips.map((c) => c.cropRegion);
		expect(crops).toEqual([CROP, userCrop, undefined, CROP]);
	});

	it("returns the same document when there is nothing to crop", () => {
		const doc = documentWith([clip("c1", "a1", { cropRegion: CROP })], {});
		expect(applyContentCropToAsset(doc, "a1", CROP).document).toBe(doc);
		expect(applyContentCropToAsset(doc, "a1", { x: 0, y: 0, width: 1, height: 1 }).document).toBe(
			doc,
		);
	});

	it("moves the zooms on those clips into the cropped frame, so they stay on the same spot", () => {
		const doc = documentWith(
			[clip("c1", "a1"), clip("c2", "a2"), clip("c3", "a1", { rotation: 180 })],
			{
				zoomRanges: [
					zoom("z1", "c1", 3000 / 3420, 0.5),
					zoom("z2", "c2", 0.9, 0.5),
					// A turned clip stores where the viewer sees it: source x = 1 - 0.2 = 0.8.
					zoom("z3", "c3", 0.2, 0.3),
				] as AxcutDocument["zoomRanges"],
			},
		);
		const { document } = applyContentCropToAsset(doc, "a1", CROP);
		const [z1, z2, z3] = document.zoomRanges;
		expect(z1.focus.cx).toBeCloseTo(3000 / 3032, 9);
		expect(z1.focus.cy).toBeCloseTo(0.5, 9);
		expect(z2.focus).toEqual({ cx: 0.9, cy: 0.5 });
		expect(z3.focus.cx).toBeCloseTo(1 - (0.8 * 3420) / 3032, 9);
		expect(z3.focus.cy).toBeCloseTo(0.3, 9);
	});

	it("moves footage-placed annotations into the cropped frame, not frame-placed ones", () => {
		const base = {
			startMs: 0,
			endMs: 1000,
			clipId: "c1",
			type: "blur" as const,
			content: "",
			size: { width: 10, height: 20 },
			zIndex: 0,
		};
		const doc = documentWith([clip("c1", "a1")], {
			annotations: [
				{ ...base, id: "blur", position: { x: 50, y: 40 } },
				{ ...base, id: "text", type: "text", space: "frame", position: { x: 50, y: 40 } },
			] as unknown as AxcutDocument["annotations"],
		});
		const { document } = applyContentCropToAsset(doc, "a1", CROP);
		const [blur, text] = document.annotations;
		expect(blur.position.x).toBeCloseTo(50 / CROP.width, 9);
		expect(blur.position.y).toBeCloseTo(40, 9);
		expect(blur.size.width).toBeCloseTo(10 / CROP.width, 9);
		expect(text).toBe(doc.annotations[1]);
	});
});

describe("assetsAwaitingContentCrop", () => {
	it("lists the recordings with an uncropped clip", () => {
		const doc = documentWith([clip("c1", "a1"), clip("c2", "a2", { cropRegion: CROP })], {});
		expect(assetsAwaitingContentCrop(doc)).toEqual([
			{ assetId: "a1", path: "/rec/a1.mp4", durationSec: 10 },
		]);
	});
});

describe("recropClips", () => {
	// The browser's tabs and bookmarks: the top eighth, on top of the blank strip already cropped.
	const NO_TABS = { x: 0, y: 0.125, width: CROP.width, height: 0.875 };
	const blur = (id: string, y: number, height: number, extra = {}) => ({
		id,
		startMs: 0,
		endMs: 1000,
		clipId: "c1",
		type: "blur" as const,
		content: "",
		position: { x: 50, y },
		size: { width: 10, height },
		zIndex: 0,
		...extra,
	});
	const cropped = (extra = {}) => clip("c1", "a1", { cropRegion: CROP, ...extra });
	const docWith = (c: ReturnType<typeof clip>, annotations: unknown[]) =>
		documentWith([c], {
			zoomRanges: [zoom("z1", "c1", 0.4, 0.5)] as AxcutDocument["zoomRanges"],
			annotations: annotations as AxcutDocument["annotations"],
		});

	it("keeps zooms and blurs on the same content, from one crop to the next and back", () => {
		const doc = docWith(cropped(), [blur("names", 40, 20)]);
		const next = recropClips(doc, new Set(["c1"]), NO_TABS);
		expect(next.zoomRanges[0].focus.cx).toBeCloseTo(0.4, 9);
		expect(next.zoomRanges[0].focus.cy).toBeCloseTo((0.5 - 0.125) / 0.875, 9);
		expect(next.annotations[0].position.x).toBeCloseTo(50, 9);
		expect(next.annotations[0].position.y).toBeCloseTo((40 - 12.5) / 0.875, 9);
		expect(next.annotations[0].size.height).toBeCloseTo(20 / 0.875, 9);
		const back = recropClips(next, new Set(["c1"]), CROP);
		expect(back.zoomRanges[0].focus.cy).toBeCloseTo(0.5, 9);
		expect(back.annotations[0].position.y).toBeCloseTo(40, 9);
		expect(back.annotations[0].size.height).toBeCloseTo(20, 9);
	});

	it("trims a blur at the crop's edge and drops one cropped out entirely", () => {
		const doc = docWith(cropped(), [blur("edge", 5, 20), blur("gone", 2, 8)]);
		const next = recropClips(doc, new Set(["c1"]), NO_TABS);
		expect(next.annotations.map((a) => a.id)).toEqual(["edge"]);
		expect(next.annotations[0].position.y).toBe(0);
		expect(next.annotations[0].size.height).toBeCloseTo((25 - 12.5) / 0.875, 9);
	});

	it("follows a turned clip, whose blurs are stored as the viewer sees them", () => {
		// Seen at y 30..50, so 50..70 of the source. The crop takes the bottom of what is seen.
		const doc = docWith(cropped({ rotation: 180 }), [blur("names", 30, 20)]);
		const next = recropClips(doc, new Set(["c1"]), NO_TABS);
		expect(next.annotations[0].position.y).toBeCloseTo(30 / 0.875, 9);
		expect(next.annotations[0].size.height).toBeCloseTo(20 / 0.875, 9);
	});

	it("leaves the other clips alone", () => {
		const doc = documentWith([cropped(), clip("c2", "a2")]);
		const next = recropClips(doc, new Set(["c1"]), NO_TABS);
		expect(next.timeline.clips.map((c) => c.cropRegion)).toEqual([NO_TABS, undefined]);
	});

	it("finds the clips one crop fits: same picture size, same crop, same way up", () => {
		const doc = documentWith([
			cropped(),
			clip("c2", "a1", { cropRegion: CROP }),
			clip("c3", "a1"),
			clip("c4", "a2", { cropRegion: CROP }),
			clip("c5", "a2", { cropRegion: CROP, rotation: 180 }),
		]);
		expect(clipsSharingCrop(doc, "c1")).toEqual(["c1", "c2"]);
		const size = { codec: "h264", width: 3420, height: 1902, fps: 60 };
		const sized = { ...doc, assets: doc.assets.map((a) => ({ ...a, video: size })) };
		expect(clipsSharingCrop(sized as AxcutDocument, "c1")).toEqual(["c1", "c2", "c4"]);
	});
});
