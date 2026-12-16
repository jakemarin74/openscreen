// Export dialog for the new editor. Wires together:
// 1. pickExportSavePath (native save dialog)
// 2. the native D3D exporter (exportMultiNative / exportGifNative)
// 3. per-job cancellation (MP4 and GIF), with native cleanup before returning to options
//
// Format/quality/GIF options live in the dialog's local state. The
// dialog uses the new shell's modal style.

import { Download, FileVideo, FolderOpen, Loader2, Star } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useScopedT } from "@/contexts/I18nContext";
import { prepareClickSound } from "@/lib/ai-edition/clickSound";
import {
	collectEffectiveClipDims,
	type Dims,
	pickExtremeDims,
	referenceClipDims,
	resolveAspectRatioValue,
} from "@/lib/ai-edition/document/outputFormat";
import {
	documentOfScenes,
	listScenes,
	type Scene,
	sceneFileName,
} from "@/lib/ai-edition/document/scenes";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { getEditorSettings } from "@/lib/ai-edition/store/editorSettings";
import { clipCameraSource } from "@/lib/ai-edition/timeline/camera";
import { resolveClipSourceEndSec } from "@/lib/ai-edition/timeline/clipDuration";
import {
	type ExportFormat,
	type ExportProgress,
	type ExportQuality,
	GIF_FRAME_RATES,
	GIF_SIZE_PRESETS,
	type GifFrameRate,
	type GifSizePreset,
	MP4_FRAME_RATES,
	type Mp4FrameRate,
} from "@/lib/exporter";
import { exportIsSilent, removeAudioStream } from "@/lib/exporter/audioExport";
import { gifPresetDims, gifSizeChoices } from "@/lib/exporter/gifSize";
import { calculateMp4ExportSettings, wouldUpscale } from "@/lib/exporter/mp4ExportSettings";
import { outputFrameCount } from "@/lib/exporter/outputFrameCount";
import {
	cancelExportNative,
	exportGifNative,
	exportMultiNative,
	useIsCpuCompositor,
} from "@/native";
import { NativeBridgeRequestError } from "@/native/client";
import type { CompositorClipInput } from "@/native/contracts";
import { buildSceneDescription, resolveVisibleClips } from "@/native/sceneDescription";
import { exportErrorMessage } from "./exportError";
import { ModalShell } from "./Modals";
import styles from "./NewEditorShell.module.css";
import { Toggle } from "./RightPanes";
import { SceneNameInput } from "./scenes/SceneNameInput";
import { useScenes } from "./scenes/useScenes";

type Phase = "idle" | "configuring" | "rendering" | "writing" | "done" | "error";

interface ActiveExport {
	/** The file being rendered: a batch of scenes gives each one its own. */
	id: string;
	cancelRequested: boolean;
	/** More files follow the current one, so a cancel still has something to stop. */
	hasMore: boolean;
	unsubscribe?: () => void;
}

function disposeExport(exportJob: ActiveExport | null) {
	exportJob?.unsubscribe?.();
	if (exportJob?.id) {
		void cancelExportNative(exportJob.id).catch((error) => {
			console.warn("[export] failed to cancel detached export", error);
		});
	}
}

/** hh:mm:ss (always shows hours, unlike the shared mm:ss `formatTimePadded`) — exports can run
 *  past an hour on either axis (video duration or render wall-time). */
function formatHms(totalSeconds: number): string {
	const s = Math.max(0, Math.round(totalSeconds));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const sec = s % 60;
	return [h, m, sec].map((v) => v.toString().padStart(2, "0")).join(":");
}

/** Opens the exported file's containing folder, selecting the file itself where the OS supports
 *  it. The main handler owns the fallback (`shell.openPath` on the parent directory) for the
 *  cases `showItemInFolder` rejects — a file moved or deleted since the export, or a platform
 *  that cannot reveal — so nothing here has to pre-check that the file still exists.
 *
 *  Shared by the success toast's action and the done panel's button so the two can't drift.
 *  `revealInFolder` is a bare ipcRenderer.invoke, so it rejects when the main handler throws,
 *  and resolves `{ success: false }` when even the fallback failed. The export already
 *  succeeded — failing to open the folder is not worth a second error toast, but it is worth
 *  a line. */
/** The URL itself lives in electron/star-prompt.ts and is never sent from here: main opens the
 *  repo root for every surface that offers a star, so the app menu and this prompt cannot drift
 *  to different links — and a Store copy cannot be walked towards Releases or an .exe. */
function openRepoPage(): void {
	void window.electronAPI
		?.openRepoPage?.()
		.catch((err) => console.warn("[export] could not open the repo page:", err));
}

function folderOf(filePath: string): string {
	return filePath.replace(/[\\/][^\\/]*$/, "");
}

function revealExportedFile(filePath: string): void {
	void window.electronAPI
		?.revealInFolder?.(filePath)
		.then((result) => {
			if (!result?.success) {
				console.warn("[export] could not open the exported file's folder:", result?.error);
			}
		})
		.catch((err) => {
			console.warn("[export] failed to reveal the file in its folder:", err);
		});
}

/** One file to write: what it shows, and the scene's name when it is one of several. */
interface ExportPart {
	document: AxcutDocument;
	fileStem: string;
	label: string | null;
}

/**
 * Per-clip EFFECTIVE (post-crop) dims give the smallest clip's true (cropped) footprint: what
 * "Source" quality targets. Sizing to the SMALLEST clip's own resolution means no clip on the
 * timeline is ever upscaled past its true footprint by picking Source. It also feeds the upscale
 * badge on the fixed 720p/1080p tiers, which can still genuinely upscale a small clip. Crop is
 * per-clip, so this iterates clips, not assets.
 *
 * With no probed dims, `referenceClipDims` is the same fallback the scene's output frame is built
 * from. Sending no size at all made the native side encode its own 1920x1080, a 16:9 file for a
 * 9:16 preview.
 */
