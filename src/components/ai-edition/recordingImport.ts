// Hand-off from the recorder to the editor.
//
// The HUD parks the recording it just finished in ONE main-process slot
// (`set/getCurrentRecordingSession`) and opens the editor, which imports it into
// a fresh project on mount. The slot has to be emptied once that project owns
// the file, because opening the editor destroys and recreates its window
// (`createEditorWindowWrapper` in electron/main.ts) — so a session left in place
// is imported AGAIN on the next open: a second project on the same recording,
// back at the default padding / roundness / wallpaper, while everything the user
// set and saved stays behind in the first project, which is no longer the one on
// screen. That reads exactly like "the editor forgot my settings" (#364).
//
// `setCurrentRecordingSession(null)` is the existing clear (it also drops the
// derived `currentVideoPath`); the only renderer that still needs the session
// after this point is the CLI runner, which lives in its own process.

import type { CursorTelemetryPoint } from "@/components/video-editor/types";
import { isAutoContentCropEnabled } from "@/lib/ai-edition/contentCropPrefs";
import { brandCardClipIds } from "@/lib/ai-edition/document/brandCardIds";
import { createId } from "@/lib/ai-edition/document/ids";
import { placeTake, type TakeClip, zoomsOnAsset } from "@/lib/ai-edition/document/takes";
import { normalizeTakeTarget, type TakePlacement } from "@/lib/ai-edition/document/takeTarget";
import {
	clipAwaitsProbedDuration,
	insertAssetClip,
	PLACEHOLDER_DURATION_SEC,
} from "@/lib/ai-edition/document/timeline";
import { readRecordingContentCrop } from "@/lib/ai-edition/recordingContentCrop";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { isAutoSmoothJoinsEnabled } from "@/lib/ai-edition/smoothJoinsPrefs";
import {
	DOCUMENT_SAVES_WAIT_TIMEOUT_MS,
	saveWithDeadline,
	useProjectStore,
	waitForDocumentSaves,
} from "@/lib/ai-edition/store/projectStore";
import {
	appendAutoZoomSuggestions,
	collectAutoZoomSuggestionsForLatestDocument,
} from "@/lib/ai-edition/timeline/apply-auto-zooms";
import type { IdleSignals } from "@/lib/ai-edition/timeline/idle-stretches";
import { smoothJoinsAround } from "@/lib/ai-edition/timeline/smooth-joins";
import type { RecordingSession } from "@/lib/recordingSession";
import { nativeBridgeClient } from "@/native/client";
import { collectJoinSignals } from "./v4/joinSignals";

// Fresh recordings used to get cursor-dwell zooms on load (legacy editor
// `autoZoomEnabled`, default on). The ai-edition import only seeded a clip, so
// the wand still worked but a new take landed un-zoomed. This flag is the
// one-shot hand-off: set as soon as the asset is on the document, then taken on
// the first pass that can give a real answer -- zooms written, no click in the
// sidecar, or the toggle is off. What keeps it set is only ever "not enough of
// the document yet" (no clips, still the placeholder duration), and the
// `loadedmetadata` write is what comes back when that resolves.
//
// The recording path is what scopes it: `importPendingRecording` always has one,
// and it is what stops a flag left over from a take with nothing to zoom from
// decorating the next document loaded in the same window. A successful save
// records the project id so a later undo or delete cannot silently re-seed it.
let pendingFreshRecordingAutoZoom = false;
let pendingFreshRecordingAutoZoomPath: string | null = null;
// Set when the take joined a project that already had footage (Scenes). Then "already
// zoomed" means zooms on THIS take's clips, not on the document, and the zooms are written
// without an undo step of their own: the take's placement is that step, so one Ctrl+Z takes
// the take and its zooms off together.
let pendingFreshRecordingAutoZoomJoined = false;
let appliedFreshRecordingAutoZoomProjectId: string | null = null;
let freshRecordingAutoZoomSaveChain: Promise<void> = Promise.resolve();

// Kept only for the HUD hand-off, never for ordinary media imports or reopened
// projects. Metadata may arrive after importPendingRecording has returned.
let pendingCompletion: {
	session: RecordingSession;
	projectId: string | null;
	seeding: boolean;
} | null = null;

