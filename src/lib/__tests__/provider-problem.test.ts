import { describe, expect, it } from 'vitest';
import { providerProblem } from '$lib/agent/providers/types';

describe('a model service’s refusal, said so a person can act on it', () => {
	const said = (status: number, body = '') => providerProblem(status, body).message;

	it('names a wrong key, a missing model, no credit, too many requests', () => {
		expect(said(401, '{"error":{"message":"Incorrect API key provided: sk-…","code":"invalid_api_key"}}')).toMatch(/did not accept the API key/);
		expect(said(404, '{"error":{"message":"The model `gpt-9` does not exist"}}')).toMatch(/model was not found/);
		expect(said(429, '{"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}')).toMatch(/no credit left/);
		expect(said(400, 'Your credit balance is too low to access the Anthropic API')).toMatch(/no credit left/);
		expect(said(429, '{"error":{"message":"Rate limit reached"}}')).toMatch(/Too many requests/);
	});

	it('names a conversation that grew too long, and a service in trouble', () => {
		expect(said(400, "This model's maximum context length is 128000 tokens")).toMatch(/too long for the model/);
		expect(said(400, 'prompt is too long: 250000 tokens > 200000 maximum')).toMatch(/too long for the model/);
		expect(said(503, 'upstream connect error')).toMatch(/having trouble/);
		expect(said(529, 'Overloaded')).toMatch(/having trouble/);
	});

	it('keeps the status and the start of the reply for what it does not know', () => {
		expect(said(400, '{"error":"tools.0.name: invalid"}')).toBe('The model answered with an error (400): {"error":"tools.0.name: invalid"}');
		expect(said(418)).toBe('The model answered with an error (418): no body');
	});
});
