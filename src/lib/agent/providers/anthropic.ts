/**
 * Claude, through Anthropic's SDK (loaded on first use, so it is not part
 * of the app's first load). The key stays on this device and requests go
 * straight from the browser to Anthropic.
 *
 * - The system prompt and the tools are the same for a whole conversation
 *   and the transcript only grows, so the prompt cache holds and a turn's
 *   reasoning blocks can be replayed to the same model as they came.
 * - Tool input streams as it is written (`eager_input_streaming`); the
 *   agent checks arguments against the schema before running anything.
 */

import type Anthropic from '@anthropic-ai/sdk';
import { tr } from '$lib/i18n';
import { ProviderError, type Provider, type ToolRequest, type TranscriptItem, type TurnRequest, type TurnResult } from './types';


/** Models whose declined requests the API can pass to another model by itself. */
const HAS_FALLBACK = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);

const DATA_URL = /^data:(image\/(?:png|jpeg|gif|webp));base64,(.+)$/s;

/** The transcript as Messages API messages. Pure, for tests. */
export function toMessages(transcript: TranscriptItem[], model: string): Anthropic.Beta.BetaMessageParam[] {
	const out: Anthropic.Beta.BetaMessageParam[] = [];
	for (const item of transcript) {
		if (item.kind === 'user') {
			const images: Anthropic.Beta.BetaImageBlockParam[] = [];
			for (const url of item.images ?? []) {
				const match = DATA_URL.exec(url);
				if (match) images.push({ type: 'image', source: { type: 'base64', media_type: match[1] as 'image/png', data: match[2] } });
			}
			out.push({ role: 'user', content: images.length ? [...images, { type: 'text', text: item.text }] : item.text });
		} else if (item.kind === 'assistant') {
			// This model's own turn goes back exactly as it came; anyone else's as text and tool calls.
			if (item.native?.provider === 'anthropic' && item.native.model === model) {
				out.push({ role: 'assistant', content: item.native.content as Anthropic.Beta.BetaContentBlockParam[] });
				continue;
			}
			const content: Anthropic.Beta.BetaContentBlockParam[] = [];
			if (item.text) content.push({ type: 'text', text: item.text });
			for (const call of item.calls) content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.args });
			if (content.length) out.push({ role: 'assistant', content });
		} else {
			// Every result of a turn in one message.
			out.push({
				role: 'user',
				content: item.results.map((r) => ({ type: 'tool_result' as const, tool_use_id: r.id, content: r.content, ...(r.isError ? { is_error: true } : {}) }))
			});
		}
	}
	return out;
}

export function anthropicProvider(options: { apiKey: string }): Provider {
	let client: Anthropic | null = null;
	return {
		id: 'anthropic',
		async runTurn(request: TurnRequest): Promise<TurnResult> {
			const { default: AnthropicSdk } = await import('@anthropic-ai/sdk');
			// The key is the user's own, kept on their device: there is no server of ours to hold it.
			client ??= new AnthropicSdk({ apiKey: options.apiKey, dangerouslyAllowBrowser: true });

			const fallback = HAS_FALLBACK.has(request.model);
			let message: Anthropic.Beta.BetaMessage | null = null;
			for (let attempt = 0; !message; attempt++) {
				let streamed = '';
				const stream = client.beta.messages.stream(
					{
						model: request.model,
						max_tokens: 64000,
						output_config: { effort: 'medium' },
						// The fixed instructions are cached; the conversation after them as it grows.
						system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
						cache_control: { type: 'ephemeral' },
						tools: request.tools.map((t) => ({
							name: t.name,
							description: t.description,
							input_schema: t.parameters as Anthropic.Beta.BetaTool.InputSchema,
							eager_input_streaming: true
						})),
						messages: toMessages(request.transcript, request.model),
						...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {})
					},
					{ signal: request.signal }
				);
				stream.on('text', (delta) => {
					streamed += delta;
					request.onText(delta);
				});
				try {
					message = await stream.finalMessage();
				} catch (err) {
					if ((err as Error)?.name === 'AbortError' || err instanceof AnthropicSdk.APIUserAbortError) throw err;
					if (err instanceof AnthropicSdk.AuthenticationError) throw new ProviderError(tr('Anthropic did not accept the API key. Check it in Settings → AI assistant.'));
					if (err instanceof AnthropicSdk.RateLimitError) throw new ProviderError(tr('Anthropic is rate limiting this key. Wait a moment and try again.'));
					if (err instanceof AnthropicSdk.APIConnectionError) throw new ProviderError(tr('Could not reach the model. Check your connection.'));
					if (err instanceof AnthropicSdk.APIError) throw new ProviderError(tr('The model answered with an error ({status}): {body}', { status: err.status ?? 0, body: err.message.slice(0, 400) }));
					// A tool call whose input could not be read at all, or a stream cut short: ask again,
					// unless text already reached the screen (it would appear twice).
					if (attempt >= 2 || streamed) throw err;
				}
			}

			const text = message.content
				.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
				.map((b) => b.text)
				.join('');
			const calls: ToolRequest[] = message.content
				.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use')
				.map((b) =>
					typeof b.input === 'object' && b.input !== null && !Array.isArray(b.input)
						? { id: b.id, name: b.name, args: b.input as Record<string, unknown> }
						: { id: b.id, name: b.name, args: {}, invalid: JSON.stringify(b.input) }
				);
			const refused = message.stop_reason === 'refusal';
			return {
				item: { kind: 'assistant', text, calls, native: { provider: 'anthropic', model: request.model, content: message.content } },
				// A reply cut off or declined never has its tool calls run.
				stop: refused ? 'refusal' : message.stop_reason === 'max_tokens' ? 'length' : calls.length ? 'tools' : 'end',
				usage: {
					input: message.usage.input_tokens + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0),
					output: message.usage.output_tokens,
					cached: message.usage.cache_read_input_tokens ?? 0
				},
				refusal: refused ? (message.stop_details?.explanation ?? undefined) : undefined
			};
		}
	};
}