export function isSeedingNativeRecording(document: AxcutDocument | null, assetId: string): boolean {
	const pending = pendingCompletion;
	return (
		pending?.seeding === true &&
		pending.session.screenDurationMs !== undefined &&
		document !== null &&
		document.project.id === pending.projectId &&
		document.assets.some(
			(asset) => asset.id === assetId && asset.originalPath === pending.session.screenVideoPath,
		)
	);
}

async function reportReadyRecording(): Promise<void> {
	const pending = pendingCompletion;
	const api = window.electronAPI;
	if (!pending || !api?.reportRecordingOutcome) return;
	if ((await waitForDocumentSaves()) === "timeout") return;
	const state = useProjectStore.getState();
	const document = state.document;
	if (!document || state.dirty || document.project.id !== pending.projectId) return;
	const asset = document.assets.find(
		(asset) => asset.originalPath === pending.session.screenVideoPath,
	);
	if (
		!asset?.durationSec ||
		!document.timeline.clips.some((clip) => clip.assetId === asset.id) ||
		document.timeline.clips.some((clip) => clipAwaitsProbedDuration(clip, asset.id)) ||
		pendingFreshRecordingAutoZoom
	)
		return;
	try {
		await api.reportRecordingOutcome({
			recordingId: pending.session.createdAt,
			status: "ready",
			projectId: document.project.id,
		});
		if (pendingCompletion === pending) pendingCompletion = null;
	} catch (error) {
		console.warn("[recording] could not report saved project:", error);
	}
}

export function markFreshRecordingAutoZoomPending(
	assetPath: string,
	options: { joined?: boolean } = {},
): void {
	pendingFreshRecordingAutoZoom = true;
	pendingFreshRecordingAutoZoomPath = assetPath;
	pendingFreshRecordingAutoZoomJoined = options.joined === true;
	appliedFreshRecordingAutoZoomProjectId = null;
}

function clearFreshRecordingAutoZoomPending(): void {
	pendingFreshRecordingAutoZoom = false;
	pendingFreshRecordingAutoZoomPath = null;
	pendingFreshRecordingAutoZoomJoined = false;
}

export function consumeFreshRecordingAutoZoomPending(): boolean {
	const was = pendingFreshRecordingAutoZoom;
	clearFreshRecordingAutoZoomPending();
	appliedFreshRecordingAutoZoomProjectId = null;
	freshRecordingAutoZoomSaveChain = Promise.resolve();
	return was;
}

export type ApplyFreshRecordingAutoZoomsDeps = {
	enabled?: boolean;
	getTelemetry?: (videoPath: string) => Promise<CursorTelemetryPoint[] | null | undefined>;
	createId?: (prefix: string) => string;
	/** Deadline for this path's own write. Tests use a short one. */
	saveTimeoutMs?: number;
	/** Deadline for waiting on writes somebody else started. Tests shorten it. */
	waitTimeoutMs?: number;
	/** Deadline for the auto-zoom preference read. Tests shorten it. */
	prefsTimeoutMs?: number;
};

/**
 * The user's standing answer, read fresh rather than cached: the toggle lives in the
 * editor's rec panel and the HUD publishes prefs changes across windows, so the value
 * can change between one take and the next within a single renderer.
 *
 * An unreachable or throwing bridge reads as ON, which is what every installation did
 * before the preference existed — a failed IPC call must not silently turn a feature off.
 *
 * Bounded for the same reason the write below is: this runs inside
 * `freshRecordingAutoZoomSaveChain`, which `runLoadedMetadataWrite` awaits, so a main
 * process that accepts the invoke and never answers would hold that queue slot — and
 * every metadata write behind it — for the life of the renderer. `invoke` rejects on a
 * throwing handler but never on a silent one, so the `catch` above cannot cover this.
 * A deadline that expires says only "no answer yet", which reads as ON like every other
 * unreadable answer.
 */
async function readAutoZoomPref(timeoutMs = DOCUMENT_SAVES_WAIT_TIMEOUT_MS): Promise<boolean> {
	try {
		const read = (async () => {
			const prefs = await window.electronAPI?.getRecordingPrefs?.();
			return prefs?.autoZoomEnabled !== false;
		})();
		const settled = await saveWithDeadline(read, timeoutMs);
		return settled === "timeout" ? true : settled;
	} catch {
		return true;
	}
}

