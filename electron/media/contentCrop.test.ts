import { describe, expect, it } from "vitest";
import {
	contentBoxFromFrameGeometries,
	cropForContentBox,
	detectPaddingContentBox,
	type FrameEdgeProfile,
	frameEdgeProfile,
	parseVideoListing,
	readCaptureSidecar,
	sampleTimesSec,
} from "./contentCrop";

// The evidence take: Chrome in a full-screen Space on a MacBook Air 15", 3420x1902 frame whose
// content is 3032 px wide, then exact black. Measured column maxima at the edge: 250 at 3031,
// then 2, 2, 1, 1 (encoder ringing), then 0.
const W = 3420;
const H = 1902;
const CONTENT_W = 3032;

function profile(
	width: number,
	height: number,
	column: (x: number) => number,
	row: (y: number) => number = () => 250,
): FrameEdgeProfile {
	return {
		columnMax: Uint8Array.from({ length: width }, (_, x) => column(x)),
		rowMax: Uint8Array.from({ length: height }, (_, y) => row(y)),
	};
}

const ringing = [2, 2, 1, 1];
const paddedFrame = (contentLevel = 250) =>
	profile(W, H, (x) =>
		x < CONTENT_W ? contentLevel : x - CONTENT_W < ringing.length ? ringing[x - CONTENT_W] : 0,
	);

describe("detectPaddingContentBox", () => {
	it("finds the evidence take's content box", () => {
		const box = detectPaddingContentBox(W, H, [paddedFrame(), paddedFrame(), paddedFrame()]);
		expect(box).toEqual({ x: 0, y: 0, width: CONTENT_W, height: H });
		expect(cropForContentBox(box!, W, H)).toEqual({
			x: 0,
			y: 0,
			width: CONTENT_W / W,
			height: 1,
		});
	});

	it("skips an all-black frame and still decides from the others", () => {
		const black = profile(
			W,
			H,
			() => 0,
			() => 0,
		);
		expect(detectPaddingContentBox(W, H, [black, paddedFrame(), paddedFrame()])?.width).toBe(
			CONTENT_W,
		);
	});

	it("needs at least two frames with content", () => {
		const black = profile(
			W,
			H,
			() => 0,
			() => 0,
		);
		expect(detectPaddingContentBox(W, H, [black, paddedFrame()])).toBeNull();
	});

	it("does not crop when one frame shows content reaching the edge", () => {
		const full = profile(W, H, () => 200);
		expect(detectPaddingContentBox(W, H, [paddedFrame(), full, paddedFrame()])).toBeNull();
	});

	it("takes the narrowest strip over all frames", () => {
		const wider = profile(W, H, (x) => (x < 3200 ? 250 : 0));
		expect(detectPaddingContentBox(W, H, [paddedFrame(), wider])?.width).toBe(3200);
	});

	it("ignores a strip under 2% of the width", () => {
		const thin = profile(W, H, (x) => (x < W - 40 ? 250 : 0));
		expect(detectPaddingContentBox(W, H, [thin, thin])).toBeNull();
	});

	it("never crops a dark page: a near-black strip that is not exact black", () => {
		const dark = profile(W, H, (x) => (x < CONTENT_W ? 250 : 6));
		expect(detectPaddingContentBox(W, H, [dark, dark, dark])).toBeNull();
	});

	it("never crops when the left edge is black too (letterboxed or dark content)", () => {
		const both = profile(W, H, (x) => (x < 100 || x >= CONTENT_W ? 0 : 250));
		expect(detectPaddingContentBox(W, H, [both, both])).toBeNull();
	});

	it("finds a bottom strip, and refuses one on both axes", () => {
		const bottom = profile(
			1920,
			1200,
			() => 250,
			(y) => (y < 1080 ? 250 : 0),
		);
		expect(detectPaddingContentBox(1920, 1200, [bottom, bottom])).toEqual({
			x: 0,
			y: 0,
			width: 1920,
			height: 1080,
		});
		const corner = profile(
			1920,
			1200,
			(x) => (x < 1800 ? 250 : 0),
			(y) => (y < 1080 ? 250 : 0),
		);
		expect(detectPaddingContentBox(1920, 1200, [corner, corner])).toBeNull();
	});

	it("ignores profiles of the wrong size", () => {
		const small = profile(100, 100, () => 250);
		expect(detectPaddingContentBox(W, H, [small, small])).toBeNull();
	});
});

