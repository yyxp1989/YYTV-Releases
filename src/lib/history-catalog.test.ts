import { describe, expect, it } from 'vitest';
import type { HistoryEntry } from './db';
import { continueWatchingItems, historyDetailMatches, historyKind, knownMediaKind } from './history-catalog';
import { waitingAvailability, type FollowEntry } from './following';
import { buildCatalogUrl, buildWatchUrl } from './utils';

const row = (id: string, patch: Partial<HistoryEntry> = {}): HistoryEntry => ({ id, sourceKey: 'a', vodId: id, title: id, episodeIndex: 0, totalEpisodes: 1, playbackPosition: 30, duration: 100, timestamp: 1, ...patch });
const follow = (patch: Partial<FollowEntry> = {}): FollowEntry => ({ id: 'f', title: '旧剧', titleKey: '旧剧', year: '2024', kind: 'tv', addedAt: 1, availability: waitingAvailability(), newUpdate: false, ...patch });

describe('continue watching categories', () => {
  it.each([
    ['剧情片', 'movie'], ['喜剧片', 'movie'], ['纪录片', 'movie'], ['科幻电影', 'movie'],
    ['国产剧', 'tv'], ['欧美剧', 'tv'], ['电视剧', 'tv'], ['短剧', 'tv'],
    ['国产动漫', 'anime'], ['国漫', 'anime'], ['动画电影', 'anime'], ['番剧', 'anime'],
    ['综艺', 'tv'], ['大陆综艺', 'tv'], ['港台综艺', 'tv'], ['日韩综艺', 'tv'], ['欧美综艺', 'tv'], ['真人秀', 'tv'], ['脱口秀', 'tv'], ['variety show', 'tv'], ['reality TV', 'tv'], ['', 'unknown'], ['剧情', 'unknown'],
  ])('classifies native %s as %s without confusing 剧情片 with a series', (typeName, expected) => {
    expect(historyKind(row('x', { typeName }))).toBe(expected);
  });
  it('keeps confirmed anime identity over a generic film source and never guesses from episode count', () => {
    expect(historyKind(row('a', { kind: 'anime', typeName: '剧情片' }))).toBe('anime');
    expect(historyKind(row('b', { totalEpisodes: 50 }))).toBe('unknown');
    expect(historyKind(row('c', { totalEpisodes: 1 }))).toBe('unknown');
    expect(knownMediaKind('featured')).toBeUndefined();
  });
  it('shows legacy variety records in TV and Home, preserving their progress without mixing film or anime tabs', () => {
    const variety = row('old-variety', { typeName: '大陆综艺', episodeIndex: 3, totalEpisodes: 12, playbackPosition: 123, duration: 3600 });
    expect(continueWatchingItems([variety], 'tv')).toEqual([variety]);
    expect(continueWatchingItems([variety])).toEqual([variety]);
    expect(continueWatchingItems([variety], 'movie')).toEqual([]);
    expect(continueWatchingItems([variety], 'anime')).toEqual([]);
  });
  it('shows every category and unknown entries on Home, but only the matching category in each tab', () => {
    const rows = [row('movie', { kind: 'movie' }), row('tv', { kind: 'tv' }), row('anime', { kind: 'anime' }), row('unknown')];
    expect(continueWatchingItems(rows)).toEqual(rows);
    for (const kind of ['movie', 'tv', 'anime'] as const) expect(continueWatchingItems(rows, kind).map((row) => row.id)).toEqual([kind]);
  });
  it('filters all stored history before the 12-card limit and does not lose matches beyond the newest 50', () => {
    const rows = Array.from({ length: 70 }, (_, i) => row(`r${i}`, { kind: i < 55 ? 'tv' : 'movie', timestamp: 100 - i }));
    expect(continueWatchingItems(rows, 'movie').map((row) => row.id)).toEqual(Array.from({ length: 12 }, (_, i) => `r${55 + i}`));
  });
  it('hides dismissed cards in every category, admits older undismissed titles and shows a later watch again', () => {
    const rows = Array.from({ length: 15 }, (_, i) => row(`r${i}`, { kind: 'anime', timestamp: 100 - i, ...(i < 2 ? { continueWatchingDismissedAt: 200 } : {}) }));
    expect(continueWatchingItems(rows).map(row => row.id)).toEqual(Array.from({ length: 12 }, (_, i) => `r${i + 2}`));
    expect(continueWatchingItems(rows, 'anime')).toEqual(continueWatchingItems(rows));
    expect(continueWatchingItems([{ ...rows[0], timestamp: 201 }], 'anime')).toHaveLength(1);
    expect(continueWatchingItems([row('legacy', { timestamp: 0, continueWatchingDismissedAt: 0 })])).toHaveLength(1);
  });
  it('filters before deduplication, retains newest source, omits finished final episodes and keeps unfinished series', () => {
    const rows = [row('wrong', { kind: 'tv', title: '同名', timestamp: 5 }), row('old', { kind: 'movie', title: '同名', timestamp: 1 }), row('new', { kind: 'movie', title: '同名', timestamp: 4 }), row('ended', { kind: 'movie', playbackPosition: 99 }), row('next', { kind: 'tv', totalEpisodes: 2, playbackPosition: 99 })];
    expect(continueWatchingItems(rows, 'movie').map((row) => row.id)).toEqual(['new']);
    expect(continueWatchingItems(rows, 'tv').map((row) => row.id)).toEqual(['wrong', 'next']);
  });
  it('uses a matching followed identity for legacy rows without mixing remakes or conflicting categories', () => {
    const legacy = row('old', { title: '旧剧', year: '2024' });
    expect(historyKind(legacy, [follow()])).toBe('tv');
    expect(historyKind(legacy, [follow({ year: '1999' })])).toBe('unknown');
    expect(historyKind({ ...legacy, year: undefined }, [follow()])).toBe('unknown');
    expect(historyKind(legacy, [follow(), follow({ kind: 'movie' })])).toBe('unknown');
    expect(continueWatchingItems([legacy], 'tv', [follow()])).toEqual([legacy]);
  });
  it('checks original source detail title/year before filling old classifications', () => {
    const legacy = row('old', { title: '杯雪·一战成名', year: '2024' });
    expect(historyDetailMatches(legacy, { title: '杯雪一战成名', year: '2024年' })).toBe(true);
    expect(historyDetailMatches(legacy, { title: '杯雪一战成名', year: '1999' })).toBe(false);
    expect(historyDetailMatches(legacy, { title: '杯雪一战成名 第二季', year: '2024' })).toBe(false);
    expect(historyDetailMatches(legacy, {})).toBe(false);
  });
  it('carries category/year when resuming and keeps old links valid without category hints', () => {
    const url = new URL(buildWatchUrl({ sourceKey: 'a', vodId: '1', kind: 'anime', year: '2024' }), 'https://libretv.localhost');
    expect(url.searchParams.get('kind')).toBe('anime');
    expect(url.searchParams.get('year')).toBe('2024');
    expect(buildWatchUrl({ sourceKey: 'a', vodId: '1', kind: 'unknown' })).toBe('/watch?source=a&id=1');
  });
});

it('returns each known media category to its own page and keeps unknown links on Home', () => {
  expect(buildCatalogUrl('anime')).toBe('/?kind=anime');
  expect(buildCatalogUrl('movie')).toBe('/?kind=movie');
  expect(buildCatalogUrl('tv')).toBe('/?kind=tv');
  expect(buildCatalogUrl('unknown')).toBe('/');
  expect(buildCatalogUrl('featured')).toBe('/');
  expect(buildCatalogUrl()).toBe('/');
});
