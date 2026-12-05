/**
 * How far a model's download is, from what transformers.js reports. It
 * reports per file (the tokenizer, the encoder, the decoder, each from 0
 * to 100), so shown as it comes the figure reaches 100 several times and
 * then sits there while the largest file is still on its way. Here the
 * files are added up into one figure, with the megabytes, and the time
 * after the last file (setting the model up, which reports nothing) has
 * a name of its own. Pure, for tests.
 */

export interface LoadEvent {
	status: string;
	file?: string;
	progress?: number;
	loaded?: number;
	total?: number;
}

export interface LoadState {
	files: Record<string, { loaded: number; total: number; done: boolean }>;
}

export interface LoadView {
	/** `downloading`: files are coming in. `preparing`: all here, the model is being set up. */
	phase: 'starting' | 'downloading' | 'preparing';
	/** 0 to 100 over all files known so far. */
	progress: number;
	loadedBytes: number;
	totalBytes: number;
}

export const emptyLoad = (): LoadState => ({ files: {} });

/** Take one event in. */
export function track(state: LoadState, event: LoadEvent): LoadState {
	const file = event.file;
	if (!file) return state;
	const known = state.files[file] ?? { loaded: 0, total: 0, done: false };
	let next = known;
	if (event.status === 'progress') {
		const total = event.total && event.total > 0 ? event.total : known.total;
		const loaded = typeof event.loaded === 'number' ? event.loaded : total && typeof event.progress === 'number' ? (total * event.progress) / 100 : known.loaded;
		next = { loaded: Math.max(known.loaded, Math.min(loaded, total || loaded)), total, done: known.done };
	} else if (event.status === 'done') next = { loaded: known.total || known.loaded, total: known.total, done: true };
	else if (event.status === 'initiate' || event.status === 'download') next = known;
	else return state;
	return { files: { ...state.files, [file]: next } };
}

export function view(state: LoadState): LoadView {
	const files = Object.values(state.files);
	if (files.length === 0) return { phase: 'starting', progress: 0, loadedBytes: 0, totalBytes: 0 };
	const totalBytes = files.reduce((sum, f) => sum + f.total, 0);
	const loadedBytes = files.reduce((sum, f) => sum + f.loaded, 0);
	const allDone = files.every((f) => f.done);
	// A file from the cache reports "done" without a size: nothing to add up, but nothing to wait for either.
	const progress = totalBytes > 0 ? Math.min(100, (loadedBytes / totalBytes) * 100) : allDone ? 100 : 0;
	return { phase: allDone ? 'preparing' : 'downloading', progress: allDone ? 100 : Math.min(progress, 99), loadedBytes, totalBytes };
}

/** How long without news before a load counts as stuck: a download reports several times a second; setting a model up reports nothing and may take minutes on a slow device. */
export const STALLED_AFTER_MS = { starting: 45_000, downloading: 30_000, preparing: 180_000 } as const;

export const megabytes = (bytes: number) => Math.round(bytes / 1_048_576);
