/// <reference lib="webworker" />
/**
 * Speech to text off the main thread. Setting a Whisper model up takes
 * seconds to minutes and turning a recording into text takes about as
 * long as the recording: on the main thread the app stood still for
 * all of it, which looked like the model had stopped loading.
 *
 * Protocol (see local-models.ts):
 *   → { id, kind: 'load' | 'run', model, options?, samples?, runOptions? }
 *   ← { type: 'progress', model, event }   download and set-up
 *   ← { type: 'done', id, output? }
 *   ← { type: 'error', id, message }
 */

import { pipeline } from '@huggingface/transformers';

type Recognizer = (samples: Float32Array, options?: Record<string, unknown>) => Promise<unknown>;

let loaded: { model: string; recognizer: Promise<Recognizer> } | null = null;

function load(model: string, options: Record<string, unknown>): Promise<Recognizer> {
	if (loaded?.model !== model) {
		loaded = {
			model,
			recognizer: pipeline('automatic-speech-recognition', model, {
				...options,
				progress_callback: (event: unknown) => self.postMessage({ type: 'progress', model, event })
			} as Parameters<typeof pipeline>[2]) as unknown as Promise<Recognizer>
		};
	}
	return loaded.recognizer;
}

self.onmessage = async ({ data }: MessageEvent) => {
	const { id, kind, model, options, samples, runOptions } = data as {
		id: number;
		kind: 'load' | 'run';
		model: string;
		options?: Record<string, unknown>;
		samples?: Float32Array;
		runOptions?: Record<string, unknown>;
	};
	try {
		const recognizer = await load(model, options ?? {});
		if (kind === 'load') {
			self.postMessage({ type: 'done', id });
			return;
		}
		const output = await recognizer(samples ?? new Float32Array(), runOptions);
		// Plain data only: the text and its timed chunks.
		self.postMessage({ type: 'done', id, output: JSON.parse(JSON.stringify(output)) });
	} catch (err) {
		if (kind === 'load') loaded = null; // let a later call start the download again
		self.postMessage({ type: 'error', id, message: err instanceof Error ? err.message : String(err) });
	}
};
