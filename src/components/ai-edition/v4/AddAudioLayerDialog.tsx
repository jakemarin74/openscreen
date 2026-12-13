// Voiceover dialog: record a narration take against the timeline, live from the
// microphone (MediaRecorder → webm/opus, written to the recordings dir by the
// main process), or import a file if the user already has one.
//
// Music and other imports do NOT come through here — they are a plain file
// import on the timeline toolbar (`tl.addAudio`). Recording is the only audio
// gesture that needs a dialog, because it has a live state to show.
//
// The dialog resolves the AUDIO ASSET and its duration, then reports back via
// `onComplete` — placing the track on the timeline (span, anchor, inspector
// selection) is the caller's job, exactly like the other add* flows.
//
// "Record face + voice" is the same take with the camera on: one getUserMedia for the
// camera and microphone chosen in Device settings, split into a voice recorder (the very
// path a plain voiceover takes) and a camera recorder started in the same tick, paused and
// stopped with it. The camera file is saved beside the recordings and handed to the caller
// with the voice, which puts the face in the webcam bubble (`applyFaceTake`).

import { Mic, Pause, Play, StopCircle, Upload, Video } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { toFileUrl } from "@/components/video-editor/projectPersistence";
import { useScopedT } from "@/contexts/I18nContext";
import { webcamVideoConstraints } from "@/hooks/webcamCaptureTarget";
import type { AxcutAsset } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { probeAudioDuration } from "@/lib/ai-edition/timeline/duration";
import styles from "./EditorShellV4.module.css";

const RECORDER_MIME_PREFERENCES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];

function pickRecorderMimeType(): string {
	if (typeof MediaRecorder === "undefined") return "";
	for (const mime of RECORDER_MIME_PREFERENCES) {
		if (MediaRecorder.isTypeSupported(mime)) return mime;
	}
	return "";
}

const CAMERA_MIME_PREFERENCES = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
/** Plenty for a face in a corner bubble, and a 2-minute take stays near 60 MB. */
const CAMERA_BITS_PER_SECOND = 4_000_000;

function pickCameraMimeType(): string {
	if (typeof MediaRecorder === "undefined") return "";
	for (const mime of CAMERA_MIME_PREFERENCES) {
		if (MediaRecorder.isTypeSupported(mime)) return mime;
	}
	return "";
}

export type VoiceoverMode = "voice" | "face";

/** What a face take adds to the voice: the camera file and the user's mute choice. */
export interface FaceTakeOutput {
	cameraPath: string;
	width?: number;
	height?: number;
	muteOriginal: boolean;
}

/** Why the camera could not be opened, as a message key; null when it could. */
type CameraOpen = { stream: MediaStream } | { error: "noCamera" | "cameraDenied" };

/**
 * The camera and microphone chosen in Device settings, opened together. A saved device that
 * is gone falls back to the default one rather than failing the take.
 */
async function openFaceStream(): Promise<CameraOpen> {
	const devices = await navigator.mediaDevices.enumerateDevices?.().catch(() => []);
	if (devices && devices.length > 0 && !devices.some((d) => d.kind === "videoinput")) {
		return { error: "noCamera" };
	}
	const prefs = await window.electronAPI?.getRecordingPrefs?.().catch(() => null);
	const camId = prefs?.camDeviceId ?? undefined;
	const micId = prefs?.micDeviceId ?? undefined;
	const audio = (deviceId: string | undefined): MediaTrackConstraints => ({
		...(deviceId ? { deviceId: { exact: deviceId } } : {}),
		echoCancellation: true,
		noiseSuppression: true,
	});
	try {
		return {
			stream: await navigator.mediaDevices.getUserMedia({
				video: webcamVideoConstraints(camId),
				audio: audio(micId),
			}),
		};
	} catch (error) {
		const name = error instanceof DOMException ? error.name : "";
		if (name === "NotAllowedError" || name === "SecurityError") return { error: "cameraDenied" };
		if (!camId && !micId) return { error: "noCamera" };
	}
	try {
		return {
			stream: await navigator.mediaDevices.getUserMedia({
				video: webcamVideoConstraints(undefined),
				audio: audio(undefined),
			}),
		};
	} catch (error) {
		const name = error instanceof DOMException ? error.name : "";
		return { error: name === "NotAllowedError" ? "cameraDenied" : "noCamera" };
	}
}

