// What "Smooth joins" reads about each recording: cursor telemetry, the transcript's words
// and the waveform peaks, gathered through the same per-file caches as "speed up dead time"
// (`useIdleSuggestions`), so nothing is read or decoded twice. Outside React so the action
// can run from a menu click, and from the code that appends a new take.

import { toFileUrl } from "@/components/video-editor/projectPersistence";
import { loadAudioPeaks } from "@/hooks/useAudioPeaks";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import type { IdleSignals } from "@/lib/ai-edition/timeline/idle-stretches";
import { loadTelemetry, wordsByAsset } from "./useIdleSuggestions";

const WEB_URL = /^(https?|blob|data):/;

/**
 * The signals of every recording on the timeline, by asset id; with `assetIds`, of those
 * recordings only (on the timeline or not yet).
 */
export async function collectJoinSignals(
	document: AxcutDocument,
	assetIds?: ReadonlySet<string>,
): Promise<Map<string, IdleSignals>> {
	const words = wordsByAsset(document);
	const assets = document.assets.filter(
		(asset) =>
			asset.kind === "video" &&
			asset.originalPath &&
			(assetIds
				? assetIds.has(asset.id)
				: document.timeline.clips.some((clip) => clip.assetId === asset.id)),
	);
	const entries = await Promise.all(
		assets.map(async (asset) => {
			const url = WEB_URL.test(asset.originalPath)
				? asset.originalPath
				: toFileUrl(asset.originalPath);
			const assetWords = words.get(asset.id);
			const [cursor, peaks] = await Promise.all([
				loadTelemetry(asset.originalPath),
				// The words make the audio unnecessary: skip the decode when they are there.
				assetWords || !asset.durationSec
					? Promise.resolve(null)
					: loadAudioPeaks(url, asset.durationSec),
			]);
			const signals: IdleSignals = {
				cursor,
				words: assetWords ?? null,
				peaks,
				durationSec: asset.durationSec,
			};
			return [asset.id, signals] as const;
		}),
	);
	return new Map(entries);
}
