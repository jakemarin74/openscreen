// Step list for demo recordings: the notes' numbered steps, and the moments the
// "Next step" hotkey was pressed during a take. Pure, so the HUD, the main process
// (which writes the `<video>.steps.json` sidecar) and the editor share one shape.

export const RECORDING_STEPS_VERSION = 1;
export const RECORDING_STEPS_SUFFIX = ".steps.json";

/** Key-repeat or a double tap must not skip a step. */
export const MIN_STEP_GAP_MS = 400;

const MAX_STEP_TITLE_LENGTH = 120;

export interface RecordingStep {
	/** The step's text from the notes, without its number. Empty when the notes had none. */
	title: string;
	/** Recording time (pauses excluded) at which the step began. Step 1 starts at 0. */
	startMs: number;
}

export interface RecordingStepsData {
	version: typeof RECORDING_STEPS_VERSION;
	steps: RecordingStep[];
}

export interface ParsedStepLine {
	/** Index of the line in the input the step came from. */
	lineIndex: number;
	title: string;
}

const NUMBERED_LINE = /^\s*(?:step\s*(\d{1,3})\s*[:.)\-–]?|(\d{1,3})[.)](?=\s|$))\s*(.*)$/i;
const BULLET_LINE = /^\s*[-*•‣◦]\s+(.*)$/;

function cleanTitle(text: string): string {
	return text.replace(/\s+/g, " ").trim().slice(0, MAX_STEP_TITLE_LENGTH);
}

/**
 * The steps in a list of note lines. Numbered lines ("1.", "1)", "Step 1:") win: when any line
 * is numbered, only those are steps and the rest is narration. Otherwise bullet lines are the
 * steps, and with neither, every non-empty line is one.
 */
export function parseStepLines(lines: readonly string[]): ParsedStepLine[] {
	const numbered: ParsedStepLine[] = [];
	const bullets: ParsedStepLine[] = [];
	const plain: ParsedStepLine[] = [];

	lines.forEach((line, lineIndex) => {
		const numberedMatch = NUMBERED_LINE.exec(line);
		if (numberedMatch) {
			numbered.push({ lineIndex, title: cleanTitle(numberedMatch[3] ?? "") });
			return;
		}
		const bulletMatch = BULLET_LINE.exec(line);
		if (bulletMatch) {
			const title = cleanTitle(bulletMatch[1] ?? "");
			if (title) bullets.push({ lineIndex, title });
			return;
		}
		const title = cleanTitle(line);
		if (title) plain.push({ lineIndex, title });
	});

	if (numbered.length > 0) return numbered;
	if (bullets.length > 0) return bullets;
	return plain;
}

/**
 * The marks after one "Next step" press at `atMs`, or null when the press is ignored: too soon
 * after the last one, or already on the last of `stepCount` steps (0 means the notes had no
 * steps, so any number of presses counts).
 */
export function advanceStepMarks(
	marks: readonly number[],
	atMs: number,
	stepCount: number,
): number[] | null {
	if (!Number.isFinite(atMs)) return null;
	const time = Math.max(0, Math.round(atMs));
	const last = marks.length > 0 ? marks[marks.length - 1] : null;
	if (last !== null && time - last < MIN_STEP_GAP_MS) return null;
	if (stepCount > 0 && marks.length >= stepCount) return null;
	return [...marks, time];
}

export function buildRecordingStepsData(
	titles: readonly string[],
	marks: readonly number[],
): RecordingStepsData {
	return {
		version: RECORDING_STEPS_VERSION,
		steps: marks.map((startMs, index) => ({ title: titles[index] ?? "", startMs })),
	};
}

/** A sidecar as read from disk, or null when it holds no usable step. */
export function normalizeRecordingSteps(value: unknown): RecordingStepsData | null {
	if (!value || typeof value !== "object") return null;
	const raw = (value as { steps?: unknown }).steps;
	if (!Array.isArray(raw)) return null;
	const steps = raw
		.flatMap((step): RecordingStep[] => {
			if (!step || typeof step !== "object") return [];
			const candidate = step as Partial<RecordingStep>;
			if (typeof candidate.startMs !== "number" || !Number.isFinite(candidate.startMs)) return [];
			return [
				{
					title: typeof candidate.title === "string" ? cleanTitle(candidate.title) : "",
					startMs: Math.max(0, candidate.startMs),
				},
			];
		})
		.sort((a, b) => a.startMs - b.startMs);
	return steps.length > 0 ? { version: RECORDING_STEPS_VERSION, steps } : null;
}

/** The text a step label shows, e.g. "Step 2: Open usage". */
export function formatStepLabel(stepPrefix: string, title: string): string {
	return title ? `${stepPrefix}: ${title}` : stepPrefix;
}
