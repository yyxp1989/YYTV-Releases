import { describe, expect, it } from 'vitest';
import { boundedCacheJSON, RECOMMENDATION_CACHE_BYTES } from './cache-budget';
describe('recommendation disk budgets', () => {
  const options = { maxBytes: 128, maxEntries: 3, retain: (e: { at: number; text: string }) => e.at >= 10, time: (e: { at: number }) => e.at };
  it('keeps valid small records and prunes expired records even below the capacity limit', () => {
    const entries = new Map([['old', { at: 1, text: 'stale' }], ['current', { at: 10, text: 'score' }]]);
    expect(JSON.parse(boundedCacheJSON(entries, options))).toEqual({ current: { at: 10, text: 'score' } }); expect(entries.has('old')).toBe(false);
  });
  it('bounds UTF-8 bytes rather than character counts and removes oldest entries', () => {
    const entries = new Map([['a', { at: 10, text: '中文'.repeat(12) }], ['b', { at: 20, text: 'new' }]]);
    const json = boundedCacheJSON(entries, { ...options, maxBytes: 100 }); expect(Buffer.byteLength(json)).toBeLessThanOrEqual(100); expect(entries.has('a')).toBe(false); expect(entries.has('b')).toBe(true);
  });
  it('drops a single oversized response and respects count limits', () => {
    const entries = new Map([['a', { at: 10, text: 'x'.repeat(200) }], ['b', { at: 20, text: 'ok' }]]);
    expect(JSON.parse(boundedCacheJSON(entries, { ...options, maxEntries: 1 }))).toEqual({ b: { at: 20, text: 'ok' } });
  });
  it('assigns at most 100 MiB across book, actor and score caches', () => {
    expect(Object.values(RECOMMENDATION_CACHE_BYTES).reduce((a, b) => a + b, 0)).toBe(100 * 1024 * 1024);
  });
});
