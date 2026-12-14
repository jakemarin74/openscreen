import { describe, expect, it } from "vitest";
import {
	legacyWindowTakeGeometry,
	macWindowVideoBounds,
	readCaptureRect,
	readMacCaptureFrameGeometry,
	renormalizePoint,
} from "./macWindowCaptureGeometry";

// A real take (recording-1797271252480): MacBook Air 15" at 1710x1112 pt, Chrome in a macOS
// full-screen Space with its toolbar shown, recorded as a window. The output was sized from the
// window frame (1710x951 pt -> 3420x1902 px), and ScreenCaptureKit drew the whole 1710x1072.7 pt
// composite (toolbar included) into it at 0.8866: 3032 px wide, black to the right.
const CHROME_FULL_SCREEN_WINDOW = { x: 0, y: 161, width: 1710, height: 951 };
const DRAWN_WIDTH_PT = 3032 / 2;
const GEOMETRY = {
	outputWidth: 3420,
	outputHeight: 1902,
	scaleFactor: 2,
	contentRect: { x: 0, y: 0, width: DRAWN_WIDTH_PT, height: 951 },
	contentScale: DRAWN_WIDTH_PT / 1710,
};
// The 1200-wide annotated frames are 667.4 px tall.
const FRAME_W = 1200;
const FRAME_H = (1902 * 1200) / 3420;

function onFrame(screen: { x: number; y: number }, bounds: typeof CHROME_FULL_SCREEN_WINDOW) {
	return {
		x: ((screen.x - bounds.x) / bounds.width) * FRAME_W,
		y: ((screen.y - bounds.y) / bounds.height) * FRAME_H,
	};
}

describe("macWindowVideoBounds", () => {
	it("returns the window itself when the frame shows exactly the window", () => {
		const window = { x: 100, y: 80, width: 1200, height: 800 };
		const bounds = macWindowVideoBounds(window, {
			outputWidth: 2400,
			outputHeight: 1600,
			scaleFactor: 2,
			contentRect: { x: 0, y: 0, width: 1200, height: 800 },
			contentScale: 1,
		});
		expect(bounds).toBe(window);
	});

	it("returns the window when a capped output only scaled it down", () => {
		// 4K ceiling: a 2560x1440 pt window at 2x drawn into 3840x2160 px at 0.75.
		const window = { x: 0, y: 25, width: 2560, height: 1440 };
		const bounds = macWindowVideoBounds(window, {
			outputWidth: 3840,
			outputHeight: 2160,
			scaleFactor: 2,
			contentRect: { x: 0, y: 0, width: 1920, height: 1080 },
			contentScale: 0.75,
		});
		expect(bounds).toBe(window);
	});

	it("covers the full-screen toolbar and the black padding of the real Chrome take", () => {
		const bounds = macWindowVideoBounds(CHROME_FULL_SCREEN_WINDOW, GEOMETRY);
		// The drawn source: the screen below the camera housing, y 39.3 to 1112.
		expect(bounds.x).toBeCloseTo(0, 6);
		expect(bounds.y).toBeCloseTo(1112 - 951 / GEOMETRY.contentScale, 6);
		expect(bounds.y).toBeCloseTo(39.3, 1);
		expect(bounds.height).toBeCloseTo(1072.7, 1);
		// Wider than the screen: the 194 pt of black on the right, at source scale.
		expect(bounds.width).toBeCloseTo(1928.8, 1);
	});

	it("puts the recorded clicks on the controls they pressed", () => {
		const bounds = macWindowVideoBounds(CHROME_FULL_SCREEN_WINDOW, GEOMETRY);
		// Screen points of the two clicks, recovered from the sidecar's window-normalized values.
		const projectName = { x: 0.4964912 * 1710, y: 161 + 0.5226078 * 951 };
		const createProject = { x: 0.5730994 * 1710, y: 161 + 0.5814932 * 951 };

		// Before: normalized against the window frame, the clicks land above their targets.
		expect(onFrame(projectName, CHROME_FULL_SCREEN_WINDOW).y).toBeCloseTo(348.8, 0);
		expect(onFrame(createProject, CHROME_FULL_SCREEN_WINDOW)).toMatchObject({
			x: expect.closeTo(687.7, 0),
			y: expect.closeTo(388.1, 0),
		});

		// After: the "Project Name" input is centred at y 382; "Create Project" spans
		// x 563..639 and y 404..432 with its centre at (601, 418).
		const field = onFrame(projectName, bounds);
		expect(Math.abs(field.y - 382)).toBeLessThan(4);
		const button = onFrame(createProject, bounds);
		expect(button.x).toBeGreaterThan(563);
		expect(button.x).toBeLessThan(639);
		expect(Math.abs(button.y - 418)).toBeLessThan(4);
	});

	it("follows a content rect that is offset inside the buffer", () => {
		const window = { x: 50, y: 100, width: 800, height: 600 };
		const bounds = macWindowVideoBounds(window, {
			outputWidth: 2000,
			outputHeight: 1200,
			scaleFactor: 2,
			contentRect: { x: 100, y: 0, width: 800, height: 600 },
			contentScale: 1,
		});
		expect(bounds).toEqual({ x: -50, y: 100, width: 1000, height: 600 });
		// The window's top-left corner lands where the content starts: 100 of 1000 pt.
		expect(renormalizePoint({ cx: 0, cy: 0 }, window, bounds)).toEqual({ cx: 0.1, cy: 0 });
	});
});

describe("legacyWindowTakeGeometry", () => {
	it("re-maps the real take's samples from the picture alone", () => {
		const { window, geometry } = legacyWindowTakeGeometry(3420, 1902, 2, 3032, 1902);
		expect(window).toEqual({ x: 0, y: 0, width: 1710, height: 951 });
		const bounds = macWindowVideoBounds(window, geometry);
		const fixed = renormalizePoint({ cx: 0.5730994, cy: 0.5814932 }, window, bounds);
		expect(fixed.cx * FRAME_W).toBeCloseTo(609.6, 0);
		expect(fixed.cy * FRAME_H).toBeCloseTo(419.6, 0);
		// The bottom edge of the window stays the bottom edge of the frame.
		expect(renormalizePoint({ cx: 0, cy: 1 }, window, bounds).cy).toBeCloseTo(1, 9);
	});
});

describe("readMacCaptureFrameGeometry", () => {
	it("accepts the helper payload and defaults a missing content scale to 1", () => {
		expect(
			readMacCaptureFrameGeometry({ ...GEOMETRY, contentScale: undefined })?.contentScale,
		).toBe(1);
		expect(readMacCaptureFrameGeometry(GEOMETRY)).toEqual(GEOMETRY);
	});

	it("rejects payloads it cannot map with", () => {
		expect(readMacCaptureFrameGeometry(null)).toBeNull();
		expect(readMacCaptureFrameGeometry({ ...GEOMETRY, scaleFactor: 0 })).toBeNull();
		expect(readMacCaptureFrameGeometry({ ...GEOMETRY, contentRect: { x: 0 } })).toBeNull();
		expect(readCaptureRect({ x: 0, y: 0, width: Number.NaN, height: 1 })).toBeNull();
	});
});
