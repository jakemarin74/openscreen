// "Show step labels": one small text annotation per demo step ("Step 2: Open usage"), built
// from the steps marked while recording (`<video>.steps.json`, see src/lib/recordingSteps.ts).
// They are ordinary text annotations, so the native compositor renders them in preview and
// export, and each one can be edited or deleted like any other. The id prefix is what lets the
// toggle find them again to take them off.

import type { RecordingStep, RecordingStepsData } from "@/lib/recordingSteps";
import { DEFAULT_TEXT_PLATE } from "../annotations/background";
import { fitTextInFrame, type MeasureText } from "../annotations/placement";
import { createId } from "../document/ids";
import type { AxcutAnnotationRegion, AxcutDocument } from "../schema";
import { anchoredToRawSpanSec } from "./timelineMap";

export const STEP_LABEL_ID_PREFIX = "step";

/** Top-left corner of the label, in percent of the output frame. */
const STEP_LABEL_MARGIN_PCT = { x: 3, y: 4 };
const STEP_LABEL_FONT_SIZE = 24;
/** A step slice shorter than this (a press right at a cut) is not worth a label. */
const MIN_STEP_LABEL_SEC = 0.1;

export function isStepLabel(annotation: { id: string }): boolean {
	return annotation.id.startsWith(`${STEP_LABEL_ID_PREFIX}_`);
}

export interface StepSourceSpan {
	index: number;
	title: string;
	startSec: number;
	endSec: number;
}

/** Each step's stretch of the recording: from its mark to the next one, the last to `endSec`. */
export function stepSourceSpans(steps: readonly RecordingStep[], endSec: number): StepSourceSpan[] {
	return steps
		.map((step, index) => ({
			index,
			title: step.title,
			startSec: step.startMs / 1000,
			endSec: index + 1 < steps.length ? steps[index + 1].startMs / 1000 : endSec,
		}))
		.filter((span) => span.endSec > span.startSec);
}

export interface BuildStepLabelsInput {
	document: AxcutDocument;
	/** Steps per recording asset id. */
	stepsByAssetId: ReadonlyMap<string, readonly RecordingStep[]>;
	/** "Step 2: Open usage" for the 0-based step `index`. */
	formatLabel: (index: number, title: string) => string;
	/** Width over height of the output frame. */
	frameAspect: number;
	makeId?: () => string;
	measure?: MeasureText;
}

/**
 * One label per step and clip it shows in, anchored to that clip's source time like every
 * other annotation, so trims and reorders carry them along.
 */
export function buildStepLabelAnnotations({
	document,
	stepsByAssetId,
	formatLabel,
	frameAspect,
	makeId = () => createId(STEP_LABEL_ID_PREFIX),
	measure,
}: BuildStepLabelsInput): AxcutAnnotationRegion[] {
	const zIndex = Math.max(0, ...document.annotations.map((a) => a.zIndex)) + 1;
	const labels: AxcutAnnotationRegion[] = [];

	for (const clip of document.timeline.clips) {
		const steps = stepsByAssetId.get(clip.assetId);
		if (!steps || steps.length === 0) continue;
		const clipEndSec =
			clip.sourceEndSec ?? clip.sourceStartSec + (clip.timelineEndSec - clip.timelineStartSec);

		for (const span of stepSourceSpans(steps, clipEndSec)) {
			const sourceStartSec = Math.max(span.startSec, clip.sourceStartSec);
			const sourceEndSec = Math.min(span.endSec, clipEndSec);
			if (sourceEndSec - sourceStartSec < MIN_STEP_LABEL_SEC) continue;

			const anchor = { clipId: clip.id, sourceStartSec, sourceEndSec };
			const raw = anchoredToRawSpanSec(anchor, document.timeline.clips);
			if (!raw) continue;

			const draft: AxcutAnnotationRegion = {
				id: makeId(),
				startMs: Math.round(raw.startSec * 1000),
				endMs: Math.round(raw.endSec * 1000),
				...anchor,
				type: "text",
				content: formatLabel(span.index, span.title),
				textContent: "",
				space: "frame",
				position: { x: 50, y: 50 },
				size: { width: 1, height: 1 },
				style: {
					color: "#ffffff",
					backgroundColor: DEFAULT_TEXT_PLATE,
					fontSize: STEP_LABEL_FONT_SIZE,
					fontFamily: "Inter",
					fontWeight: "bold",
					fontStyle: "normal",
					textDecoration: "none",
					textAlign: "left",
					textAnimation: "none",
				},
				zIndex,
			};
			const fitted = fitTextInFrame(draft, frameAspect, measure);
			labels.push({ ...fitted, position: { ...STEP_LABEL_MARGIN_PCT } });
		}
	}
	return labels;
}

/** The steps recorded with each video asset on the timeline, read once per asset. */
export async function collectStepsByAssetId(
	document: AxcutDocument,
	readSteps: (videoPath: string) => Promise<RecordingStepsData | null | undefined>,
): Promise<Map<string, RecordingStep[]>> {
	const assets = document.assets.filter(
		(asset) =>
			asset.kind === "video" &&
			asset.originalPath &&
			document.timeline.clips.some((clip) => clip.assetId === asset.id),
	);
	const entries = await Promise.all(
		assets.map(async (asset) => [asset.id, (await readSteps(asset.originalPath))?.steps] as const),
	);
	return new Map(
		entries.flatMap(([assetId, steps]) => (steps && steps.length > 0 ? [[assetId, steps]] : [])),
	);
}
