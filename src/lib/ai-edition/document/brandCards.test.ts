import { describe, expect, it } from "vitest";
import type { AxcutDocument } from "../schema";
import {
	clampCardDuration,
	findBrandCard,
	findBrandCards,
	insertBrandCard,
	MAX_CARD_SEC,
	parseBrandCardAnnotationId,
	updateBrandCard,
} from "./brandCards";
import { isAutoFormatAvailable, referenceClipDims } from "./outputFormat";
import { removeClip } from "./timeline";

const recording = {
	id: "a1",
	kind: "video" as const,
	label: "take",
	originalPath: "/rec/take.mp4",
	durationSec: 10,
	cameraTrack: null,
};
const titleStill = { ...recording, id: "s1", label: "title", originalPath: "/rec/t.still.mp4" };
const endStill = { ...recording, id: "s2", label: "end", originalPath: "/rec/e.still.mp4" };

const doc = (): AxcutDocument =>
	({
		schemaVersion: 9,
		project: { id: "p1", title: "t", createdAt: "", updatedAt: "", primaryAssetId: "a1" },
		assets: [recording, { ...titleStill, durationSec: MAX_CARD_SEC }, endStill],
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
	logoImage: "data:image/png;base64,BBBB",
	primaryTextColor: "#ffffff",
	secondaryTextColor: "#7dd3fc",
};

const withTitle = () =>
	insertBrandCard(doc(), {
		kind: "title",
		clipId: "card1",
		assetId: "s1",
		durationSec: 3,
		text: { primary: "TruePeak demo", secondary: "Load calcs in minutes" },
		style,
	});

describe("insertBrandCard", () => {
	it("puts a title card first and shifts the recording after it", () => {
		const next = withTitle();
		expect(next.timeline.clips.map((c) => [c.id, c.timelineStartSec, c.timelineEndSec])).toEqual([
			["card1", 0, 3],
			["c1", 3, 13],
		]);
	});

	it("puts an end card last", () => {
		const next = insertBrandCard(doc(), {
			kind: "end",
			clipId: "card2",
			assetId: "s2",
			durationSec: 4,
			text: { primary: "Book a demo", secondary: "truepeakapp.com" },
			style,
		});
		expect(next.timeline.clips.at(-1)).toMatchObject({
			id: "card2",
			timelineStartSec: 10,
			timelineEndSec: 14,
		});
		const ann = next.annotations.find((a) => a.content === "truepeakapp.com");
		expect(ann).toMatchObject({ startMs: 10000, endMs: 14000, space: "frame" });
	});

	it("covers the whole card with a full-frame background, logo and two fading texts", () => {
		const next = withTitle();
		const roles = next.annotations.map((a) => parseBrandCardAnnotationId(a.id)?.role);
		expect(roles).toEqual(["bg", "logo", "primary", "secondary"]);
		const bg = next.annotations[0];
		expect(bg).toMatchObject({
			type: "image",
			position: { x: 0, y: 0 },
			size: { width: 100, height: 100 },
			startMs: 0,
			endMs: 3000,
		});
		expect(next.annotations[2].style.textAnimation).toBe("fade");
		// Drawn above whatever was already there.
		expect(Math.min(...next.annotations.map((a) => a.zIndex))).toBeGreaterThanOrEqual(1);
	});

	it("leaves the logo out when the kit has none", () => {
		const next = insertBrandCard(doc(), {
			kind: "title",
			clipId: "card1",
			assetId: "s1",
			durationSec: 3,
			text: { primary: "x", secondary: "" },
			style: { ...style, logoImage: null },
		});
		expect(next.annotations.map((a) => parseBrandCardAnnotationId(a.id)?.role)).toEqual([
			"bg",
			"primary",
			"secondary",
		]);
	});
});

describe("findBrandCards", () => {
	it("reads a card back from its annotations", () => {
		expect(findBrandCard(withTitle(), "title")).toEqual({
			kind: "title",
			clipId: "card1",
			durationSec: 3,
			maxDurationSec: MAX_CARD_SEC,
			primary: "TruePeak demo",
			secondary: "Load calcs in minutes",
		});
		expect(findBrandCard(withTitle(), "end")).toBeNull();
		expect(findBrandCards(doc())).toEqual([]);
	});
});

describe("updateBrandCard", () => {
	it("changes the text", () => {
		const next = updateBrandCard(withTitle(), "card1", { primary: "New title" });
		expect(findBrandCard(next, "title")?.primary).toBe("New title");
		expect(findBrandCard(next, "title")?.secondary).toBe("Load calcs in minutes");
	});

	it("lengthens the clip and every annotation on it", () => {
		const next = updateBrandCard(withTitle(), "card1", { durationSec: 6 });
		expect(next.timeline.clips[0]).toMatchObject({ timelineEndSec: 6 });
		expect(next.timeline.clips[1]).toMatchObject({ timelineStartSec: 6 });
		for (const a of next.annotations) expect([a.startMs, a.endMs]).toEqual([0, 6000]);
	});

	it("never makes a card longer than its still", () => {
		const next = updateBrandCard(withTitle(), "card1", { durationSec: 999 });
		expect(findBrandCard(next, "title")?.durationSec).toBe(MAX_CARD_SEC);
	});

	it("ignores an unknown clip", () => {
		const before = withTitle();
		expect(updateBrandCard(before, "nope", { primary: "x" })).toBe(before);
	});
});

describe("removing a card", () => {
	it("takes its annotations with its clip", () => {
		const next = removeClip(withTitle(), "card1");
		expect(next.timeline.clips.map((c) => c.id)).toEqual(["c1"]);
		expect(next.annotations).toEqual([]);
	});
});

describe("clampCardDuration", () => {
	it("keeps a card between 1 s and its still's length", () => {
		expect(clampCardDuration(0.2)).toBe(1);
		expect(clampCardDuration(5, 4)).toBe(4);
		expect(clampCardDuration(Number.NaN)).toBe(1);
	});
});

describe("output format", () => {
	it("is decided by the recording, never by the card's hidden still", () => {
		const base = doc();
		base.assets = base.assets.map((a) =>
			a.id === "a1"
				? { ...a, video: { codec: "h264", width: 1440, height: 900, fps: 30 } }
				: { ...a, video: { codec: "h264", width: 1920, height: 1080, fps: 30 } },
		);
		const next = insertBrandCard(base, {
			kind: "title",
			clipId: "card1",
			assetId: "s1",
			durationSec: 3,
			text: { primary: "x", secondary: "" },
			style,
		});
		expect(referenceClipDims(next)).toEqual({ width: 1440, height: 900 });
		expect(isAutoFormatAvailable(next)).toBe(true);
	});
});
