import { describe, expect, it } from 'vitest';
import { formatCacheBytes, groupVideoCache } from './video-cache-groups';
import type { HistoryEntry, SegmentMetaEntry } from './db';

let serial = 0;
const meta = (episodeKey: string, bytes = 1024, extra: Partial<SegmentMetaEntry> = {}): SegmentMetaEntry => ({ key: `${episodeKey}/${serial++}`, episodeKey, bytes, index: 1, costMs: 20, lastAccess: 100, ...extra });
const history = (sourceKey: string, vodId: string, title: string, year?: string): HistoryEntry => ({ id: `${sourceKey}_${vodId}`, sourceKey, vodId, title, year, episodeIndex: 0, totalEpisodes: 10, playbackPosition: 1, duration: 20, timestamp: 100, pic: 'cover' });

describe('video cache film grouping', () => {
  it('groups episodes and sums bytes without counting duplicate segments as extra episodes', () => {
    const result = groupVideoCache([meta('s:1:0', 100), meta('s:1:0', 200), meta('s:1:1', 400)], [history('s', '1', '影片')]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ title: '影片', bytes: 700, segments: 3, episodes: 2, episodeKeys: ['s:1:0', 's:1:1'] });
  });
  it('combines punctuation variants from different sources but preserves different years and seasons', () => {
    const result = groupVideoCache([meta('a:1:0'), meta('b:2:0'), meta('c:3:0'), meta('d:4:0')], [history('a', '1', '杯雪·一战成名', '2025'), history('b', '2', '杯雪一战成名', '2025'), history('c', '3', '杯雪一战成名', '2026'), history('d', '4', '杯雪一战成名第二季', '2025')]);
    expect(result).toHaveLength(3);
    expect(result.find((group) => group.sourceKeys.length === 2)?.bytes).toBe(2048);
  });
  it('retains names from segment identity after history is removed and labels older segments of that film', () => {
    const result = groupVideoCache([meta('source:with:colon:1:0'), meta('source:with:colon:1:1', 1024, { video: { sourceKey: 'source:with:colon', vodId: '1', title: '持久片名', year: '2026', pic: 'poster' } })], []);
    expect(result).toHaveLength(1); expect(result[0]).toMatchObject({ title: '持久片名', pic: 'poster', episodes: 2 });
  });
  it('preserves known history year and cover when newer identity has no values', () => {
    const result = groupVideoCache([meta('s:1:0', 10, { video: { sourceKey: 's', vodId: '1', title: '影片', year: undefined, pic: undefined } })], [history('s', '1', '影片', '2026')]);
    expect(result[0]).toMatchObject({ year: '2026', pic: 'cover' });
  });
  it('separates H and ordinary cache entries even when title and year match', () => {
    const first = { title: '同名片目', year: '2026' };
    const result = groupVideoCache([
      meta('a:1:0', 90, { video: { ...first, sourceKey: 'a', vodId: '1', isAdult: true } }),
      meta('a:1:1', 80, { video: { ...first, sourceKey: 'a', vodId: '1' } }),
      meta('b:3:0', 40, { video: { ...first, sourceKey: 'b', vodId: '3', isAdult: false } }),
    ], []);
    expect(result).toHaveLength(2);
    expect(result.find(group => group.isAdult)).toMatchObject({ bytes: 170, episodeKeys: ['a:1:0', 'a:1:1'] });
    expect(result.find(group => !group.isAdult)).toMatchObject({ bytes: 40, episodeKeys: ['b:3:0'] });
  });
  it('recovers legacy H source entries while preserving normal history and flagging unproven entries', () => {
    const sources = new Map([['h-only', 'adult'], ['mixed', 'mixed'], ['films', 'film']] as const);
    const result = groupVideoCache([
      meta('h-only:1:0'), meta('mixed:1:0'), meta('mixed:2:0'), meta('films:1:0'), meta('removed:1:0'),
    ], [history('mixed', '2', '普通作品')], sources);
    expect(result.filter(group => group.isAdult).flatMap(group => group.episodeKeys).sort()).toEqual(['h-only:1:0', 'mixed:1:0']);
    expect(result.find(group => group.title === '普通作品')).toMatchObject({ isAdult: false, unclassified: false });
    expect(result.find(group => group.episodeKeys.includes('removed:1:0'))).toMatchObject({ unclassified: true });
  });
  it('keeps unlabelled legacy films separate and sorts by recent use', () => {
    const result = groupVideoCache([meta('s:1:0', 100, { lastAccess: 10 }), meta('s:2:0', 200, { lastAccess: 20 })], []);
    expect(result).toHaveLength(2); expect(result[0].bytes).toBe(200); expect(result[1].bytes).toBe(100);
  });
  it('handles empty data and invalid byte counts', () => {
    expect(groupVideoCache([], [])).toEqual([]);
    expect(groupVideoCache([meta('s:1:0', NaN), meta('s:1:1', -10)], [history('s', '1', '影片')])[0].bytes).toBe(0);
  });
});

it('formats cache bytes consistently including zero and gigabytes', () => {
  expect([0, 1, 1024, 1024 ** 2, 2 * 1024 ** 3, NaN].map(formatCacheBytes)).toEqual(['0 B', '1 B', '1.0 KB', '1.0 MB', '2.0 GB', '0 B']);
});
