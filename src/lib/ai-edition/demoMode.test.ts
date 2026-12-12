import { describe, expect, it } from "vitest";
import { DEMO_MODE_APPEARANCE, demoModeLegacyEditor, isWindowSourceId } from "./demoMode";
import { parseStylePresetAppearance, serializeStylePresetFile } from "./stylePresets";

describe("Demo mode", () => {
	it("is a valid style preset look that survives validation unchanged", () => {
		expect(parseStylePresetAppearance(DEMO_MODE_APPEARANCE)).toEqual(DEMO_MODE_APPEARANCE);
		expect(() =>
			serializeStylePresetFile({ name: "Demo", appearance: DEMO_MODE_APPEARANCE }),
		).not.toThrow();
	});

	it("is a demo look: gradient, round camera bottom-right, click ripples, 16:9", () => {
		expect(DEMO_MODE_APPEARANCE.wallpaper).toMatch(/^linear-gradient\(/);
		expect(DEMO_MODE_APPEARANCE.padding).toBeGreaterThan(0);
		expect(DEMO_MODE_APPEARANCE.borderRadius).toBeGreaterThan(0);
		expect(DEMO_MODE_APPEARANCE.shadowIntensity).toBeGreaterThan(0);
		expect(DEMO_MODE_APPEARANCE.webcamLayoutPreset).toBe("picture-in-picture");
		expect(DEMO_MODE_APPEARANCE.webcamMaskShape).toBe("square");
		expect(DEMO_MODE_APPEARANCE.webcamRoundness).toBe(1);
		expect(DEMO_MODE_APPEARANCE.cursor.clickImpact).toBe(true);
		expect(DEMO_MODE_APPEARANCE.cursor.smoothing).toBeGreaterThan(0);
		expect(DEMO_MODE_APPEARANCE.aspectRatio).toBe("16:9");
	});

	it("gives a new project its format, the whole recording and the camera corner", () => {
		const legacy = demoModeLegacyEditor();
		expect(legacy).toMatchObject({
			aspectRatio: "16:9",
			formatFollowCursor: false,
			webcamAnchor: "bottom-right",
			wallpaper: DEMO_MODE_APPEARANCE.wallpaper,
			cursorClickImpact: true,
			webcamRoundness: 1,
		});
	});

	it("recognises single-window sources from both pickers", () => {
		expect(isWindowSourceId("window:123:0")).toBe(true);
		expect(isWindowSourceId("mac-picker:window:42")).toBe(true);
		expect(isWindowSourceId("screen:0:0")).toBe(false);
		expect(isWindowSourceId("mac-picker:display:1")).toBe(false);
		expect(isWindowSourceId(null)).toBe(false);
		expect(isWindowSourceId(undefined)).toBe(false);
	});
});
