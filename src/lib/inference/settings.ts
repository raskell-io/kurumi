/**
 * Local inference settings — persisted in localStorage and exposed as a
 * Svelte store so UI can react.
 *
 * Defaults are deliberately permissive: local inference is enabled and
 * preloaded out of the box so capture-time features (transcription, etc.)
 * work offline without any per-user configuration.
 */

import { writable, get, type Writable } from 'svelte/store';
import { tr } from '$lib/i18n';

const STORAGE_KEY = 'kurumi-local-inference';

export type WhisperModelSize = 'tiny' | 'base' | 'small';
export type TextModelChoice =
	| 'smollm2-360m'
	| 'qwen2-0_5b'
	| 'llama-3_2-1b'
	| 'llama-3_2-3b'
	| 'qwen2_5-3b';
export type EmbedModelChoice = 'mini-lm-l6' | 'multilingual-e5-small';

export interface LocalInferenceSettings {
	enabled: boolean;
	preloadOnStartup: boolean;
	whisperModel: WhisperModelSize;
	// Text generation is opt-in because the model download is significant
	// (~360 MB minimum) and inference quality at this size is uneven.
	textModelEnabled: boolean;
	textModel: TextModelChoice;
	// Semantic-search embeddings. Default on because the model is small
	// (~80 MB) and dramatically improves Ask Kurumi recall.
	embedModelEnabled: boolean;
	embedModel: EmbedModelChoice;
}

const DEFAULTS: LocalInferenceSettings = {
	enabled: true,
	preloadOnStartup: true,
	// Default to tiny because we run it un-quantized (fp32) for compatibility,
	// which makes base/small unreasonably large as a default download.
	whisperModel: 'tiny',
	textModelEnabled: false,
	textModel: 'smollm2-360m',
	embedModelEnabled: true,
	embedModel: 'mini-lm-l6'
};

function loadFromStorage(): LocalInferenceSettings {
	if (typeof localStorage === 'undefined') return DEFAULTS;
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return DEFAULTS;
		const parsed = JSON.parse(raw) as Partial<LocalInferenceSettings>;
		return { ...DEFAULTS, ...parsed };
	} catch {
		return DEFAULTS;
	}
}

function saveToStorage(value: LocalInferenceSettings): void {
	if (typeof localStorage === 'undefined') return;
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
	} catch {
		// Out of quota or disabled — ignore
	}
}

export const localInferenceSettings: Writable<LocalInferenceSettings> = writable(loadFromStorage());

localInferenceSettings.subscribe((value) => {
	saveToStorage(value);
});

export function getLocalInferenceSettings(): LocalInferenceSettings {
	return get(localInferenceSettings);
}

export function updateLocalInferenceSettings(patch: Partial<LocalInferenceSettings>): void {
	localInferenceSettings.update((current) => ({ ...current, ...patch }));
}

/**
 * Map a Whisper model size to the actual transformers.js model id.
 *
 * We use the `onnx-community` org's exports rather than the older
 * `Xenova/*` ones. The Xenova exports use a quantization metadata format
 * that the current onnxruntime-web (shipped with transformers.js v4)
 * rejects with "Missing required scale" errors. The onnx-community
 * variants are maintained against the current runtime.
 */
export function whisperModelId(size: WhisperModelSize): string {
	switch (size) {
		case 'tiny':
			return 'onnx-community/whisper-tiny';
		case 'base':
			return 'onnx-community/whisper-base';
		case 'small':
			return 'onnx-community/whisper-small';
	}
}

export function whisperModelLabel(size: WhisperModelSize): string {
	// Sizes assume fp32 weights — we use unquantized models to avoid the
	// onnx-runtime QDQ bugs that hit q4 variants.
	switch (size) {
		case 'tiny':
			return tr('Fastest (Whisper Tiny, 150 MB)');
		case 'base':
			return tr('Balanced (Whisper Base, 290 MB)');
		case 'small':
			return tr('Most accurate, slower (Whisper Small, 970 MB)');
	}
}

/**
 * Map a text model choice to a transformers.js model id. These are
 * onnx-quantized variants suitable for in-browser inference via WebGPU/WASM.
 */
export function textModelId(choice: TextModelChoice): string {
	switch (choice) {
		case 'smollm2-360m':
			return 'HuggingFaceTB/SmolLM2-360M-Instruct';
		case 'qwen2-0_5b':
			return 'onnx-community/Qwen2.5-0.5B-Instruct';
		case 'llama-3_2-1b':
			return 'onnx-community/Llama-3.2-1B-Instruct';
		case 'llama-3_2-3b':
			return 'onnx-community/Llama-3.2-3B-Instruct';
		case 'qwen2_5-3b':
			return 'onnx-community/Qwen2.5-3B-Instruct';
	}
}

export function textModelLabel(choice: TextModelChoice): string {
	switch (choice) {
		case 'smollm2-360m':
			return tr('Small and fast, summaries only (SmolLM2, 360 MB)');
		case 'qwen2-0_5b':
			return tr('A little better (Qwen2.5 0.5B, 500 MB)');
		case 'llama-3_2-1b':
			return tr('Answers simple questions (Llama 3.2 1B, 900 MB)');
		case 'llama-3_2-3b':
			return tr('Answers questions well (Llama 3.2 3B, 1.7 GB)');
		case 'qwen2_5-3b':
			return tr('Best answers, many languages (Qwen2.5 3B, 1.8 GB)');
	}
}

export function embedModelId(choice: EmbedModelChoice): string {
	switch (choice) {
		case 'mini-lm-l6':
			return 'Xenova/all-MiniLM-L6-v2';
		case 'multilingual-e5-small':
			return 'Xenova/multilingual-e5-small';
	}
}

export function embedModelLabel(choice: EmbedModelChoice): string {
	switch (choice) {
		case 'mini-lm-l6':
			return tr('English, fast (MiniLM, 25 MB)');
		case 'multilingual-e5-small':
			return tr('Over 100 languages (multilingual E5, 120 MB)');
	}
}
