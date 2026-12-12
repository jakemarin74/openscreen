// The pictures a card is made of, drawn in the renderer: the flat background (both the card's
// still clip and its full-frame annotation) and the logo's stored copy.

/** Width of the background picture. Flat colour, so a PNG this size is a few KB. */
const BACKGROUND_WIDTH = 1920;
/** The stored logo is scaled down to fit this square: plenty for a card, small in storage. */
const LOGO_MAX_SIDE = 512;

/** The background's size for a frame of this aspect, even on both sides (the still is H.264). */
export function backgroundSize(aspect: number): { width: number; height: number } {
	const safe = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
	const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
	return safe >= 1
		? { width: BACKGROUND_WIDTH, height: even(BACKGROUND_WIDTH / safe) }
		: { width: even(BACKGROUND_WIDTH * safe), height: BACKGROUND_WIDTH };
}

/** `maxSide`-bounded size of an image, never scaled up. */
export function fitWithin(
	width: number,
	height: number,
	maxSide = LOGO_MAX_SIDE,
): { width: number; height: number } {
	const k = Math.min(1, maxSide / Math.max(width, height, 1));
	return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
	return new Promise((resolve, reject) => {
		canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not draw the card"))));
	});
}

/** A flat `color` picture at the frame's shape, as PNG bytes and as a data URL. */
export async function drawCardBackground(
	color: string,
	aspect: number,
): Promise<{ bytes: ArrayBuffer; dataUrl: string }> {
	const { width, height } = backgroundSize(aspect);
	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("Could not draw the card");
	ctx.fillStyle = color;
	ctx.fillRect(0, 0, width, height);
	const dataUrl = canvas.toDataURL("image/png");
	const bytes = await (await canvasToBlob(canvas)).arrayBuffer();
	return { bytes, dataUrl };
}

/** An image file as a PNG data URL, scaled down to fit `LOGO_MAX_SIDE`. Transparency is kept. */
export async function readLogoFile(file: File): Promise<string> {
	const bitmap = await createImageBitmap(file);
	try {
		const { width, height } = fitWithin(bitmap.width, bitmap.height);
		const canvas = document.createElement("canvas");
		canvas.width = width;
		canvas.height = height;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("Could not read the image");
		ctx.drawImage(bitmap, 0, 0, width, height);
		return canvas.toDataURL("image/png");
	} finally {
		bitmap.close();
	}
}
