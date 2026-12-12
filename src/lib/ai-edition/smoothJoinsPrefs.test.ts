// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
	AUTO_SMOOTH_JOINS_KEY,
	isAutoSmoothJoinsEnabled,
	setAutoSmoothJoinsEnabled,
} from "./smoothJoinsPrefs";

describe("auto smooth joins preference", () => {
	beforeEach(() => localStorage.clear());

	it("is on by default", () => {
		expect(isAutoSmoothJoinsEnabled()).toBe(true);
	});

	it("persists being turned off and on again", () => {
		setAutoSmoothJoinsEnabled(false);
		expect(localStorage.getItem(AUTO_SMOOTH_JOINS_KEY)).toBe("false");
		expect(isAutoSmoothJoinsEnabled()).toBe(false);
		setAutoSmoothJoinsEnabled(true);
		expect(isAutoSmoothJoinsEnabled()).toBe(true);
	});
});
