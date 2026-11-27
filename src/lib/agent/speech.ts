/**
 * Talking to the agent: what a reply sounds like read aloud, and what a
 * press on the talk button means. Pure, so it can be tested without a
 * microphone.
 */

/**
 * A reply as it should be spoken: the words, without the markup. Code
 * and tables are left out (they are on screen), links keep their text.
 */
export function forSpeech(markdown: string, max = 1200): string {
	const text = markdown
		.replace(/```[\s\S]*?(```|$)/g, ' ')
		.replace(/<details[\s\S]*?<\/details>/gi, ' ')
		.replace(/^\s*\|.*\|\s*$/gm, ' ')
		.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
		.replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?\\?\|([^\]]+)\]\]/g, '$2')
		.replace(/\[\[([^\]#]+)(?:#[^\]]*)?\]\]/g, '$1')
		.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
		.replace(/\[\d+\]/g, '')
		.replace(/<[^>]+>/g, ' ')
		.replace(/^\s{0,3}#{1,6}\s+(.*)$/gm, '$1.')
		.replace(/^\s*>\s?(\[![a-z]+\]\s*)?/gim, '')
		.replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/gm, '')
		.replace(/(\*\*|__|~~|==)(.+?)\1/g, '$2')
		.replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:!?]|$)/g, '$1$2')
		.replace(/`([^`]+)`/g, '$1')
		.replace(/\$\$?[^$\n]+\$\$?/g, ' ')
		.replace(/https?:\/\/\S+/g, ' ')
		.replace(/[ \t]+/g, ' ')
		.replace(/\s*\n\s*/g, '\n')
		.replace(/\.{2,}\n/g, '.\n')
		.replace(/([^.!?:;,\n])\n/g, '$1. ')
		.replace(/\n/g, ' ')
		.replace(/\s+([.,;:!?])/g, '$1')
		.replace(/\.\s*\./g, '.')
		.trim();
	if (text.length <= max) return text;
	// Stop at the end of a sentence rather than mid-word.
	const cut = text.slice(0, max);
	const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
	return end > max / 2 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}…`;
}

/** A press shorter than this is a tap: recording goes on until the next tap. */
export const TAP_MS = 350;
/** Letting go this far from the button throws the recording away. */
export const CANCEL_PX = 90;
/** Shorter than this and nothing was said. */
export const MIN_SPEECH_MS = 400;

export type PressEnd = 'keep-recording' | 'send' | 'cancel';

/**
 * What letting go of the talk button means.
 * - Held and released on the button: send what was said.
 * - Released far from it: cancel.
 * - A quick tap: keep recording hands-free; the next tap sends.
 */
export function pressEnd(press: { heldMs: number; movedPx: number; handsFree: boolean }): PressEnd {
	if (press.movedPx > CANCEL_PX) return 'cancel';
	if (press.handsFree) return 'send';
	return press.heldMs < TAP_MS ? 'keep-recording' : 'send';
}
