// The step marks of the take being recorded. The HUD owns the clock (its recording time
// already leaves out paused stretches), so it pushes the whole list here on every change; the
// stop paths write it beside the video as `<video>.steps.json`, the way cursor telemetry is
// written as `<video>.cursor.json`. Node-pure (no `electron` import) so it can be tested.

import fs from "node:fs/promises";
import {
	normalizeRecordingSteps,
	RECORDING_STEPS_SUFFIX,
	type RecordingStepsData,
} from "../../src/lib/recordingSteps";

let pendingStepMarks: RecordingStepsData | null = null;

export function stepMarksPathFor(videoPath: string): string {
	return `${videoPath}${RECORDING_STEPS_SUFFIX}`;
}

/** The HUD's latest steps for the take. Anything unreadable clears them. */
export function setPendingStepMarks(value: unknown): RecordingStepsData | null {
	pendingStepMarks = normalizeRecordingSteps(value);
	return pendingStepMarks;
}

export function clearPendingStepMarks(): void {
	pendingStepMarks = null;
}

/**
 * Writes the pending steps beside `videoPath` and forgets them, so a later take that marks
 * nothing writes nothing. A take that never left step 1 writes nothing either. Best-effort: a failed write must never fail the recording.
 */
export async function writePendingStepMarks(videoPath: string): Promise<void> {
	const data = pendingStepMarks;
	pendingStepMarks = null;
	// A take where "Next step" was never pressed is all step 1: nothing worth labelling.
	if (!data || data.steps.length < 2) return;
	try {
		await fs.writeFile(stepMarksPathFor(videoPath), JSON.stringify(data, null, 2), "utf-8");
	} catch (error) {
		console.warn("[steps] could not write the step marks:", error);
	}
}

/** The steps recorded with `videoPath`, or null when it has none. */
export async function readStepMarks(videoPath: string): Promise<RecordingStepsData | null> {
	try {
		return normalizeRecordingSteps(
			JSON.parse(await fs.readFile(stepMarksPathFor(videoPath), "utf-8")),
		);
	} catch {
		return null;
	}
}
