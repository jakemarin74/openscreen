import { describe, expect, it } from "vitest";
import {
	advanceStepMarks,
	buildRecordingStepsData,
	formatStepLabel,
	MIN_STEP_GAP_MS,
	normalizeRecordingSteps,
	parseStepLines,
} from "./recordingSteps";

describe("parseStepLines", () => {
	it("reads '1.', '1)' and 'Step 1:' numbering", () => {
		expect(
			parseStepLines([
				"1. Log in to Green Mountain Power",
				"2) Open usage",
				"Step 3: Download your data",
				"step 4 - Close",
			]),
		).toEqual([
			{ lineIndex: 0, title: "Log in to Green Mountain Power" },
			{ lineIndex: 1, title: "Open usage" },
			{ lineIndex: 2, title: "Download your data" },
			{ lineIndex: 3, title: "Close" },
		]);
	});

	it("keeps only numbered lines when narration sits between them", () => {
		expect(
			parseStepLines([
				"Intro: say hi",
				"1. Log in",
				"Mention the password manager",
				"2. Open usage",
			]),
		).toEqual([
			{ lineIndex: 1, title: "Log in" },
			{ lineIndex: 3, title: "Open usage" },
		]);
	});

	it("uses bullets when nothing is numbered", () => {
		expect(parseStepLines(["Script", "- Log in", "* Open usage", "• Download"])).toEqual([
			{ lineIndex: 1, title: "Log in" },
			{ lineIndex: 2, title: "Open usage" },
			{ lineIndex: 3, title: "Download" },
		]);
	});

	it("falls back to every non-empty line", () => {
		expect(parseStepLines(["Log in", "", "   ", "Open usage"])).toEqual([
			{ lineIndex: 0, title: "Log in" },
			{ lineIndex: 3, title: "Open usage" },
		]);
	});

	it("does not read a decimal number or a year as a step number", () => {
		expect(parseStepLines(["3.5 hours saved", "2026 plans"])).toEqual([
			{ lineIndex: 0, title: "3.5 hours saved" },
			{ lineIndex: 1, title: "2026 plans" },
		]);
	});

	it("keeps a bare 'Step 2' with an empty title", () => {
		expect(parseStepLines(["Step 1", "Step 2"])).toEqual([
			{ lineIndex: 0, title: "" },
			{ lineIndex: 1, title: "" },
		]);
	});

	it("returns nothing for empty notes", () => {
		expect(parseStepLines([])).toEqual([]);
		expect(parseStepLines(["", "  "])).toEqual([]);
	});
});

describe("advanceStepMarks", () => {
	it("appends the press time", () => {
		expect(advanceStepMarks([0], 5_000, 3)).toEqual([0, 5_000]);
	});

	it("ignores a press too soon after the last", () => {
		expect(advanceStepMarks([0, 5_000], 5_000 + MIN_STEP_GAP_MS - 1, 3)).toBeNull();
	});

	it("stops at the last step", () => {
		expect(advanceStepMarks([0, 5_000, 9_000], 20_000, 3)).toBeNull();
	});

	it("allows any number of steps when the notes had none", () => {
		expect(advanceStepMarks([0, 5_000, 9_000], 20_000, 0)).toEqual([0, 5_000, 9_000, 20_000]);
	});

	it("rejects a non-finite time", () => {
		expect(advanceStepMarks([0], Number.NaN, 0)).toBeNull();
	});
});

describe("buildRecordingStepsData / normalizeRecordingSteps", () => {
	it("pairs titles with marks and round-trips", () => {
		const data = buildRecordingStepsData(["Log in", "Open usage", "Download"], [0, 4_200]);
		expect(data.steps).toEqual([
			{ title: "Log in", startMs: 0 },
			{ title: "Open usage", startMs: 4_200 },
		]);
		expect(normalizeRecordingSteps(JSON.parse(JSON.stringify(data)))).toEqual(data);
	});

	it("drops malformed steps and returns null when none remain", () => {
		expect(normalizeRecordingSteps({ steps: [{ title: "x" }, null] })).toBeNull();
		expect(normalizeRecordingSteps(null)).toBeNull();
		expect(normalizeRecordingSteps({ steps: [{ startMs: 10, title: 5 }] })).toEqual({
			version: 1,
			steps: [{ title: "", startMs: 10 }],
		});
	});
});

describe("formatStepLabel", () => {
	it("adds the title when there is one", () => {
		expect(formatStepLabel("Step 2", "Open usage")).toBe("Step 2: Open usage");
		expect(formatStepLabel("Step 2", "")).toBe("Step 2");
	});
});
