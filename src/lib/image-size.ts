/**
 * An image's display width, written in its alt text the way Obsidian does:
 * `![A chart|320](blob:…)` is "A chart", 320 pixels wide. Plain Markdown,
 * so it survives sync, export and other editors (which show "A chart|320"
 * as the alt text and nothing worse).
 */

export const MIN_IMAGE_WIDTH = 48;
export const MAX_IMAGE_WIDTH = 4000;

export interface ImageAlt {
	/** The alt text without the width. */
	text: string;
	/** Display width in CSS pixels, or null for the image's own size. */
	width: number | null;
}

export function parseImageAlt(alt: string | null | undefined): ImageAlt {
	const value = alt ?? '';
	const match = /^(.*)\|(\d{2,4})$/s.exec(value);
	if (!match) return { text: value, width: null };
	const width = Number(match[2]);
	if (width < MIN_IMAGE_WIDTH || width > MAX_IMAGE_WIDTH) return { text: value, width: null };
	return { text: match[1], width };
}

/** The alt text for `alt` shown `width` pixels wide (null: its own size). An earlier width is replaced. */
export function withImageWidth(alt: string | null | undefined, width: number | null): string {
	const { text } = parseImageAlt(alt);
	if (width === null) return text;
	const clamped = Math.round(Math.min(MAX_IMAGE_WIDTH, Math.max(MIN_IMAGE_WIDTH, width)));
	return `${text}|${clamped}`;
}
