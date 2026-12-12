// Demo mode: one look and one set of recording choices tuned for software demo videos (a
// narrated walkthrough of a website or an app, with the presenter in a corner bubble).
//
// Imported by the main process (document-service via electron/ipc/handlers.ts), so this module
// stays main-process safe like stylePresets.ts: relative imports only, type imports from renderer
// modules. The renderer half, the editor settings patch, is demoModeEditor.ts.
//
// Demo mode is applied once, as a preset is: nothing here keeps watching the project, so what the
// user changes afterwards stays changed until Demo mode is applied again.

import { DEFAULT_PROJECT_APPEARANCE } from "../projectDefaults";
import { type StylePresetAppearance, stylePresetLegacyEditor } from "./stylePresets";

/** Purple to blue: one of the background pane's own gradient swatches, so the picker marks it. */
export const DEMO_MODE_WALLPAPER = "linear-gradient(135deg, #8b5cf6, #3b82f6)";

/** A demo is shown on YouTube, a landing page or a slide: the 16:9 frame all of them expect. */
export const DEMO_MODE_ASPECT_RATIO = "16:9" as const;

/** The camera sits in the corner where a page's content is least likely to be. */
export const DEMO_MODE_WEBCAM_ANCHOR = "bottom-right" as const;

/**
 * The look. Starts from the factory look so every field a newer build adds keeps its default,
 * and changes only what a demo wants different:
 * - a calm gradient instead of a photo, with a little more room around the recording;
 * - the camera as a circle (square proportions, fully round), a bit smaller than the factory
 *   size so it does not cover the page;
 * - a cursor a little smaller than the factory arrow (text on a web page stays readable under
 *   it), smoothed more, and a visible ripple on every click so viewers see where it happened.
 */
export const DEMO_MODE_APPEARANCE: StylePresetAppearance = {
	wallpaper: DEMO_MODE_WALLPAPER,
	wallpaperMotion: "none",
	frame: "none",
	frameTheme: DEFAULT_PROJECT_APPEARANCE.frameTheme,
	aspectRatio: DEMO_MODE_ASPECT_RATIO,
	shadowIntensity: 0.7,
	backgroundBlur: 0,
	motionBlurAmount: DEFAULT_PROJECT_APPEARANCE.motionBlurAmount,
	depthOfField: DEFAULT_PROJECT_APPEARANCE.depthOfField,
	borderRadius: 24,
	padding: 60,
	webcamLayoutPreset: "picture-in-picture",
	webcamMaskShape: "square",
	webcamRoundness: 1,
	webcamMirrored: DEFAULT_PROJECT_APPEARANCE.webcamMirrored,
	webcamReactiveZoom: true,
	webcamSizePreset: 30,
	webcamBackgroundMode: "none",
	webcamWallpaper: DEFAULT_PROJECT_APPEARANCE.webcamWallpaper,
	webcamBlurIntensity: DEFAULT_PROJECT_APPEARANCE.webcamBlurIntensity,
	cursor: {
		size: 3,
		smoothing: 0.5,
		motionBlur: DEFAULT_PROJECT_APPEARANCE.cursor.motionBlur,
		clickBounce: 1,
		model3d: false,
		asArrow: [...DEFAULT_PROJECT_APPEARANCE.cursor.asArrow],
		clickImpact: true,
		clickSound: false,
		clickSoundGainDb: 0,
	},
	cursorShow: true,
	cursorAutoHide: false,
	cursorTheme: DEFAULT_PROJECT_APPEARANCE.cursorTheme,
};

/**
 * Demo mode as the `legacyEditor` fields a NEW project starts with. Unlike a saved preset, it
 * carries its format: 16:9, with the whole recording shown (`formatFollowCursor: false`) rather
 * than a cursor-following crop of a window that is not 16:9 itself. And it places the camera.
 */
export function demoModeLegacyEditor(): Record<string, unknown> {
	return {
		...stylePresetLegacyEditor(DEMO_MODE_APPEARANCE),
		aspectRatio: DEMO_MODE_ASPECT_RATIO,
		formatFollowCursor: false,
		webcamAnchor: DEMO_MODE_WEBCAM_ANCHOR,
	};
}

/**
 * The recording choices Demo mode turns on. The editable cursor is part of it: auto zoom places
 * its zooms from what that cursor records. Camera and microphone are turned on through the
 * checks the toggles themselves run (RecStage), so a device that cannot open is never stored on.
 */
export const DEMO_MODE_RECORDING_PREFS = {
	autoZoomEnabled: true,
	cursorCaptureMode: "editable-overlay",
} as const;

/** The source kind Demo mode records: one app window, not the whole screen. */
export const DEMO_MODE_SOURCE_KIND = "window" as const;

/**
 * Whether a selected source id is a single window: `window:` from `desktopCapturer`, or
 * `mac-picker:window:` from Apple's system picker (electron/native-bridge/screen/macPickerSession.ts).
 */
export function isWindowSourceId(id: string | null | undefined): boolean {
	return (
		typeof id === "string" && (id.startsWith("window:") || id.startsWith("mac-picker:window:"))
	);
}
