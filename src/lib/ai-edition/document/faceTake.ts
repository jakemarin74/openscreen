// "Record face + voice": a camera and a microphone recorded together while the timeline
// plays back, placed so the face shows in the normal webcam bubble and the voice plays as a
// voiceover, both lined up with the moment they were spoken over.
//
// WHERE THE FACE LIVES. The native compositor takes one camera file per clip, read at
// `clip source time - offset` (`SceneClip.webcam_offset_sec`). An asset's own `cameraTrack`
// is one file and one offset for the whole recording, which cannot hold a face recorded over
// only part of it, or two takes over two parts. So the face goes on the CLIP
// (`clip.camera`), which already overrides the asset's camera everywhere a picture is built
// (`clipCameraSource`). The clip under the take's start and the one under its end are cut
// there first, the way an inserted word cuts its clip, so the face covers whole clips and
// the footage on either side keeps whatever camera it had (or none).
//
// WHY THE OFFSET IS SOURCE-RELATIVE. A take is recorded against the EDITED film at 1x: the
// shell skips cuts while recording, as normal preview does, but plays speed regions at 1x
// (`voiceTake.ts`). So the take is laid out in pieces over the kept ruler, piece `i` playing
// take second `fileStart_i` at ruler second `rawStart_i`. On a clip, ruler second T plays
// source second `sourceStart + (T - timelineStart)`, and inside piece `i` the camera must be
// at `T - (rawStart_i - fileStart_i)` then, so
// `offset = sourceStart - timelineStart + (rawStart_i - fileStart_i)`. The clips are cut at
// every piece edge first, so no clip spans a cut inside the take and one offset per clip is
// exact. That is a property of the clip's media, not of where it sits, so a later move, trim
// or split keeps the face in step with the screen exactly as the voiceover's own clip
// anchors keep the voice in step.
//
// REPLACING. Recording over a stretch that already shows a face (an earlier face take, or
// the camera recorded with the screen) replaces it for that stretch only, since the take's
// clips carry their own camera. The voice cannot do the same, so a take may not start over
// existing narration, and stops by itself where the next narration begins
// (`faceTakeWindow`): two voices at once would be worse than either.

import type { AxcutAsset, AxcutClip, AxcutDocument } from "../schema";
import { patchEditorSettings } from "../store/editorSettings";
import { isGeneratedAssetId, isStillAsset } from "../timeline/clip-parts";
import { audioLanePills } from "./audioTracks";
import { createId } from "./ids";
import { fanOutAnchors } from "./insertion";
import { rederiveRegionMs, resequenceClips } from "./timeline";
import { keptSecBetween, placeVoiceTake, takePlacement } from "./voiceTake";

/** A take shorter than this is a slip of the finger, not a take. */
export const FACE_TAKE_MIN_SEC = 0.25;
/** A cut closer than this to a clip's edge would leave a sliver of a clip: none is made. */
const SNAP_SEC = 0.1;
const EPS = 1e-6;

export interface FaceTakeCamera {
	sourcePath: string;
	width?: number;
	height?: number;
}

/** Recorded footage can carry a face; a still (title or end card, imported image) or a
 *  generated word cannot, and keeps none. */
export function canCarryFace(clip: AxcutClip, asset: AxcutAsset | undefined): boolean {
	if (!asset || asset.kind !== "video") return false;
	return !isGeneratedAssetId(clip.assetId) && !isStillAsset(asset);
}

/** The camera offset that plays camera second 0 at ruler second `takeStartSec` on `clip`. */
export function faceCameraOffsetMs(
	clip: Pick<AxcutClip, "sourceStartSec" | "timelineStartSec">,
	takeStartSec: number,
): number {
	return Math.round((clip.sourceStartSec - clip.timelineStartSec + takeStartSec) * 1000);
}

function rulerEndSec(document: AxcutDocument): number {
	return Math.max(0, ...document.timeline.clips.map((clip) => clip.timelineEndSec));
}

function assetOf(document: AxcutDocument, clip: AxcutClip): AxcutAsset | undefined {
	return document.assets.find((asset) => asset.id === clip.assetId);
}

export type FaceTakeWindow =
	| { ok: true; maxDurationSec: number }
	| { ok: false; reason: "no-footage" | "narration-here" };

/**
 * Whether a face take may start at ruler second `startSec`, and how long it may run: to the
 * end of the timeline, or to where the next voiceover begins. The length is in seconds of
 * KEPT footage, the clock the take is recorded on (cuts are skipped while recording).
 */
export function faceTakeWindow(document: AxcutDocument, startSec: number): FaceTakeWindow {
	const end = rulerEndSec(document);
	const footage = document.timeline.clips.some(
		(clip) =>
			clip.timelineEndSec > startSec + EPS &&
			clip.timelineStartSec < end &&
			canCarryFace(clip, assetOf(document, clip)),
	);
	if (!footage || end - startSec < FACE_TAKE_MIN_SEC) return { ok: false, reason: "no-footage" };
	const startMs = startSec * 1000;
	let limitSec = end;
	for (const pill of audioLanePills(document.audioTracks, "voiceover")) {
		if (pill.startMs <= startMs + 1 && pill.endMs > startMs + 1) {
			return { ok: false, reason: "narration-here" };
		}
		if (pill.startMs > startMs) limitSec = Math.min(limitSec, pill.startMs / 1000);
	}
	const maxDurationSec = keptSecBetween(
		document.timeline.clips,
		document.timeline.trimRanges,
		startSec,
		limitSec,
	);
	if (maxDurationSec < FACE_TAKE_MIN_SEC) return { ok: false, reason: "narration-here" };
	return { ok: true, maxDurationSec };
}

