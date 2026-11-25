/**
 * Full-screen image viewer (ImageViewer.svelte, mounted in the layout).
 * Opened by clicking an image in the editor or in read mode; `images`
 * lets ← / → step through the other images of the same note.
 */

import { parseImageAlt } from '$lib/image-size';
import { writable } from 'svelte/store';

export interface ViewerImage {
	src: string; // displayable URL (blob: refs already resolved)
	alt: string;
}

export interface ViewerState {
	images: ViewerImage[];
	index: number;
	/** Crop the image at this index, where the opener can (the editor of a note it may change). */
	crop?: (index: number) => void;
	/** Show the image at this index this wide in the note (null: its own size), where the opener can. */
	resize?: (index: number, width: number | null) => void;
}

export const imageViewer = writable<ViewerState | null>(null);

export function openImageViewer(
	images: ViewerImage[],
	index = 0,
	crop?: (index: number) => void,
	resize?: (index: number, width: number | null) => void
): void {
	if (images.length === 0) return;
	imageViewer.set({ images, index: Math.min(Math.max(index, 0), images.length - 1), crop, resize });
}

export function closeImageViewer(): void {
	imageViewer.set(null);
}

/**
 * Collect the viewable images inside `container` and open the one clicked.
 * `crop`, when given, is offered in the viewer and called with the image
 * element to crop.
 */
export function openImageFromContainer(
	container: Element,
	clicked: HTMLImageElement,
	crop?: (img: HTMLImageElement) => void,
	resize?: (img: HTMLImageElement, width: number | null) => void
): void {
	const imgs = [...container.querySelectorAll<HTMLImageElement>('img')].filter(isViewable);
	const index = Math.max(0, imgs.indexOf(clicked));
	openImageViewer(
		imgs.map((img) => ({ src: img.currentSrc || img.src, alt: parseImageAlt(img.alt).text })),
		index,
		crop && ((at) => imgs[at]?.isConnected && crop(imgs[at])),
		resize && ((at, width) => imgs[at]?.isConnected && resize(imgs[at], width))
	);
}

/**
 * Real content images: not ProseMirror's spacer, not the audio player
 * stand-ins, and with a displayable src (an internal `blob:<id>` ref that
 * hasn't been resolved to an object URL yet can't be shown).
 */
export function isViewable(img: HTMLImageElement): boolean {
	if (img.classList.contains('ProseMirror-separator')) return false;
	if (img.alt.startsWith('audio:')) return false;
	const src = img.getAttribute('src') ?? '';
	return src !== '' && !/^blob:(?!https?:)/.test(src);
}