function smallestSourceDims(document: AxcutDocument): Dims {
	return (
		pickExtremeDims(collectEffectiveClipDims(document), "smallest") ?? referenceClipDims(document)
	);
}

/** Output dimensions (and bitrate) `document` is exported at in a given tier. The aspect is the
 *  timeline's selected ratio, read through the same typed façade as the compositor's scene. */
function outputDimsFor(document: AxcutDocument, quality: ExportQuality, frameRate: Mp4FrameRate) {
	const source = smallestSourceDims(document);
	return calculateMp4ExportSettings({
		quality,
		sourceWidth: source.width,
		sourceHeight: source.height,
		aspectRatioValue: resolveAspectRatioValue(document, getEditorSettings(document).aspectRatio),
		frameRate,
	});
}

/** Maps the document's timeline to the native multiclip export contract: ordered,
 *  trim-narrowed clips (`resolveVisibleClips` — shared with `buildSceneDescription` and
 *  `NativeCompositorOverlay`, so export/preview/scene all see the exact same clip stream),
 *  each with its asset's screen file + camera file (falls back to the screen when a clip has
 *  no camera — the no-webcam layout is a later step) and its source trim. */
function buildNativeClipList(document: AxcutDocument): CompositorClipInput[] {
	const assetById = new Map(document.assets.map((a) => [a.id, a]));
	const hasAudio = !getEditorSettings(document).recordingMuted;
	return resolveVisibleClips(document).flatMap((clip) => {
		const asset = assetById.get(clip.assetId);
		if (!asset?.originalPath) {
			return [];
		}
		const camera = clipCameraSource(clip, asset);
		// sourceEndSec is optional in the schema (unknown until probed) — fall back through
		// the single canonical precedence used by every consumer (clip.probe → asset.duration
		// → timeline-length guess). See `resolveClipSourceEndSec` for the full order.
		const sourceEndSec = resolveClipSourceEndSec(clip, asset);
		// ponytail: `hasAudio` stays optimistic for the same reason as in
		// `buildSceneDescription` — nothing populates `asset.audio` yet, and the
		// native side degrades cleanly on a stream-less file.
		return [
			{
				screenPath: asset.originalPath,
				webcamPath: camera.path,
				sourceStartSec: clip.sourceStartSec,
				sourceEndSec,
				webcamOffsetSec: camera.offsetSec,
				hasAudio,
			},
		];
	});
}

const QUALITY_OPTIONS: Array<{
	value: ExportQuality;
	labelKey: string;
}> = [
	{ value: "medium", labelKey: "exportQuality.low" },
	{ value: "good", labelKey: "exportQuality.medium" },
	{ value: "source", labelKey: "exportQuality.high" },
];

/** Choices already made when the dialog opens (the chat's openExport). */
export interface ExportPreset {
	format: ExportFormat;
	/** Empty: the whole project. */
	sceneIds: string[];
	combine: boolean;
}

interface ExportDialogProps {
	preset?: ExportPreset;
	open: boolean;
	onClose: () => void;
	document: AxcutDocument | null;
}