/**
 * Cut the clip that plays ruler second `atSec` in two, keeping everything anchored to it on
 * the half it belongs to (the insertion's split, without the inserted clip). No cut when the
 * moment is within a sliver of the clip's edge, or the clip cannot carry a face anyway.
 */
export function splitClipAtRuler(document: AxcutDocument, atSec: number): AxcutDocument {
	const clip = document.timeline.clips.find(
		(c) => atSec > c.timelineStartSec + SNAP_SEC && atSec < c.timelineEndSec - SNAP_SEC,
	);
	if (!clip || !canCarryFace(clip, assetOf(document, clip))) return document;
	const cut = clip.sourceStartSec + (atSec - clip.timelineStartSec);
	const right: AxcutClip = {
		...clip,
		id: createId("clip"),
		sourceStartSec: cut,
		timelineStartSec: atSec,
		wordRefs: [],
	};
	const left: AxcutClip = { ...clip, sourceEndSec: cut, timelineEndSec: atSec };
	const ordered = [...document.timeline.clips].sort(
		(a, b) => a.timelineStartSec - b.timelineStartSec,
	);
	const clips = ordered.flatMap((c) => (c.id === clip.id ? [left, right] : [c]));
	const next: AxcutDocument = {
		...document,
		timeline: { ...document.timeline, clips: resequenceClips(clips) },
	};
	const anchored = fanOutAnchors(next, clip.id, right.id);
	return rederiveRegionMs(anchored, anchored.timeline.clips);
}

export interface FaceTakeResult {
	document: AxcutDocument;
	/** The clips the face now shows on. */
	clipIds: string[];
	/** True when the take replaced a face already there (its own camera, or an earlier take). */
	replaced: boolean;
}

/**
 * Put a recorded face on the footage it was recorded over: the kept footage from ruler second
 * `startSec` on, for `durationSec` of it (`takePlacement`), clamped to the timeline. Footage
 * inside a cut keeps whatever camera it had. Null when no footage there can carry a face (the
 * caller says so; nothing is written).
 */
export function applyFaceCamera(
	document: AxcutDocument,
	take: { startSec: number; durationSec: number; camera: FaceTakeCamera },
): FaceTakeResult | null {
	const rulerEnd = rulerEndSec(document);
	const pieces = takePlacement(
		document.timeline.clips,
		document.timeline.trimRanges,
		Math.max(0, take.startSec),
		Math.max(0, take.durationSec),
	)
		.map((piece) => ({ ...piece, rawEndSec: Math.min(piece.rawEndSec, rulerEnd) }))
		.filter((piece) => piece.rawEndSec - piece.rawStartSec > EPS);
	const filmed = pieces.reduce((sum, piece) => sum + piece.rawEndSec - piece.rawStartSec, 0);
	if (filmed < FACE_TAKE_MIN_SEC) return null;
	// Cut at every piece edge, so no clip runs across a cut inside the take: each clip then
	// plays one piece and one offset is exact for it.
	const split = pieces.reduce(
		(doc, piece) => splitClipAtRuler(splitClipAtRuler(doc, piece.rawStartSec), piece.rawEndSec),
		document,
	);
	const clipIds: string[] = [];
	let replaced = false;
	const clips = split.timeline.clips.map((clip) => {
		const piece = pieces.find(
			(p) =>
				Math.min(clip.timelineEndSec, p.rawEndSec) -
					Math.max(clip.timelineStartSec, p.rawStartSec) >
				EPS,
		);
		const asset = assetOf(split, clip);
		if (!piece || !canCarryFace(clip, asset)) return clip;
		if (clip.camera || (asset?.cameraTrack?.visible && asset.cameraTrack.sourcePath)) {
			replaced = true;
		}
		clipIds.push(clip.id);
		return {
			...clip,
			camera: {
				sourcePath: take.camera.sourcePath,
				offsetMs: faceCameraOffsetMs(clip, piece.rawStartSec - piece.fileStartSec),
				...(take.camera.width ? { width: take.camera.width } : {}),
				...(take.camera.height ? { height: take.camera.height } : {}),
			},
		};
	});
	if (clipIds.length === 0) return null;
	return {
		document: { ...split, timeline: { ...split.timeline, clips } },
		clipIds,
		replaced,
	};
}

/**
 * The whole face take as ONE document, saved as one undo step: the face on its clips, the
 * voice as a voiceover from the take's start, and, when asked, the recording's own sound
 * muted so the narration replaces it. Null when nothing could carry the face.
 */
export function applyFaceTake(
	document: AxcutDocument,
	take: {
		startSec: number;
		durationSec: number;
		camera: FaceTakeCamera;
		voice: { assetId: string; label?: string };
		muteOriginal: boolean;
	},
): FaceTakeResult | null {
	// The voice is laid out against the clips as they were recorded over: splitting them for
	// the face changes no ruler position and no cut, so the pieces are the same either way.
	const pieces = takePlacement(
		document.timeline.clips,
		document.timeline.trimRanges,
		Math.max(0, take.startSec),
		Math.max(0, take.durationSec),
	);
	const faced = applyFaceCamera(document, take);
	if (!faced) return null;
	const voiced = placeVoiceTake(faced.document, {
		assetId: take.voice.assetId,
		durationSec: take.durationSec,
		label: take.voice.label,
		pieces,
	});
	let next = voiced?.document ?? faced.document;
	if (take.muteOriginal) next = patchEditorSettings(next, { recordingMuted: true });
	return { ...faced, document: next };
}
