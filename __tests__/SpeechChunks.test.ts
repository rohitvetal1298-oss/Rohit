import { takeSpeechChunks } from '../src/lib/speechChunks';

describe('takeSpeechChunks', () => {
  test('prefers a complete sentence boundary over the fallback size', () => {
    const input = 'This is the first sentence. This is the second sentence still arriving';
    const result = takeSpeechChunks(input);
    expect(result.chunks).toEqual(['This is the first sentence.']);
    expect(result.rest).toBe('This is the second sentence still arriving');
  });

  test('releases long punctuation-free text at an earlier word boundary', () => {
    const input = Array.from({ length: 30 }, (_, i) => `word${i}`).join(' ');
    const result = takeSpeechChunks(input);
    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0].length).toBeLessThanOrEqual(160);
    expect(result.rest.length).toBeGreaterThan(0);
    expect(result.chunks[0]).not.toMatch(/\s$/);
  });

  test('flushes the final short remainder exactly once', () => {
    expect(takeSpeechChunks('final short sentence', true)).toEqual({
      chunks: ['final short sentence'],
      rest: '',
    });
  });
});

describe('first chunk is released early so speech starts sooner', () => {
  test('a clause break releases the first chunk', () => {
    const r = takeSpeechChunks('Haan bilkul main aapki madad ke liye, yahan hu aur', false, true);
    expect(r.chunks).toEqual(['Haan bilkul main aapki madad ke liye,']);
    expect(r.rest.trim()).toBe('yahan hu aur');
  });
  test('short clause is not cut too early', () => {
    const r = takeSpeechChunks('Haan, theek hai ji aur', false, true);
    expect(r.chunks).toEqual([]);
  });
  test('about 34 characters without punctuation is released at a word boundary', () => {
    const text = Array.from({ length: 20 }, (_, i) => `shabd${i}`).join(' ');
    const r = takeSpeechChunks(text, false, true);
    expect(r.chunks).toHaveLength(1);
    expect(r.chunks[0].length).toBeLessThanOrEqual(34);
    expect(r.chunks[0].length).toBeGreaterThanOrEqual(18);
  });
  test('later chunks keep the normal rule', () => {
    const r = takeSpeechChunks('Haan bilkul main aapki madad ke liye, yahan hu aur', false, false);
    expect(r.chunks).toEqual([]);
  });
});