/** Reuse an already-imported asset over importing the same file twice. */
function findExistingAsset(path: string): AxcutAsset | null {
	const doc = useProjectStore.getState().document;
	if (!doc) return null;
	return (
		doc.assets.find((a) => a.kind === "audio" && a.originalPath === path) ??
		doc.assets.find((a) => a.originalPath === path) ??
		null
	);
}

export function AddAudioLayerDialog({
	open,
	/** Timeline length in seconds — recording stops by itself when reached. */
	maxDurationSec,
	onClose,
	onComplete,
	checkFaceTake,
	onRecordingStart,
	onRecordingStop,
	onRecordingPause,
	onRecordingResume,
}: {
	open: boolean;
	maxDurationSec: number;
	onClose: () => void;
	/** `face` is set for a "Record face + voice" take, and only then. */
	onComplete: (assetId: string, durationSec: number, face?: FaceTakeOutput) => void;
	/** Before a face take opens the camera: a message saying why it cannot start here, or
	 *  null. Without it the face option is not offered. */
	checkFaceTake?: () => string | null;
	onRecordingStart: (mode?: VoiceoverMode) => void | Promise<void>;
	onRecordingStop: () => void;
	onRecordingPause: () => void;
	onRecordingResume: () => void | boolean | Promise<void | boolean>;
}) {
	const t = useScopedT("timeline");
	const tc = useScopedT("common");
	const [busy, setBusy] = useState(false);
	const [resuming, setResuming] = useState(false);
	const [recording, setRecording] = useState(false);
	const [paused, setPaused] = useState(false);
	const [elapsedSec, setElapsedSec] = useState(0);
	const recorderRef = useRef<MediaRecorder | null>(null);
	// The face take's camera half. Null for a plain voiceover.
	const cameraRecorderRef = useRef<MediaRecorder | null>(null);
	const cameraBlobRef = useRef<Promise<Blob> | null>(null);
	const cameraSizeRef = useRef<{ width?: number; height?: number }>({});
	const [mode, setMode] = useState<VoiceoverMode>("voice");
	const modeRef = useRef<VoiceoverMode>("voice");
	const [muteOriginal, setMuteOriginal] = useState(true);
	const muteOriginalRef = useRef(true);
	muteOriginalRef.current = muteOriginal;
	const [previewStream, setPreviewStream] = useState<MediaStream | null>(null);
	const previewRef = useRef<HTMLVideoElement | null>(null);
	const streamRef = useRef<MediaStream | null>(null);
	const chunksRef = useRef<Blob[]>([]);
	const startedAtRef = useRef<number | null>(null);
	const activeDurationMsRef = useRef(0);
	const resumingRef = useRef(false);
	const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
	// Set when the user cancels (closes the dialog mid-take) — the stop handler
	// then discards the blob instead of importing it as a layer.
	const discardRef = useRef(false);
	// Read by the Escape handler, which must not re-subscribe every time the
	// elapsed-time state ticks.
	const recordingRef = useRef(false);
	/** Return accumulated active time plus the current segment, excluding pauses. */
	const elapsed = useCallback(() => {
		const liveMs = startedAtRef.current === null ? 0 : performance.now() - startedAtRef.current;
		return (activeDurationMsRef.current + liveMs) / 1000;
	}, []);
	/** Commit the current segment once and freeze the effective recording clock. */
	const freezeClock = useCallback(() => {
		if (startedAtRef.current !== null) {
			activeDurationMsRef.current += performance.now() - startedAtRef.current;
			startedAtRef.current = null;
		}
		return activeDurationMsRef.current / 1000;
	}, []);

	// Reset whenever the dialog opens again — a cancelled recording must not
	// leak its stream or timer into the next session.
	useEffect(() => {
		if (open) {
			setBusy(false);
			setResuming(false);
			setRecording(false);
			setPaused(false);
			resumingRef.current = false;
			recordingRef.current = false;
			setElapsedSec(0);
			setMode("voice");
			modeRef.current = "voice";
			setPreviewStream(null);
		}
		return () => {
			if (timerRef.current) clearInterval(timerRef.current);
			timerRef.current = null;
			// Stop the RECORDER, not just the stream. Tearing the dialog down
			// mid-take (a project close, a shell unmount) used to drop the take on
			// the floor: `onstop` never fired, so the blob was never flushed and
			// `onRecordingStop` never ran — leaving the video element playing.
			// Discard rather than import: nobody is left to place the layer.
			const recorder = recorderRef.current;
			if (recorder && recorder.state !== "inactive") {
				discardRef.current = true;
				try {
					recorder.stop();
				} catch {
					// already torn down by the browser
				}
			}
			const camera = cameraRecorderRef.current;
			if (camera && camera.state !== "inactive") {
				try {
					camera.stop();
				} catch {
					// already torn down by the browser
				}
			}
			for (const track of streamRef.current?.getTracks() ?? []) track.stop();
			streamRef.current = null;
			recorderRef.current = null;
			cameraRecorderRef.current = null;
		};
	}, [open]);

	/** Stop capture and release its stream; the recorder's stop handler owns saving. */
	const stopRecording = useCallback(() => {
		resumingRef.current = false;
		setResuming(false);
		if (timerRef.current) {
			clearInterval(timerRef.current);
			timerRef.current = null;
		}
		const recorder = recorderRef.current;
		// `recorder.onstop` (registered at start) owns the save path.
		// The camera first, so its last chunk is in before the voice's stop handler waits on it.
		const camera = cameraRecorderRef.current;
		if (camera && camera.state !== "inactive") camera.stop();
		if (recorder && recorder.state !== "inactive") {
			freezeClock();
			recorder.stop();
		}
		for (const track of streamRef.current?.getTracks() ?? []) track.stop();
		streamRef.current = null;
		setPreviewStream(null);
	}, [freezeClock]);

	/** Pause the recorder and clock, then ask the shell to freeze the picture. */
	const pauseRecording = useCallback(() => {
		const recorder = recorderRef.current;
		if (!recorder || recorder.state !== "recording" || resumingRef.current) return;
		recorder.pause();
		const camera = cameraRecorderRef.current;
		if (camera?.state === "recording") camera.pause();
		setElapsedSec(freezeClock());
		setPaused(true);
		onRecordingPause();
	}, [freezeClock, onRecordingPause]);

	/** Resume audio after playback is ready, retaining pause on failure or cancellation. */
	const resumeRecording = useCallback(async () => {
		const recorder = recorderRef.current;
		if (!recorder || recorder.state !== "paused" || resumingRef.current) return;
		resumingRef.current = true;
		setResuming(true);
		try {
			// As on the first start, the picture must be playing before audio resumes.
			const canResume = await onRecordingResume();
			// Stop, cancel or teardown may have won while play() was pending.
			if (recorderRef.current !== recorder || recorder.state !== "paused") return;
			if (canResume === false) {
				stopRecording();
				return;
			}
			recorder.resume();
			const camera = cameraRecorderRef.current;
			if (camera?.state === "paused") camera.resume();
			startedAtRef.current = performance.now();
			setPaused(false);
		} catch {
			if (recorderRef.current === recorder && recorder.state === "paused") {
				onRecordingPause();
				toast.error(t("audio.recordingUnavailable"));
			}
		} finally {
			if (recorderRef.current === recorder) {
				resumingRef.current = false;
				setResuming(false);
			}
		}
	}, [onRecordingPause, onRecordingResume, stopRecording, t]);

	const cancelRecording = useCallback(() => {
		discardRef.current = true;
		stopRecording();
		onRecordingStop();
		setRecording(false);
		recordingRef.current = false;
		setElapsedSec(0);
	}, [stopRecording, onRecordingStop]);

	const finishWithPath = useCallback(
		async (path: string, durationSec: number, face?: FaceTakeOutput) => {
			setBusy(true);
			try {
				const existing = findExistingAsset(path);
				// `addAudioAsset` files it as audio explicitly: a recorded voiceover
				// lands as `.webm`, the same extension as a screen recording, so
				// extension guessing would import it as a video asset.
				const asset = existing ?? (await useProjectStore.getState().addAudioAsset(path));
				if (!asset) {
					toast.error(t("audio.importFailed"));
					return;
				}
				if (face) onComplete(asset.id, durationSec, face);
				else onComplete(asset.id, durationSec);
			} catch (err) {
				toast.error(t("audio.importFailed"), {
					description: err instanceof Error ? err.message : String(err),
				});
			} finally {
				setBusy(false);
			}
		},
		[onComplete, t],
	);

	/** Acquire the microphone (and, for a face take, the camera) and create one recorder per
	 *  stream for the entire pauseable take. */
	const startRecording = useCallback(
		async (takeMode: VoiceoverMode = "voice") => {
			const saveRecordedVoiceover = window.electronAPI?.saveRecordedVoiceover;
			const saveRecordedFaceCamera = window.electronAPI?.saveRecordedFaceCamera;
			if (
				typeof navigator === "undefined" ||
				!navigator.mediaDevices?.getUserMedia ||
				!saveRecordedVoiceover ||
				(takeMode === "face" && !saveRecordedFaceCamera)
			) {
				toast.error(t("audio.recordingUnavailable"));
				return;
			}
			if (takeMode === "face") {
				const refusal = checkFaceTake?.() ?? null;
				if (refusal) {
					toast.error(refusal);
					return;
				}
			}
			try {
				const storage = await window.electronAPI?.checkRecordingStorage?.();
				if (storage && !storage.success) {
					toast.error(storage.error);
					return;
				}
				let stream: MediaStream;
				let voiceStream: MediaStream;
				if (takeMode === "face") {
					const opened = await openFaceStream();
					if ("error" in opened) {
						toast.error(t(`audio.face.${opened.error}`));
						return;
					}
					stream = opened.stream;
					if (stream.getAudioTracks().length === 0) {
						for (const track of stream.getTracks()) track.stop();
						toast.error(t("audio.micDenied"));
						return;
					}
					voiceStream = new MediaStream(stream.getAudioTracks());
				} else {
					stream = await navigator.mediaDevices.getUserMedia({
						audio: { echoCancellation: true, noiseSuppression: true },
					});
					voiceStream = stream;
				}
				streamRef.current = stream;
				const mimeType = pickRecorderMimeType();
				const recorder = mimeType
					? new MediaRecorder(voiceStream, { mimeType })
					: new MediaRecorder(voiceStream);
				recorderRef.current = recorder;
				let camera: MediaRecorder | null = null;
				if (takeMode === "face") {
					const videoTrack = stream.getVideoTracks()[0];
					const settings = videoTrack?.getSettings?.() ?? {};
					cameraSizeRef.current = { width: settings.width, height: settings.height };
					const cameraMime = pickCameraMimeType();
					const cameraStream = new MediaStream(stream.getVideoTracks());
					camera = new MediaRecorder(cameraStream, {
						...(cameraMime ? { mimeType: cameraMime } : {}),
						videoBitsPerSecond: CAMERA_BITS_PER_SECOND,
					});
					const cameraChunks: Blob[] = [];
					const cameraRecorder = camera;
					camera.ondataavailable = (event) => {
						if (event.data.size > 0) cameraChunks.push(event.data);
					};
					cameraBlobRef.current = new Promise<Blob>((resolve) => {
						cameraRecorder.onstop = () =>
							resolve(new Blob(cameraChunks, { type: cameraRecorder.mimeType || "video/webm" }));
					});
					setPreviewStream(stream);
				} else {
					cameraBlobRef.current = null;
				}
				cameraRecorderRef.current = camera;
				modeRef.current = takeMode;
				setMode(takeMode);
				resumingRef.current = false;
				chunksRef.current = [];
				recorder.ondataavailable = (event) => {
					if (event.data.size > 0) chunksRef.current.push(event.data);
				};
				recorder.onstop = () => {
					const blob = new Blob(chunksRef.current, {
						type: recorder.mimeType || "audio/webm",
					});
					const duration = freezeClock();
					const discarded = discardRef.current;
					discardRef.current = false;
					const cameraBlob = cameraBlobRef.current;
					cameraBlobRef.current = null;
					const cameraSize = cameraSizeRef.current;
					const muted = muteOriginalRef.current;
					setRecording(false);
					setPaused(false);
					setResuming(false);
					resumingRef.current = false;
					recordingRef.current = false;
					setElapsedSec(0);
					setPreviewStream(null);
					onRecordingStop();
					if (discarded) return;
					// A device can stay live while delivering no audio packets. Do not
					// send an empty take to disk or disguise it as an import failure.
					if (blob.size === 0) {
						toast.error(t("audio.emptyRecording"));
						return;
					}
					void (async () => {
						try {
							let face: FaceTakeOutput | undefined;
							if (cameraBlob && saveRecordedFaceCamera) {
								const video = await cameraBlob;
								if (video.size === 0) {
									toast.error(t("audio.face.emptyCamera"));
									return;
								}
								const savedCamera = await saveRecordedFaceCamera(
									await video.arrayBuffer(),
									Math.round(duration * 1000),
								);
								if (!savedCamera.success || !savedCamera.path) {
									toast.error(t("audio.saveFailed"));
									return;
								}
								face = { cameraPath: savedCamera.path, ...cameraSize, muteOriginal: muted };
							}
							const data = await blob.arrayBuffer();
							const saved = await saveRecordedVoiceover(data);
							if (!saved.success || !saved.path) {
								toast.error(t("audio.saveFailed"));
								return;
							}
							await finishWithPath(saved.path, duration, face);
						} catch (err) {
							toast.error(t("audio.saveFailed"), {
								description: err instanceof Error ? err.message : String(err),
							});
						}
					})();
				};
				try {
					await onRecordingStart(takeMode);
				} catch {
					for (const track of streamRef.current?.getTracks() ?? []) track.stop();
					streamRef.current = null;
					recorderRef.current = null;
					cameraRecorderRef.current = null;
					cameraBlobRef.current = null;
					setPreviewStream(null);
					onRecordingStop();
					toast.error(t("audio.recordingUnavailable"));
					return;
				}
				startedAtRef.current = performance.now();
				activeDurationMsRef.current = 0;
				discardRef.current = false;
				// Same tick, so the face and the voice start together.
				camera?.start(1000);
				recorder.start(250);
				setRecording(true);
				setPaused(false);
				recordingRef.current = true;
				setElapsedSec(0);
				timerRef.current = setInterval(() => {
					setElapsedSec(elapsed());
				}, 200);
			} catch {
				for (const track of streamRef.current?.getTracks() ?? []) track.stop();
				streamRef.current = null;
				setPreviewStream(null);
				toast.error(t(takeMode === "face" ? "audio.face.cameraDenied" : "audio.micDenied"));
			}
		},
		[checkFaceTake, elapsed, freezeClock, finishWithPath, onRecordingStart, onRecordingStop, t],
	);

	// The live camera, so the user can see they are in frame while narrating.
	useEffect(() => {
		const video = previewRef.current;
		if (!video) return;
		video.srcObject = previewStream;
		// A preview that cannot autoplay is only a preview: the take records either way.
		if (previewStream) void Promise.resolve(video.play()).catch(() => undefined);
	}, [previewStream]);

	// Stop by itself at the end of the timeline so a layer can never outlive
	// the video it was recorded over.
	useEffect(() => {
		if (!recording || !Number.isFinite(maxDurationSec) || maxDurationSec <= 0) return;
		if (elapsedSec >= maxDurationSec) {
			stopRecording();
			// `onRecordingStop` fires from the recorder's stop handler.
		}
	}, [recording, elapsedSec, maxDurationSec, stopRecording]);

	// Re-entrancy guard: the shell passes an inline `onComplete` and re-renders on
	// every playhead tick during playback, so a dialog left open while the video
	// plays re-creates this callback constantly. Without the guard a second click
	// (or any caller that fires on re-render) would stack `showOpenDialog` calls.
	const pickerOpenRef = useRef(false);

	const importFile = useCallback(async () => {
		if (pickerOpenRef.current) return;
		pickerOpenRef.current = true;
		try {
			const picker = await window.electronAPI?.openAudioFilePicker?.();
			if (!picker?.success || !picker.path) return;
			const url = toFileUrl(picker.path);
			// The probe needs the real duration to size the layer; when it fails the
			// caller falls back to the default span.
			const duration = (await probeAudioDuration(url)) ?? 0;
			await finishWithPath(picker.path, duration);
		} finally {
			pickerOpenRef.current = false;
		}
	}, [finishWithPath]);

	// Escape closes, the way it did when this was a modal — cancelling a take in
	// progress rather than saving a half-recorded one.
	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			if (recordingRef.current) cancelRecording();
			onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, cancelRecording, onClose]);

	if (!open) return null;

	const muteToggle = (
		<label className={styles.voiceoverBarCheck} title={t("audio.face.muteOriginalHint")}>
			<input
				type="checkbox"
				checked={muteOriginal}
				onChange={(event) => setMuteOriginal(event.target.checked)}
			/>
			{t("audio.face.muteOriginal")}
		</label>
	);

	return (
		// A toolbar, not a dialog: no backdrop, nothing dimmed, and the preview
		// keeps playing behind it. `aria-live` so a screen reader hears the take
		// start and stop without the focus trap a modal would impose.
		<div className={styles.voiceoverBar} role="group" aria-label={t("audio.addVoiceover")}>
			<span className={styles.voiceoverBarTitle}>
				<strong>{t("audio.addVoiceover")}</strong>
				<span>
					{recording
						? t(
								paused
									? "audio.pausedHint"
									: mode === "face"
										? "audio.face.recordingHint"
										: "audio.recordingHint",
							)
						: t("audio.subtitle")}
				</span>
			</span>
			{previewStream ? (
				<video
					ref={previewRef}
					className={styles.voiceoverBarPreview}
					muted
					playsInline
					aria-label={t("audio.face.preview")}
				/>
			) : null}
			{recording ? (
				<>
					<span className={styles.voiceoverBarLive} aria-live="polite">
						<span className={`${styles.voiceoverBarDot} ${paused ? "" : "animate-pulse"}`} />
						{t(paused ? "audio.paused" : "audio.recording")} {elapsedSec.toFixed(1)}s
					</span>
					<button
						type="button"
						onClick={paused ? () => void resumeRecording() : pauseRecording}
						disabled={busy || resuming}
						className={styles.voiceoverBarBtn}
					>
						{paused ? <Play size={16} /> : <Pause size={16} />}
						{t(paused ? "audio.resume" : "audio.pause")}
					</button>
					<button
						type="button"
						onClick={stopRecording}
						className={`${styles.voiceoverBarBtn} ${styles.voiceoverBarBtnDanger}`}
					>
						<StopCircle size={16} />
						{t("audio.stop")}
					</button>
					{mode === "face" ? muteToggle : null}
					<button
						type="button"
						onClick={() => {
							cancelRecording();
							onClose();
						}}
						className={styles.voiceoverBarBtn}
					>
						{tc("actions.cancel")}
					</button>
				</>
			) : (
				<>
					<button
						type="button"
						onClick={() => void startRecording()}
						className={styles.voiceoverBarBtn}
					>
						<Mic size={16} />
						{t("audio.record")}
					</button>
					{checkFaceTake ? (
						<>
							<button
								type="button"
								onClick={() => void startRecording("face")}
								className={styles.voiceoverBarBtn}
								title={t("audio.face.hint")}
							>
								<Video size={16} />
								{t("audio.face.record")}
							</button>
							{muteToggle}
						</>
					) : null}
					<button
						type="button"
						onClick={() => void importFile()}
						disabled={busy}
						className={styles.voiceoverBarBtn}
					>
						<Upload size={16} />
						{t("audio.importFile")}
					</button>
					<button type="button" onClick={onClose} className={styles.voiceoverBarBtn}>
						{tc("actions.close")}
					</button>
				</>
			)}
		</div>
	);
}