export function ExportDialog({ open, onClose, document, preset }: ExportDialogProps) {
	const t = useScopedT("editor");
	const ts = useScopedT("settings");
	// No usable GPU: the export still applies every effect (output is identical), it
	// just runs on the software encoder and takes minutes instead of seconds.
	const cpuCompositor = useIsCpuCompositor();
	const [format, setFormat] = useState<ExportFormat>("mp4");
	const [quality, setQuality] = useState<ExportQuality>("good");
	const [fps, setFps] = useState<Mp4FrameRate>(60);
	const [gifFrameRate, setGifFrameRate] = useState<GifFrameRate>(15);
	const [gifSize, setGifSize] = useState<GifSizePreset>("medium");
	const [gifLoop, setGifLoop] = useState(true);
	const [phase, setPhase] = useState<Phase>("idle");
	const [progress, setProgress] = useState<ExportProgress | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [savedPaths, setSavedPaths] = useState<string[]>([]);
	// What to export. The scenes are remembered by id, so a rename or a reorder keeps the choice.
	const [scope, setScope] = useState<"project" | "scenes">("project");
	const [pickedScenes, setPickedScenes] = useState<ReadonlySet<string>>(new Set());
	const [combine, setCombine] = useState(false);
	const { rename: renameScene } = useScenes();
	// A name typed here is used at once, while its save is still on its way to the document.
	const [typedNames, setTypedNames] = useState<Record<string, string>>({});
	const [batch, setBatch] = useState<{ current: number; total: number; name: string } | null>(null);
	// Null until the main process says this export is the one that earns the ask, and null again
	// the moment the user answers. The renderer never sees the counters behind that decision.
	const [starPrompt, setStarPrompt] = useState<{ store: boolean } | null>(null);
	const activeExport = useRef<ActiveExport | null>(null);
	const [cancelPending, setCancelPending] = useState(false);
	const pickerGeneration = useRef(0);

	useEffect(
		() => () => {
			pickerGeneration.current += 1;
			disposeExport(activeExport.current);
			activeExport.current = null;
		},
		[],
	);

	// (Old behavior: the native compositor overlay used to be a top-level OS window outside the
	//  Chromium surface, so we'd hide it here to put this modal in front. The compositor now
	//  streams into a normal `<canvas>` inside the DOM — CSS z-index handles stacking naturally
	//  and there's no OS window to hide. The hide/show dance is now dead code; removed.)

	// Source dimensions come straight off `asset.video`. This dialog used to probe missing ones
	// into local state as a fallback for recordings that were never probed; `useTimeline` now
	// backfills them on editor load (before this dialog can open) and persists them, so every
	// consumer reads the one populated source instead of each re-probing on its own.
	const primaryAsset = useMemo(
		() =>
			document
				? (document.assets.find((a) => a.id === document.project.primaryAssetId) ??
					document.assets[0])
				: null,
		[document],
	);

	const scenes = useMemo<Scene[]>(
		() =>
			document
				? listScenes(document).map((scene) =>
						scene.id in typedNames ? { ...scene, name: typedNames[scene.id] || null } : scene,
					)
				: [],
		[document, typedNames],
	);
	const sceneLabel = (scene: Scene) =>
		scene.name ?? t("exportDialog.sceneNumbered", { number: scene.number });
	const chosenScenes =
		scope === "scenes" ? scenes.filter((scene) => pickedScenes.has(scene.id)) : [];
	const separate = chosenScenes.length > 1 && !combine;
	// Laying scenes out on their own walks the whole document, so only when the choice changes.
	const chosenKey = chosenScenes.map((scene) => scene.id).join("\n");
	const partDocuments = useMemo<AxcutDocument[]>(() => {
		if (!open || !document) return [];
		if (scope === "project") return [document];
		const ids = chosenKey ? chosenKey.split("\n") : [];
		if (ids.length === 0) return [];
		return separate
			? ids.map((id) => documentOfScenes(document, new Set([id])))
			: [documentOfScenes(document, new Set(ids))];
	}, [open, document, scope, chosenKey, separate]);

	// The size each tier writes. Null when there is nothing to size, or when the files of a batch
	// come out at different sizes and no single figure would be true.
	const tierOutputDims = (value: ExportQuality) => {
		const all = partDocuments.map((part) => outputDimsFor(part, value, fps));
		const first = all[0];
		if (!first) return null;
		return all.every((d) => d.width === first.width && d.height === first.height) ? first : null;
	};
	const tierUpscales = (value: ExportQuality) =>
		partDocuments.some((part) =>
			wouldUpscale(outputDimsFor(part, value, fps), smallestSourceDims(part)),
		);

	// GIF is 8-bit indexed and grows fast with area, so the size preset caps the output
	// height. It starts from the "Source" size, never from the quality tier: that control is
	// MP4-only and hidden while GIF is picked, yet the tier an MP4 choice left behind used to
	// size the GIF (a 640x360 clip gave 852x480 after the 1080p tier, 640x360 after Source).
	// So no preset upscales and `original` is the source size. The native side falls back
	// to its own defaults when undefined.
	const gifOutputDims = (part: AxcutDocument, preset: GifSizePreset) =>
		gifPresetDims(preset, outputDimsFor(part, "source", fps));

	useEffect(() => {
		if (!open) {
			pickerGeneration.current += 1;
			disposeExport(activeExport.current);
			activeExport.current = null;
			setPhase("idle");
			setProgress(null);
			setError(null);
			setSavedPaths([]);
			setBatch(null);
			setScope("project");
			setPickedScenes(new Set());
			setCombine(false);
			setTypedNames({});
			setCancelPending(false);
			// This component stays mounted across `open`, so an unanswered prompt would otherwise
			// survive the close and reappear on a later export's done panel — a second ask, which
			// is the one thing the whole feature is built to avoid.
			setStarPrompt(null);
		}
	}, [open]);

	useEffect(() => {
		if (!open || !preset) return;
		setFormat(preset.format);
		setScope(preset.sceneIds.length > 0 ? "scenes" : "project");
		setPickedScenes(new Set(preset.sceneIds));
		setCombine(preset.combine);
	}, [open, preset]);

	const handleClose = () => {
		if (phase === "rendering" || phase === "writing" || phase === "configuring") return;
		onClose();
	};

	const handleCancel = async () => {
		const job = activeExport.current;
		if (phase !== "rendering" || !job?.id) {
			handleClose();
			return;
		}
		if (job.cancelRequested) return;
		job.cancelRequested = true;
		setCancelPending(true);
		try {
			const { accepted } = await cancelExportNative(job.id);
			// Native settlement decides the winner and confirms file cleanup. A refusal means the
			// export finishes on its own (already publishing, or an addon too old to cancel an
			// MP4), so the dialog goes back to showing its progress.
			// With more files to come the request stands: it stops the batch after this one.
			if (!accepted && activeExport.current === job && !job.hasMore) {
				job.cancelRequested = false;
				setCancelPending(false);
			}
		} catch (err) {
			if (activeExport.current !== job) return;
			job.cancelRequested = false;
			setCancelPending(false);
			const message = err instanceof Error ? err.message : String(err);
			setError(message);
			setPhase("error");
			toast.error(message);
		}
	};

	const handleStart = async () => {
		if (!document || activeExport.current || phase === "configuring") return;
		const generation = ++pickerGeneration.current;
		const asset = primaryAsset;
		if (!asset) {
			setError(t("exportDialog.addVideoBeforeExporting"));
			setPhase("error");
			return;
		}

		const extension = format === "gif" ? ".gif" : ".mp4";
		const projectStem =
			(document.project.title || "OpenScreen")
				.replace(/[^a-z0-9-_]+/gi, "_")
				.replace(/^_+|_+$/g, "")
				.slice(0, 60) || "export";
		const parts = partDocuments.map((part, index): ExportPart => {
			const scene = separate || chosenScenes.length === 1 ? chosenScenes[index] : undefined;
			const label = scene ? sceneLabel(scene) : null;
			return {
				document: part,
				label,
				fileStem: label ? sceneFileName(label) || `Scene ${scene?.number}` : projectStem,
			};
		});
		if (parts.length === 0) return;

		setPhase("configuring");
		setError(null);
		setProgress(null);
		setSavedPaths([]);
		setBatch(null);
		setCancelPending(false);
		setStarPrompt(null);

		const fileNames = parts.map((part) => `${part.fileStem}${extension}`);
		let pickedPaths: string[] | undefined;
		try {
			if (parts.length === 1) {
				const picker = await window.electronAPI?.pickExportSavePath?.(fileNames[0]);
				if (picker && "path" in picker && picker.path) pickedPaths = [picker.path];
			} else {
				const picker = await window.electronAPI?.pickExportFolder?.(fileNames);
				if (picker && !picker.success && !picker.canceled) {
					throw new Error(picker.message ?? t("exportDialog.exportFailedGeneric"));
				}
				pickedPaths = picker?.paths;
			}
		} catch (err) {
			if (generation !== pickerGeneration.current) return;
			setError(err instanceof Error ? err.message : String(err));
			setPhase("error");
			return;
		}
		if (generation !== pickerGeneration.current) return;
		if (!pickedPaths || pickedPaths.length !== parts.length) {
			setPhase("idle");
			return;
		}

		const job: ActiveExport = { id: "", cancelRequested: false, hasMore: false };
		const finished: string[] = [];
		const totals = { videoDurationS: 0, wallS: 0 };
		/** Cancelled: back to the options, saying so when some files of a batch were already written. */
		const stopped = () => {
			setPhase("idle");
			setProgress(null);
			setError(null);
			setBatch(null);
			if (finished.length > 0) {
				toast.info(t("exportDialog.stoppedAfter", { count: finished.length }));
			}
		};
		try {
			for (const [index, part] of parts.entries()) {
				// Both formats go through the native exporter — same clips, same scene, same frame
				// walk in the compositor crate; only the container differs. There is no CPU/web
				// fallback: that path silently regressed to an ultra-slow CPU render once, which is
				// exactly the failure mode a flag-gated fallback invites. Background/layout/webcam/
				// cursor/effects come from the same scene as the live preview, so an export can no
				// longer disagree with what the user previewed.
				//
				// The click sound's hits are read out of the take's sidecar into a cache the scene
				// build reads synchronously, so the read happens here — before anything is composed.
				// Clicks that will not load must not cost the user their export.
				await prepareClickSound(part.document).catch(() => undefined);
				// A close during that read has already run the cleanup, which may have had no job to
				// cancel yet.
				if (generation !== pickerGeneration.current) return;
				if (job.cancelRequested) {
					stopped();
					return;
				}
				job.id = crypto.randomUUID();
				job.hasMore = index < parts.length - 1;
				activeExport.current = job;
				setPhase("rendering");
				setProgress(null);
				if (parts.length > 1) {
					setBatch({ current: index + 1, total: parts.length, name: part.label ?? "" });
				}
				const stats = await renderPart(part.document, pickedPaths[index], job);
				if (!stats) return;
				finished.push(pickedPaths[index]);
				totals.videoDurationS += stats.videoDurationS;
				totals.wallS += stats.wallS;
			}
			setSavedPaths(finished);
			setPhase("done");
			// Reported after the export succeeded, so a cancelled or failed run never counts.
			// Main owns the whole decision; a failure here simply means no ask, which is the
			// safe direction for something that may only ever happen once.
			void window.electronAPI
				?.starPromptExportFinished?.()
				.then((result) => {
					// The same generation guard the save picker uses: a close or a newer export
					// invalidates this answer, and an IPC round trip is long enough for either to
					// have happened. Without it a late "yes" lands on a dialog that has moved on.
					if (generation !== pickerGeneration.current) return;
					if (result?.offer) setStarPrompt({ store: result.store });
				})
				.catch((err) => console.warn("[export] star prompt check failed:", err));
			const where =
				finished.length === 1
					? finished[0]
					: `${t("exportDialog.savedCount", { count: finished.length })} ${folderOf(finished[0])}`;
			toast.success(t("exportDialog.exportedVideo"), {
				description: `${where} · ${formatHms(totals.videoDurationS)} ${t("exportDialog.exportedVideoOf")} ${formatHms(totals.wallS)}`,
				action: {
					label: t("exportDialog.showInFolder"),
					// The toast is gone in five seconds; the done panel below keeps the same
					// action around for as long as the dialog is open.
					onClick: () => revealExportedFile(finished[0]),
				},
			});
		} catch (err) {
			if (activeExport.current !== job) return;
			if (err instanceof NativeBridgeRequestError && err.code === "CANCELLED") {
				stopped();
				return;
			}
			const reason = exportErrorMessage(err instanceof Error ? err.message : String(err), t);
			const failed = parts.length > 1 ? parts[finished.length]?.label : null;
			const message = [
				failed ? t("exportDialog.sceneFailed", { scene: failed, message: reason }) : reason,
				finished.length > 0 ? t("exportDialog.stoppedAfter", { count: finished.length }) : "",
			]
				.filter(Boolean)
				.join(" ");
			setError(message);
			setPhase("error");
			toast.error(t("exportDialog.exportFailed"), {
				description: message,
			});
		} finally {
			if (activeExport.current === job) {
				activeExport.current = null;
				setCancelPending(false);
			}
		}
	};

	/** Renders one file. Null when the dialog moved on meanwhile; throws when it fails. */
	const renderPart = async (part: AxcutDocument, outPath: string, job: ActiveExport) => {
		const clips = buildNativeClipList(part);
		// GIF runs at its own frame rate, so the progress total has to use it.
		const outFps = format === "gif" ? gifFrameRate : fps;
		// Total frames the encoder will produce, known upfront from the timeline — the
		// native side only reports frames AFTER composing one (onNativeExportProgress),
		// it doesn't know or send a total, so this is computed here to turn that raw
		// count into a percentage.
		//
		// It has to count SPEED-ADJUSTED frames, not source seconds: a clip under a 1.25x
		// region emits 80% of `duration * fps`, which is where the "frozen at ~80%" of
		// OpenScreen#371 came from — the bar climbed to 80% and the export finished
		// there. `outputFrameCount` mirrors the compositor's own span arithmetic.
		const sceneDesc = buildSceneDescription(part);
		const totalFrames = outputFrameCount(clips, sceneDesc.speedRegions, outFps);
		const startedAt = Date.now();
		const exportId = job.id;
		const unsubscribeProgress = window.electronAPI?.onNativeExportProgress?.(
			(frames, reportedId) => {
				if (activeExport.current !== job || job.cancelRequested || reportedId !== exportId) return;
				const elapsedS = (Date.now() - startedAt) / 1000;
				const fractionDone = Math.min(1, frames / totalFrames);
				const estimatedTimeRemaining = fractionDone > 0 ? elapsedS / fractionDone - elapsedS : 0;
				setProgress({
					currentFrame: frames,
					totalFrames,
					percentage: fractionDone * 100,
					estimatedTimeRemaining,
				});
			},
		);
		job.unsubscribe = unsubscribeProgress;
		try {
			if (clips.length === 0) {
				throw new Error(t("exportDialog.nothingToExport"));
			}
			const sceneJson = JSON.stringify(sceneDesc);
			const outDims = outputDimsFor(part, quality, fps);
			const stats =
				format === "gif"
					? await exportGifNative(
							clips,
							outPath,
							sceneJson,
							{
								...gifOutputDims(part, gifSize),
								fps: gifFrameRate,
								// 0 = infinite, the historical GIF default; 1 = play once.
								loopCount: gifLoop ? 0 : 1,
							},
							exportId,
						)
					: await exportMultiNative(
							clips,
							outPath,
							sceneJson,
							{
								width: outDims.width,
								height: outDims.height,
								fps,
								// H.264 only. The native pipeline still encodes H.265, but nothing
								// offers it: it is software-only on Linux, slower than software on the
								// measured Macs, and the files half the players cannot open.
								codec: "h264",
								bitrate: outDims.bitrate,
							},
							exportId,
						);
			if (activeExport.current !== job) return null;
			if (format !== "gif" && exportIsSilent(part, sceneDesc)) {
				await removeAudioStream(outPath);
				if (activeExport.current !== job) return null;
			}
			return stats;
		} finally {
			unsubscribeProgress?.();
		}
	};

	const isBusy = phase === "rendering" || phase === "writing" || phase === "configuring";
	const pct = progress?.percentage ?? 0;
	// Only the presets that write different files, each showing the size it writes; the one
	// picked is whichever writes the same file as `gifSize`. Unknown source: every preset, unsized.
	const gifSource = tierOutputDims("source");
	const gifChoices = gifSource
		? gifSizeChoices(gifSource)
		: (Object.keys(GIF_SIZE_PRESETS) as GifSizePreset[]).map((preset) => ({
				preset,
				dims: null,
			}));
	const gifPicked = gifSource
		? gifChoices.find(({ dims }) => {
				const picked = gifPresetDims(gifSize, gifSource);
				return dims?.width === picked.width && dims.height === picked.height;
			})
		: gifChoices.find((c) => c.preset === gifSize);
	const gifSizeLabel = gifPicked
		? `${GIF_SIZE_PRESETS[gifPicked.preset].label}${gifPicked.dims ? ` (${gifPicked.dims.width} × ${gifPicked.dims.height})` : ""}`
		: GIF_SIZE_PRESETS[gifSize].label;

	return (
		<ModalShell
			open={open}
			onClose={handleClose}
			title={t("exportDialog.title")}
			subtitle={t("exportDialog.subtitle")}
		>
			<div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
				{scenes.length > 0 ? (
					<section>
						<div className={styles.groupLabel}>{t("exportDialog.whatToExport")}</div>
						<div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
							{(["project", "scenes"] as const).map((value) => (
								<button
									type="button"
									key={value}
									disabled={isBusy}
									aria-pressed={scope === value}
									onClick={() => setScope(value)}
									style={segStyle(scope === value)}
								>
									{t(value === "project" ? "exportDialog.wholeProject" : "exportDialog.pickScenes")}
								</button>
							))}
						</div>
						{scope === "scenes" ? (
							<div
								style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 10 }}
								data-testid="export-scenes"
							>
								{scenes.length > 1 ? (
									<label style={sceneRowStyle}>
										<input
											type="checkbox"
											disabled={isBusy}
											checked={chosenScenes.length === scenes.length}
											onChange={(e) =>
												setPickedScenes(
													new Set(e.target.checked ? scenes.map((scene) => scene.id) : []),
												)
											}
										/>
										{t("exportDialog.selectAllScenes")}
									</label>
								) : null}
								<div
									style={{
										display: "flex",
										flexDirection: "column",
										gap: 6,
										maxHeight: 220,
										overflowY: "auto",
									}}
								>
									{scenes.map((scene) => {
										const fallback = t("exportDialog.sceneNumbered", { number: scene.number });
										return (
											<div key={scene.id} style={sceneRowStyle}>
												<input
													type="checkbox"
													disabled={isBusy}
													aria-label={t("exportDialog.includeScene", { scene: sceneLabel(scene) })}
													checked={pickedScenes.has(scene.id)}
													onChange={(e) => {
														const next = new Set(pickedScenes);
														if (e.target.checked) next.add(scene.id);
														else next.delete(scene.id);
														setPickedScenes(next);
													}}
												/>
												<SceneNameInput
													name={scene.name}
													placeholder={fallback}
													ariaLabel={t("exportDialog.sceneNameOf", { scene: fallback })}
													disabled={isBusy}
													onCommit={(name) => {
														setTypedNames((names) => ({ ...names, [scene.id]: name }));
														void renameScene(scene.id, name);
													}}
													style={sceneNameStyle}
												/>
												<span style={{ color: "var(--muted)", fontVariantNumeric: "tabular-nums" }}>
													{formatHms(scene.durationSec)}
												</span>
											</div>
										);
									})}
								</div>
								{chosenScenes.length > 1 ? (
									<div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
										{[false, true].map((value) => (
											<button
												type="button"
												key={String(value)}
												disabled={isBusy}
												aria-pressed={combine === value}
												onClick={() => setCombine(value)}
												style={segStyle(combine === value)}
											>
												{t(value ? "exportDialog.oneFile" : "exportDialog.separateFiles")}
											</button>
										))}
									</div>
								) : null}
							</div>
						) : null}
					</section>
				) : null}
				<div
					style={{
						display: "grid",
						gridTemplateColumns: "1fr 1fr",
						gap: 8,
					}}
				>
					<FormatToggle
						active={format === "mp4"}
						label={ts("exportFormat.mp4")}
						icon={<FileVideo size={18} />}
						onClick={() => setFormat("mp4")}
						disabled={isBusy}
					/>
					<FormatToggle
						active={format === "gif"}
						label={ts("exportFormat.gif")}
						icon={<Download size={18} />}
						onClick={() => setFormat("gif")}
						disabled={isBusy}
					/>
				</div>

				{format === "mp4" ? (
					<section>
						<div className={styles.groupLabel}>{t("exportDialog.quality")}</div>
						<div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
							{QUALITY_OPTIONS.map((q) => (
								<button
									type="button"
									key={q.value}
									disabled={isBusy}
									onClick={() => setQuality(q.value)}
									style={{
										display: "flex",
										flexDirection: "column",
										gap: 2,
										padding: "10px 12px",
										...choiceStyle(quality === q.value),
										color: "var(--fg-2)",
										cursor: "pointer",
										font: "500 13px/1 var(--font-body)",
									}}
								>
									<span style={{ color: "var(--fg)", fontWeight: 600 }}>{ts(q.labelKey)}</span>
									{(() => {
										const dims = tierOutputDims(q.value);
										if (!dims) return null;
										// Downscale badge removed everywhere — restated what picking a lower
										// tier already means, not actionable. The upscale badge asks whether
										// the clip has to be STRETCHED to fill this frame (`wouldUpscale`),
										// which is a contain-fit question: a short-side compare read the
										// letterbox rows a non-16:9 source gets in a 16:9 project as if they
										// were stretched pixels, and flagged "1080p" on the very frame
										// "Source" produced unflagged. No "Source" special case any more —
										// its frame is the source's long side at the project ratio, so its
										// contain scale is never above 1 and the general test covers it.
										const isUpscale = tierUpscales(q.value);
										return (
											<span
												style={{
													font: "500 12px var(--font-body)",
													fontVariantNumeric: "tabular-nums",
													color: isUpscale ? "var(--warn)" : "var(--muted)",
												}}
											>
												{dims.width} × {dims.height}
												{isUpscale ? ` · ${t("exportDialog.qualityUpscaleWarning")}` : ""}
											</span>
										);
									})()}
								</button>
							))}
						</div>
						<div style={{ marginTop: 12 }}>
							<div className={styles.groupLabel}>{t("exportDialog.frameRate")}</div>
							<div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
								{MP4_FRAME_RATES.map((r) => (
									<button
										type="button"
										key={r}
										disabled={isBusy}
										onClick={() => setFps(r)}
										style={segStyle(fps === r)}
									>
										{r}
									</button>
								))}
							</div>
						</div>
					</section>
				) : (
					<section style={{ display: "flex", flexDirection: "column", gap: 12 }}>
						<div>
							<div className={styles.groupLabel}>{t("exportDialog.frameRate")}</div>
							<div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6 }}>
								{GIF_FRAME_RATES.map((r) => (
									<button
										type="button"
										key={r.value}
										disabled={isBusy}
										onClick={() => setGifFrameRate(r.value)}
										style={segStyle(gifFrameRate === r.value)}
									>
										{r.value} FPS
									</button>
								))}
							</div>
						</div>
						<div>
							<div className={styles.groupLabel}>{t("exportDialog.size")}</div>
							<div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 6 }}>
								{gifChoices.map((choice) => {
									const active = choice === gifPicked;
									return (
										<button
											type="button"
											key={choice.preset}
											disabled={isBusy}
											onClick={() => setGifSize(choice.preset)}
											style={{
												...segStyle(active),
												display: "flex",
												flexDirection: "column",
												alignItems: "flex-start",
												gap: 4,
											}}
										>
											<span>{GIF_SIZE_PRESETS[choice.preset].label}</span>
											{choice.dims ? (
												<span style={{ font: "500 12px var(--font-body)", color: "var(--muted)" }}>
													{choice.dims.width} × {choice.dims.height}
												</span>
											) : null}
										</button>
									);
								})}
							</div>
						</div>
						<div className={styles.paneRow} style={{ margin: 0 }}>
							<span className={styles.label}>{t("exportDialog.loopGif")}</span>
							<Toggle
								checked={gifLoop}
								ariaLabel={t("exportDialog.loopGif")}
								disabled={isBusy}
								onChange={setGifLoop}
							/>
						</div>
						<div
							style={{
								font: "500 12px/1.4 var(--font-body)",
								fontVariantNumeric: "tabular-nums",
								color: "var(--muted)",
							}}
						>
							{gifFrameRate} FPS · {gifSizeLabel} ·{" "}
							{gifLoop ? t("exportDialog.loopOn") : t("exportDialog.loopOff")}
						</div>
					</section>
				)}

				<ProgressBlock
					format={format}
					phase={phase}
					progress={progress}
					error={error}
					pct={pct}
					savedPaths={savedPaths}
					batch={batch}
					starPrompt={starPrompt}
					onAnswerStarPrompt={() => {
						// Starring and declining are the same answer here: the ask is over. Cleared
						// locally first so the block goes away on the click, not on the round trip.
						setStarPrompt(null);
						void window.electronAPI
							?.dismissStarPrompt?.()
							.catch((err) => console.warn("[export] could not record the star answer:", err));
					}}
				/>

				{cpuCompositor && phase !== "done" && (
					// Placed next to the export button, not in a toast: it has to land while
					// the user is still deciding. A CPU export renders every effect correctly
					// but takes minutes rather than seconds, and an unexplained ten-minute
					// wait reads as a hang.
					<p
						data-testid="export-cpu-warning"
						// Amber as a tint, not as the text colour: --warn text is ~2:1 on the light theme.
						style={{
							margin: "0 0 4px",
							padding: "10px 12px",
							borderRadius: 10,
							background: "var(--warn-soft)",
							fontSize: "0.8125rem",
							lineHeight: 1.4,
							color: "var(--fg-2)",
						}}
					>
						{t("cpuCompositor.exportWarning")}
					</p>
				)}

				<div
					style={{
						display: "flex",
						justifyContent: "flex-end",
						gap: 8,
						paddingTop: 12,
						borderTop: "1px solid var(--border-soft)",
					}}
				>
					<button
						type="button"
						className={`${styles.btn} ${styles.btnSecondary}`}
						onClick={handleCancel}
						disabled={isBusy && !(phase === "rendering" && !cancelPending)}
						aria-busy={cancelPending}
					>
						{cancelPending && <Loader2 size={14} className="animate-spin" />}
						{phase === "done" ? t("exportDialog.close") : t("exportDialog.cancel")}
					</button>
					<button
						type="button"
						className={`${styles.btn} ${styles.btnPrimary}`}
						onClick={handleStart}
						disabled={isBusy || !document || partDocuments.length === 0}
						title={partDocuments.length === 0 ? t("exportDialog.noSceneSelected") : undefined}
					>
						{isBusy ? (
							<>
								<Loader2 size={14} className="animate-spin" />
								{phase === "rendering"
									? t("exportDialog.rendering")
									: phase === "writing"
										? t("exportDialog.saving")
										: t("exportDialog.starting")}
							</>
						) : (
							<>
								<Download size={14} />
								{partDocuments.length > 1
									? t("exportDialog.exportCount", { count: partDocuments.length })
									: format === "gif"
										? t("exportDialog.exportGif")
										: t("exportDialog.exportMp4")}
							</>
						)}
					</button>
				</div>
			</div>
		</ModalShell>
	);
}

