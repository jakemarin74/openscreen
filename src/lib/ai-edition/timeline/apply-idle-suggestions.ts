// Apply "speed up dead time" suggestions to a document through the editor's existing
// systems: a speed region (clip-anchored, `legacyEditor.speedRegions`) or a trim
// (clip-anchored `timeline.trimRanges`). Preview, export and undo already know both.
// Pure: the caller saves the result as one history step.

import { createId } from "../document/ids";
import { readSpeedRegions } from "../document/timeline";
import type { AxcutDocument } from "../schema";
import { IDLE_SPEED, type IdleSuggestion } from "./idle-stretches";
import { anchorRegionsWithDerivedMs } from "./timelineMap";
import { ventilateTimelineSpanToTrims } from "./trim-mapping";

export type IdleAction = "speed" | "cut";

export function applyIdleSuggestions(
	document: AxcutDocument,
	suggestions: readonly Pick<IdleSuggestion, "startSec" | "endSec">[],
	action: IdleAction,
	makeId: (prefix: string) => string = createId,
): AxcutDocument {
	const spans = suggestions.filter((s) => s.endSec > s.startSec);
	if (spans.length === 0) return document;
	const clips = document.timeline.clips;

	if (action === "speed") {
		const legacy = (document.legacyEditor as Record<string, unknown> | null) ?? {};
		const prev = (legacy.speedRegions as unknown[]) ?? [];
		const added = spans.flatMap((s) =>
			anchorRegionsWithDerivedMs(
				[
					{
						id: makeId("speed"),
						startMs: Math.round(s.startSec * 1000),
						endMs: Math.round(s.endSec * 1000),
						speed: IDLE_SPEED,
					},
				],
				clips,
				() => makeId("speed"),
			),
		);
		if (added.length === 0) return document;
		return { ...document, legacyEditor: { ...legacy, speedRegions: [...prev, ...added] } };
	}

	const trims = spans.flatMap((s) =>
		ventilateTimelineSpanToTrims(s.startSec, s.endSec, clips).map((range) => ({
			id: makeId("trim"),
			assetId: range.assetId,
			clipId: range.clipId,
			startSec: range.sourceStartSec,
			endSec: range.sourceEndSec,
			reason: "idle",
			origin: "user" as const,
		})),
	);
	if (trims.length === 0) return document;
	return {
		...document,
		timeline: { ...document.timeline, trimRanges: [...document.timeline.trimRanges, ...trims] },
	};
}

/** The existing speed regions in the shape `buildIdleSuggestions` takes. */
export function speedSpansOf(document: AxcutDocument): { startMs: number; endMs: number }[] {
	return readSpeedRegions<{ id: string; startMs: number; endMs: number; speed: number }>(
		document,
	).map((r) => ({ startMs: r.startMs, endMs: r.endMs }));
}