function isPendingFreshRecordingAsset(asset: { originalPath?: string | null }): boolean {
	return asset.originalPath === pendingFreshRecordingAutoZoomPath;
}

function pendingFreshRecordingAsset(document: AxcutDocument) {
	return document.assets.find(isPendingFreshRecordingAsset);
}

/**
 * Whether the pending take's real length has landed yet.
 *
 * Not just `asset.durationSec != null`. A recording whose container reports no
 * duration (MediaRecorder WebM, until the EBML fix) still gets the placeholder
 * written to that field, because the timeline layer clamps every interval it
 * builds against `primaryAssetDuration` and would otherwise drop every clip. So
 * the asset says "60" for a take nothing has measured, and the clips are what
 * distinguish the two: one still sitting at the placeholder length is waiting.
 *
 * The cost is a take of exactly 60.000 s never being auto-zoomed. That is the
 * same ambiguity `applyProbedDuration` already lives with, and it is a far
 * smaller price than suggesting zooms against a length nothing measured.
 */
function hasProbedDurationForPendingAsset(document: AxcutDocument): boolean {
	const asset = pendingFreshRecordingAsset(document);
	if (
		asset == null ||
		asset.durationSec == null ||
		!Number.isFinite(asset.durationSec) ||
		asset.durationSec <= 0
	) {
		return false;
	}
	return !document.timeline.clips.some((clip) => clipAwaitsProbedDuration(clip, asset.id));
}

/** Whether the pending take already has zooms: any zoom in a project of its own, only zooms
 *  on its clips once it joined a project with other takes. */
function pendingTakeIsZoomed(document: AxcutDocument): boolean {
	if (!pendingFreshRecordingAutoZoomJoined) return (document.zoomRanges?.length ?? 0) > 0;
	const asset = pendingFreshRecordingAsset(document);
	return asset ? zoomsOnAsset(document, asset.id) > 0 : false;
}

function canApplyFreshRecordingAutoZooms(document: AxcutDocument): boolean {
	if (!pendingFreshRecordingAutoZoom) return false;
	if (appliedFreshRecordingAutoZoomProjectId === document.project.id) return false;
	if (pendingTakeIsZoomed(document)) return false;
	if ((document.timeline?.clips?.length ?? 0) === 0) return false;
	if (!hasProbedDurationForPendingAsset(document)) return false;
	// The take must be on the timeline. A project it is joining (Scenes) already has other
	// clips, so a pass run before the take is placed (a `loadedmetadata` from an earlier take)
	// would find no click on it and spend the hand-off.
	const asset = pendingFreshRecordingAsset(document);
	return asset !== undefined && document.timeline.clips.some((clip) => clip.assetId === asset.id);
}

/** Zooms are on the document already -- the wand ran, or a redo brought them back.
 *  The take is decorated, so the hand-off is spent for this project. */
function markDecoratedIfZoomed(document: AxcutDocument): boolean {
	if (!pendingTakeIsZoomed(document)) return false;
	clearFreshRecordingAutoZoomPending();
	appliedFreshRecordingAutoZoomProjectId = document.project.id;
	return true;
}

function liveDocument(fallback: AxcutDocument): AxcutDocument {
	return useProjectStore.getState().document ?? fallback;
}

