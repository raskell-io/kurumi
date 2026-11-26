/**
 * One shape for a conversation, whichever model runs it. The agent keeps
 * a transcript of these items and only ever appends to it; each provider
 * turns it into its own wire format.
 */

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
