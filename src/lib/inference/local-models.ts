/**
 * Local model manager.
 *
 * Wraps transformers.js so the rest of the app doesn't need to know how
 * Hugging Face pipelines are loaded or cached. Models are downloaded once
 * by transformers.js into IndexedDB and re-used on subsequent runs.
 *
 * The transformers.js runtime is dynamically imported so it doesn't bloat
 * the initial bundle — only users who actually need local inference pay the
 * download cost (the runtime itself, not the model weights).
 */

import { writable, get, type Writable } from 'svelte/store';
import { tr } from '$lib/i18n';
import { STALLED_AFTER_MS, emptyLoad, track, view, type LoadEvent, type LoadState } from './load-progress';

// --- Public types -----------------------------------------------------------

export type LocalTask = 'transcribe' | 'text-generation' | 'embed' | 'tts';

export type ModelStatus =
	| { state: 'idle' }
	| {
			state: 'loading';
			/** 0 to 100 over all the model's files. */
			progress: number;
			/** `starting`, `downloading`, or `preparing` (all files here, the model is being set up). */
			phase: string;
			loadedBytes?: number;
			totalBytes?: number;
			/** Nothing has been heard for longer than this phase should take. */
			stalled?: boolean;
	  }
	| { state: 'ready' }
	| { state: 'error'; error: string };

export interface LocalModelStatuses {
	[key: string]: ModelStatus; // key = `${task}:${model}`
}

// --- Status store -----------------------------------------------------------

export const localModelStatus: Writable<LocalModelStatuses> = writable({});

function setStatus(key: string, status: ModelStatus): void {
	localModelStatus.update((current) => ({ ...current, [key]: status }));
}

export function getModelStatus(task: LocalTask, model: string): ModelStatus {
	return get(localModelStatus)[`${task}:${model}`] ?? { state: 'idle' };
}

// --- Pipeline cache ---------------------------------------------------------

// Pipelines are heavyweight, so we cache instances by `${task}:${model}` and
// share concurrent load promises so two callers don't trigger two downloads.
const pipelineCache = new Map<string, unknown>();
const pendingLoads = new Map<string, Promise<unknown>>();

type ProgressEvent = LoadEvent;

// What has been heard of each load, and when last: for one overall figure
// (load-progress.ts) and to notice a load that has gone quiet.
const loads = new Map<string, { files: LoadState; heardAt: number; watch: ReturnType<typeof setInterval> }>();

function beginLoad(key: string): void {
	endLoad(key);
	const watch = setInterval(() => {
		const load = loads.get(key);
		const status = get(localModelStatus)[key];
		if (!load || status?.state !== 'loading') return endLoad(key);
		const limit = STALLED_AFTER_MS[status.phase as keyof typeof STALLED_AFTER_MS] ?? STALLED_AFTER_MS.downloading;
		const stalled = Date.now() - load.heardAt > limit;
		if (stalled !== !!status.stalled) setStatus(key, { ...status, stalled });
	}, 5000);
	loads.set(key, { files: emptyLoad(), heardAt: Date.now(), watch });
}

function endLoad(key: string): void {
	const load = loads.get(key);
	if (load) clearInterval(load.watch);
	loads.delete(key);
}

function handleProgress(key: string, event: ProgressEvent): void {
	const load = loads.get(key);
	if (!load) return;
	if (event.status === 'ready') return; // the load's own end says so
	load.heardAt = Date.now();
	load.files = track(load.files, event);
	const now = view(load.files);
	setStatus(key, { state: 'loading', progress: now.progress, phase: now.phase, loadedBytes: now.loadedBytes, totalBytes: now.totalBytes });
}

// --- Embedding worker -------------------------------------------------------
//
// Embeddings run in a Web Worker (embed.worker.ts): indexing a large vault
// means thousands of inference calls, which froze the UI on the main
// thread. loadPipeline('embed') returns a function with the same call
// shape as a transformers.js feature-extraction pipeline, so callers
// don't know the difference.

type EmbedReply = { type: 'done' | 'error'; id: number; message?: string; data?: Float32Array; dims?: number[] };

let embedWorker: Worker | null = null;
let nextCallId = 1;
const workerCalls = new Map<number, { resolve: (r: EmbedReply) => void; reject: (e: Error) => void }>();

function getEmbedWorker(): Worker {
	if (embedWorker) return embedWorker;
	const worker = new Worker(new URL('./embed.worker.ts', import.meta.url), { type: 'module' });
	worker.onmessage = ({ data }: MessageEvent) => {
		if (data.type === 'progress') {
			handleProgress(`embed:${data.model}`, data.event as ProgressEvent);
			return;
		}
		const call = workerCalls.get(data.id);
		if (!call) return;
		workerCalls.delete(data.id);
		if (data.type === 'error') call.reject(new Error(data.message));
		else call.resolve(data as EmbedReply);
	};
	worker.onerror = (event) => {
		// The worker itself failed (e.g. couldn't load): fail pending calls
		// and start a fresh worker next time.
		event.preventDefault();
		for (const call of workerCalls.values()) call.reject(new Error(event.message || tr('Embedding worker failed')));
		workerCalls.clear();
		worker.terminate();
		if (embedWorker === worker) embedWorker = null;
	};
	embedWorker = worker;
	return worker;
}