export async function applyPendingFreshRecordingAutoZooms(
	document: AxcutDocument,
	deps: ApplyFreshRecordingAutoZoomsDeps = {},
): Promise<AxcutDocument> {
	if (!pendingFreshRecordingAutoZoom) return document;
	if (appliedFreshRecordingAutoZoomProjectId === document.project.id) {
		clearFreshRecordingAutoZoomPending();
		return document;
	}
	const enabled = deps.enabled ?? (await readAutoZoomPref(deps.prefsTimeoutMs));
	const start = liveDocument(document);
	// The read yields. A project opened meanwhile is not this take's to decorate, and
	// not the place to spend its hand-off either: the pass that comes back with it will.
	if (start.project.id !== document.project.id) return start;
	if (!enabled) {
		clearFreshRecordingAutoZoomPending();
		return start;
	}
	if (markDecoratedIfZoomed(start)) return start;
	if (!canApplyFreshRecordingAutoZooms(start)) return start;

	const inner =
		deps.getTelemetry ?? ((videoPath: string) => nativeBridgeClient.cursor.getTelemetry(videoPath));
	let telemetryFailed = false;
	const getTelemetry = async (videoPath: string) => {
		try {
			return await inner(videoPath);
		} catch {
			// An unreadable sidecar is NOT the same answer as an empty one: it says
			// nothing about whether this take has a click, so pending survives it and a
			// later `loadedmetadata` for the same take gets another go.
			telemetryFailed = true;
			return [];
		}
	};
	// The wand's own collect path, scoped to the take this hand-off is about: read the
	// document, collect, and collect again if the clips moved while the telemetry was
	// being read. Sharing it is the point -- the suggestions carry TIMELINE spans and
	// `appendAutoZoomSuggestions` anchors them against whatever the store holds at write
	// time, so the two callers must agree on when a collected set has gone stale.
	//
	// The reader re-runs every guard, so a project switch, a wand run or a delete
	// landing during the wait ends the pass exactly where the retry would have started.
	const collected = await collectAutoZoomSuggestionsForLatestDocument(
		() => {
			const live = liveDocument(start);
			if (live.project.id !== start.project.id) return null;
			if (markDecoratedIfZoomed(live)) return null;
			return canApplyFreshRecordingAutoZooms(live) ? live : null;
		},
		getTelemetry,
		isPendingFreshRecordingAsset,
	);
	if (!collected) return liveDocument(start);
	if (collected.suggestions.length === 0) {
		// A real answer, not a race: the stop handler awaits `writePendingCursorTelemetry`
		// BEFORE it publishes the session, so by the time the editor can import the take
		// its sidecar is on disk. An empty read therefore means this take has no click to
		// zoom, and no amount of retrying changes that -- consume the hand-off rather than
		// leaving it armed for the next document loaded in this window.
		if (!telemetryFailed) clearFreshRecordingAutoZoomPending();
		return collected.document;
	}
	return appendAutoZoomSuggestions(
		collected.document,
		collected.suggestions,
		deps.createId ?? createId,
	);
}

export async function maybeSaveFreshRecordingAutoZooms(
	document: AxcutDocument,
	deps: ApplyFreshRecordingAutoZoomsDeps = {},
): Promise<boolean> {
	/** `"contended"`: a user write landed on the snapshot this attempt built from, so
	 *  it decided nothing and is worth repeating against the settled document. */
	const writeFreshRecordingAutoZooms = async (): Promise<boolean | "contended"> => {
		try {
			// A wait that times out has told us nothing about what is on disk, so the
			// only safe move is to abandon this attempt with pending still set, and let
			// a later `loadedmetadata` for this take rebase onto whatever the stuck save
			// eventually leaves.
			if ((await waitForDocumentSaves(deps.waitTimeoutMs)) === "timeout") return false;
			const latest = liveDocument(document);
			const next = await applyPendingFreshRecordingAutoZooms(latest, deps);
			if ((await waitForDocumentSaves(deps.waitTimeoutMs)) === "timeout") return false;
			const current = liveDocument(document);
			if (current.project.id !== latest.project.id) return false;
			if (pendingTakeIsZoomed(current)) {
				appliedFreshRecordingAutoZoomProjectId = current.project.id;
				clearFreshRecordingAutoZoomPending();
				return false;
			}
			// Contention means start over, not rebase. If the document moved while the
			// suggestion pass ran, this attempt is working from a snapshot that is
			// already history — writing `next` over the newer one would take the user's
			// edit with it. Drop it and let the repeat below re-collect from scratch,
			// after `waitForDocumentSaves` has seen that writer finish.
			if (current !== latest) return "contended";
			// Nothing to write: the pass returned the document it was given, because a
			// guard refused it or the take has no click.
			if (next === latest) return false;
			// A take that joined a project rides on the undo step that placed it. Read before
			// the write: a clear during it must not change which history it gets.
			const joined = pendingFreshRecordingAutoZoomJoined;
			const saved = await saveWithDeadline(
				joined
					? useProjectStore.getState().saveDocument(next, { history: false })
					: useProjectStore.getState().saveDocument(next, { history: true }),
				deps.saveTimeoutMs ?? DOCUMENT_SAVES_WAIT_TIMEOUT_MS,
			);
			// The write never answered. Keep pending and let go of the chain, so nothing
			// queues behind a promise that is not coming back.
			if (saved === "timeout") return false;
			// A trim (or any other edit) can start after this save was submitted and
			// still be in flight when it returns: `waitForDocumentSaves` before the
			// write only sees saves that have already begun. Wait again, then look at
			// the store — if that later write landed on the unzoomed snapshot, keep
			// pending. A timeout here says the same thing for a different reason: we
			// cannot tell what landed, so do not clear pending.
			if ((await waitForDocumentSaves(deps.waitTimeoutMs)) === "timeout") return saved;
			const stored = useProjectStore.getState().document;
			if (saved && stored && pendingTakeIsZoomed(stored)) {
				appliedFreshRecordingAutoZoomProjectId = stored.project.id;
				clearFreshRecordingAutoZoomPending();
			}
			return saved;
		} catch (error) {
			// `saveDocument` reports failure by returning false, so anything thrown
			// here came from the suggestion pass or a bridge call. Pending stays set and
			// the path goes quiet — log it, or it is invisible.
			console.warn("[recording] fresh-recording auto-zoom write failed:", error);
			return false;
		}
	};
	// One repeat, not a loop: a user who keeps editing through the telemetry wait keeps
	// invalidating the attempt, and the honest answer there is the wand, not spinning.
	const attemptFreshRecordingAutoZooms = async (): Promise<boolean> => {
		const first = await writeFreshRecordingAutoZooms();
		if (first !== "contended") return first;
		const second = await writeFreshRecordingAutoZooms();
		return second === "contended" ? false : second;
	};
	const done = freshRecordingAutoZoomSaveChain.then(
		attemptFreshRecordingAutoZooms,
		attemptFreshRecordingAutoZooms,
	);
	freshRecordingAutoZoomSaveChain = done.then(
		() => undefined,
		() => undefined,
	);
	return done.then(async (saved) => {
		await reportReadyRecording();
		return saved;
	});
}