function FormatToggle({
	active,
	label,
	icon,
	onClick,
	disabled,
}: {
	active: boolean;
	label: string;
	icon: React.ReactNode;
	onClick: () => void;
	disabled?: boolean;
}) {
	return (
		<button
			type="button"
			disabled={disabled}
			onClick={onClick}
			style={{
				display: "flex",
				alignItems: "center",
				justifyContent: "center",
				gap: 8,
				padding: "12px 16px",
				...choiceStyle(active),
				// Selection is conveyed by border + tinted background (like the quality
				// cards below), not by swapping text color -- `--accent-on` is meant
				// for text on a SOLID accent fill, and paired with a near-transparent
				// tint it read as near-invisible dark-on-dark text.
				color: "var(--fg)",
				cursor: "pointer",
				font: "600 14px/1 var(--font-body)",
			}}
		>
			{icon}
			{label}
		</button>
	);
}

function ProgressBlock({
	format,
	phase,
	progress,
	error,
	pct,
	savedPaths,
	batch,
	starPrompt,
	onAnswerStarPrompt,
}: {
	format: ExportFormat;
	phase: Phase;
	progress: ExportProgress | null;
	error: string | null;
	pct: number;
	savedPaths: string[];
	batch: { current: number; total: number; name: string } | null;
	starPrompt: { store: boolean } | null;
	onAnswerStarPrompt: () => void;
}) {
	const t = useScopedT("editor");
	// Same string as the permanent app-menu entry and the native Help menu. It lives in `common`
	// rather than in the orphaned `settings.support` block because the main process only bundles
	// `common` and `dialogs`, and one label split across two namespaces is one label that drifts.
	const tCommon = useScopedT("common");
	// Nothing to say before an export: the format is the first control on screen and
	// already picked. The old "Pick a format and press Export to start" plate was written
	// for the UI that hid the format toggle under Advanced, and stayed up through the save
	// picker where it was simply false.
	if (phase === "idle" || phase === "configuring") return null;
	if (phase === "done") {
		return (
			<div
				style={{
					padding: "16px",
					border: "1px solid var(--brand)",
					borderRadius: 12,
					background: "var(--success-soft)",
					color: "var(--fg-2)",
					font: "500 12px var(--font-body)",
					display: "flex",
					flexDirection: "column",
					alignItems: "flex-start",
					gap: 12,
				}}
			>
				<div>
					{savedPaths.length > 1
						? t("exportDialog.savedCount", { count: savedPaths.length })
						: t("exportDialog.savedTo")}{" "}
					<span style={{ fontFamily: "var(--font-mono)" }}>
						{savedPaths.length > 1 ? folderOf(savedPaths[0]) : savedPaths[0]}
					</span>
				</div>
				{savedPaths.length > 0 ? (
					<button
						type="button"
						data-testid="export-show-in-folder"
						className={`${styles.btn} ${styles.btnSecondary}`}
						onClick={() => revealExportedFile(savedPaths[0])}
					>
						<FolderOpen size={14} />
						{t("exportDialog.showInFolder")}
					</button>
				) : null}
				{starPrompt ? (
					<div className={styles.starPrompt} data-testid="export-star-prompt">
						<span className={styles.starPromptText}>{t("exportDialog.starPrompt")}</span>
						<div className={styles.starPromptActions}>
							<button
								type="button"
								data-testid="export-star-prompt-star"
								className={`${styles.btn} ${styles.btnSecondary}`}
								onClick={() => {
									openRepoPage();
									onAnswerStarPrompt();
								}}
							>
								<Star size={14} />
								{tCommon("actions.starOnGithub")}
							</button>
							{starPrompt.store ? (
								// Deliberately NOT an answer: rating on the Store and starring the repo
								// are different favours, and dismissing on the first would quietly cost
								// the user the second.
								<button
									type="button"
									data-testid="export-star-prompt-store"
									className={`${styles.btn} ${styles.btnSecondary}`}
									onClick={() => {
										void window.electronAPI
											?.openStoreReview?.()
											.catch((err) => console.warn("[export] could not open the Store:", err));
									}}
								>
									{t("exportDialog.rateOnStore")}
								</button>
							) : null}
							<button
								type="button"
								data-testid="export-star-prompt-no"
								className={styles.starPromptDecline}
								onClick={onAnswerStarPrompt}
							>
								{t("exportDialog.starPromptNoThanks")}
							</button>
						</div>
					</div>
				) : null}
			</div>
		);
	}
	if (phase === "error") {
		return (
			<div
				style={{
					padding: "16px",
					border: "1px solid var(--danger)",
					borderRadius: 12,
					background: "var(--danger-soft)",
					color: "var(--danger)",
					font: "500 12px var(--font-body)",
				}}
			>
				{error ?? t("exportDialog.exportFailedGeneric")}
			</div>
		);
	}
	const current = progress?.currentFrame ?? 0;
	const total = progress?.totalFrames ?? 0;
	const eta = progress?.estimatedTimeRemaining ?? 0;
	return (
		<div
			style={{
				padding: "12px 14px",
				borderRadius: 12,
				background: "color-mix(in oklab, var(--fg) 5%, transparent)",
				display: "flex",
				flexDirection: "column",
				gap: 8,
			}}
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
				}}
			>
				<span style={{ font: "500 13px var(--font-body)", color: "var(--fg-2)" }}>
					{batch
						? t("exportDialog.exportingOf", batch)
						: phase === "writing"
							? t("exportDialog.writingFile")
							: format === "gif"
								? t("exportDialog.renderingGif")
								: t("exportDialog.renderingFrames")}
				</span>
				<span
					style={{
						font: "600 13px/1 var(--font-body)",
						fontVariantNumeric: "tabular-nums",
						color: "var(--fg)",
					}}
				>
					{Math.round(pct)}%
				</span>
			</div>
			<div
				style={{
					position: "relative",
					height: 8,
					background: "var(--surface-3)",
					borderRadius: 999,
					overflow: "hidden",
				}}
			>
				<div
					style={{
						position: "absolute",
						inset: 0,
						width: `${Math.max(0, Math.min(100, pct))}%`,
						background: "var(--brand)",
						transition: "width 200ms var(--ease)",
					}}
				/>
			</div>
			<div
				style={{
					font: "400 12px/1.4 var(--font-body)",
					fontVariantNumeric: "tabular-nums",
					color: "var(--muted)",
				}}
			>
				{total > 0
					? t("exportDialog.framesEta", { current, total, eta: Math.max(0, Math.round(eta)) })
					: t("exportDialog.preparingEncoder")}
			</div>
		</div>
	);
}

