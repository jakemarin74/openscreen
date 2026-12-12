import { describe, expect, it } from "vitest";
import { backgroundSize, fitWithin } from "./cardImages";

describe("backgroundSize", () => {
	it("matches the frame's shape with even sides", () => {
		expect(backgroundSize(16 / 9)).toEqual({ width: 1920, height: 1080 });
		expect(backgroundSize(9 / 16)).toEqual({ width: 1080, height: 1920 });
		expect(backgroundSize(1)).toEqual({ width: 1920, height: 1920 });
		const odd = backgroundSize(1.6180339);
		expect(odd.height % 2).toBe(0);
	});

	it("falls back to 16:9 for a nonsense aspect", () => {
		expect(backgroundSize(Number.NaN)).toEqual({ width: 1920, height: 1080 });
	});
});

describe("fitWithin", () => {
	it("scales a big logo down and leaves a small one alone", () => {
		expect(fitWithin(2048, 1024)).toEqual({ width: 512, height: 256 });
		expect(fitWithin(100, 50)).toEqual({ width: 100, height: 50 });
	});
});
