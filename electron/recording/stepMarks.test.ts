import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	clearPendingStepMarks,
	readStepMarks,
	setPendingStepMarks,
	stepMarksPathFor,
	writePendingStepMarks,
} from "./stepMarks";

let dir: string;

beforeEach(async () => {
	dir = await fs.mkdtemp(path.join(os.tmpdir(), "steps-"));
	clearPendingStepMarks();
});

afterEach(async () => {
	await fs.rm(dir, { recursive: true, force: true });
});

describe("step marks sidecar", () => {
	it("writes the pending steps beside the video and reads them back", async () => {
		const video = path.join(dir, "recording-1.mp4");
		setPendingStepMarks({
			version: 1,
			steps: [
				{ title: "Log in", startMs: 0 },
				{ title: "Open usage", startMs: 3_500 },
			],
		});
		await writePendingStepMarks(video);
		expect(stepMarksPathFor(video)).toBe(`${video}.steps.json`);
		expect(await readStepMarks(video)).toEqual({
			version: 1,
			steps: [
				{ title: "Log in", startMs: 0 },
				{ title: "Open usage", startMs: 3_500 },
			],
		});
	});

	it("writes nothing for a take without steps, even after an earlier take had some", async () => {
		setPendingStepMarks({
			version: 1,
			steps: [
				{ title: "a", startMs: 0 },
				{ title: "b", startMs: 900 },
			],
		});
		const first = path.join(dir, "first.mp4");
		await writePendingStepMarks(first);
		expect(await readStepMarks(first)).not.toBeNull();
		const second = path.join(dir, "second.mp4");
		await writePendingStepMarks(second);
		await expect(fs.access(stepMarksPathFor(second))).rejects.toThrow();
		expect(await readStepMarks(second)).toBeNull();
	});

	it("writes nothing for a take that never left step 1", async () => {
		setPendingStepMarks({ version: 1, steps: [{ title: "Log in", startMs: 0 }] });
		const video = path.join(dir, "one.mp4");
		await writePendingStepMarks(video);
		expect(await readStepMarks(video)).toBeNull();
	});

	it("drops an unreadable push", async () => {
		expect(setPendingStepMarks("nonsense")).toBeNull();
		const video = path.join(dir, "x.mp4");
		await writePendingStepMarks(video);
		expect(await readStepMarks(video)).toBeNull();
	});
});
