// Shared camera-track resolution (P4 — per-asset media links). A project can
// hold multiple assets, each carrying its own (or no) `cameraTrack`. These
// helpers resolve which camera, if any, applies at a given point on the
// timeline, and whether the timeline has ANY camera at all — used to gate
// camera-only preview chrome and settings controls.

import type { AxcutAsset, AxcutCameraTrack, AxcutClip, AxcutClipCamera } from "../schema";
import { locateVirtualPosition } from "./virtual-preview";

export function resolveActiveCameraTrack(
	assets: AxcutAsset[],
	clips: AxcutClip[],
	currentTimeSec: number,
): AxcutCameraTrack | null {
	const position = locateVirtualPosition(clips, currentTimeSec);
	if (!position) return null;
	const activeAsset = assets.find((a) => a.id === position.clip.assetId);
	return clipCameraTrack(position.clip, activeAsset);
}

/** A camera recorded over a clip after the fact, in the asset camera's shape. */
function clipCameraAsTrack(camera: AxcutClipCamera): NonNullable<AxcutCameraTrack> {
	return {
		sourcePath: camera.sourcePath,
		startMs: 0,
		offsetMs: camera.offsetMs,
		visible: true,
		...(camera.width ? { width: camera.width } : {}),
		...(camera.height ? { height: camera.height } : {}),
	};
}

/**
 * The camera a clip shows: the one recorded over it after the fact ("Record face + voice",
 * `clip.camera`) when there is one, else its asset's own. The one place that precedence lives.
 */
export function clipCameraTrack(
	clip: Pick<AxcutClip, "camera">,
	asset: AxcutAsset | undefined,
): AxcutCameraTrack | null {
	if (clip.camera) return clipCameraAsTrack(clip.camera);
	return asset?.cameraTrack ?? null;
}

/** True when at least one clip currently on the timeline has a camera attached. */
export function hasAnyClipWithCamera(assets: AxcutAsset[], clips: AxcutClip[]): boolean {
	return clips.some(
		(clip) => clip.camera != null || assets.find((a) => a.id === clip.assetId)?.cameraTrack != null,
	);
}

/**
 * {@link assetCameraSource} for one clip: the camera recorded over the clip wins over the
 * asset's. Every producer that has the clip in hand must call this rather than the asset form,
 * or a face recorded after the fact is missing from that producer's picture.
 */
export function clipCameraSource(
	clip: Pick<AxcutClip, "camera">,
	asset: AxcutAsset | undefined,
): { path: string; offsetSec: number } {
	if (clip.camera) return { path: clip.camera.sourcePath, offsetSec: clip.camera.offsetMs / 1000 };
	return assetCameraSource(asset);
}

/**
 * THE answer to "which camera file does this asset contribute, and where does it
 * start". Every producer of a `CompositorClipInput` — the scene, the preview
 * overlay, the export dialog, the CLI exporter — must go through this, because
 * the native side compares the webcam path against the screen path to decide
 * whether a PiP gets drawn at all (`webcam_is_real`, frame_geometry.rs).
 *
 * `path: ""` is the ONE way to say "no camera". The alternative that used to
 * live in the export producers — substituting `asset.originalPath` — is banned:
 * it makes "no camera" indistinguishable from "the camera happens to be the
 * screen file", and it only ever worked because both fields were filled from
 * the same variable, so the two strings matched byte for byte. Any producer that
 * derived one of them differently (a separator, a case, a resolved vs. raw path
 * — all routine on Windows) would have re-opened issue #265, where the screen
 * recording is drawn into the webcam slot.
 *
 * `visible: false` counts as no camera, matching what the preview and scene
 * already did and what the export producers did NOT.
 */
export function assetCameraSource(asset: AxcutAsset | undefined): {
	path: string;
	offsetSec: number;
} {
	const cam = asset?.cameraTrack;
	if (!cam?.visible || !cam.sourcePath) return { path: "", offsetSec: 0 };
	return { path: cam.sourcePath, offsetSec: (cam.startMs + cam.offsetMs) / 1000 };
}
