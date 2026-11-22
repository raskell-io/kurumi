/**
 * QR codes for pairing devices: drawing one (qrcode-generator) and reading
 * one from a camera frame (the browser's BarcodeDetector where it exists,
 * jsQR elsewhere, e.g. Safari). Both libraries load on first use.
 */

export interface QrDrawing {
	/** Modules per side, without the quiet zone. */
	size: number;
	/** SVG path data, one unit per module, origin at the code's top left. */
	path: string;
}

/** The QR code for `text` as an SVG path. */
export async function drawQr(text: string): Promise<QrDrawing> {
	const { default: qrcode } = await import('qrcode-generator');
	const qr = qrcode(0, 'M');
	qr.addData(text);
	qr.make();
	const size = qr.getModuleCount();
	let path = '';
	for (let row = 0; row < size; row++) {
		for (let col = 0; col < size; col++) {
			if (!qr.isDark(row, col)) continue;
			// Runs of dark modules become one rectangle.
			let end = col;
			while (end + 1 < size && qr.isDark(row, end + 1)) end++;
			path += `M${col} ${row}h${end - col + 1}v1h-${end - col + 1}z`;
			col = end;
		}
	}
	return { size, path };
}

/** The text of a QR code in these pixels, or null. */
export async function readQrPixels(image: ImageData): Promise<string | null> {
	const { default: jsQR } = await import('jsqr');
	return jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' })?.data || null;
}

interface BarcodeDetectorLike {
	detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
type BarcodeDetectorClass = {
	new (options: { formats: string[] }): BarcodeDetectorLike;
	getSupportedFormats(): Promise<string[]>;
};

let detector: Promise<BarcodeDetectorLike | null> | null = null;
function nativeDetector(): Promise<BarcodeDetectorLike | null> {
	detector ??= (async () => {
		const Detector = (globalThis as { BarcodeDetector?: BarcodeDetectorClass }).BarcodeDetector;
		if (!Detector) return null;
		try {
			return (await Detector.getSupportedFormats()).includes('qr_code') ? new Detector({ formats: ['qr_code'] }) : null;
		} catch {
			return null;
		}
	})();
	return detector;
}

/** The text of a QR code the camera currently sees, or null. `canvas` is scratch space. */
export async function readQrFromVideo(video: HTMLVideoElement, canvas: HTMLCanvasElement): Promise<string | null> {
	if (video.readyState < 2 || !video.videoWidth) return null;
	const native = await nativeDetector();
	if (native) {
		try {
			const found = await native.detect(video);
			if (found[0]?.rawValue) return found[0].rawValue;
			return null;
		} catch {
			// Fall through to jsQR for this frame.
		}
	}
	// A frame this size is read in a few milliseconds and still resolves a code filling a third of it.
	const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
	canvas.width = Math.round(video.videoWidth * scale);
	canvas.height = Math.round(video.videoHeight * scale);
	const ctx = canvas.getContext('2d', { willReadFrequently: true });
	if (!ctx) return null;
	ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
	return readQrPixels(ctx.getImageData(0, 0, canvas.width, canvas.height));
}
