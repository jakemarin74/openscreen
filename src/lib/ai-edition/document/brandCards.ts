// Title and end cards, made from the brand kit.
//
// A card IS a clip: an imported still (`electron/media/stillClip.ts`), placed first or last,
// so it plays, cuts, moves and deletes like any other clip and reaches the preview and every
// export through the path a recording already takes. What makes it a card is what sits on it:
// frame-space annotations anchored to that clip, which the compositor draws over everything,
// padding and wallpaper included.
//
//   bg         a full-frame image of the primary colour (a text plate hugs its text, so only
//              an image can fill the frame)
//   logo       the brand kit's logo
//   primary    title, or call to action          (text, fades in and out)
//   secondary  subtitle, or website               (text, fades in and out)
//
// The annotation ids carry the card kind and role (`brandcard:title:primary:<uuid>`), so the
// document needs no field of its own: a card is found by reading its annotations back. Removing
// the clip removes the annotations with it (`rederiveRegionMs` drops a fragment whose clip is
// gone), and every write here is one document write, so one undo step.

import type { AxcutAnnotationRegion, AxcutDocument } from "../schema";
import { BRAND_CARD_ID_PREFIX } from "./brandCardIds";
import { insertAssetClip, rederiveRegionMs, setClipSourceRange } from "./timeline";

export type BrandCardKind = "title" | "end";
export type BrandCardRole = "bg" | "logo" | "primary" | "secondary";

export { BRAND_CARD_ID_PREFIX };

export const DEFAULT_CARD_SEC: Record<BrandCardKind, number> = { title: 3, end: 4 };
export const MIN_CARD_SEC = 1;
/** How long the generated still is: a card can be lengthened up to this without a new file. */
export const MAX_CARD_SEC = 20;

export interface BrandCardText {
	/** Title on a title card, call to action on an end card. */
	primary: string;
	/** Subtitle on a title card (may be empty), website on an end card. */
	secondary: string;
}

export interface BrandCardStyle {
	/** `data:image/...` of the full-frame background. */
	backgroundImage: string;
	logoImage: string | null;
	primaryTextColor: string;
	secondaryTextColor: string;
}

export interface BrandCardInfo extends BrandCardText {
	kind: BrandCardKind;
	clipId: string;
	durationSec: number;
	/** The longest the card can be made: the length of its still. */
	maxDurationSec: number;
}

export function brandCardAnnotationId(kind: BrandCardKind, role: BrandCardRole): string {
	return `${BRAND_CARD_ID_PREFIX}${kind}:${role}:${crypto.randomUUID()}`;
}

export function parseBrandCardAnnotationId(
	id: string,
): { kind: BrandCardKind; role: BrandCardRole } | null {
	const match = /^brandcard:(title|end):(bg|logo|primary|secondary):/.exec(id);
	return match ? { kind: match[1] as BrandCardKind, role: match[2] as BrandCardRole } : null;
}

export function clampCardDuration(sec: number, maxSec = MAX_CARD_SEC): number {
	if (!Number.isFinite(sec)) return MIN_CARD_SEC;
	return Math.min(Math.max(sec, MIN_CARD_SEC), Math.max(MIN_CARD_SEC, maxSec));
}

/** Boxes in percent of the output frame. The text sits under the logo either way. */
const LAYOUT: Record<
	BrandCardRole,
	{ x: number; y: number; width: number; height: number; fontSize?: number }
> = {
	bg: { x: 0, y: 0, width: 100, height: 100 },
	logo: { x: 35, y: 12, width: 30, height: 28 },
	primary: { x: 8, y: 44, width: 84, height: 18, fontSize: 72 },
	secondary: { x: 8, y: 63, width: 84, height: 12, fontSize: 40 },
};

function cardAnnotation(
	kind: BrandCardKind,
	role: BrandCardRole,
	clipId: string,
	sourceStartSec: number,
	durationSec: number,
	zIndex: number,
	content: string,
	color: string,
): AxcutAnnotationRegion {
	const box = LAYOUT[role];
	const isText = role === "primary" || role === "secondary";
	return {
		id: brandCardAnnotationId(kind, role),
		// Placeholders: `rederiveRegionMs` derives the ruler span from the anchor below.
		startMs: 0,
		endMs: 0,
		clipId,
		sourceStartSec,
		sourceEndSec: sourceStartSec + durationSec,
		type: isText ? "text" : "image",
		content,
		space: "frame",
		position: { x: box.x, y: box.y },
		size: { width: box.width, height: box.height },
		style: {
			color,
			backgroundColor: "transparent",
			fontSize: box.fontSize ?? 32,
			fontFamily: "Inter",
			fontWeight: role === "primary" ? "bold" : "normal",
			fontStyle: "normal",
			textDecoration: "none",
			textAlign: "center",
			// The compositor fades text in over 700 ms and out over 300 ms. Images have no
			// animation there, so the background and logo cut.
			...(isText ? { textAnimation: "fade" as const } : {}),
		},
		zIndex,
	};
}

