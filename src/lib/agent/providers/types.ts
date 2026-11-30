/**
 * One shape for a conversation, whichever model runs it. The agent keeps
 * a transcript of these items and only ever appends to it; each provider
 * turns it into its own wire format.
 */

import { tr } from '$lib/i18n';

import type { JsonSchema } from '../validate';

export interface ToolSpec {
	name: string;
	description: string;
	parameters: JsonSchema;
}

export interface ToolRequest {
	id: string;
	name: string;
	args: Record<string, unknown>;
	/** Set when the arguments could not be parsed: the raw text, to hand back as an error. */
	invalid?: string;
}

export type TranscriptItem =
	| { kind: 'user'; text: string; images?: string[] }
	| {
			kind: 'assistant';
			text: string;
			calls: ToolRequest[];
			/** The provider's own form of this turn (reasoning blocks included), replayed as is to the same model. */
			native?: { provider: string; model: string; content: unknown };
	  }
	| { kind: 'results'; results: { id: string; name: string; content: string; isError?: boolean }[] };

export type StopReason = 'end' | 'tools' | 'length' | 'refusal';

export interface TurnRequest {
	model: string;
	/** Fixed for the whole conversation. */
	system: string;
	transcript: TranscriptItem[];
	tools: ToolSpec[];
	onText: (delta: string) => void;
	signal?: AbortSignal;
}

export interface TurnResult {
	item: Extract<TranscriptItem, { kind: 'assistant' }>;
	stop: StopReason;
	usage?: { input: number; output: number; cached?: number };
	/** Why the model declined, when it did. */
	refusal?: string;
}

export type ProviderId = 'openai' | 'anthropic' | 'custom';

export interface Provider {
	id: ProviderId;
	runTurn(request: TurnRequest): Promise<TurnResult>;
}

/** An error worth showing as it is (the message is already for people). */
export class ProviderError extends Error {}

/**
 * A model service's refusal in words a person can act on. Services answer
 * with a status and a blob of JSON; the common ones mean "wrong key", "no
 * such model", "out of credit", "too long" or "try later". Anything else
 * keeps the status and the start of what was said.
 */
export function providerProblem(status: number, body: string): ProviderError {
	const said = body.toLowerCase();
	if (status === 401 || status === 403) return new ProviderError(tr('The model\'s service did not accept the API key. Check it in Settings → AI assistant.'));
	if (status === 404) return new ProviderError(tr('The model was not found. Its name may be mistyped, or this key may not have access to it.'));
	if (/insufficient_quota|credit balance|billing|exceeded your current quota/.test(said)) {
		return new ProviderError(tr('This API key has no credit left. Add credit with the provider, or choose another model.'));
	}
	if (status === 429) return new ProviderError(tr('Too many requests for this API key just now. Wait a moment and try again.'));
	if ((status === 400 || status === 413) && /context length|context_length|too long|maximum context|too many tokens|prompt is too long/.test(said)) {
		return new ProviderError(tr('This conversation has grown too long for the model. Start a new one.'));
	}
	if (status >= 500) return new ProviderError(tr('The model\'s service is having trouble. Try again in a moment.'));
	return new ProviderError(tr('The model answered with an error ({status}): {body}', { status, body: body.slice(0, 400) || tr('no body') }));
}