function callEmbedWorker(message: Record<string, unknown>): Promise<EmbedReply> {
	const id = nextCallId++;
	return new Promise((resolve, reject) => {
		workerCalls.set(id, { resolve, reject });
		getEmbedWorker().postMessage({ id, ...message });
	});
}

async function loadEmbedPipelineInWorker(model: string, extraOptions: Record<string, unknown>) {
	await callEmbedWorker({ kind: 'load', model, options: extraOptions });
	return async (text: string | string[]) => {
		const reply = await callEmbedWorker({ kind: 'embed', model, texts: Array.isArray(text) ? text : [text] });
		return { data: reply.data ?? new Float32Array(), dims: reply.dims ?? [] };
	};
}

// --- Speech worker ----------------------------------------------------------
//
// Whisper runs in a worker too (speech.worker.ts). Setting the model up and
// turning a recording into text kept the main thread busy for as long as
// they took: the page stood still, and a model that was loading looked stuck.

type SpeechReply = { type: 'done' | 'error'; id: number; message?: string; output?: unknown };

let speechWorker: Worker | null = null;
const speechCalls = new Map<number, { resolve: (r: SpeechReply) => void; reject: (e: Error) => void }>();

function dropSpeechWorker(reason: string): void {
	for (const call of speechCalls.values()) call.reject(new Error(reason));
	speechCalls.clear();
	speechWorker?.terminate();
	speechWorker = null;
}

function getSpeechWorker(): Worker {
	if (speechWorker) return speechWorker;
	const worker = new Worker(new URL('./speech.worker.ts', import.meta.url), { type: 'module' });
	worker.onmessage = ({ data }: MessageEvent) => {
		if (data.type === 'progress') return handleProgress(`transcribe:${data.model}`, data.event as ProgressEvent);
		const call = speechCalls.get(data.id);
		if (!call) return;
		speechCalls.delete(data.id);
		if (data.type === 'error') call.reject(new Error(data.message));
		else call.resolve(data as SpeechReply);
	};
	worker.onerror = (event) => {
		event.preventDefault();
		if (speechWorker === worker) dropSpeechWorker(event.message || tr('Speech worker failed'));
	};
	speechWorker = worker;
	return worker;
}

function callSpeechWorker(message: Record<string, unknown>, transfer: Transferable[] = []): Promise<SpeechReply> {
	const id = nextCallId++;
	return new Promise((resolve, reject) => {
		speechCalls.set(id, { resolve, reject });
		getSpeechWorker().postMessage({ id, ...message }, transfer);
	});
}

async function loadSpeechPipelineInWorker(model: string, extraOptions: Record<string, unknown>) {
	await callSpeechWorker({ kind: 'load', model, options: extraOptions });
	// Should the worker fail at a recording, the page does it itself as it used to
	// (slower to respond meanwhile, but the recording isn't lost). The files are cached by then.
	let onPage: Promise<(samples: Float32Array, options?: Record<string, unknown>) => Promise<unknown>> | null = null;
	return async (samples: Float32Array, runOptions?: Record<string, unknown>) => {
		try {
			// A copy goes over: the caller may still want its samples.
			const copy = samples.slice();
			const reply = await callSpeechWorker({ kind: 'run', model, options: extraOptions, samples: copy, runOptions }, [copy.buffer]);
			return reply.output;
		} catch (err) {
			console.warn('[local-models] speech worker failed at a recording, doing it on the page', err);
			onPage ??= import('@huggingface/transformers').then(({ pipeline }) => pipeline('automatic-speech-recognition', model, extraOptions as Parameters<typeof pipeline>[2]) as unknown as (s: Float32Array, o?: Record<string, unknown>) => Promise<unknown>);
			return (await onPage)(samples, runOptions);
		}
	};
}

/**
 * Load (or retrieve from cache) the transformers.js pipeline for a given
 * task + model. Updates the localModelStatus store as the download/load
 * progresses so UI can show feedback.
 *
 * `extraOptions` is forwarded to the underlying `pipeline()` call. The most
 * common use is `{ dtype: 'q4' | 'q8' | 'fp16' | 'fp32' }` to pin a known-
 * working quantization variant when the default is broken for a given
 * model + runtime combination.
 */
