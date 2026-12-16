// @vitest-environment jsdom
// Exporting some of the project's scenes: one file each, or one file of several.
import "@testing-library/jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/native", () => ({
	exportMultiNative: vi.fn(),
	exportGifNative: vi.fn(),
	cancelExportNative: vi.fn(),
	useIsCpuCompositor: () => false,
}));

import { toast } from "sonner";
import { I18nProvider } from "@/contexts/I18nContext";
import { type AxcutDocument, axcutSchemaVersion, documentSchema } from "@/lib/ai-edition/schema";
import { cancelExportNative, exportMultiNative } from "@/native";
import { ExportDialog } from "./ExportDialog";

const DOC: AxcutDocument = documentSchema.parse({
	schemaVersion: axcutSchemaVersion,
	project: {
		id: "p",
		title: "Demo",
		createdAt: "2026-12-16T10:00:00Z",
		updatedAt: "2026-12-16T10:00:00Z",
		primaryAssetId: "a",
	},
	assets: ["a", "b", "c"].map((id) => ({
		id,
		kind: "video",
		label: id,
		originalPath: `/tmp/${id}.mp4`,
		durationSec: 10,
		cameraTrack: null,
		video: { codec: "h264", width: 1920, height: 1080, fps: 60 },
	})),
	transcript: null,
	transcripts: [],
	timeline: {
		clips: ["a", "b", "c"].map((id, i) => ({
			id: `clip-${id}`,
			assetId: id,
			sourceStartSec: 0,
			sourceEndSec: 10,
			timelineStartSec: i * 10,
			timelineEndSec: (i + 1) * 10,
			origin: "user",
		})),
		sceneNames: { a: "Intro", c: "Wrap: up" },
	},
	annotations: [],
	zoomRanges: [],
	audioTracks: [],
	legacyEditor: { aspectRatio: "16:9" },
});

const pickExportSavePath = vi.fn(async (name: string) => ({ success: true, path: `/out/${name}` }));
const pickExportFolder = vi.fn(async (names: string[]) => ({
	success: true,
	paths: names.map((name) => `/out/${name}`),
}));
const exported = () =>
	vi
		.mocked(exportMultiNative)
		.mock.calls.map(([clips, path]) => [path, clips.map((clip) => clip.screenPath)]);

beforeEach(() => {
	vi.mocked(exportMultiNative).mockResolvedValue({ videoDurationS: 10, wallS: 1 } as never);
	window.electronAPI = {
		pickExportSavePath,
		pickExportFolder,
		onNativeExportProgress: () => () => undefined,
	} as unknown as Window["electronAPI"];
	render(
		<I18nProvider>
			<ExportDialog open onClose={() => undefined} document={DOC} />
		</I18nProvider>,
	);
});
afterEach(() => {
	cleanup();
	vi.resetAllMocks();
	pickExportSavePath.mockImplementation(async (name) => ({ success: true, path: `/out/${name}` }));
	pickExportFolder.mockImplementation(async (names) => ({
		success: true,
		paths: names.map((name) => `/out/${name}`),
	}));
});

const choose = (...labels: string[]) => {
	fireEvent.click(screen.getByRole("button", { name: "Choose scenes" }));
	for (const label of labels) fireEvent.click(screen.getByLabelText(`Export ${label}`));
};

it("exports the whole project by default", async () => {
	fireEvent.click(screen.getByRole("button", { name: "Export MP4" }));
	await screen.findByTestId("export-show-in-folder");
	expect(exported()).toEqual([["/out/Demo.mp4", ["/tmp/a.mp4", "/tmp/b.mp4", "/tmp/c.mp4"]]]);
});

it("exports one scene under its own name", async () => {
	choose();
	expect(screen.getByRole("button", { name: "Export MP4" })).toBeDisabled();
	fireEvent.click(screen.getByLabelText("Export Scene 2"));
	fireEvent.click(screen.getByRole("button", { name: "Export MP4" }));
	await screen.findByTestId("export-show-in-folder");
	expect(exported()).toEqual([["/out/Scene 2.mp4", ["/tmp/b.mp4"]]]);
	expect(pickExportFolder).not.toHaveBeenCalled();
});

it("exports several scenes as a file each", async () => {
	choose("Wrap: up", "Intro");
	fireEvent.click(screen.getByRole("button", { name: "Export 2 files" }));
	await screen.findByTestId("export-show-in-folder");
	expect(exported()).toEqual([
		["/out/Intro.mp4", ["/tmp/a.mp4"]],
		["/out/Wrap up.mp4", ["/tmp/c.mp4"]],
	]);
	expect(screen.getByText(/2 files saved to/)).toHaveTextContent("/out");
});

it("exports several scenes as one video", async () => {
	choose("Intro", "Wrap: up");
	fireEvent.click(screen.getByRole("button", { name: "One combined video" }));
	fireEvent.click(screen.getByRole("button", { name: "Export MP4" }));
	await screen.findByTestId("export-show-in-folder");
	expect(exported()).toEqual([["/out/Demo.mp4", ["/tmp/a.mp4", "/tmp/c.mp4"]]]);
});

it("uses a name typed just before exporting", async () => {
	choose("Scene 2");
	const field = screen.getByLabelText("Name of Scene 2");
	fireEvent.focus(field);
	fireEvent.change(field, { target: { value: "Log in" } });
	fireEvent.blur(field);
	fireEvent.click(screen.getByRole("button", { name: "Export MP4" }));
	await screen.findByTestId("export-show-in-folder");
	expect(exported()[0][0]).toBe("/out/Log in.mp4");
});

it("a cancel that comes too late for one file still stops the rest", async () => {
	let finish: (value: never) => void = () => undefined;
	vi.mocked(exportMultiNative).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
	vi.mocked(cancelExportNative).mockResolvedValue({ accepted: false } as never);
	choose("Intro", "Scene 2");
	fireEvent.click(screen.getByRole("button", { name: "Export 2 files" }));
	await waitFor(() => expect(exportMultiNative).toHaveBeenCalledTimes(1));
	fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
	await waitFor(() => expect(cancelExportNative).toHaveBeenCalled());
	finish({ videoDurationS: 10, wallS: 1 } as never);
	await waitFor(() => expect(toast.info).toHaveBeenCalled());
	expect(exportMultiNative).toHaveBeenCalledTimes(1);
});

it("says which scene failed and how many were finished", async () => {
	vi.mocked(exportMultiNative)
		.mockResolvedValueOnce({ videoDurationS: 10, wallS: 1 } as never)
		.mockRejectedValueOnce(new Error("disk full"));
	choose("Intro", "Scene 2");
	fireEvent.click(screen.getByRole("button", { name: "Export 2 files" }));
	expect(await screen.findByText(/Scene 2: disk full.*already finished: 1/)).toBeInTheDocument();
});

it("opens with the choices the chat made", async () => {
	cleanup();
	render(
		<I18nProvider>
			<ExportDialog
				open
				onClose={() => undefined}
				document={DOC}
				preset={{ format: "mp4", sceneIds: ["a", "c"], combine: false }}
			/>
		</I18nProvider>,
	);
	fireEvent.click(await screen.findByRole("button", { name: "Export 2 files" }));
	await screen.findByTestId("export-show-in-folder");
	expect(exported().map(([path]) => path)).toEqual(["/out/Intro.mp4", "/out/Wrap up.mp4"]);
});
