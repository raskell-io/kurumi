/**
 * Reading PDFs outside the viewer: opening a stored file with pdf.js
 * (loaded on first use), drawing a page or a region of one, and its
 * lines of text. Used by the practice exams (src/lib/study/exercises.ts).
 */

import type { PDFDocumentProxy } from 'pdfjs-dist';
import { getBlob } from '$lib/db/blob-store';
import type { ExercisePart } from '$lib/db/types';
import { linesOfPage, type PageLine } from '$lib/study/exercises';

let pdfjs: typeof import('pdfjs-dist') | null = null;
export async function loadPdfjs(): Promise<typeof import('pdfjs-dist')> {
	if (pdfjs) return pdfjs;
	const [lib, worker] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]);
	lib.GlobalWorkerOptions.workerSrc = worker.default;
	pdfjs = lib as unknown as typeof import('pdfjs-dist');
	return pdfjs;
}

/** The file isn't on this device (another device added it and sync hasn't brought it yet). */
export class MissingFileError extends Error {}

// pdf.js (5.4) keeps the page count of the document opened last in one place
// shared by all of them, so a second open document makes the first refuse its
// later pages ("Invalid page request"). One document is open here at a time;
// asking for another closes it first. The viewer opens its own and says so
// (`forgetOpenPdf`), so the next use here opens anew.
let current: { ref: string; doc: Promise<PDFDocumentProxy> } | null = null;

/** A stored PDF, kept open for the next exercise of the same exam. */
export function pdfDocument(ref: string): Promise<PDFDocumentProxy> {
	if (current?.ref === ref) return current.doc;
	const previous = current;
	const doc = (async () => {
		if (previous) await previous.doc.then((d) => d.destroy()).catch(() => {});
		const [lib, stored] = await Promise.all([loadPdfjs(), getBlob(ref)]);
		if (!stored) throw new MissingFileError(ref);
		const data = new Uint8Array(await stored.blob.arrayBuffer());
		return lib.getDocument({ data, isEvalSupported: false }).promise;
	})();
	const mine = { ref, doc };
	current = mine;
	doc.catch(() => current === mine && (current = null));
	return doc;
}

/** Another part of the app opened a PDF of its own: what is open here can't be trusted any more. */
export function forgetOpenPdf(): void {
	const previous = current;
	current = null;
	void previous?.doc.then((d) => d.destroy()).catch(() => {});
}

/** Draw a page, or the part of it inside `rect` (shares of the page), `width` CSS pixels wide. */
export async function drawRegion(doc: PDFDocumentProxy, part: ExercisePart, width: number): Promise<HTMLCanvasElement> {
	const page = await doc.getPage(Math.min(doc.numPages, Math.max(1, part.page)));
	const base = page.getViewport({ scale: 1 });
	const [x, y, w, h] = part.rect;
	const ratio = Math.min(3, window.devicePixelRatio || 1);
	// Sharp at the width shown, without drawing a page larger than a phone can hold.
	const scale = Math.min(4, (width * ratio) / Math.max(1, base.width * w));
	const viewport = page.getViewport({ scale });
	const whole = document.createElement('canvas');
	whole.width = Math.ceil(viewport.width);
	whole.height = Math.ceil(viewport.height);
	await page.render({ canvasContext: whole.getContext('2d')!, canvas: whole, viewport }).promise;
	const out = document.createElement('canvas');
	out.width = Math.max(1, Math.round(whole.width * w));
	out.height = Math.max(1, Math.round(whole.height * h));
	out.getContext('2d')!.drawImage(whole, Math.round(whole.width * x), Math.round(whole.height * y), out.width, out.height, 0, 0, out.width, out.height);
	whole.width = whole.height = 0;
	out.style.width = '100%';
	out.style.height = 'auto';
	return out;
}

/** Every page's lines of text. A scan has none. */
export async function pdfLines(doc: PDFDocumentProxy): Promise<PageLine[][]> {
	const pages: PageLine[][] = [];
	for (let n = 1; n <= doc.numPages; n++) {
		const page = await doc.getPage(n);
		const content = await page.getTextContent();
		const items = content.items.filter((item): item is typeof item & { str: string; transform: number[]; height: number } => 'str' in item);
		pages.push(linesOfPage(items, page.getViewport({ scale: 1 }).height));
	}
	return pages;
}
