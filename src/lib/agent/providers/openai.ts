/**
 * OpenAI, and anything that speaks its chat completions format: a local
 * model behind Ollama or LM Studio, a gateway. Streaming, tool calls.
 */

import { tr } from '$lib/i18n';
import { ProviderError, type Provider, type ProviderId, type ToolRequest, type TranscriptItem, type TurnRequest, type TurnResult } from './types';

async function* sse(response: Response): AsyncGenerator<Record<string, unknown>> {
	const reader = response.body!.getReader();
	const decoder = new TextDecoder();
	let buffer = '';
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		const lines = buffer.split('\n');
		buffer = lines.pop() || '';
		for (const line of lines) {
			const trimmed = line.trim();
			if (!trimmed.startsWith('data: ') || trimmed === 'data: [DONE]') continue;
			try {
				yield JSON.parse(trimmed.slice(6));
			} catch {
				// A malformed chunk: skip it.
			}
		}
	}
}

/** The transcript in chat-completions form. Pure, for tests. */
export function toChatMessages(system: string, transcript: TranscriptItem[]): Record<string, unknown>[] {
	const out: Record<string, unknown>[] = [{ role: 'system', content: system }];
	for (const item of transcript) {
		if (item.kind === 'user') {
			out.push({
				role: 'user',
				content: item.images?.length
					? [{ type: 'text', text: item.text }, ...item.images.map((url) => ({ type: 'image_url', image_url: { url, detail: 'low' } }))]
					: item.text
			});
		} else if (item.kind === 'assistant') {
			out.push({
				role: 'assistant',
				content: item.text,
				...(item.calls.length
					? { tool_calls: item.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.invalid ?? JSON.stringify(c.args) } })) }
					: {})
			});
		} else {
			for (const result of item.results) out.push({ role: 'tool', tool_call_id: result.id, content: result.content });
		}
	}
	return out;
}

export function openAiProvider(options: { id: ProviderId; baseUrl: string; apiKey: string | null }): Provider {
	return {
		id: options.id,
		async runTurn(request: TurnRequest): Promise<TurnResult> {
			let response: Response;
			try {
				response = await fetch(`${options.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}) },
					body: JSON.stringify({
						model: request.model,
						messages: toChatMessages(request.system, request.transcript),
						...(request.tools.length
							? { tools: request.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })), tool_choice: 'auto' }
							: {}),
						stream: true,
						stream_options: { include_usage: true }
					}),
					signal: request.signal
				});
			} catch (err) {
				if ((err as Error)?.name === 'AbortError') throw err;
				throw new ProviderError(
					options.id === 'custom'
						? tr('Could not reach {url}. Is the model server running, and does it allow requests from this page?', { url: options.baseUrl })
						: tr('Could not reach the model. Check your connection.')
				);
			}
			if (!response.ok) {
				const text = await response.text().catch(() => '');
				throw new ProviderError(tr('The model answered with an error ({status}): {body}', { status: response.status, body: text.slice(0, 400) || tr('no body') }));
			}

			let text = '';
			let finish: string | null = null;
			let usage: TurnResult['usage'];
			const calls = new Map<number, { id: string; name: string; args: string }>();
			for await (const chunk of sse(response)) {
				const u = chunk.usage as { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } | undefined;
				if (u) usage = { input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0, cached: u.prompt_tokens_details?.cached_tokens };
				const choice = (chunk.choices as Record<string, unknown>[] | undefined)?.[0];
				if (!choice) continue;
				if (choice.finish_reason) finish = String(choice.finish_reason);
				const delta = choice.delta as Record<string, unknown> | undefined;
				if (!delta) continue;
				if (typeof delta.content === 'string' && delta.content) {
					text += delta.content;
					request.onText(delta.content);
				}
				for (const tc of (delta.tool_calls as Record<string, unknown>[] | undefined) ?? []) {
					const at = typeof tc.index === 'number' ? tc.index : 0;
					const fn = tc.function as { name?: string; arguments?: string } | undefined;
					const known = calls.get(at);
					if (known) {
						if (fn?.name && !known.name) known.name = fn.name;
						known.args += fn?.arguments ?? '';
					} else {
						calls.set(at, { id: (tc.id as string) || `call_${Math.random().toString(36).slice(2, 10)}`, name: fn?.name ?? '', args: fn?.arguments ?? '' });
					}
				}
			}

			const requests: ToolRequest[] = [...calls.values()].map((call) => {
				try {
					const args = JSON.parse(call.args || '{}');
					if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new Error('not an object');
					return { id: call.id, name: call.name, args };
				} catch {
					return { id: call.id, name: call.name, args: {}, invalid: call.args };
				}
			});
			return {
				item: { kind: 'assistant', text, calls: requests },
				stop: finish === 'length' ? 'length' : finish === 'content_filter' ? 'refusal' : requests.length ? 'tools' : 'end',
				usage
			};
		}
	};
}
