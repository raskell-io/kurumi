import { describe, expect, it } from 'vitest';
import { emptyLoad, megabytes, track, view, type LoadEvent } from '$lib/inference/load-progress';

const run = (events: LoadEvent[]) => view(events.reduce(track, emptyLoad()));

describe('how far a model download is', () => {
	it('adds the files up instead of showing each from 0 to 100', () => {
		const events: LoadEvent[] = [
			{ status: 'initiate', file: 'config.json' },
			{ status: 'progress', file: 'config.json', progress: 100, loaded: 2_000, total: 2_000 },
			{ status: 'done', file: 'config.json' },
			{ status: 'progress', file: 'encoder.onnx', progress: 10, loaded: 10_000_000, total: 100_000_000 }
		];
		// The small file is done, the large one a tenth in: about a tenth, not 100
		expect(Math.round(run(events).progress)).toBe(10);
		expect(run(events).phase).toBe('downloading');
		const more = [...events, { status: 'progress', file: 'decoder.onnx', progress: 50, loaded: 50_000_000, total: 100_000_000 }];
		expect(Math.round(run(more).progress)).toBe(30);
		expect(megabytes(run(more).loadedBytes)).toBe(57);
	});

	it('never says 100 while a file is still coming, and names the setting up', () => {
		const almost: LoadEvent[] = [
			{ status: 'progress', file: 'a.onnx', loaded: 100, total: 100 },
			{ status: 'done', file: 'a.onnx' },
			{ status: 'progress', file: 'b.onnx', loaded: 100, total: 100 }
		];
		expect(run(almost)).toMatchObject({ phase: 'downloading', progress: 99 });
		expect(run([...almost, { status: 'done', file: 'b.onnx' }])).toMatchObject({ phase: 'preparing', progress: 100 });
	});

	it('copes with files from the cache and with events it does not know', () => {
		expect(run([])).toMatchObject({ phase: 'starting', progress: 0 });
		expect(run([{ status: 'done', file: 'cached.onnx' }, { status: 'ready' }])).toMatchObject({ phase: 'preparing', progress: 100 });
		// Progress given only as a percentage, and one that goes backwards (a retried chunk)
		const odd = run([
			{ status: 'progress', file: 'a', progress: 50, total: 200 },
			{ status: 'progress', file: 'a', progress: 40, total: 200 }
		]);
		expect(odd.loadedBytes).toBe(100);
	});
});
