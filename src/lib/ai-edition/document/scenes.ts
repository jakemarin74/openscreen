// Scenes: the named parts a project is made of.
//
// Every clip belongs to one scene. Nothing has to be stored for that: a recording is a scene, so
// a clip without a `sceneId` belongs to the scene of its asset, and cutting a recording into
// pieces leaves them all in it. `sceneId` is written only where that default is wrong: the later
// part of a recording divided in two, a take re-recorded in place of part of a scene, or two
// scenes joined. Names live in `timeline.sceneNames`, by the same key; an unnamed scene is shown
// as "Scene N".
//
// Title and end cards belong to the project, not to a scene. An inserted word (generated footage)
// belongs to the scene it was inserted into. Pure.

import type { AxcutClip, AxcutDocument } from "../schema";
import { isGeneratedAssetId } from "../timeline/clip-parts";
import { brandCardClipIds } from "./brandCardIds";
import { splitClipAtRuler } from "./faceTake";
import { createId } from "./ids";
import { withClipsChanged } from "./timeline";

/** A moment closer than this to a clip's edge means the edge (`splitClipAtRuler`'s own limit). */
const EDGE_SEC = 0.1;
export const MAX_SCENE_NAME_LENGTH = 80;

export interface Scene {
	id: string;
	/** The name the user gave it, or null: shown as "Scene {number}". */
	name: string | null;
	/** 1-based, in timeline order. */
	number: number;
	clipIds: string[];
	startSec: number;
	durationSec: number;
}

/** The scene each clip belongs to. Title and end cards are absent. */
export function sceneIdByClip(document: AxcutDocument): Map<string, string> {
	const cards = brandCardClipIds(document);
	const clips = document.timeline.clips.filter((clip) => !cards.has(clip.id));
	const own = (clip: AxcutClip) =>
		clip.sceneId ?? (isGeneratedAssetId(clip.assetId) ? undefined : clip.assetId);
	const result = new Map<string, string>();
	let current = clips.map(own).find((id) => id !== undefined);
	for (const clip of clips) {
		current = own(clip) ?? current ?? clip.assetId;
		result.set(clip.id, current);
	}
	return result;
}

export function listScenes(document: AxcutDocument): Scene[] {
	const sceneOf = sceneIdByClip(document);
	const scenes = new Map<string, Scene>();
	for (const clip of document.timeline.clips) {
		const id = sceneOf.get(clip.id);
		if (id === undefined) continue;
		let scene = scenes.get(id);
		if (!scene) {
			scene = {
				id,
				name: document.timeline.sceneNames?.[id] ?? null,
				number: scenes.size + 1,
				clipIds: [],
				startSec: clip.timelineStartSec,
				durationSec: 0,
			};
			scenes.set(id, scene);
		}
		scene.clipIds.push(clip.id);
		scene.durationSec += clip.timelineEndSec - clip.timelineStartSec;
	}
	return [...scenes.values()];
}

/** An empty name goes back to "Scene N". */
export function renameScene(document: AxcutDocument, sceneId: string, name: string): AxcutDocument {
	const next = name.trim().slice(0, MAX_SCENE_NAME_LENGTH);
	const { [sceneId]: previous, ...others } = document.timeline.sceneNames ?? {};
	if ((previous ?? "") === next) return document;
	return {
		...document,
		timeline: { ...document.timeline, sceneNames: next ? { ...others, [sceneId]: next } : others },
	};
}

/**
 * Begin a new scene at ruler second `atSec`: the rest of the scene playing there becomes a scene
 * of its own. The clip under that moment is divided, unless the moment is already a cut. Null
 * when there is nothing to divide: the start of a scene, a title card, an inserted word.
 */
