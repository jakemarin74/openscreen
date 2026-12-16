// Scenes: more than one take in ONE project.
//
// The editor's Record mode hands over to the recording bar (HUD) and closes; when the take
// stops, a new editor window imports it. A take target is what the editor leaves with the main
// process before it goes, so that import knows where the take belongs:
//
//   append    a new clip at the end of the project, before its end card if it has one
//   replace   in place of one clip ("Re-record this section"); the old clip leaves the
//             timeline, its media stays in the project and on disk
//
// No target means what it always did: the take opens as a new project. Pure.

import type { AxcutClip, AxcutDocument } from "../schema";
import { findBrandCard } from "./brandCards";
import { sceneIdByClip } from "./scenes";
import type { TakePlacement, TakeTarget } from "./takeTarget";
import { insertAssetClip, removeClip } from "./timeline";

/** Where an appended take goes: last, except that an end card stays last. */
export function appendTakeIndex(document: AxcutDocument): number {
	const clips = document.timeline.clips;
	const endCard = findBrandCard(document, "end");
	const endIndex = endCard ? clips.findIndex((clip) => clip.id === endCard.clipId) : -1;
	return endIndex >= 0 ? endIndex : clips.length;
}

export type TakeClip = Pick<
	AxcutClip,
	"id" | "assetId" | "sourceStartSec" | "origin" | "reason" | "cropRegion"
> & {
	sourceEndSec: number;
};

/**
 * The document with the take's clip placed per `target`. A replace whose clip is gone (deleted
 * while recording) appends instead, so a take is never lost. One document, so the caller saves
 * it as one undo step. Pure.
 */
export function placeTake(
	document: AxcutDocument,
	target: TakeTarget,
	clip: TakeClip,
): { document: AxcutDocument; placement: TakePlacement } {
	if (target.mode === "replace") {
		const index = document.timeline.clips.findIndex((c) => c.id === target.clipId);
		if (index >= 0) {
			// The new take stays in the scene it re-records, and so keeps that scene's name.
			const sceneId = sceneIdByClip(document).get(target.clipId);
			const without = removeClip(document, target.clipId);
			return {
				document: insertAssetClip(without, index, { ...clip, ...(sceneId ? { sceneId } : {}) }),
				placement: "replaced",
			};
		}
	}
	return {
		document: insertAssetClip(document, appendTakeIndex(document), clip),
		placement: "appended",
	};
}

/** The zoom regions that sit on clips of `assetId`: what "this take already has zooms" means
 *  once a project holds more than one take. */
export function zoomsOnAsset(document: AxcutDocument, assetId: string): number {
	const clipIds = new Set(
		document.timeline.clips.filter((clip) => clip.assetId === assetId).map((clip) => clip.id),
	);
	return document.zoomRanges.filter(
		(zoom) => "clipId" in zoom && typeof zoom.clipId === "string" && clipIds.has(zoom.clipId),
	).length;
}
