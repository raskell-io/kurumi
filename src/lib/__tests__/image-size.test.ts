import { describe, it, expect } from 'vitest';
import { parseImageAlt, withImageWidth } from '../image-size';

describe('image width in the alt text', () => {
	it('reads a width at the end, and leaves other text alone', () => {
		expect(parseImageAlt('A chart|320')).toEqual({ text: 'A chart', width: 320 });
		expect(parseImageAlt('|200')).toEqual({ text: '', width: 200 });
		expect(parseImageAlt('A chart')).toEqual({ text: 'A chart', width: null });
		expect(parseImageAlt('a|b')).toEqual({ text: 'a|b', width: null });
		expect(parseImageAlt('2 | 3 pipes|640')).toEqual({ text: '2 | 3 pipes', width: 640 });
		expect(parseImageAlt(null)).toEqual({ text: '', width: null });
	});

	it('ignores widths that make no sense', () => {
		expect(parseImageAlt('x|5').width).toBeNull();
		expect(parseImageAlt('x|9999').width).toBeNull();
		expect(parseImageAlt('x|12345').width).toBeNull();
	});

	it('sets, replaces and removes a width', () => {
		expect(withImageWidth('A chart', 300)).toBe('A chart|300');
		expect(withImageWidth('A chart|300', 512.6)).toBe('A chart|513');
		expect(withImageWidth('A chart|300', null)).toBe('A chart');
		expect(withImageWidth('', 200)).toBe('|200');
		expect(withImageWidth('x', 3)).toBe('x|48');
		expect(withImageWidth('audio:Voice memo', 300)).toBe('audio:Voice memo|300');
	});

	it('round-trips', () => {
		expect(parseImageAlt(withImageWidth('Photo of the whiteboard', 420))).toEqual({ text: 'Photo of the whiteboard', width: 420 });
	});
});
