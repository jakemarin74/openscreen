// The one rule for telling a title or end card's clip apart, with no imports, so modules the
// card logic itself depends on (`outputFormat.ts`) can ask it too. See `brandCards.ts`.

import type { AxcutClip, AxcutDocument } from "../schema";

export const BRAND_CARD_ID_PREFIX = "brandcard:";

/** Ids of the clips carrying a card: a card's annotations are anchored to its clip. */
export function brandCardClipIds(document: Pick<AxcutDocument, "annotations">): Set<string> {
	const ids = new Set<string>();
	for (const a of document.annotations ?? []) {
		if (a.clipId && a.id.startsWith(BRAND_CARD_ID_PREFIX)) ids.add(a.clipId);
	}
	return ids;
}

/**
 * The clips whose footage is seen. A card's still is hidden under its full-frame background, so
 * its size must not decide the output's shape or size; a timeline of nothing but cards keeps
 * them all, so there is still something to size the output by.
 */
export function footageClips(
	document: Pick<AxcutDocument, "annotations" | "timeline">,
): AxcutClip[] {
	const cards = brandCardClipIds(document);
	if (cards.size === 0) return document.timeline.clips;
	const footage = document.timeline.clips.filter((c) => !cards.has(c.id));
	return footage.length > 0 ? footage : document.timeline.clips;
}
