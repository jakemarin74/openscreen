// The renderer's side of electron/media/recordingContentCrop.ts: asks the main process for the
// crop that shows only a recording's content, bounded so a wedged ffmpeg never holds up an import.

import { type ContentCrop, isUsableContentCrop } from "./document/contentCrop";

/** Sampling frames takes about a second on a 3420x1902 take; past this, go without. */
export const CONTENT_CROP_TIMEOUT_MS = 8000;

/** The content crop of `recordingPath`, or null when it has none or nothing could tell. */
export async function readRecordingContentCrop(
	recordingPath: string,
	durationSec?: number,
	timeoutMs = CONTENT_CROP_TIMEOUT_MS,
): Promise<ContentCrop | null> {
	const detect = window.electronAPI?.detectRecordingContentCrop;
	if (!detect) return null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<null>((resolve) => {
		timer = setTimeout(() => resolve(null), timeoutMs);
	});
	try {
		const reply = await Promise.race([detect(recordingPath, durationSec), deadline]);
		const crop = reply?.success ? reply.result?.crop : null;
		return isUsableContentCrop(crop) ? crop : null;
	} catch (error) {
		console.warn("[content-crop] could not measure the recording:", error);
		return null;
	} finally {
		clearTimeout(timer);
	}
}
