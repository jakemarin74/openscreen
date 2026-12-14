#!/usr/bin/env node
/**
 * Repairs the editable cursor of a macOS WINDOW take recorded before the ScreenCaptureKit helper
 * reported frame geometry, when the window was in a full-screen Space (or anything else that
 * made ScreenCaptureKit draw more than the window's frame): the video then has black padding on
 * the right and the drawn cursor sits above and right of the pointer.
 *
 * The picture holds what is needed: the width of the drawn content gives the scale, and the
 * window's frame is the output frame in points (see `legacyWindowTakeGeometry`). Display takes
 * and takes without padding are left alone.
 *
 *   node scripts/remap-mac-window-cursor.mts <recording.mp4> [--scale 2] [--content-width <px>] [--write]
 *
 * Without --content-width the content box is measured with `ffmpeg` (must be on PATH). Without
 * --write it only prints what it would do. With --write the sidecar is rewritten and the
 * original kept next to it as `<name>.cursor.json.orig`.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import {
	legacyWindowTakeGeometry,
	macWindowVideoBounds,
	renormalizePoint,
} from "../electron/native-bridge/cursor/recording/macWindowCaptureGeometry.ts";

const BLACK_THRESHOLD = 12;

function argValue(name: string): string | undefined {
	const index = process.argv.indexOf(name);
	return index > 0 ? process.argv[index + 1] : undefined;
}

function probeSize(video: string): { width: number; height: number } {
	const output = execFileSync(
		"ffprobe",
		[
			"-v",
			"error",
			"-select_streams",
			"v:0",
			"-show_entries",
			"stream=width,height",
			"-of",
			"csv=p=0",
			video,
		],
		{ encoding: "utf8" },
	).trim();
	const [width, height] = output.split(",").map(Number);
	return { width, height };
}

/**
 * Rightmost non-black pixel over a few frames: the drawn content's width. The padding this
 * repairs is on the right only (the content is scaled to fit the height), so the content fills
 * the full height; measuring the bottom too would mistake a dark page footer for padding.
 */
function measureContent(video: string, width: number, height: number) {
	let right = 0;
	for (const seconds of [0.5, 2, 5]) {
		let frame: Buffer;
		try {
			frame = execFileSync(
				"ffmpeg",
				[
					"-v",
					"error",
					"-ss",
					String(seconds),
					"-i",
					video,
					"-frames:v",
					"1",
					"-f",
					"rawvideo",
					"-pix_fmt",
					"gray",
					"-",
				],
				{ maxBuffer: width * height + 1024 },
			);
		} catch {
			continue;
		}
		if (frame.length < width * height) continue;
		for (let y = 0; y < height; y++) {
			for (let x = width - 1; x > right; x--) {
				if (frame[y * width + x] > BLACK_THRESHOLD) {
					right = x;
					break;
				}
			}
		}
	}
	return { contentWidth: right + 1, contentHeight: height };
}

const video = process.argv[2];
if (!video || !existsSync(video)) {
	console.error(
		"usage: node scripts/remap-mac-window-cursor.mts <recording.mp4> [--scale 2] [--content-width <px>] [--write]",
	);
	process.exit(2);
}
const sidecar = `${video}.cursor.json`;
const scale = Number(argValue("--scale") ?? 2);
const { width, height } = probeSize(video);
const measured = argValue("--content-width")
	? { contentWidth: Number(argValue("--content-width")), contentHeight: height }
	: measureContent(video, width, height);

if (measured.contentWidth >= width - 2) {
	console.log(
		`No black padding on the right (${measured.contentWidth} of ${width} px): nothing to fix.`,
	);
	process.exit(0);
}

const { window, geometry } = legacyWindowTakeGeometry(
	width,
	height,
	scale,
	measured.contentWidth,
	measured.contentHeight,
);
const bounds = macWindowVideoBounds(window, geometry);
// Always map from the original samples: a second run must not shift the cursor again, nor
// overwrite the backup with already-mapped samples.
const backup = `${sidecar}.orig`;
const source = existsSync(backup) ? backup : sidecar;
const data = JSON.parse(readFileSync(source, "utf8")) as {
	samples: Array<{ cx: number; cy: number }>;
};
for (const sample of data.samples) {
	const point = renormalizePoint(sample, window, bounds);
	sample.cx = Math.min(1, Math.max(0, point.cx));
	sample.cy = Math.min(1, Math.max(0, point.cy));
}
console.log(
	`Content ${measured.contentWidth}x${measured.contentHeight} of ${width}x${height} px, scale ${geometry.contentScale.toFixed(4)}; ${data.samples.length} samples re-mapped.`,
);
if (process.argv.includes("--write")) {
	if (!existsSync(backup)) {
		copyFileSync(sidecar, backup);
	}
	writeFileSync(sidecar, JSON.stringify(data));
	console.log(`Wrote ${sidecar} from ${source} (original kept as ${backup}).`);
} else {
	console.log("Dry run: pass --write to rewrite the sidecar.");
}
