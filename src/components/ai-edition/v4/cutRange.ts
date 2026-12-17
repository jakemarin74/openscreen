// The stretch of the timeline marked to be cut out, while the scissors panel is open. A store of
// its own because the shortcut (NewEditorShell), the panel and the timeline's highlight all read it.

import { create } from "zustand";

export interface CutRange {
	startSec: number;
	endSec: number;
}

export const useCutRange = create<{
	/** Null while nothing is marked: the panel is closed. */
	range: CutRange | null;
	setRange: (range: CutRange | null) => void;
}>((set) => ({ range: null, setRange: (range) => set({ range }) }));

export type CutEdge = "start" | "end";

/** The shortest stretch a handle can be dragged to: the tenth of a second the panel shows. */
const MIN_CUT_SEC = 0.1;

/** The marked stretch with one edge dragged to `sec`; the other edge stays where it is. */
export function draggedCutRange(
	range: CutRange,
	edge: CutEdge,
	sec: number,
	totalSec: number,
): CutRange {
	return edge === "start"
		? { ...range, startSec: Math.max(0, Math.min(sec, range.endSec - MIN_CUT_SEC)) }
		: { ...range, endSec: Math.min(totalSec, Math.max(sec, range.startSec + MIN_CUT_SEC)) };
}

/** The scissors: mark a stretch from the playhead on, or cut the one already marked. */
export async function markOrCut(input: {
	playheadSec: number;
	totalSec: number;
	/** How long a new mark is; a few seconds when the timeline has not been measured yet. */
	newRangeSec: number | undefined;
	cut: (startSec: number, endSec: number) => Promise<boolean>;
	seek: (sec: number) => void;
}): Promise<"marked" | "cut" | "nothing"> {
	const { range, setRange } = useCutRange.getState();
	if (!range) {
		if (input.totalSec <= 0) return "nothing";
		// At the very end there is nothing after the playhead: mark what leads up to it.
		const length = Math.min(input.newRangeSec ?? 5, input.totalSec);
		const startSec = Math.max(0, Math.min(input.playheadSec, input.totalSec - length));
		setRange({ startSec, endSec: startSec + length });
		return "marked";
	}
	if (range.endSec <= range.startSec) return "nothing";
	if (!(await input.cut(range.startSec, range.endSec))) return "nothing";
	setRange(null);
	// Where the two sides now meet, so Play shows the join.
	input.seek(range.startSec);
	return "cut";
}
