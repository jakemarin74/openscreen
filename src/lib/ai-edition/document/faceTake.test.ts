// "Record face + voice": where the face lands and how its camera lines up with the ruler.

import { describe, expect, it } from "vitest";
import { buildNativeClipList } from "@/native/sceneDescription";
import type { AxcutAsset, AxcutClip, AxcutDocument } from "../schema";
import { getEditorSettings } from "../store/editorSettings";
import { clipCameraSource, resolveActiveCameraTrack } from "../timeline/camera";
import {
	applyFaceCamera,
	applyFaceTake,
	faceCameraOffsetMs,
	faceTakeWindow,
	splitClipAtRuler,
} from "./faceTake";
import { removeClip, resolvePlaybackSegments } from "./timeline";

const clip = (over: Partial<AxcutClip> & Pick<AxcutClip, "id">): AxcutClip => ({
	assetId: "a1",
	sourceStartSec: 0,
	sourceEndSec: 10,
	timelineStartSec: 0,
	timelineEndSec: 10,
	wordRefs: [],
	origin: "user",
	reason: "",
	...over,
});

const asset = (over: Partial<AxcutAsset> & Pick<AxcutAsset, "id">): AxcutAsset => ({
	kind: "video",
	label: "take",
	originalPath: `/rec/${over.id}.mp4`,
	video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
	cameraTrack: null,
	...over,
});

