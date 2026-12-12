import { useEffect, useRef } from "react";
import { stepTitlesFromNotesHtml } from "@/components/launch/notesSteps";
import { loadInitialNotesContent } from "@/components/launch/notesTeleprompter";
import { advanceStepMarks, buildRecordingStepsData } from "@/lib/recordingSteps";

/**
 * Stamps the take's step changes. A take starts on step 1 at 0 ms; each "Next step" hotkey
 * press (registered by the main process for the take only) adds the recorder's own clock,
 * which already leaves out paused stretches, so pause and resume cannot shift a step.
 * Every change goes to the main process, which writes them beside the video and tells the
 * Notes window which step to highlight.
 *
 * `takeKey` is the take's id while recording and null otherwise: a restart is a new take even
 * when `recording` never visibly went false in between.
 */
export function useRecordingStepMarks(
	takeKey: number | null,
	getRecordingDurationMs: () => number,
): void {
	const titles = useRef<string[]>([]);
	const marks = useRef<number[]>([]);
	const getDuration = useRef(getRecordingDurationMs);
	getDuration.current = getRecordingDurationMs;

	useEffect(() => {
		const api = window.electronAPI;
		if (takeKey === null || !api?.updateRecordingSteps) return;

		// The Notes window saves its content to the same origin's storage on every edit.
		titles.current = stepTitlesFromNotesHtml(loadInitialNotesContent());
		marks.current = [0];
		void api.updateRecordingSteps(buildRecordingStepsData(titles.current, marks.current));

		return api.onRecordingNextStep?.(() => {
			const next = advanceStepMarks(marks.current, getDuration.current(), titles.current.length);
			if (!next) return;
			marks.current = next;
			void api.updateRecordingSteps(buildRecordingStepsData(titles.current, next));
		});
	}, [takeKey]);
}
