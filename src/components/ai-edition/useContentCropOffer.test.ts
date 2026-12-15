// @vitest-environment jsdom
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AUTO_CONTENT_CROP_KEY } from "@/lib/ai-edition/contentCropPrefs";
import { type AxcutDocument, createEmptyDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { undo } from "@/lib/ai-edition/store/undo";
import { clearHistory, past } from "@/lib/ai-edition/store/undoStack";
import { applyContentCropOffer, useContentCropOffer } from "./useContentCropOffer";

const bridge = vi.hoisted(() => ({
	save: vi.fn(async (document: unknown) => ({ success: true, document })),
}));
vi.mock("@/native/client", () => ({
	nativeBridgeClient: { aiEdition: bridge, cursor: { getTelemetry: vi.fn(async () => []) } },
}));

// The existing project Jake opens: one recording, 3420x1902, content 3032 px wide, two clips
// and a zoom made before the crop.
const CROP = { x: 0, y: 0, width: 3032 / 3420, height: 1 };

function overview(): AxcutDocument {
	const doc = createEmptyDocument({ projectId: "newproject_overview", title: "Overview" });
	const clip = (id: string, start: number) => ({
		id,
		assetId: "rec",
		sourceStartSec: start,
		sourceEndSec: start + 10,
		timelineStartSec: start,
		timelineEndSec: start + 10,
		wordRefs: [],
		origin: "system" as const,
		reason: "",
	});
	return {
		...doc,
		assets: [
			{
				id: "rec",
				kind: "video",
				label: "recording-1797271252480.mp4",
				originalPath: "/rec/recording-1797271252480.mp4",
				durationSec: 20,
				cameraTrack: null,
			},
		],
		timeline: { ...doc.timeline, clips: [clip("c1", 0), clip("c2", 10)] },
		zoomRanges: [
			{
				id: "z1",
				startMs: 1000,
				endMs: 3000,
				clipId: "c1",
				sourceStartSec: 1,
				sourceEndSec: 3,
				depth: 2,
				focus: { cx: 0.5, cy: 0.5 },
			},
		],
	};
}

describe("applyContentCropOffer", () => {
	beforeEach(() => {
		useProjectStore.getState().clear();
		clearHistory();
		useProjectStore.setState({
			projectId: "newproject_overview",
			document: overview(),
			status: "ready",
		});
	});

	it("crops every clip of the recording as one undo step", async () => {
		await expect(applyContentCropOffer("newproject_overview", "rec", CROP)).resolves.toBe(true);
		const doc = useProjectStore.getState().document as AxcutDocument;
		expect(doc.timeline.clips.map((c) => c.cropRegion)).toEqual([CROP, CROP]);
		expect(doc.zoomRanges[0].focus.cx).toBeCloseTo(0.5 / CROP.width, 9);
		expect(past).toHaveLength(1);

		expect(undo()).toBe(true);
		const undone = useProjectStore.getState().document as AxcutDocument;
		expect(undone.timeline.clips.map((c) => c.cropRegion)).toEqual([undefined, undefined]);
		expect(undone.zoomRanges[0].focus.cx).toBe(0.5);
	});

	it("does nothing once another project is open", async () => {
		await expect(applyContentCropOffer("another", "rec", CROP)).resolves.toBe(false);
		expect(past).toHaveLength(0);
	});
});

describe("useContentCropOffer", () => {
	const detect = vi.fn(async () => ({ success: true, result: { crop: null, source: "none" } }));
	const t = (key: string) => key;

	beforeEach(() => {
		detect.mockClear();
		localStorage.clear();
		(window as unknown as { electronAPI: unknown }).electronAPI = {
			detectRecordingContentCrop: detect,
		};
	});

	it("measures each uncropped recording once", async () => {
		const doc = overview();
		const { rerender } = renderHook(({ d }) => useContentCropOffer(d, t), {
			initialProps: { d: doc },
		});
		rerender({ d: { ...doc } });
		await waitFor(() => expect(detect).toHaveBeenCalledTimes(1));
	});

	it("offers nothing while cropping blank edges is turned off", async () => {
		localStorage.setItem(AUTO_CONTENT_CROP_KEY, "false");
		renderHook(() => useContentCropOffer(overview(), t));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(detect).not.toHaveBeenCalled();
	});
});
