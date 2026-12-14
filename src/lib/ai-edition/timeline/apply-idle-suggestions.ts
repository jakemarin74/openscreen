// Apply "speed up dead time" suggestions to a document through the editor's existing
// systems: a speed region (clip-anchored, `legacyEditor.speedRegions`) or a ripple cut
// (`document/rippleCut.ts`). Preview, export and undo already know both.
// Pure: the caller saves the result as one history step.

import { createId } from "../document/ids";
import { rippleDeleteRawSpans } from "../document/rippleCut";
import { readSpeedRegions } from "../document/timeline";
import type { AxcutDocument } from "../schema";
import { IDLE_SPEED, type IdleSuggestion } from "./idle-stretches";
import { anchorRegionsWithDerivedMs } from "./timelineMap";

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

	// "Cut" takes the stretches out of the timeline (a ripple cut, one pass, one undo step):
	// later footage slides left and the ruler gets shorter.
	return rippleDeleteRawSpans(document, spans);
}

/** The existing speed regions in the shape `buildIdleSuggestions` takes. */
export function speedSpansOf(document: AxcutDocument): { startMs: number; endMs: number }[] {
	return readSpeedRegions<{ id: string; startMs: number; endMs: number; speed: number }>(
		document,
	).map((r) => ({ startMs: r.startMs, endMs: r.endMs }));
}