const doc = (over: Partial<AxcutDocument> = {}): AxcutDocument =>
	({
		schemaVersion: 5,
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

const CUT_3_5 = {
	id: "cut",
	assetId: "a1",
	clipId: "c1",
	startSec: 3,
	endSec: 5,
	reason: "",
	origin: "user" as const,
};
const withCut = (over: Partial<AxcutDocument> = {}): AxcutDocument => {
	const d = doc(over);
	return { ...d, timeline: { ...d.timeline, trimRanges: [CUT_3_5] } };
};

const CAMERA = { sourcePath: "/rec/face.webm", width: 1280, height: 720 };

/** Camera second shown at ruler second `t`, as the compositor reads it. */
function cameraSecAt(document: AxcutDocument, t: number): number | null {
	const c = document.timeline.clips.find((x) => t >= x.timelineStartSec && t < x.timelineEndSec);
	if (!c) return null;
	const cam = clipCameraSource(
		c,
		document.assets.find((a) => a.id === c.assetId),
	);
	if (!cam.path) return null;
	const source = c.sourceStartSec + (t - c.timelineStartSec);
	return source - cam.offsetSec;
}

describe("faceCameraOffsetMs", () => {
	it("plays camera second 0 at the take's start, on a clip of any shift", () => {
		const c = { sourceStartSec: 20, timelineStartSec: 6 };
		const offset = faceCameraOffsetMs(c, 8) / 1000;
		// Ruler 8 is source 22 on this clip: camera 0 there.
		expect(22 - offset).toBeCloseTo(0, 6);
		// Ruler 11 is source 25: camera 3.
		expect(25 - offset).toBeCloseTo(3, 6);
	});

	it("goes negative when the take began before the clip", () => {
		expect(faceCameraOffsetMs({ sourceStartSec: 0, timelineStartSec: 30 }, 20)).toBe(-10_000);
	});
});

describe("applyFaceCamera", () => {
	it("covers a whole take with no cut when it spans the whole clip", () => {
		const result = applyFaceCamera(doc(), { startSec: 0, durationSec: 10, camera: CAMERA });
		expect(result?.document.timeline.clips).toHaveLength(1);
		expect(result?.document.timeline.clips[0].camera).toEqual({
			sourcePath: CAMERA.sourcePath,
			offsetMs: 0,
			width: 1280,
			height: 720,
		});
		expect(result?.replaced).toBe(false);
	});

	it("cuts the clip at both ends of a take recorded over its middle", () => {
		const result = applyFaceCamera(doc(), { startSec: 3, durationSec: 4, camera: CAMERA });
		const clips = result?.document.timeline.clips ?? [];
		expect(clips.map((c) => [c.timelineStartSec, c.timelineEndSec])).toEqual([
			[0, 3],
			[3, 7],
			[7, 10],
		]);
		expect(clips.map((c) => Boolean(c.camera))).toEqual([false, true, false]);
		expect(result?.clipIds).toEqual([clips[1].id]);
		const d = result?.document as AxcutDocument;
		expect(cameraSecAt(d, 2)).toBeNull();
		expect(cameraSecAt(d, 3)).toBeCloseTo(0, 6);
		expect(cameraSecAt(d, 6.5)).toBeCloseTo(3.5, 6);
	});

	it("keeps the face on what it was recorded over when a cut is made later", () => {
		const faced = applyFaceCamera(doc(), { startSec: 0, durationSec: 10, camera: CAMERA })
			?.document as AxcutDocument;
		// Cut source 2..5 out: the segment after it must show camera 5, not camera 2.
		const trimmed: AxcutDocument = {
			...faced,
			timeline: {
				...faced.timeline,
				trimRanges: [
					{
						id: "t1",
						assetId: "a1",
						clipId: "c1",
						startSec: 2,
						endSec: 5,
						reason: "",
						origin: "user",
					},
				],
			},
		};
		const segments = resolvePlaybackSegments(trimmed.timeline.clips, trimmed.timeline.trimRanges);
		const after = segments[1];
		const cam = clipCameraSource(after, trimmed.assets[0]);
		expect(after.sourceStartSec - cam.offsetSec).toBeCloseTo(5, 6);
	});

	it("lines up each take's own clip, whatever its shift", () => {
		const d = doc({
			assets: [asset({ id: "a1" }), asset({ id: "a2" })],
			timeline: {
				...doc().timeline,
				clips: [
					clip({
						id: "c1",
						sourceStartSec: 0,
						sourceEndSec: 5,
						timelineStartSec: 0,
						timelineEndSec: 5,
					}),
					clip({
						id: "c2",
						assetId: "a2",
						sourceStartSec: 12,
						sourceEndSec: 20,
						timelineStartSec: 5,
						timelineEndSec: 13,
					}),
				],
			},
		});
		const result = applyFaceCamera(d, { startSec: 2, durationSec: 11, camera: CAMERA });
		const out = result?.document as AxcutDocument;
		for (const t of [2, 4.9, 5, 9, 12.5]) {
			expect(cameraSecAt(out, t)).toBeCloseTo(t - 2, 6);
		}
		expect(cameraSecAt(out, 1)).toBeNull();
	});

	it("replaces a camera recorded with the screen, for the take's stretch only", () => {
		const own = { sourcePath: "/rec/a1.cam.webm", startMs: 0, offsetMs: 0, visible: true };
		const d = doc({ assets: [asset({ id: "a1", cameraTrack: own })] });
		const result = applyFaceCamera(d, { startSec: 4, durationSec: 3, camera: CAMERA });
		expect(result?.replaced).toBe(true);
		const out = result?.document as AxcutDocument;
		const pathAt = (t: number) =>
			resolveActiveCameraTrack(out.assets, out.timeline.clips, t)?.sourcePath;
		expect(pathAt(2)).toBe(own.sourcePath);
		expect(pathAt(5)).toBe(CAMERA.sourcePath);
		expect(pathAt(8)).toBe(own.sourcePath);
	});

	it("replaces an earlier face take where a new one is recorded over it", () => {
		const first = applyFaceCamera(doc(), { startSec: 0, durationSec: 10, camera: CAMERA })
			?.document as AxcutDocument;
		const second = applyFaceCamera(first, {
			startSec: 6,
			durationSec: 4,
			camera: { sourcePath: "/rec/face2.webm" },
		});
		expect(second?.replaced).toBe(true);
		const out = second?.document as AxcutDocument;
		expect(cameraSecAt(out, 5)).toBeCloseTo(5, 6);
		const at7 = out.timeline.clips.find((c) => c.timelineStartSec <= 7 && c.timelineEndSec > 7);
		expect(at7?.camera?.sourcePath).toBe("/rec/face2.webm");
		expect(cameraSecAt(out, 7)).toBeCloseTo(1, 6);
	});

	it("leaves a title card without a face", () => {
		const d = doc({
			assets: [asset({ id: "card", originalPath: "/rec/card.still.mp4" }), asset({ id: "a1" })],
			timeline: {
				...doc().timeline,
				clips: [
					clip({ id: "k", assetId: "card", sourceEndSec: 3, timelineEndSec: 3 }),
					clip({ id: "c1", timelineStartSec: 3, timelineEndSec: 13 }),
				],
			},
		});
		const result = applyFaceCamera(d, { startSec: 0, durationSec: 13, camera: CAMERA });
		expect(result?.clipIds).toEqual(["c1"]);
	});

	it("returns null when nothing under the take can carry a face", () => {
		const d = doc({ assets: [asset({ id: "a1", originalPath: "/rec/x.still.mp4" })] });
		expect(applyFaceCamera(d, { startSec: 0, durationSec: 5, camera: CAMERA })).toBeNull();
	});

	it("does not leave a sliver clip for a take starting just inside a clip", () => {
		const result = applyFaceCamera(doc(), { startSec: 0.05, durationSec: 9.95, camera: CAMERA });
		expect(result?.document.timeline.clips).toHaveLength(1);
	});

	it("reaches the export clip list", () => {
		const faced = applyFaceCamera(doc(), { startSec: 3, durationSec: 4, camera: CAMERA })
			?.document as AxcutDocument;
		const list = buildNativeClipList(faced);
		expect(list.map((c) => c.webcamPath)).toEqual(["", CAMERA.sourcePath, ""]);
		// Camera 0 at the clip's first source second.
		expect(list[1].sourceStartSec - list[1].webcamOffsetSec).toBeCloseTo(0, 6);
	});
});

describe("splitClipAtRuler", () => {
	it("keeps a region on the half it covers", () => {
		const d = doc({
			zoomRanges: [
				{
					id: "z1",
					startMs: 6000,
					endMs: 8000,
					clipId: "c1",
					sourceStartSec: 6,
					sourceEndSec: 8,
					depth: 2,
					focus: { cx: 0.5, cy: 0.5 },
				},
			] as unknown as AxcutDocument["zoomRanges"],
		});
		const out = splitClipAtRuler(d, 4);
		const right = out.timeline.clips[1];
		expect(out.zoomRanges.map((z) => z.clipId)).toEqual([right.id]);
		expect([out.zoomRanges[0].startMs, out.zoomRanges[0].endMs]).toEqual([6000, 8000]);
	});

	it("is not undone by the clip join when the halves carry different cameras", () => {
		const faced = applyFaceCamera(doc(), { startSec: 3, durationSec: 4, camera: CAMERA })
			?.document as AxcutDocument;
		// Removing the last clip re-joins contiguous survivors: the face must keep its clip.
		const last = faced.timeline.clips[2];
		const out = removeClip(faced, last.id);
		expect(out.timeline.clips.map((c) => Boolean(c.camera))).toEqual([false, true]);
	});
});

describe("a take recorded over a cut (cuts are skipped while recording)", () => {
	it("lines the face up with the film as cut, on both sides of the cut", () => {
		// Recorded from 2 for 4s: camera 0..1 over ruler 2..3, camera 1..4 over ruler 5..8.
		const result = applyFaceCamera(withCut(), { startSec: 2, durationSec: 4, camera: CAMERA });
		const d = result?.document as AxcutDocument;
		expect(cameraSecAt(d, 2)).toBeCloseTo(0, 6);
		expect(cameraSecAt(d, 2.5)).toBeCloseTo(0.5, 6);
		expect(cameraSecAt(d, 5)).toBeCloseTo(1, 6);
		expect(cameraSecAt(d, 7.5)).toBeCloseTo(3.5, 6);
		expect(cameraSecAt(d, 9)).toBeNull();
		// The cut still removes the same footage.
		const segments = resolvePlaybackSegments(d.timeline.clips, d.timeline.trimRanges);
		expect(segments.reduce((sum, c) => sum + c.timelineEndSec - c.timelineStartSec, 0)).toBeCloseTo(
			8,
			6,
		);
	});

	it("measures the take window in kept footage", () => {
		expect(faceTakeWindow(withCut(), 2)).toEqual({ ok: true, maxDurationSec: 6 });
	});

	it("places the voice after the cut where it was spoken", () => {
		const d = withCut({ assets: [asset({ id: "a1" }), asset({ id: "vo", kind: "audio" })] });
		const result = applyFaceTake(d, {
			startSec: 2,
			durationSec: 4,
			camera: CAMERA,
			voice: { assetId: "vo" },
			muteOriginal: false,
		});
		const voice = (result?.document as AxcutDocument).audioTracks
			.filter((t) => t.assetId === "vo")
			.sort((a, b) => a.startMs - b.startMs);
		expect(voice.map((t) => [t.startMs, t.endMs, t.offsetMs])).toEqual([
			[2000, 3000, 0],
			[5000, 8000, 1000],
		]);
	});
});

describe("faceTakeWindow", () => {
	const voiceover = (startMs: number, endMs: number) => ({
		id: `v${startMs}`,
		startMs,
		endMs,
		assetId: "vo",
		kind: "voiceover" as const,
		durationSec: (endMs - startMs) / 1000,
		offsetMs: 0,
		gainDb: 0,
		loop: false,
		fadeInMs: 0,
		fadeOutMs: 0,
		muted: false,
		label: "",
		origin: "user" as const,
	});

	it("runs to the end of the timeline", () => {
		expect(faceTakeWindow(doc(), 4)).toEqual({ ok: true, maxDurationSec: 6 });
	});

	it("stops where the next narration starts", () => {
		const d = doc({ audioTracks: [voiceover(7000, 9000)] });
		expect(faceTakeWindow(d, 4)).toEqual({ ok: true, maxDurationSec: 3 });
	});

	it("refuses to start over narration", () => {
		const d = doc({ audioTracks: [voiceover(2000, 6000)] });
		expect(faceTakeWindow(d, 4)).toEqual({ ok: false, reason: "narration-here" });
		// Right where the earlier narration ends is fine.
		expect(faceTakeWindow(d, 6).ok).toBe(true);
	});

	it("refuses when there is no footage to show a face on", () => {
		expect(faceTakeWindow(doc(), 10)).toEqual({ ok: false, reason: "no-footage" });
	});
});

describe("applyFaceTake", () => {
	it("adds the voice at the take's start and mutes the recording when asked", () => {
		const d = doc({ assets: [asset({ id: "a1" }), asset({ id: "vo", kind: "audio" })] });
		const result = applyFaceTake(d, {
			startSec: 3,
			durationSec: 4,
			camera: CAMERA,
			voice: { assetId: "vo" },
			muteOriginal: true,
		});
		const out = result?.document as AxcutDocument;
		const voice = out.audioTracks.filter((t) => t.assetId === "vo");
		expect(voice.length).toBeGreaterThan(0);
		expect(Math.min(...voice.map((t) => t.startMs))).toBe(3000);
		expect(Math.max(...voice.map((t) => t.endMs))).toBe(7000);
		expect(voice.every((t) => t.kind === "voiceover")).toBe(true);
		expect(getEditorSettings(out).recordingMuted).toBe(true);
	});

	it("leaves the recording's sound alone by default", () => {
		const d = doc({ assets: [asset({ id: "a1" }), asset({ id: "vo", kind: "audio" })] });
		const result = applyFaceTake(d, {
			startSec: 0,
			durationSec: 10,
			camera: CAMERA,
			voice: { assetId: "vo" },
			muteOriginal: false,
		});
		expect(getEditorSettings(result?.document as AxcutDocument).recordingMuted).toBe(false);
	});
});
