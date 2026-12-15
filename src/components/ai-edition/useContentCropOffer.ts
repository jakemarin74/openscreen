// For a recording already in a project whose frame carries a blank strip (a macOS window take in
// a full-screen Space, recorded before new takes were cropped on import): offer once to crop its
// clips to the content. One click, one undo step. A dismissed offer is remembered per recording.

import { useEffect, useRef } from "react";
import { toast } from "sonner";
import {
	dismissContentCropOffer,
	isAutoContentCropEnabled,
	isContentCropOfferDismissed,
} from "@/lib/ai-edition/contentCropPrefs";
import {
	applyContentCropToAsset,
	assetsAwaitingContentCrop,
	type ContentCrop,
} from "@/lib/ai-edition/document/contentCrop";
import { readRecordingContentCrop } from "@/lib/ai-edition/recordingContentCrop";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** Crops the recording's uncropped clips in the live document, as one undo step. */
export async function applyContentCropOffer(
	projectId: string,
	assetId: string,
	crop: ContentCrop,
): Promise<boolean> {
	const store = useProjectStore.getState();
	const live = store.document;
	if (!live || live.project.id !== projectId) return false;
	const { document: next, clipIds } = applyContentCropToAsset(live, assetId, crop);
	if (clipIds.length === 0) return false;
	return store.saveDocument(next, { history: true });
}

export function useContentCropOffer(document: AxcutDocument | null, t: Translate): void {
	// Asked once per project and recording in this window, whatever the answer.
	const asked = useRef(new Set<string>());
	const projectId = document?.project.id ?? null;
	// Off means the user wants their frames left alone: no offer either, or every new take of
	// theirs would be followed by a prompt to undo that choice.
	const pending =
		document && isAutoContentCropEnabled()
			? assetsAwaitingContentCrop(document).filter(
					(asset) =>
						!asked.current.has(`${projectId}:${asset.assetId}`) &&
						!isContentCropOfferDismissed(asset.path),
				)
			: [];
	const signature = pending.map((asset) => asset.assetId).join("|");

	// biome-ignore lint/correctness/useExhaustiveDependencies: `signature` stands for `pending`.
	useEffect(() => {
		// Filtered again here: StrictMode runs an effect twice with the same render's `pending`.
		const fresh = pending.filter((asset) => !asked.current.has(`${projectId}:${asset.assetId}`));
		if (!projectId || fresh.length === 0) return;
		// Not cancelled on re-render: marking these asked changes `signature` at once. What
		// ends the run is the project closing.
		for (const asset of fresh) asked.current.add(`${projectId}:${asset.assetId}`);
		void (async () => {
			for (const asset of fresh) {
				const crop = await readRecordingContentCrop(asset.path, asset.durationSec);
				if (useProjectStore.getState().document?.project.id !== projectId) return;
				if (!crop) continue;
				let applied = false;
				toast(t("contentCrop.offerTitle"), {
					description: t("contentCrop.offerDescription", {
						percent: Math.round((1 - crop.width * crop.height) * 100),
					}),
					duration: Number.POSITIVE_INFINITY,
					action: {
						label: t("contentCrop.crop"),
						onClick: () => {
							applied = true;
							void applyContentCropOffer(projectId, asset.assetId, crop).then((saved) => {
								if (saved) toast.success(t("contentCrop.cropped"));
							});
						},
					},
					onDismiss: () => {
						if (!applied) dismissContentCropOffer(asset.path);
					},
				});
			}
		})();
	}, [projectId, signature, t]);
}