/** The one selected look, shared by every choice in this dialog: accent border + accent-soft
 *  fill when picked, a soft fill otherwise. The segments used to go solid mint while the cards
 *  above them were tinted — two ways of saying "selected" on one screen. */
function choiceStyle(active: boolean): React.CSSProperties {
	return {
		border: `1px solid ${active ? "var(--accent)" : "transparent"}`,
		borderRadius: 10,
		background: active ? "var(--accent-soft)" : "color-mix(in oklab, var(--fg) 5%, transparent)",
	};
}

const sceneRowStyle: React.CSSProperties = {
	display: "flex",
	alignItems: "center",
	gap: 10,
	color: "var(--fg-2)",
	font: "500 13px/1.3 var(--font-body)",
};

const sceneNameStyle: React.CSSProperties = {
	flex: 1,
	minWidth: 0,
	padding: "7px 10px",
	borderRadius: 8,
	border: "1px solid var(--border)",
	background: "var(--surface)",
	color: "var(--fg)",
	font: "500 13px/1.2 var(--font-body)",
};

function segStyle(active: boolean): React.CSSProperties {
	return {
		padding: "10px 12px",
		...choiceStyle(active),
		color: active ? "var(--fg)" : "var(--fg-2)",
		cursor: "pointer",
		font: `${active ? 600 : 500} 13px/1 var(--font-body)`,
		fontVariantNumeric: "tabular-nums",
	};
}
