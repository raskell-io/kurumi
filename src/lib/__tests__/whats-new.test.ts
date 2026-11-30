import { describe, expect, it } from 'vitest';
import { noteVersion, releaseNotesUrl, updatedFrom } from '$lib/whats-new';

describe('saying that Kurumi was updated', () => {
	const storage = () => {
		const kept = new Map<string, string>();
		return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), kept };
	};

	it('says nothing on a first visit, or when nothing changed', () => {
		expect(updatedFrom(null, '0.16.0')).toBeNull();
		expect(updatedFrom('0.16.0', '0.16.0')).toBeNull();
		expect(updatedFrom('0.15.0', '0.16.0')).toBe('0.15.0');
	});

	it('says it once per version', () => {
		const device = storage();
		expect(noteVersion('0.15.0', device)).toBeNull();
		expect(noteVersion('0.15.0', device)).toBeNull();
		expect(noteVersion('0.16.0', device)).toBe('0.16.0');
		expect(noteVersion('0.16.0', device)).toBeNull();
	});

	it('survives storage that refuses', () => {
		expect(noteVersion('0.16.0', { getItem: () => { throw new Error('blocked'); }, setItem: () => {} })).toBeNull();
	});

	it('links to that version’s notes', () => {
		expect(releaseNotesUrl('0.16.0')).toBe('https://github.com/raskell-io/kurumi/releases/tag/v0.16.0');
	});
});
