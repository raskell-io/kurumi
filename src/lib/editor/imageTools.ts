/**
 * Resizing and cropping an image in the editor.
 *
 * Pointing at an image shows a handle on its right edge (drag to make it
 * smaller or larger) and two buttons: Crop, and Original size once it has
 * been resized. The width is written into the alt text, Obsidian's way
 * (`![A chart|320](…)`, see `$lib/image-size`), and shown through a node
 * decoration. Cropping stores the cut-out as a new file and points the
 * image at it; the old file stays, so undo works.
 *
 * The hover tools need a mouse. A click or tap opens the viewer
 * (imageClick.ts), which offers Crop too (`cropImage`); resizing on a
 * touch screen isn't there yet.
 */

import { Plugin, PluginKey } from '@milkdown/kit/prose/state';
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view';
import type { Node as PMNode } from '@milkdown/kit/prose/model';
import { $prose } from '@milkdown/kit/utils';
import { mount, unmount } from 'svelte';
import { tr } from '$lib/i18n';
import { MIN_IMAGE_WIDTH, parseImageAlt, withImageWidth } from '$lib/image-size';
import { isViewable } from '$lib/stores/imageViewer';
import { isLinkedNoteId } from '$lib/linked/backend';
import { showNotice } from '$lib/stores/notice';

const key = new PluginKey<DecorationSet>('image-tools');

function widths(doc: PMNode): DecorationSet {
	const decorations: Decoration[] = [];
	doc.descendants((node, pos) => {
		if (node.type.name !== 'image') return;
		const { width, text } = parseImageAlt(node.attrs.alt);
		const attrs: Record<string, string> = {};
		if (width) {
			attrs.style = `width: ${width}px; height: auto;`;
			attrs['data-width'] = String(width);
		}
		// A title that only repeats the alt text ("pasted image") is a tooltip
		// in the way of the picture. A real caption stays.
		const title = String(node.attrs.title ?? '');
		if (title && (title === node.attrs.alt || title === text)) attrs.title = '';
		if (Object.keys(attrs).length > 0) decorations.push(Decoration.node(pos, pos + node.nodeSize, attrs));
	});
	return DecorationSet.create(doc, decorations);
}

/** The image node a rendered <img> stands for, and where it is. */
function nodeOf(view: EditorView, img: HTMLImageElement): { pos: number; node: PMNode } | null {
	let pos: number;
	try {
		pos = view.posAtDOM(img, 0);
	} catch {
		return null;
	}
	for (const at of [pos, pos - 1]) {
		if (at < 0) continue;
		const node = view.state.doc.nodeAt(at);
		if (node?.type.name === 'image') return { pos: at, node };
	}
	return null;
}

/** Whether the note in this editor may get a cropped picture (a new file): not in a linked folder. */
export function canCropIn(view: EditorView): boolean {
	return view.editable && !isLinkedNoteId(view.dom.closest<HTMLElement>('[data-note-id]')?.dataset.noteId);
}

/** Show an image of this editor this wide (null: its own size). The width goes into its alt text. */
export function setImageWidth(view: EditorView, img: HTMLImageElement, width: number | null): void {
	const found = nodeOf(view, img);
	if (!found) return;
	const alt = withImageWidth(found.node.attrs.alt, width);
	if (alt === found.node.attrs.alt) return;
	img.style.width = '';
	img.style.height = '';
	view.dispatch(view.state.tr.setNodeMarkup(found.pos, null, { ...found.node.attrs, alt }));
}

/** Open the cropper for an image of this editor and put the cut-out in its place. */
export async function cropImage(view: EditorView, img: HTMLImageElement): Promise<void> {
	const { default: ImageCropper } = await import('$lib/components/ImageCropper.svelte');
	const host = document.createElement('div');
	document.body.appendChild(host);
	const cropper = mount(ImageCropper, {
		target: host,
		props: {
			src: img.currentSrc || img.src,
			onDone: async (blob: Blob | null) => {
				void unmount(cropper);
				host.remove();
				if (!blob) return;
				try {
					const { processAndStoreImage } = await import('$lib/utils/image');
					const { ref } = await processAndStoreImage(blob);
					const found = img.isConnected ? nodeOf(view, img) : null;
					if (!found) return;
					view.dispatch(view.state.tr.setNodeMarkup(found.pos, null, { ...found.node.attrs, src: ref }));
					view.focus();
				} catch (err) {
					console.error('Cropping failed:', err);
					showNotice("The cropped picture couldn't be saved.");
				}
			}
		}
	});
}

const ICON_CROP =
	'<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/></svg>';
const ICON_RESET =
	'<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>';

