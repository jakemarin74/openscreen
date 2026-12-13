// Where a voiceover (or face + voice) take lands on the raw ruler.
//
// A take is recorded while the EDITED film plays: cuts are skipped exactly as in normal
// preview, at 1x (speed regions are not applied while recording). So second `f` of the take's
// file was spoken over the `f`-th second of KEPT footage after the take's start, not over raw
// ruler second `start + f`. Placing the file as one stretch of raw ruler from `start` would
// put every word after a cut too early on the ruler, and the export (which silences a take
// through a cut, `takeProgramme`) would then drop the words spoken over the footage after it.
//
// So the file is laid out over the kept stretches only: one piece per stretch of kept ruler,
// each piece starting the file where the previous one stopped. A piece is its own pill on
// the voiceover lane. Pills that meet on the ruler (a clip boundary with no cut) stay one.
//
// Once placed, the take is an ordinary set of voiceover pills. A cut drawn over it LATER
// removes the words under the cut and keeps the rest on their picture (`takeProgramme`);
// removing a cut that was there while recording leaves silence over the footage it brings
// back, because nothing was said over it.

import type { AxcutAudioTrack, AxcutClip, AxcutDocument, AxcutTrimRange } from "../schema";
import { createAudioTrack } from "../schema";
import { keptRawSpans } from "../timeline/programme-time";
import { placeAudioTrackInDocument } from "./audioTracks";
import { createId } from "./ids";

const EPS = 1e-6;

/** One stretch of the take: raw ruler `rawStartSec..rawEndSec` plays file second `fileStartSec` on. */
export interface TakePlacementPiece {
	rawStartSec: number;
	rawEndSec: number;
	fileStartSec: number;
}

/** Seconds of kept footage (at 1x) between two raw ruler moments. */
export function keptSecBetween(
	clips: AxcutClip[],
	trimRanges: AxcutTrimRange[],
	fromRawSec: number,
	toRawSec: number,
): number {
	let total = 0;
	for (const span of keptRawSpans(clips, trimRanges)) {
		total += Math.max(0, Math.min(span.endSec, toRawSec) - Math.max(span.startSec, fromRawSec));
	}
	return total;
}

/**
 * Lay a take of `durationSec` recorded from raw second `startSec` over the kept footage that
 * played while it was recorded. Past the last clip the ruler is the identity (nothing is cut
 * there), so whatever is left runs on from the end of the programme.
 */
export function takePlacement(
	clips: AxcutClip[],
	trimRanges: AxcutTrimRange[],
	startSec: number,
	durationSec: number,
): TakePlacementPiece[] {
	const pieces: TakePlacementPiece[] = [];
	let file = 0;
	let rawCursor = Math.max(0, startSec);
	const push = (rawStartSec: number, lengthSec: number) => {
		if (lengthSec <= EPS) return;
		const previous = pieces[pieces.length - 1];
		if (previous && Math.abs(previous.rawEndSec - rawStartSec) <= EPS) {
			previous.rawEndSec = rawStartSec + lengthSec;
		} else {
			pieces.push({ rawStartSec, rawEndSec: rawStartSec + lengthSec, fileStartSec: file });
		}
		file += lengthSec;
	};
	for (const span of keptRawSpans(clips, trimRanges)) {
		if (durationSec - file <= EPS) break;
		const from = Math.max(span.startSec, startSec);
		if (span.endSec - from <= EPS) continue;
		const lengthSec = Math.min(span.endSec - from, durationSec - file);
		push(from, lengthSec);
		rawCursor = Math.max(rawCursor, from + lengthSec);
	}
	if (durationSec - file > EPS) {
		const programmeEnd = Math.max(0, ...clips.map((clip) => clip.timelineEndSec));
		push(Math.max(rawCursor, programmeEnd, startSec), durationSec - file);
	}
	return pieces;
}

/**
 * Put the take's voice on the voiceover lane, one pill per piece. Returns the document and the
 * id of the first pill (to select), or null when nothing could be placed.
 */
export function placeVoiceTake(
	document: AxcutDocument,
	take: { assetId: string; durationSec: number; label?: string; pieces: TakePlacementPiece[] },
): { document: AxcutDocument; firstTrackId: string } | null {
	let next = document;
	let firstTrackId: string | null = null;
	for (const piece of take.pieces) {
		const base = createAudioTrack({
			assetId: take.assetId,
			durationSec: take.durationSec,
			kind: "voiceover",
			timelineStartSec: piece.rawStartSec,
			spanSec: piece.rawEndSec - piece.rawStartSec,
			label: take.label,
		});
		const track: AxcutAudioTrack = { ...base, offsetMs: Math.round(piece.fileStartSec * 1000) };
		const placed = placeAudioTrackInDocument(next, track, () => createId("audio"), "create");
		if (placed === next) continue;
		next = placed;
		firstTrackId ??= track.id;
	}
	return firstTrackId ? { document: next, firstTrackId } : null;
}