/** The annotations that make a card on `clipId`, painted above every existing annotation. */
export function buildBrandCardAnnotations(input: {
	kind: BrandCardKind;
	clipId: string;
	sourceStartSec?: number;
	durationSec: number;
	text: BrandCardText;
	style: BrandCardStyle;
	existing: AxcutAnnotationRegion[];
}): AxcutAnnotationRegion[] {
	const { kind, clipId, durationSec, text, style } = input;
	const start = input.sourceStartSec ?? 0;
	const z = Math.max(0, ...input.existing.map((a) => a.zIndex)) + 1;
	const out = [
		cardAnnotation(kind, "bg", clipId, start, durationSec, z, style.backgroundImage, "#ffffff"),
	];
	if (style.logoImage) {
		out.push(cardAnnotation(kind, "logo", clipId, start, durationSec, z + 1, style.logoImage, ""));
	}
	out.push(
		cardAnnotation(
			kind,
			"primary",
			clipId,
			start,
			durationSec,
			z + 2,
			text.primary,
			style.primaryTextColor,
		),
		cardAnnotation(
			kind,
			"secondary",
			clipId,
			start,
			durationSec,
			z + 2,
			text.secondary,
			style.secondaryTextColor,
		),
	);
	return out;
}

/** Every card in the document, read back from its annotations. */
export function findBrandCards(document: AxcutDocument): BrandCardInfo[] {
	const cards: BrandCardInfo[] = [];
	for (const clip of document.timeline.clips) {
		const parts = document.annotations
			.filter((a) => a.clipId === clip.id)
			.map((a) => ({ region: a, parsed: parseBrandCardAnnotationId(a.id) }))
			.filter((p) => p.parsed !== null);
		if (parts.length === 0) continue;
		const kind = parts[0].parsed?.kind ?? "title";
		const textOf = (role: BrandCardRole) =>
			parts.find((p) => p.parsed?.role === role)?.region.content ?? "";
		const asset = document.assets.find((a) => a.id === clip.assetId);
		const end = clip.sourceEndSec ?? clip.sourceStartSec;
		cards.push({
			kind,
			clipId: clip.id,
			durationSec: end - clip.sourceStartSec,
			maxDurationSec: Math.max(
				MIN_CARD_SEC,
				(asset?.durationSec ?? MAX_CARD_SEC) - clip.sourceStartSec,
			),
			primary: textOf("primary"),
			secondary: textOf("secondary"),
		});
	}
	return cards;
}

export function findBrandCard(document: AxcutDocument, kind: BrandCardKind): BrandCardInfo | null {
	return findBrandCards(document).find((c) => c.kind === kind) ?? null;
}

/** Put the card's clip first (title) or last (end), with its annotations on it. Pure. */
export function insertBrandCard(
	document: AxcutDocument,
	input: {
		kind: BrandCardKind;
		clipId: string;
		assetId: string;
		durationSec: number;
		text: BrandCardText;
		style: BrandCardStyle;
	},
): AxcutDocument {
	const index = input.kind === "title" ? 0 : document.timeline.clips.length;
	const placed = insertAssetClip(document, index, {
		id: input.clipId,
		assetId: input.assetId,
		sourceStartSec: 0,
		sourceEndSec: input.durationSec,
		origin: "user",
		reason: input.kind === "title" ? "Title card" : "End card",
	});
	const annotations = buildBrandCardAnnotations({
		kind: input.kind,
		clipId: input.clipId,
		durationSec: input.durationSec,
		text: input.text,
		style: input.style,
		existing: placed.annotations,
	});
	return rederiveRegionMs(
		{ ...placed, annotations: [...placed.annotations, ...annotations] },
		placed.timeline.clips,
	);
}

/** Change a card's text and length. Its annotations are stretched with the clip. Pure. */
export function updateBrandCard(
	document: AxcutDocument,
	clipId: string,
	patch: Partial<BrandCardText> & { durationSec?: number },
): AxcutDocument {
	const card = findBrandCards(document).find((c) => c.clipId === clipId);
	const clip = document.timeline.clips.find((c) => c.id === clipId);
	if (!card || !clip) return document;
	const durationSec = clampCardDuration(patch.durationSec ?? card.durationSec, card.maxDurationSec);
	const start = clip.sourceStartSec;
	const annotations = document.annotations.map((a) => {
		const parsed = a.clipId === clipId ? parseBrandCardAnnotationId(a.id) : null;
		if (!parsed) return a;
		const content =
			parsed.role === "primary" && patch.primary !== undefined
				? patch.primary
				: parsed.role === "secondary" && patch.secondary !== undefined
					? patch.secondary
					: a.content;
		return { ...a, content, sourceStartSec: start, sourceEndSec: start + durationSec };
	});
	return setClipSourceRange({ ...document, annotations }, clipId, start, start + durationSec);
}