/** Where an imported take ended up. */
export type ImportedTake = "new-project" | TakePlacement;

/**
 * The project a take recorded from an open project belongs to (Scenes), loaded and on screen,
 * or null when it should open as a new project: no target, or the target project is gone.
 */
async function openTakeTargetProject(target: ReturnType<typeof normalizeTakeTarget>) {
	if (!target) return null;
	const store = useProjectStore.getState();
	try {
		if (store.projectId !== target.projectId || !store.document) {
			await store.loadProject(target.projectId);
		}
	} catch (error) {
		console.warn("[recording] the take's project could not be opened, starting a new one:", error);
		return null;
	}
	const document = useProjectStore.getState().document;
	return document?.project.id === target.projectId ? target : null;
}

/** How long a placed take waits for what "Smooth joins" reads (cursor sidecar, and the audio
 *  decode when there is no transcript yet) before it is saved unsmoothed. */
export const TAKE_JOIN_SIGNALS_TIMEOUT_MS = 5000;

/**
 * What "Smooth joins automatically" needs to smooth the joins of a take about to be placed:
 * the signals of the take and of the clips it will sit between. Read BEFORE the import reads
 * the document it saves, so the wait never widens that read-modify-write. Null when the
 * option is off, the take's length is not known yet (a placeholder clip has no real tail),
 * or the signals do not arrive in time: the take is then placed as it is, never held up.
 */
export async function collectTakeJoinSignals(
	document: AxcutDocument,
	target: Parameters<typeof placeTake>[1],
	clip: TakeClip,
	timeoutMs = TAKE_JOIN_SIGNALS_TIMEOUT_MS,
): Promise<ReadonlyMap<string, IdleSignals> | null> {
	if (!isAutoSmoothJoinsEnabled()) return null;
	try {
		const placed = placeTake(document, target, clip).document;
		const clips = placed.timeline.clips;
		const index = clips.findIndex((c) => c.id === clip.id);
		if (index < 0) return null;
		const assetIds = new Set(
			[clips[index - 1], clips[index], clips[index + 1]]
				.filter((c) => c !== undefined)
				.map((c) => c.assetId),
		);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const deadline = new Promise<null>((resolve) => {
			timer = setTimeout(() => resolve(null), timeoutMs);
		});
		try {
			return await Promise.race([collectJoinSignals(placed, assetIds), deadline]);
		} finally {
			clearTimeout(timer);
		}
	} catch (error) {
		console.warn("[recording] could not read the take for smooth joins:", error);
		return null;
	}
}

