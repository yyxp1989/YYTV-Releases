import { expect, it } from 'vitest';
import { filterFollowingEntries, followCategory, followId, followTab, followTitleKey, waitingAvailability, type FollowEntry, type FollowKind } from './following';

const row = (title: string, kind?: FollowKind, patch: Partial<FollowEntry> = {}): FollowEntry => ({
  id: followId({ title, year: '2026' }), title, titleKey: followTitleKey(title), year: '2026', kind,
  addedAt: 1, availability: waitingAvailability(), newUpdate: false, ...patch,
});
const episodes = (completed = false) => ({ state: 'episodes' as const, latestEpisode: completed ? 12 : 3, episodeCount: completed ? 12 : 3, previewLabels: [], completed });
const reference = (typeName: string) => ({ sourceKey: 'qa', sourceName: 'QA', vodId: '1', name: '旧关注', typeName });

it('keeps confirmed film, TV and anime classifications over generic source metadata', () => {
  expect(followCategory(row('动漫', 'anime', { availability: { ...waitingAvailability(), reference: reference('剧情片') } }))).toBe('anime');
  expect(followCategory(row('剧集', 'tv', { bangumiId: '123' }))).toBe('tv');
  expect(followCategory(row('电影', 'movie'))).toBe('movie');
});

it('uses verified old metadata while keeping genuinely unknown follows accessible without guessing from episode counts', () => {
  expect(followCategory(row('旧动漫', undefined, { bangumiId: '123' }))).toBe('anime');
  expect(followCategory(row('旧剧', 'unknown', { availability: { ...episodes(), reference: reference('国产剧') } }))).toBe('tv');
  expect(followCategory(row('旧电影', undefined, { availability: { ...waitingAvailability(), state: 'feature', reference: reference('喜剧片') } }))).toBe('movie');
  const unknown = row('类别未知', 'unknown', { availability: episodes() });
  expect(followCategory(unknown)).toBe('unknown');
  expect(filterFollowingEntries([unknown], { category: 'unknown' })).toEqual([unknown]);
});

it('groups legacy variety follows under TV without rewriting progress or inventing a separate category', () => {
  const legacy = row('旧综艺', 'unknown', { availability: { ...episodes(), reference: reference('大陆综艺') } });
  expect(followCategory(legacy)).toBe('tv');
  expect(filterFollowingEntries([legacy], { category: 'tv' })).toEqual([legacy]);
  expect(filterFollowingEntries([legacy], { category: 'movie' })).toEqual([]);
  expect(filterFollowingEntries([legacy], { category: 'anime' })).toEqual([]);
});

it('shows waiting movies, previews and features together without a completion subtab', () => {
  const movies = [row('待上映', 'movie'), row('预告', 'movie', { availability: { ...waitingAvailability(), state: 'pv', previewLabels: ['PV'] } }), row('正片', 'movie', { availability: { ...waitingAvailability(), state: 'feature' } })];
  const entries = [...movies, row('剧集', 'tv', { availability: episodes() })];
  expect(filterFollowingEntries(entries, { category: 'movie' })).toEqual(movies);
});

it('shows updating and completed titles together within each TV and anime category', () => {
  const entries = [row('连载剧', 'tv', { availability: episodes() }), row('完结剧', 'tv', { availability: episodes(true) }), row('连载番', 'anime', { availability: episodes() }), row('完结番', 'anime', { availability: episodes(true) })];
  for (const category of ['tv', 'anime'] as const) {
    const filtered = filterFollowingEntries(entries, { category });
    expect(filtered).toHaveLength(2);
    expect(filtered.every(entry => followCategory(entry) === category)).toBe(true);
    expect(filtered.map(followTab)).toEqual(['updating', 'completed']);
  }
});

it('scopes search and update filters before sorting, without mutating the stored order', () => {
  const entries = [row('TARGET old', 'tv', { addedAt: 1 }), row('Target updated', 'tv', { addedAt: 2, newUpdate: true }), row('Target movie', 'movie', { newUpdate: true }), row('Target complete', 'tv', { availability: episodes(true), newUpdate: true })];
  const originalIds = entries.map(entry => entry.id);
  expect(filterFollowingEntries(entries, { category: 'tv', query: '  target ', onlyUpdates: true }).map(entry => entry.title)).toEqual(['Target updated', 'Target complete']);
  expect(filterFollowingEntries(entries, { category: 'tv' }).map(entry => entry.title)).toEqual(['Target updated', 'Target complete', 'TARGET old']);
  expect(entries.map(entry => entry.id)).toEqual(originalIds);
});

it('uses the same inferred movie classification for completion and startup checks', () => {
  const legacy = row('旧正片电影', 'unknown', { availability: { ...waitingAvailability(), state: 'feature', reference: reference('剧情片') } });
  expect(followTab(legacy)).toBe('completed');
  expect(filterFollowingEntries([legacy], { category: 'movie' })).toEqual([legacy]);
});
