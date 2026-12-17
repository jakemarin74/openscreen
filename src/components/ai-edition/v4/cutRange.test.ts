import { beforeEach, expect, it, vi } from "vitest";
import { parseTimecode } from "@/lib/ai-edition/timeline/format";
import { draggedCutRange, markOrCut, useCutRange } from "./cutRange";

beforeEach(() => useCutRange.getState().setRange(null));

const input = (over = {}) => ({
	playheadSec: 10,
	totalSec: 100,
	newRangeSec: 4,
	cut: vi.fn(async () => true),
	seek: vi.fn(),
	...over,
});

it("marks from the playhead first, then cuts exactly that and moves to the join", async () => {
	const press = input();
	expect(await markOrCut(press)).toBe("marked");
	expect(press.cut).not.toHaveBeenCalled();
	useCutRange.getState().setRange({ startSec: 135, endSec: 151.5 });
	expect(await markOrCut(press)).toBe("cut");
	expect(press.cut).toHaveBeenCalledWith(135, 151.5);
	expect(press.seek).toHaveBeenCalledWith(135);
	expect(useCutRange.getState().range).toBeNull();
});

it("marks the last seconds when the playhead is at the end", async () => {
	await markOrCut(input({ playheadSec: 100 }));
	expect(useCutRange.getState().range).toEqual({ startSec: 96, endSec: 100 });
});

it("keeps the mark when it cannot be cut", async () => {
	useCutRange.getState().setRange({ startSec: 9, endSec: 5 });
	const press = input();
	expect(await markOrCut(press)).toBe("nothing");
	expect(press.cut).not.toHaveBeenCalled();
	useCutRange.getState().setRange({ startSec: 1, endSec: 2 });
	expect(await markOrCut(input({ cut: async () => false }))).toBe("nothing");
	expect(useCutRange.getState().range).not.toBeNull();
});

it("reads a typed time", () => {
	expect(["2:15", "2:31.5", "135", "1:02:03", " 0:05,5 "].map(parseTimecode)).toEqual([
		135, 151.5, 135, 3723, 5.5,
	]);
	expect(["", "abc", "1:2:3:4", "-5"].map(parseTimecode)).toEqual([null, null, null, null]);
});

it("drags one edge, never past the other or off the timeline", () => {
	const range = { startSec: 10, endSec: 20 };
	expect(draggedCutRange(range, "start", 12.5, 100)).toEqual({ startSec: 12.5, endSec: 20 });
	expect(draggedCutRange(range, "end", 31.5, 100)).toEqual({ startSec: 10, endSec: 31.5 });
	expect(draggedCutRange(range, "start", 50, 100).startSec).toBeCloseTo(19.9);
	expect(draggedCutRange(range, "end", 5, 100).endSec).toBeCloseTo(10.1);
	expect(draggedCutRange(range, "start", -3, 100).startSec).toBe(0);
	expect(draggedCutRange(range, "end", 130, 100).endSec).toBe(100);
});