export async function loadPipeline(
	task: LocalTask,
	model: string,
	extraOptions: Record<string, unknown> = {}
): Promise<unknown> {
	const key = `${task}:${model}`;

	// Already loaded
	if (pipelineCache.has(key)) {
		return pipelineCache.get(key);
	}

	// Already loading — share the promise
	if (pendingLoads.has(key)) {
		return pendingLoads.get(key)!;
	}

	// This load, to tell it from one started over meanwhile (retryPipeline).
	let mine: Promise<unknown> | null = null;
	const current = () => pendingLoads.get(key) === mine;
	const loadPromise = (async () => {
		setStatus(key, { state: 'loading', progress: 0, phase: 'starting' });
		beginLoad(key);

		try {
			if (task === 'transcribe' && typeof Worker !== 'undefined') {
				try {
					const instance = await loadSpeechPipelineInWorker(model, extraOptions);
					pipelineCache.set(key, instance);
					setStatus(key, { state: 'ready' });
					return instance;
				} catch (err) {
					// Given up on (retryPipeline) or the download failed: that is the answer.
					// Only a worker that can't run at all is worth a second try on the main thread.
					if (!(err instanceof Error) || !/worker/i.test(err.message) || err.message === RETRIED) throw err;
					console.warn('[local-models] speech worker unavailable, using the main thread', err);
				}
			}

			if (task === 'embed' && typeof Worker !== 'undefined') {
				try {
					const instance = await loadEmbedPipelineInWorker(model, extraOptions);
					pipelineCache.set(key, instance);
					setStatus(key, { state: 'ready' });
					return instance;
				} catch (err) {
					console.warn('[local-models] embedding worker unavailable, using the main thread', err);
				}
			}

			// Dynamic import keeps transformers.js out of the initial bundle.
			const transformers = await import('@huggingface/transformers');
			const { pipeline } = transformers;

			const transformersTask = mapTaskToTransformers(task) as Parameters<typeof pipeline>[0];
			const instance = await pipeline(transformersTask, model, {
				...extraOptions,
				progress_callback: (event: ProgressEvent) => handleProgress(key, event)
			} as Parameters<typeof pipeline>[2]);

			pipelineCache.set(key, instance);
			setStatus(key, { state: 'ready' });
			return instance;
		} catch (err) {
			const message = err instanceof Error ? err.message : tr('Failed to load model');
			// A load that was given up on mustn't report over the one that took its place.
			if (current()) setStatus(key, { state: 'error', error: message });
			throw err;
		} finally {
			if (current()) {
				endLoad(key);
				pendingLoads.delete(key);
			}
		}
	})();

	mine = loadPromise;
	pendingLoads.set(key, loadPromise);
	return loadPromise;
}

const RETRIED = 'Started again';

/**
 * Start a load over that has gone quiet: what it was doing is dropped and
 * the download begins again. Files that had arrived whole are in the
 * browser's cache, so only what was missing is fetched.
 */
export function retryPipeline(task: LocalTask, model: string, extraOptions: Record<string, unknown> = {}): Promise<unknown> {
	const key = `${task}:${model}`;
	pipelineCache.delete(key);
	pendingLoads.delete(key);
	endLoad(key);
	if (task === 'transcribe') dropSpeechWorker(RETRIED);
	if (task === 'embed') {
		for (const call of workerCalls.values()) call.reject(new Error(RETRIED));
		workerCalls.clear();
		embedWorker?.terminate();
		embedWorker = null;
	}
	return loadPipeline(task, model, extraOptions);
}

/**
 * Trigger a pipeline load without awaiting it. Used for boot-time preloading.
 * Errors are swallowed because preload is best-effort.
 */
export function preloadPipeline(
	task: LocalTask,
	model: string,
	extraOptions: Record<string, unknown> = {}
): void {
	loadPipeline(task, model, extraOptions).catch((err) => {
		console.warn(`[local-models] preload of ${task}:${model} failed:`, err);
	});
}

export function isPipelineReady(task: LocalTask, model: string): boolean {
	return pipelineCache.has(`${task}:${model}`);
}

/**
 * Wipe transformers.js's IndexedDB caches and the in-memory pipeline cache.
 * Used to recover from broken model downloads (e.g. when an export's
 * quantization metadata is incompatible with the current ONNX runtime).
 */
export async function clearLocalModelCache(): Promise<void> {
	// Drop in-memory pipelines so the next call re-initializes from scratch.
	pipelineCache.clear();
	embedWorker?.terminate();
	embedWorker = null;
	dropSpeechWorker('Cache cleared');
	for (const key of [...loads.keys()]) endLoad(key);
	pendingLoads.clear();
	localModelStatus.set({});

	if (typeof indexedDB === 'undefined') return;

	// transformers.js v3+ uses Cache API with names containing "transformers".
	// We try both Cache Storage and IndexedDB to cover all versions.
	if (typeof caches !== 'undefined') {
		try {
			const keys = await caches.keys();
			await Promise.all(
				keys
					.filter((k) => k.toLowerCase().includes('transformers'))
					.map((k) => caches.delete(k))
			);
		} catch {
			// Ignore — best effort
		}
	}

	// Older versions used a named IndexedDB database.
	const candidates = ['transformers-cache', 'transformers.js'];
	for (const name of candidates) {
		try {
			indexedDB.deleteDatabase(name);
		} catch {
			// Ignore
		}
	}
}

// --- Internal helpers -------------------------------------------------------

function mapTaskToTransformers(task: LocalTask): string {
	switch (task) {
		case 'transcribe':
			return 'automatic-speech-recognition';
		case 'text-generation':
			return 'text-generation';
		case 'embed':
			return 'feature-extraction';
		case 'tts':
			return 'text-to-speech';
		default:
			throw new Error(`Unknown local task: ${task}`);
	}
}