describe("frameEdgeProfile", () => {
	it("reduces a gray frame to column and row maxima", () => {
		// 4x2: right column black, bottom row dimmer.
		const gray = Uint8Array.from([10, 20, 30, 0, 5, 6, 7, 0]);
		const { columnMax, rowMax } = frameEdgeProfile(gray, 4, 2);
		expect([...columnMax]).toEqual([10, 20, 30, 0]);
		expect([...rowMax]).toEqual([30, 7]);
	});
});

describe("contentBoxFromFrameGeometries", () => {
	// The helper's report for the evidence take: content 1516 x 951 pt at 2x in a 3420x1902 buffer.
	const geometry = {
		outputWidth: W,
		outputHeight: H,
		scaleFactor: 2,
		contentRect: { x: 0, y: 0, width: 1516, height: 951 },
	};

	it("converts the reported content rect to output pixels", () => {
		expect(contentBoxFromFrameGeometries([geometry])).toEqual({
			width: W,
			height: H,
			contentBox: { x: 0, y: 0, width: CONTENT_W, height: H },
		});
	});

	it("takes the union of mid-take changes, rounded outward", () => {
		const wider = { ...geometry, contentRect: { x: 0, y: 0, width: 1600.3, height: 951 } };
		expect(contentBoxFromFrameGeometries([geometry, wider])?.contentBox.width).toBe(3201);
	});

	it("gives up when the output size changes or nothing was reported", () => {
		expect(contentBoxFromFrameGeometries([])).toBeNull();
		expect(
			contentBoxFromFrameGeometries([geometry, { ...geometry, outputWidth: 1000 }]),
		).toBeNull();
	});
});

describe("cropForContentBox", () => {
	it("returns null when the padding is negligible", () => {
		expect(cropForContentBox({ x: 0, y: 0, width: W - 10, height: H }, W, H)).toBeNull();
		expect(cropForContentBox({ x: 0, y: 0, width: W, height: H }, W, H)).toBeNull();
	});
});

describe("readCaptureSidecar", () => {
	it("accepts a box or null and rejects anything else", () => {
		const box = { x: 0, y: 0, width: CONTENT_W, height: H };
		expect(readCaptureSidecar({ version: 1, width: W, height: H, contentBox: box })).toEqual({
			version: 1,
			width: W,
			height: H,
			contentBox: box,
		});
		expect(
			readCaptureSidecar({ version: 1, width: W, height: H, contentBox: null })?.contentBox,
		).toBe(null);
		expect(readCaptureSidecar({ version: 2, width: W, height: H, contentBox: null })).toBeNull();
		expect(readCaptureSidecar({ version: 1, width: W, height: H })).toBeNull();
		expect(readCaptureSidecar("nope")).toBeNull();
	});
});

describe("parseVideoListing", () => {
	it("reads the size and duration from ffmpeg's listing", () => {
		const listing = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'recording.mp4':
  Duration: 00:01:18.54, start: 0.000000, bitrate: 2533 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 3420x1902, 2400 kb/s, 60 fps
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s`;
		expect(parseVideoListing(listing)).toEqual({ width: 3420, height: 1902, durationSec: 78.54 });
		expect(parseVideoListing("no video here")).toBeNull();
	});
});

describe("sampleTimesSec", () => {
	it("spreads samples over the recording, with a fallback when its length is unknown", () => {
		expect(sampleTimesSec(100)).toEqual([10, 30, 50, 70, 90]);
		expect(sampleTimesSec(undefined)).toEqual([0.5, 2, 5]);
	});
});
