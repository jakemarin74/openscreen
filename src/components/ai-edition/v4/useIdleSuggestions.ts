// Collects the signals idle-stretch detection reads (cursor telemetry, waveform peaks, the
// transcript) for every recording on the timeline, and turns them into "speed up dead time"
// suggestions. Detection itself is the pure `buildIdleSuggestions`; this hook only gathers
// its inputs and remembers what the user dismissed.
//
// Runs as soon as the editor has a document, so the count is ready when the user looks.
// Telemetry and peaks describe a FILE and never change after the take, so both are read
// once per file and cached at module scope (peaks share `useAudioPeaks`' cache).

import { useCallback, useEffect, useMemo, useState } from "react";
import type { CursorTelemetryPoint } from "@/components/video-editor/types";
import { loadAudioPeaks } from "@/hooks/useAudioPeaks";
import { brandCardClipIds } from "@/lib/ai-edition/document/brandCardIds";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { speedSpansOf } from "@/lib/ai-edition/timeline/apply-idle-suggestions";
import {
	buildIdleSuggestions,
	type IdleSignals,
	type IdleSuggestion,
	narrationSpans,
} from "@/lib/ai-edition/timeline/idle-stretches";
import { nativeBridgeClient } from "@/native/client";
import type { VideoSource } from "../VirtualPreview";

const telemetryCache = new Map<string, Promise<CursorTelemetryPoint[] | null>>();

export function loadTelemetry(videoPath: string): Promise<CursorTelemetryPoint[] | null> {
	let pending = telemetryCache.get(videoPath);
	if (!pending) {
		// No telemetry is an answer (an imported video, a bridge that cannot read it): the
		// other signals still work, so every failure is just "none recorded".
		pending = Promise.resolve()
			.then(() => nativeBridgeClient.cursor.getTelemetry(videoPath))
			.then((samples) => samples ?? null)
			.catch(() => null);
		telemetryCache.set(videoPath, pending);
	}
	return pending;
}

interface FileSignals {
	cursor: CursorTelemetryPoint[] | null;
	peaks: Float32Array | null;
	durationSec?: number;
}

interface AssetFile {
	id: string;
	path: string;
	url?: string;
	durationSec?: number;
}

function videoAssetsOnTimeline(
	document: AxcutDocument | null,
	videoSources: readonly VideoSource[],
): AssetFile[] {
	if (!document) return [];
	return document.assets
		.filter(
			(asset) =>
				asset.kind === "video" &&
				asset.originalPath &&
				document.timeline.clips.some((clip) => clip.assetId === asset.id),
		)
		.map((asset) => ({
			id: asset.id,
			path: asset.originalPath,
			url: videoSources.find((v) => v.id === asset.id)?.src,
			durationSec: asset.durationSec,
		}));
}

/** The words of each asset's transcript; an asset with no transcript yet is absent. */
export function wordsByAsset(
	document: AxcutDocument,
): Map<string, { startSec: number; endSec: number }[]> {
	const out = new Map<string, { startSec: number; endSec: number }[]>();
	const transcripts = [...document.transcripts];
	if (document.transcript) transcripts.push(document.transcript);
	for (const transcript of transcripts) {
		if (!out.has(transcript.assetId)) out.set(transcript.assetId, transcript.words);
	}
	return out;
}

export function useIdleSuggestions(videoSources: readonly VideoSource[]) {
	const document = useProjectStore((s) => s.document);
	const projectId = useProjectStore((s) => s.projectId);
	const files = useMemo(
		() => videoAssetsOnTimeline(document, videoSources),
		[document, videoSources],
	);
	const filesKey = files
		.map((f) => `${f.id}|${f.path}|${f.url ?? ""}|${f.durationSec ?? ""}`)
		.join("\n");

	const [signals, setSignals] = useState<ReadonlyMap<string, FileSignals>>(new Map());
	const [loading, setLoading] = useState(false);
	const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());

	// A dismissal belongs to the project it was made in.
	// biome-ignore lint/correctness/useExhaustiveDependencies: reset on project change only
	useEffect(() => {
		setDismissed(new Set());
	}, [projectId]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: `filesKey` is the identity of `files`
	useEffect(() => {
		if (files.length === 0) {
			setSignals(new Map());
			return;
		}
		let cancelled = false;
		setLoading(true);
		void Promise.all(
			files.map(async (file) => {
				const [cursor, peaks] = await Promise.all([
					loadTelemetry(file.path),
					file.url && file.durationSec
						? loadAudioPeaks(file.url, file.durationSec)
						: Promise.resolve(null),
				]);
				return [file.id, { cursor, peaks, durationSec: file.durationSec }] as const;
			}),
		).then((entries) => {
			if (cancelled) return;
			setSignals(new Map(entries));
			setLoading(false);
		});
		return () => {
			cancelled = true;
		};
	}, [filesKey]);

	const all = useMemo<IdleSuggestion[]>(() => {
		if (!document || signals.size === 0) return [];
		const words = wordsByAsset(document);
		const signalsByAssetId = new Map<string, IdleSignals>();
		for (const [assetId, file] of signals) {
			signalsByAssetId.set(assetId, {
				cursor: file.cursor,
				words: words.get(assetId) ?? null,
				peaks: file.peaks,
				durationSec: file.durationSec,
			});
		}
		return buildIdleSuggestions({
			clips: document.timeline.clips,
			signalsByAssetId,
			trims: document.timeline.trimRanges,
			speedRegions: speedSpansOf(document),
			skipClipIds: brandCardClipIds(document),
			narration: narrationSpans(document.audioTracks),
		});
	}, [document, signals]);

	const suggestions = useMemo(() => all.filter((s) => !dismissed.has(s.id)), [all, dismissed]);

	const dismiss = useCallback((id: string) => {
		setDismissed((prev) => new Set(prev).add(id));
	}, []);

	return { suggestions, loading, dismiss };
}
