import { describe, expect, it } from "vitest";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { DEMO_MODE_APPEARANCE } from "./demoMode";
import { demoModePatch, isDemoModeLook } from "./demoModeEditor";
import {
	DEFAULT_EDITOR_SETTINGS,
	getEditorSettings,
	patchEditorSettings,
} from "./store/editorSettings";
import { stylePresetAppearanceFromSettings } from "./stylePresetsEditor";

function doc(legacyEditor: Record<string, unknown> | null): AxcutDocument {
	return { legacyEditor } as unknown as AxcutDocument;
}

describe("demoModePatch", () => {
	it("turns any project into the Demo mode look in one patch", () => {
		const before = patchEditorSettings(doc(null), { padding: 3, webcamAnchor: "top-left" });
		const settings = getEditorSettings(patchEditorSettings(before, demoModePatch()));
		expect(stylePresetAppearanceFromSettings(settings)).toEqual(DEMO_MODE_APPEARANCE);
		expect(settings.webcamAnchor).toBe("bottom-right");
		expect(settings.formatFollowCursor).toBe(false);
		expect(isDemoModeLook(settings)).toBe(true);
	});

	it("leaves the footage alone: crop, camera framing and audio", () => {
		const crop = { x: 0.1, y: 0.1, width: 0.5, height: 0.5 };
		const before = patchEditorSettings(doc(null), { cropRegion: crop, audioGainDb: 4 });
		const settings = getEditorSettings(patchEditorSettings(before, demoModePatch()));
		expect(settings.cropRegion).toEqual(crop);
		expect(settings.audioGainDb).toBe(4);
	});

	it("is not reported active once the user changes something after applying it", () => {
		const applied = patchEditorSettings(doc(null), demoModePatch());
		const changed = getEditorSettings(patchEditorSettings(applied, { padding: 10 }));
		expect(isDemoModeLook(changed)).toBe(false);
		expect(isDemoModeLook(DEFAULT_EDITOR_SETTINGS)).toBe(false);
	});
});
