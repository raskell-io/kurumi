/**
 * The agent's working memory of a conversation. It only grows: nothing
 * said earlier is rewritten, so a provider's prompt cache keeps hitting
 * and a model's own reasoning can be replayed to it. The one exception is
 * `compact`, which makes room once when a conversation gets long.
 */

import type { TranscriptItem } from './providers/types';

/** A user message with what Kurumi adds to it (the vault map, the open note). */
export function userItem(text: string, context: string, images?: string[]): Extract<TranscriptItem, { kind: 'user' }> {
	return {
		kind: 'user',
		text: context ? `<kurumi-context>\n${context}\n</kurumi-context>\n\n${text}` : text,
		...(images?.length ? { images } : {})
	};
}

/** A transcript for a conversation saved before transcripts existed: what was said, without the tool calls. */
export function transcriptFromMessages(messages: { role: string; content: string; images?: string[]; toolCalls?: unknown[] }[]): TranscriptItem[] {
	const out: TranscriptItem[] = [];
	for (const message of messages) {
		if (message.role === 'user') out.push({ kind: 'user', text: message.content, ...(message.images?.length ? { images: message.images } : {}) });
		else if (message.role === 'assistant' && message.content && !message.toolCalls?.length) out.push({ kind: 'assistant', text: message.content, calls: [] });
	}
	return out;
}

export function transcriptSize(transcript: TranscriptItem[]): number {
	let size = 0;
	for (const item of transcript) {
		if (item.kind === 'results') for (const r of item.results) size += r.content.length;
		else size += item.text.length + (item.kind === 'assistant' ? item.calls.reduce((n, c) => n + JSON.stringify(c.args).length, 0) : 0);
	}
	return size;
}

/** Past this many characters (roughly 60k tokens) old tool results are shortened. */
export const COMPACT_ABOVE = 240_000;
const KEEP_RECENT = 6;
const SHORT = 400;

/**
 * Make room in a long conversation: tool results older than the last few
 * exchanges are cut to their beginning (the model can call the tool
 * again), and provider-native turns are dropped in favour of their text,
 * since reasoning blocks don't survive a rewritten history. Returns the
 * same array when there is nothing to do.
 */
export function compact(transcript: TranscriptItem[], above = COMPACT_ABOVE): TranscriptItem[] {
	if (transcriptSize(transcript) <= above) return transcript;
	const cutoff = transcript.length - KEEP_RECENT;
	return transcript.map((item, at) => {
		if (item.kind === 'assistant') {
			const { native: _dropped, ...rest } = item;
			return rest;
		}
		if (item.kind === 'results' && at < cutoff) {
			return {
				...item,
				results: item.results.map((r) => (r.content.length > SHORT ? { ...r, content: `${r.content.slice(0, SHORT)}… [shortened to save space; call ${r.name} again if you need it]` } : r))
			};
		}
		return item;
	});
}

/** For storage: without the provider-native copies (large, and only valid in the live conversation). */
export function withoutNative(transcript: TranscriptItem[]): TranscriptItem[] {
	return transcript.map((item) => {
		if (item.kind !== 'assistant' || !item.native) return item;
		const { native: _dropped, ...rest } = item;
		return rest;
	});
}

/** The note id in an app address (`#/memory/<id>`), or null. */
export function openNoteIdFrom(hash: string): string | null {
	const match = /^#?\/memory\/([^/?#]+)/.exec(hash);
	return match ? decodeURIComponent(match[1]) : null;
}
