// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecordingStepsData } from "@/lib/recordingSteps";
import { useRecordingStepMarks } from "./useRecordingStepMarks";

let pushes: Array<RecordingStepsData | null>;
let pressNextStep: (() => void) | null;

beforeEach(() => {
	pushes = [];
	pressNextStep = null;
	localStorage.setItem("notes", "<p>1. Log in</p><p>2. Open usage</p>");
	Object.defineProperty(window, "electronAPI", {
		configurable: true,
		value: {
			updateRecordingSteps: vi.fn(async (data: RecordingStepsData | null) => {
				pushes.push(data);
			}),
			onRecordingNextStep: (callback: () => void) => {
				pressNextStep = callback;
				return () => {
					pressNextStep = null;
				};
			},
		},
	});
});

afterEach(() => {
	localStorage.clear();
});

describe("useRecordingStepMarks", () => {
	it("starts each take on step 1 and stamps presses with the recorder clock", () => {
		let clock = 0;
		const { rerender, unmount } = renderHook(
			({ take }) => useRecordingStepMarks(take, () => clock),
			{
				initialProps: { take: 1 as number | null },
			},
		);
		expect(pushes.at(-1)?.steps).toEqual([{ title: "Log in", startMs: 0 }]);

		clock = 5_000;
		pressNextStep?.();
		expect(pushes.at(-1)?.steps).toEqual([
			{ title: "Log in", startMs: 0 },
			{ title: "Open usage", startMs: 5_000 },
		]);

		// Past the last step in the notes: ignored.
		clock = 9_000;
		const count = pushes.length;
		pressNextStep?.();
		expect(pushes).toHaveLength(count);

		// A restart is a new take, back on step 1.
		rerender({ take: 2 });
		expect(pushes.at(-1)?.steps).toEqual([{ title: "Log in", startMs: 0 }]);

		rerender({ take: null });
		expect(pressNextStep).toBeNull();
		unmount();
	});
});
