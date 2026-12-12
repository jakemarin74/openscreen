// Renderer half of Demo mode: the editor settings patch. The look itself lives in demoMode.ts,
// which the main process shares.

import { DEMO_MODE_APPEARANCE, DEMO_MODE_WEBCAM_ANCHOR } from "@/lib/ai-edition/demoMode";
import type {
	EditorSettingsPatch,
	EditorSettingsSnapshot,
} from "@/lib/ai-edition/store/editorSettings";
import {
	sameStylePresetLook,
	stylePresetAppearanceFromSettings,
	stylePresetPatch,
} from "@/lib/ai-edition/stylePresetsEditor";

/**
 * Demo mode as ONE settings patch, so `useEditorSettings().set(patch)` applies it as a single
 * undo step. The preset look, plus the two things a saved preset leaves to the footage: where
 * the camera sits, and showing the whole recording in the 16:9 frame instead of a crop of it.
 */
export function demoModePatch(): EditorSettingsPatch {
	return {
		...stylePresetPatch(DEMO_MODE_APPEARANCE),
		formatFollowCursor: false,
		webcamAnchor: DEMO_MODE_WEBCAM_ANCHOR,
	};
}

/** Whether the project currently has the Demo mode look (the menu marks the row then). */
export function isDemoModeLook(settings: EditorSettingsSnapshot): boolean {
	return (
		settings.webcamAnchor === DEMO_MODE_WEBCAM_ANCHOR &&
		sameStylePresetLook(stylePresetAppearanceFromSettings(settings), DEMO_MODE_APPEARANCE)
	);
}