/** The placed take with the joins on either side of it smoothed, or the document unchanged. */
export function smoothPlacedTake(
	document: AxcutDocument,
	clipId: string,
	signals: ReadonlyMap<string, IdleSignals> | null,
): AxcutDocument {
	if (!signals) return document;
	try {
		return smoothJoinsAround(document, clipId, {
			signalsByAssetId: signals,
			cardClipIds: brandCardClipIds(document),
		}).document;
	} catch (error) {
		console.warn("[recording] smooth joins failed; the take is placed as recorded:", error);
		return document;
	}
}

/**
 * Imports the recording the HUD handed over, and consumes the hand-off so it is imported
 * exactly once. Into a new project, or, when the editor left a take target before recording
 * (Scenes), into that project: appended before its end card, or in place of one clip.
 *
 * Returns false when there is nothing pending — the caller then falls back to
 * reopening the most recent project. Throws if the import itself fails, leaving
 * the session in place so a later mount can retry it.
 */
export async function importPendingRecording(
	/**
	 * Called once the import succeeded, with why the take ended before it was
	 * stopped when it did. The HUD that ran the stop closes as the editor opens, so
	 * the editor is the only window left to say it.
	 */
	onWarning?: (message: string) => void,
	/** Called once the take is on a timeline, with where it went. */
	onImported?: (where: ImportedTake) => void,
): Promise<boolean> {
	const api = window.electronAPI;
	if (!api) return false;

	// Read once, cleared whatever happens next: with no take waiting the user came back without
	// one, and a target left behind would send some later, unrelated take into this project.
	const rawTarget = await api.getTakeTarget?.().catch(() => null);
	const result = await api.getCurrentRecordingSession();
	await api.clearTakeTarget?.().catch(() => undefined);
	const screenPath = result.success ? result.session?.screenVideoPath : undefined;
	if (!screenPath) return false;
	const pending: typeof pendingCompletion = result.session
		? { session: result.session, projectId: null, seeding: true }
		: null;
	pendingCompletion = pending;
	try {
		const cursorCaptureMode = result.success ? result.session?.cursorCaptureMode : undefined;
		const warning = result.success ? result.warning : undefined;
		const screenDurationMs = result.session?.screenDurationMs;

		const label = screenPath.split(/[\\/]/).pop() || "Recording";
		const target = await openTakeTargetProject(normalizeTakeTarget(rawTarget));
		const projectId = target
			? target.projectId
			: (await useProjectStore.getState().createProject(`Recording ${new Date().toLocaleString()}`))
					.project.id;
		if (pending) pending.projectId = projectId;
		const { addAsset } = useProjectStore.getState();
		// A native take already carries its duration. Waiting for the browser to
		// probe it again delays the first clip on a cold editor launch.
		const imported =
			screenDurationMs === undefined
				? await addAsset(screenPath, label)
				: await addAsset(screenPath, label, { skipDurationProbe: true });
		// Mark before the video element can fire `loadedmetadata`. The asset path is
		// already on the document; waiting until the 60s seed finished let the first
		// metadata pass consume nothing and the second never arrive.
		//
		// Except for a system-cursor take, which writes no `.cursor.json` at all: the
		// toggle stays on in prefs (it is only disabled in the UI while that mode is
		// picked), so without this the flag is set for a recording that can never produce
		// a click. What governs is the mode THIS take was recorded in, not the current
		// preference.
		if (cursorCaptureMode !== "system") {
			markFreshRecordingAutoZoomPending(screenPath, { joined: target !== null });
		}
		// The take's blank padding (a macOS window in a full-screen Space), cropped away from the
		// start so framing, zooms and the cursor only see the content. Asked now, in parallel
		// with what follows; a native take answers from its capture sidecar at once.
		const contentCrop = isAutoContentCropEnabled()
			? readRecordingContentCrop(
					screenPath,
					screenDurationMs === undefined ? undefined : screenDurationMs / 1000,
				)
			: Promise.resolve(null);
		// Consumed: the recording now lives in a project. Cleared here rather than
		// after the timeline seed below so a failure down there can't hand the same
		// recording to the next editor window.
		await api.setCurrentRecordingSession(null);

		// Smooth joins (Scenes): read what the joins need now, before the document below.
		const clipId = createId("clip");
		const nativeDurationSec = screenDurationMs === undefined ? undefined : screenDurationMs / 1000;
		let joinSignals: ReadonlyMap<string, IdleSignals> | null = null;
		const before = useProjectStore.getState().document;
		const beforeAsset = before?.assets.find((item) => item.id === imported?.id);
		const knownDurationSec = beforeAsset?.durationSec || nativeDurationSec;
		if (target && before && beforeAsset && knownDurationSec) {
			const withKnownDuration = {
				...before,
				assets: before.assets.map((item) =>
					item.id === beforeAsset.id ? { ...item, durationSec: knownDurationSec } : item,
				),
			};
			joinSignals = await collectTakeJoinSignals(withKnownDuration, target, {
				id: clipId,
				assetId: beforeAsset.id,
				sourceStartSec: 0,
				sourceEndSec: knownDurationSec,
				origin: "system",
				reason: "Recorded take",
			});
		}

		const cropRegion = await contentCrop;
		const { document: doc, saveDocument } = useProjectStore.getState();
		const asset = doc?.assets.find((item) => item.id === imported?.id);
		const canPlace =
			doc?.project.id === projectId &&
			asset !== undefined &&
			(target !== null || doc.timeline.clips.length === 0);
		// A take meant for a project says where it went only once it is on that timeline: one
		// left in the project's media (a switch or an edit got there first) was not "added".
		let where: ImportedTake | null = target ? null : "new-project";
		if (doc && asset && canPlace) {
			const durationSec = asset.durationSec || nativeDurationSec;
			const withDuration =
				durationSec === undefined || asset.durationSec === durationSec
					? doc
					: {
							...doc,
							assets: doc.assets.map((item) =>
								item.id === asset.id ? { ...item, durationSec } : item,
							),
						};
			// Insert a provisional clip even if the browser did not report a duration.
			// Later metadata can size it without turning the automatic import into an undo step.
			const clip = {
				id: clipId,
				assetId: asset.id,
				sourceStartSec: 0,
				sourceEndSec: durationSec ?? PLACEHOLDER_DURATION_SEC,
				origin: "system" as const,
				reason: target ? "Recorded take" : "Auto-imported recording",
				...(cropRegion ? { cropRegion } : {}),
			};
			let saved: boolean;
			if (target) {
				// A take added to a project with footage is the user's own edit, asked for in Record
				// mode: one undo step takes it off again (its media stays in the project).
				// The take's own auto zooms ride on this step too (`pendingFreshRecordingAutoZoomJoined`),
				// and so does smoothing its joins: still one Ctrl+Z for the whole take.
				const placed = placeTake(withDuration, target, clip);
				const smoothed =
					durationSec === undefined
						? placed.document
						: smoothPlacedTake(placed.document, clip.id, joinSignals);
				saved = await saveDocument(smoothed, { history: true, protectLiveEdits: true });
				if (saved) where = placed.placement;
			} else {
				const seeded = insertAssetClip(withDuration, 0, clip);
				saved = await saveDocument(seeded, { history: false, protectLiveEdits: true });
			}
			// A save superseded by an edit or project switch also returns false.
			if (!saved && useProjectStore.getState().document === doc) {
				throw new Error("Failed to save the recording timeline");
			}
		}
		if (pending) pending.seeding = false;
		const latest = useProjectStore.getState().document;
		if (latest) {
			await maybeSaveFreshRecordingAutoZooms(latest);
		}
		if (where) onImported?.(where);
		if (warning) {
			onWarning?.(warning);
		}
		return true;
	} catch (error) {
		if (pendingCompletion === pending) pendingCompletion = null;
		if (pending) {
			await api
				.reportRecordingOutcome?.({
					recordingId: pending.session.createdAt,
					status: "failed",
					message: `The recording's project could not be prepared: ${String(error)}`,
				})
				.catch(() => undefined);
		}
		throw error;
	}
}
