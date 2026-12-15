/**
 * Finds the crop that shows only a recording's real content (see `contentCrop.ts`): from its
 * capture sidecar when the take wrote one, otherwise, where allowed, from a few frames decoded by
 * the bundled ffmpeg.
 */

import { spawn } from "node:child_process";
import { readFile, stat, writeFile } from "node:fs/promises";
import { resolveFfmpeg } from "./audioPeaks";
import {
	CAPTURE_SIDECAR_SUFFIX,
	type CaptureSidecar,
	type CropFractions,
	cropForContentBox,
	detectPaddingContentBox,
	type FrameEdgeProfile,
	frameEdgeProfile,
	parseVideoListing,
	readCaptureSidecar,
	sampleTimesSec,
} from "./contentCrop";

export type RecordingContentCropSource = "capture" | "frames" | "none";

export interface RecordingContentCropResult {
	/** The crop to apply, or null when the whole frame is content (or nothing could tell). */
	crop: CropFractions | null;
	source: RecordingContentCropSource;
}

/** One frame decode: a seek and one picture. Past this it is wedged. */
const FRAME_TIMEOUT_MS = 10_000;
/** Listing the input is only opening it. */
const LISTING_TIMEOUT_MS = 10_000;

export function captureSidecarPath(videoPath: string): string {
	return `${videoPath}${CAPTURE_SIDECAR_SUFFIX}`;
}

export async function writeCaptureSidecar(videoPath: string, sidecar: CaptureSidecar) {
	await writeFile(captureSidecarPath(videoPath), JSON.stringify(sidecar, null, 2), "utf-8");
}

async function readSidecar(videoPath: string): Promise<CaptureSidecar | null> {
	try {
		return readCaptureSidecar(JSON.parse(await readFile(captureSidecarPath(videoPath), "utf-8")));
	} catch {
		return null;
	}
}

function listVideo(ffmpeg: string, videoPath: string) {
	return new Promise<ReturnType<typeof parseVideoListing>>((resolve) => {
		let listing = "";
		const child = spawn(ffmpeg, ["-hide_banner", "-i", videoPath], {
			stdio: ["ignore", "ignore", "pipe"],
			timeout: LISTING_TIMEOUT_MS,
			killSignal: "SIGKILL",
		});
		child.stderr.on("data", (chunk: Buffer) => {
			listing += chunk.toString();
		});
		child.once("error", () => resolve(null));
		child.once("close", () => resolve(parseVideoListing(listing)));
	});
}

/** One gray frame at `seconds`, or null when it could not be decoded whole. */
function decodeGrayFrame(
	ffmpeg: string,
	videoPath: string,
	seconds: number,
	width: number,
	height: number,
) {
	return new Promise<Uint8Array | null>((resolve) => {
		const size = width * height;
		const frame = Buffer.alloc(size);
		let filled = 0;
		const child = spawn(
			ffmpeg,
			[
				"-v",
				"error",
				"-ss",
				String(seconds),
				"-i",
				videoPath,
				"-frames:v",
				"1",
				"-f",
				"rawvideo",
				"-pix_fmt",
				"gray",
				"-",
			],
			{ stdio: ["ignore", "pipe", "ignore"], timeout: FRAME_TIMEOUT_MS, killSignal: "SIGKILL" },
		);
		child.stdout.on("data", (chunk: Buffer) => {
			const room = size - filled;
			if (room <= 0) return;
			chunk.copy(frame, filled, 0, Math.min(room, chunk.length));
			filled += Math.min(room, chunk.length);
		});
		child.once("error", () => resolve(null));
		child.once("close", () =>
			resolve(filled === size ? new Uint8Array(frame.buffer, 0, size) : null),
		);
	});
}

async function detectFromFrames(
	videoPath: string,
	durationSec: number | undefined,
): Promise<CropFractions | null> {
	const ffmpeg = resolveFfmpeg();
	if (!ffmpeg) return null;
	const listed = await listVideo(ffmpeg, videoPath);
	if (!listed) return null;
	const { width, height } = listed;
	const profiles: FrameEdgeProfile[] = [];
	for (const seconds of sampleTimesSec(durationSec ?? listed.durationSec)) {
		const gray = await decodeGrayFrame(ffmpeg, videoPath, seconds, width, height);
		if (gray) profiles.push(frameEdgeProfile(gray, width, height));
	}
	const box = detectPaddingContentBox(width, height, profiles);
	return box ? cropForContentBox(box, width, height) : null;
}

const cache = new Map<string, RecordingContentCropResult>();

/**
 * The crop for `videoPath`. `allowFrameSampling` gates the ffmpeg path (a second or two per
 * recording); without it only the capture sidecar answers. Results are cached per file version.
 */
export async function detectRecordingContentCrop(
	videoPath: string,
	options: { durationSec?: number; allowFrameSampling: boolean },
): Promise<RecordingContentCropResult> {
	const sidecar = await readSidecar(videoPath);
	if (sidecar) {
		const crop = sidecar.contentBox
			? cropForContentBox(sidecar.contentBox, sidecar.width, sidecar.height)
			: null;
		return { crop, source: "capture" };
	}
	if (!options.allowFrameSampling) return { crop: null, source: "none" };
	let key: string;
	try {
		const info = await stat(videoPath);
		key = `${videoPath}|${info.size}|${info.mtimeMs}`;
	} catch {
		return { crop: null, source: "none" };
	}
	const cached = cache.get(key);
	if (cached) return cached;
	const crop = await detectFromFrames(videoPath, options.durationSec);
	const result: RecordingContentCropResult = crop
		? { crop, source: "frames" }
		: { crop: null, source: "none" };
	cache.set(key, result);
	return result;
}
