// Add, edit and remove the title and end cards (`lib/ai-edition/document/brandCards.ts`).
// Every change is one `history: true` write, so Ctrl+Z takes a whole card back in one step.

import { useCallback, useMemo } from "react";
import {
	type BrandCardKind,
	type BrandCardText,
	findBrandCards,
	insertBrandCard,
	MAX_CARD_SEC,
	updateBrandCard,
} from "@/lib/ai-edition/document/brandCards";
import { createId } from "@/lib/ai-edition/document/ids";
import { resolveAspectRatioValue } from "@/lib/ai-edition/document/outputFormat";
import { removeClip } from "@/lib/ai-edition/document/timeline";
import { getEditorSettings } from "@/lib/ai-edition/store/editorSettings";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { readableText, textForPlate } from "@/lib/ai-edition/textContrast";
import { loadBrandKit } from "@/lib/brandKit";
import { drawCardBackground } from "./cardImages";

export function useBrandCards() {
	const document = useProjectStore((s) => s.document);
	const cards = useMemo(() => (document ? findBrandCards(document) : []), [document]);

	/** Throws with a message for the user when the card cannot be made. */
	const addCard = useCallback(
		async (kind: BrandCardKind, text: BrandCardText, durationSec: number, label: string) => {
			const store = useProjectStore.getState();
			const doc = store.document;
			if (!doc) throw new Error("No project is open.");
			const make = window.electronAPI?.makeBrandCardStill;
			if (!make) throw new Error("Cards need the desktop app.");
			const kit = loadBrandKit();
			const aspect = resolveAspectRatioValue(doc, getEditorSettings(doc).aspectRatio);
			const background = await drawCardBackground(kit.primaryColor, aspect);
			const still = await make(background.bytes, MAX_CARD_SEC);
			if (!still.success || !still.path) throw new Error(still.message ?? "No still was made.");
			const stillPath = still.path;
			const asset =
				doc.assets.find((a) => a.originalPath === stillPath) ??
				(await store.addAsset(stillPath, label));
			if (!asset) return false;
			const current = useProjectStore.getState().document;
			if (!current) return false;
			const next = insertBrandCard(current, {
				kind,
				clipId: createId("clip"),
				assetId: asset.id,
				durationSec,
				text,
				style: {
					backgroundImage: background.dataUrl,
					logoImage: kit.logoDataUrl,
					primaryTextColor: textForPlate("#ffffff", kit.primaryColor),
					secondaryTextColor: readableText(kit.secondaryColor, kit.primaryColor),
				},
			});
			return useProjectStore.getState().saveDocument(next, { history: true });
		},
		[],
	);

	const updateCard = useCallback(
		async (clipId: string, patch: Partial<BrandCardText> & { durationSec?: number }) => {
			const doc = useProjectStore.getState().document;
			if (!doc) return false;
			return useProjectStore
				.getState()
				.saveDocument(updateBrandCard(doc, clipId, patch), { history: true });
		},
		[],
	);

	const removeCard = useCallback(async (clipId: string) => {
		const doc = useProjectStore.getState().document;
		if (!doc) return false;
		return useProjectStore.getState().saveDocument(removeClip(doc, clipId), { history: true });
	}, []);

	return { cards, addCard, updateCard, removeCard };
}