function tools(view: EditorView) {
	const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
	const overlay = document.createElement('div');
	overlay.className = 'kurumi-image-tools';
	overlay.hidden = true;
	overlay.innerHTML = `
		<div class="kurumi-image-buttons">
			<button type="button" data-do="reset" title="${esc(tr('Original size'))}" aria-label="${esc(tr('Original size'))}">${ICON_RESET}</button>
			<button type="button" data-do="crop" title="${esc(tr('Crop'))}" aria-label="${esc(tr('Crop image'))}">${ICON_CROP}<span>${esc(tr('Crop'))}</span></button>
		</div>
		<div class="kurumi-image-handle" data-do="resize" title="${esc(tr('Drag to resize'))}" role="separator" aria-orientation="vertical" aria-label="${esc(tr('Drag to resize the image'))}"></div>
		<div class="kurumi-image-size" hidden></div>`;
	document.body.appendChild(overlay);
	const resetButton = overlay.querySelector<HTMLElement>('[data-do="reset"]')!;
	const cropButton = overlay.querySelector<HTMLElement>('[data-do="crop"]')!;
	const handle = overlay.querySelector<HTMLElement>('[data-do="resize"]')!;
	const sizeLabel = overlay.querySelector<HTMLElement>('.kurumi-image-size')!;

	let current: HTMLImageElement | null = null;
	let hideTimer: ReturnType<typeof setTimeout> | null = null;
	let dragging = false;

	const place = () => {
		if (!current?.isConnected) return hide();
		const rect = current.getBoundingClientRect();
		overlay.style.left = `${rect.left}px`;
		overlay.style.top = `${rect.top}px`;
		overlay.style.width = `${rect.width}px`;
		overlay.style.height = `${rect.height}px`;
	};

	const show = (img: HTMLImageElement) => {
		if (hideTimer) clearTimeout(hideTimer);
		hideTimer = null;
		if (current !== img) {
			current = img;
			const found = nodeOf(view, img);
			resetButton.hidden = !found || parseImageAlt(found.node.attrs.alt).width === null;
			// Cropping makes a new file: not in a linked folder, whose files are the user's own.
			cropButton.hidden = !canCropIn(view);
		}
		overlay.hidden = false;
		place();
	};

	function hide() {
		if (dragging) return;
		overlay.hidden = true;
		current = null;
	}

	const hideSoon = () => {
		if (hideTimer) clearTimeout(hideTimer);
		hideTimer = setTimeout(hide, 120);
	};

	const onMove = (e: MouseEvent) => {
		if (dragging || !view.editable) return;
		const target = e.target as HTMLElement;
		if (target instanceof HTMLImageElement && view.dom.contains(target) && isViewable(target)) show(target);
		else if (!overlay.contains(target)) hideSoon();
	};

	const setAlt = (img: HTMLImageElement, width: number | null) => {
		const found = nodeOf(view, img);
		if (!found) return;
		const alt = withImageWidth(found.node.attrs.alt, width);
		if (alt === found.node.attrs.alt) return;
		view.dispatch(view.state.tr.setNodeMarkup(found.pos, null, { ...found.node.attrs, alt }));
	};

	// Dragging the handle: the image follows live; the note changes once, on release.
	handle.addEventListener('pointerdown', (e) => {
		if (!current) return;
		e.preventDefault();
		const img = current;
		const startX = e.clientX;
		const startWidth = img.getBoundingClientRect().width;
		const room = (img.parentElement?.getBoundingClientRect().width ?? startWidth) || startWidth;
		let width = startWidth;
		dragging = true;
		handle.setPointerCapture(e.pointerId);
		overlay.classList.add('is-resizing');
		sizeLabel.hidden = false;
		const move = (ev: PointerEvent) => {
			width = Math.round(Math.min(room, Math.max(MIN_IMAGE_WIDTH, startWidth + (ev.clientX - startX))));
			img.style.width = `${width}px`;
			img.style.height = 'auto';
			sizeLabel.textContent = `${width} px`;
			place();
		};
		const end = () => {
			handle.removeEventListener('pointermove', move);
			handle.removeEventListener('pointerup', end);
			handle.removeEventListener('pointercancel', end);
			dragging = false;
			overlay.classList.remove('is-resizing');
			sizeLabel.hidden = true;
			if (Math.abs(width - startWidth) >= 1) setAlt(img, width);
			resetButton.hidden = false;
			requestAnimationFrame(place);
		};
		handle.addEventListener('pointermove', move);
		handle.addEventListener('pointerup', end);
		handle.addEventListener('pointercancel', end);
	});

	resetButton.addEventListener('click', () => {
		if (!current) return;
		const img = current;
		img.style.width = '';
		img.style.height = '';
		setAlt(img, null);
		resetButton.hidden = true;
		requestAnimationFrame(place);
	});

	cropButton.addEventListener('click', () => {
		if (!current) return;
		const img = current;
		hide();
		void cropImage(view, img);
	});

	overlay.addEventListener('mouseleave', hideSoon);
	overlay.addEventListener('mouseenter', () => {
		if (hideTimer) clearTimeout(hideTimer);
	});
	document.addEventListener('mousemove', onMove);
	window.addEventListener('scroll', place, true);
	window.addEventListener('resize', place);

	return {
		update: () => {
			if (!overlay.hidden) requestAnimationFrame(place);
		},
		destroy: () => {
			if (hideTimer) clearTimeout(hideTimer);
			document.removeEventListener('mousemove', onMove);
			window.removeEventListener('scroll', place, true);
			window.removeEventListener('resize', place);
			overlay.remove();
		}
	};
}

export const imageToolsPlugin = $prose(
	() =>
		new Plugin<DecorationSet>({
			key,
			state: {
				init: (_config, state) => widths(state.doc),
				apply: (tr, old) => (tr.docChanged ? widths(tr.doc) : old)
			},
			props: {
				decorations: (state) => key.getState(state)
			},
			view: (view) => tools(view)
		})
);
