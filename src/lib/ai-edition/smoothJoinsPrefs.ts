// "Smooth joins automatically when adding a take": an app-wide preference, on by default,
// kept in the renderer's localStorage like the editor's other UI preferences. The code that
// appends a take reads it with `isAutoSmoothJoinsEnabled()` before calling
// `smoothJoinsAround` (timeline/smooth-joins.ts).

export const AUTO_SMOOTH_JOINS_KEY = "os-editor-auto-smooth-joins";

function storage(): Storage | null {
	try {
		return typeof localStorage === "undefined" ? null : localStorage;
	} catch {
		return null;
	}
}

/** On unless the user turned it off. An unreadable store reads as on, the default. */
export function isAutoSmoothJoinsEnabled(): boolean {
	return storage()?.getItem(AUTO_SMOOTH_JOINS_KEY) !== "false";
}

export function setAutoSmoothJoinsEnabled(enabled: boolean): void {
	try {
		storage()?.setItem(AUTO_SMOOTH_JOINS_KEY, enabled ? "true" : "false");
	} catch {
		// A full or blocked store keeps the previous value; nothing else depends on it.
	}
}