export function startSceneAt(document: AxcutDocument, atSec: number): AxcutDocument | null {
	const isAt = (clip: AxcutClip) => Math.abs(clip.timelineStartSec - atSec) <= EDGE_SEC;
	let next = document;
	if (!document.timeline.clips.some(isAt)) {
		const cards = brandCardClipIds(document);
		const under = document.timeline.clips.find(
			(clip) => atSec > clip.timelineStartSec && atSec < clip.timelineEndSec,
		);
		if (!under || cards.has(under.id)) return null;
		next = splitClipAtRuler(document, atSec);
		if (next === document) return null;
	}
	const index = next.timeline.clips.findIndex(isAt);
	const sceneOf = sceneIdByClip(next);
	const from = sceneOf.get(next.timeline.clips[index]?.id ?? "");
	if (from === undefined) return null;
	const isFirst = !next.timeline.clips.slice(0, index).some((c) => sceneOf.get(c.id) === from);
	if (isFirst) return null;
	const sceneId = createId("scene");
	return withClipsChanged(
		next,
		next.timeline.clips.map((clip, i) =>
			i >= index && sceneOf.get(clip.id) === from ? { ...clip, sceneId } : clip,
		),
	);
}

/** Make a scene part of the one before it. The earlier scene keeps its name. */
export function joinSceneToPrevious(document: AxcutDocument, sceneId: string): AxcutDocument {
	const scenes = listScenes(document);
	const index = scenes.findIndex((scene) => scene.id === sceneId);
	if (index < 1) return document;
	const into = scenes[index - 1].id;
	const moved = new Set(scenes[index].clipIds);
	const named = renameScene(document, sceneId, "");
	return withClipsChanged(
		named,
		named.timeline.clips.map((clip) => (moved.has(clip.id) ? { ...clip, sceneId: into } : clip)),
	);
}

/**
 * Move these clips, in their timeline order, so that `toIndex` of the other clips come before
 * them. Pure; the same document when nothing moves.
 */
export function moveClipRun(
	document: AxcutDocument,
	clipIds: readonly string[],
	toIndex: number,
): AxcutDocument {
	const ids = new Set(clipIds);
	const clips = document.timeline.clips;
	const run = clips.filter((clip) => ids.has(clip.id));
	const others = clips.filter((clip) => !ids.has(clip.id));
	const at = Math.max(0, Math.min(toIndex, others.length));
	const next = [...others.slice(0, at), ...run, ...others.slice(at)];
	if (next.every((clip, i) => clip === clips[i])) return document;
	return withClipsChanged(document, next);
}

/**
 * The document holding only these scenes, laid back to back in timeline order, with the zooms,
 * annotations, speed, sound and everything else that sits on them. What a scene export renders;
 * never saved.
 */
export function documentOfScenes(
	document: AxcutDocument,
	sceneIds: ReadonlySet<string>,
): AxcutDocument {
	const sceneOf = sceneIdByClip(document);
	const clips = document.timeline.clips.filter((clip) => {
		const id = sceneOf.get(clip.id);
		return id !== undefined && sceneIds.has(id);
	});
	const kept = new Set(clips.map((clip) => clip.id));
	const next = withClipsChanged(
		{
			...document,
			timeline: {
				...document.timeline,
				trimRanges: document.timeline.trimRanges.filter((t) => !t.clipId || kept.has(t.clipId)),
			},
		},
		clips,
	);
	const endMs = Math.round((next.timeline.clips.at(-1)?.timelineEndSec ?? 0) * 1000);
	return {
		...next,
		// The music that went on under the scenes left out would otherwise trail past the end.
		audioTracks: next.audioTracks
			.filter((track) => track.startMs < endMs)
			.map((track) => ({ ...track, endOverflowMs: undefined })),
	};
}

/** A name as a file name: what no file system accepts is taken out, letters of any language stay. */
export function sceneFileName(name: string): string {
	return (
		name
			// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes
			.replace(/[\u0000-\u001f<>:"/\\|?*]+/g, " ")
			.replace(/\s+/g, " ")
			.replace(/^[. ]+|[. ]+$/g, "")
			.slice(0, 80)
			.trim()
	);
}
