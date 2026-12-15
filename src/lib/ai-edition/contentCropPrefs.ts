// "Crop blank edges of new recordings": an app-wide preference, on by default, kept in the
// renderer's localStorage like the editor's other UI preferences (see smoothJoinsPrefs.ts).
// The recording import reads it before cropping a take to its content (document/contentCrop.ts).

export const AUTO_CONTENT_CROP_KEY = "os-editor-auto-content-crop";
/** Recordings whose "crop the blank strip?" offer the user dismissed, by path. */
export const DISMISSED_CONTENT_CROP_KEY = "os-editor-dismissed-content-crop";

function storage(): Storage | null {
	try {
		return typeof localStorage === "undefined" ? null : localStorage;
	} catch {
		return null;
	}
}

/** On unless the user turned it off. An unreadable store reads as on, the default. */
export function isAutoContentCropEnabled(): boolean {
	return storage()?.getItem(AUTO_CONTENT_CROP_KEY) !== "false";
}

export function setAutoContentCropEnabled(enabled: boolean): void {
	try {
		storage()?.setItem(AUTO_CONTENT_CROP_KEY, enabled ? "true" : "false");
	} catch {
		// A full or blocked store keeps the previous value; nothing else depends on it.
	}
}

function dismissedPaths(): string[] {
	try {
		const parsed: unknown = JSON.parse(storage()?.getItem(DISMISSED_CONTENT_CROP_KEY) ?? "[]");
		return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : [];
	} catch {
		return [];
	}
}

export function isContentCropOfferDismissed(recordingPath: string): boolean {
	return dismissedPaths().includes(recordingPath);
}

export function dismissContentCropOffer(recordingPath: string): void {
	const paths = dismissedPaths();
	if (paths.includes(recordingPath)) return;
	try {
		// Bounded: the oldest dismissals go first.
		storage()?.setItem(
			DISMISSED_CONTENT_CROP_KEY,
			JSON.stringify([...paths, recordingPath].slice(-200)),
		);
	} catch {
		// Not remembered: the offer shows again next time, which is harmless.
	}
}
