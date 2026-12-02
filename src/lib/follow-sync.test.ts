import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { db } from './db';
import { api } from './client-api';
import { enqueueFollowChecks, followSync } from './follow-sync';
import { followId, followTitleKey, waitingAvailability, type FollowEntry } from './following';

vi.mock('./client-api', () => ({ api: { search: vi.fn(), detail: vi.fn(), followEpisodes: vi.fn() } }));
vi.mock('./store', async importOriginal => {
  const actual = await importOriginal<typeof import('./store')>();
  const customAPIs = [
    { key: 'movie-source', name: '电影源', url: 'https://movie.example/api' },
    { key: 'tv-source', name: '剧集源', url: 'https://tv.example/api' },
    { key: 'anime-source', name: '动漫源', url: 'https://anime.example/api', scope: 'anime' as const },
  ];
  return { ...actual, useAppStore: { getState: () => ({
    customAPIs, envSources: [], subscriptions: [], selectedKeys: customAPIs.map(source => source.key), yellowFilter: false,
    vodSourceBindings: { movie: ['movie'], tv: ['tv'], anime: ['anime'] },
    vodSourceTags: { names: [], assignments: { 'https://movie.example/api': 'movie', 'https://tv.example/api': 'tv' } },
  }) } };
});


const follow = (title: string, patch: Partial<FollowEntry> = {}): FollowEntry => ({
  id: followId({ title, year: '2026' }), title, titleKey: followTitleKey(title), year: '2026', kind: 'tv',
  addedAt: 1, checkedAt: 123, newUpdate: false, availability: waitingAvailability(), ...patch,
});
const completed = follow('已完结剧集', { availability: { state: 'episodes', latestEpisode: 12, episodeCount: 12, completed: true, totalEpisodes: 12, totalSource: 'douban', previewLabels: [] } });
const movie = follow('已有正片电影', { kind: 'movie', availability: { state: 'feature', episodeCount: 1, previewLabels: [] } });
beforeEach(async () => {
  await db.delete(); await db.open(); vi.clearAllMocks();
  vi.mocked(api.search).mockResolvedValue({ list: [], failures: [] });
  vi.mocked(api.followEpisodes).mockResolvedValue({});
});
afterEach(async () => { await db.delete(); });

it('automatically checks updating, waiting and preview entries while skipping everything in the Completed tab', async () => {
  const pending = [follow('连载动漫', { kind: 'anime', availability: { state: 'episodes', latestEpisode: 5, episodeCount: 5, previewLabels: [] } }), follow('待上映电影', { kind: 'movie' }), follow('只有预告', { kind: 'movie', availability: { state: 'pv', episodeCount: 0, previewLabels: ['PV'] } })];
  await db.follows.bulkPut([completed, movie, ...pending]);
  await enqueueFollowChecks([completed.id, movie.id, ...pending.map(row => row.id)]);
  expect(vi.mocked(api.search).mock.calls.map(call => call[0]).sort()).toEqual(pending.map(row => row.title).sort());
  expect((await db.follows.get(completed.id))?.checkedAt).toBe(123);
  expect((await db.follows.get(movie.id))?.checkedAt).toBe(123);
  expect(vi.mocked(api.followEpisodes).mock.calls.map(call => call[0].title)).toEqual(['连载动漫']);
  expect(vi.mocked(api.search).mock.calls.map(([title, sources]) => [title, sources.map(source => source.key)]))
    .toEqual(expect.arrayContaining([['连载动漫', ['anime-source']], ['待上映电影', ['movie-source']]]));
  expect(api.detail).not.toHaveBeenCalled();
  expect(followSync.status().running).toBe(false);
});

it('keeps manual checking available for completed series and feature films', async () => {
  await db.follows.bulkPut([completed, movie]);
  await enqueueFollowChecks([completed.id, movie.id], { includeCompleted: true });
  expect(vi.mocked(api.search).mock.calls.map(call => call[0]).sort()).toEqual([completed.title, movie.title].sort());
  expect((await db.follows.get(completed.id))?.checkedAt).toBeGreaterThan(123);
  expect((await db.follows.get(movie.id))?.checkedAt).toBeGreaterThan(123);
  expect((await db.follows.get(completed.id))?.availability.completed).toBe(true);
  expect(followSync.status()).toEqual({ running: false, total: 2, completed: 2 });
});

it('rechecks the latest completion state before a queued automatic request starts', async () => {
  const rows = [follow('检查一'), follow('检查二'), follow('排队时完结')];
  await db.follows.bulkPut(rows);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.mocked(api.search).mockImplementation(async () => { await gate; return { list: [], failures: [] }; });
  const running = enqueueFollowChecks(rows.map(row => row.id));
  try {
    await vi.waitFor(() => expect(api.search).toHaveBeenCalledTimes(2));
    await db.follows.update(rows[2].id, { availability: completed.availability });
  } finally { release(); await running; }
  expect(vi.mocked(api.search).mock.calls.map(call => call[0]).sort()).toEqual(['检查一', '检查二']);
  expect((await db.follows.get(rows[2].id))?.checkedAt).toBe(123);
});

it('does not request anything or alter timestamps when all followed films are complete', async () => {
  await db.follows.bulkPut([completed, movie]);
  await enqueueFollowChecks([completed.id, movie.id]);
  await enqueueFollowChecks([completed.id, movie.id]);
  expect(api.search).not.toHaveBeenCalled();
  expect(api.followEpisodes).not.toHaveBeenCalled();
  expect(await db.follows.toArray()).toEqual(expect.arrayContaining([completed, movie]));
});
