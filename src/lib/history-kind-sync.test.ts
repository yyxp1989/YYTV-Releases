import { beforeEach, expect, it, vi } from 'vitest';
import type { HistoryEntry } from './db';
import type { FollowEntry } from './following';
import type { VideoDetail } from './types';

const state = vi.hoisted(() => ({ rows: new Map<string, HistoryEntry>(), follows: [] as FollowEntry[], detail: vi.fn() }));
vi.mock('./client-api', () => ({ api: { detail: state.detail } }));
vi.mock('./store', () => ({ useAppStore: { getState: () => ({}) }, resolveSource: (_: unknown, key: string) => key === 'missing' ? undefined : { key, url: 'https://fixture.invalid/api', name: key } }));
vi.mock('./db', () => ({ MAX_HISTORY: 100, updateShared: async (_: string, id: string, update: (row: HistoryEntry) => Partial<HistoryEntry> | undefined) => { const row = state.rows.get(id); if (row) { const patch = update(row); if (patch) state.rows.set(id, { ...row, ...patch }); } }, db: {
  history: {
    orderBy: () => ({ reverse: () => ({ limit: () => ({ toArray: async () => [...state.rows.values()].map((row) => ({ ...row })) }) }) }),
    get: async (id: string) => state.rows.get(id),
    update: async (id: string, patch: Partial<HistoryEntry>) => { const row = state.rows.get(id); if (row) state.rows.set(id, { ...row, ...patch }); },
  },
  follows: { toArray: async () => state.follows },
  transaction: async (_: unknown, __: unknown, callback: () => Promise<void>) => callback(),
} }));
import { syncHistoryKinds } from './history-kind-sync';

const row = (id: string, patch: Partial<HistoryEntry> = {}): HistoryEntry => ({ id, sourceKey: 'a', vodId: id, title: id, year: '2024', episodeIndex: 2, totalEpisodes: 12, playbackPosition: 123, duration: 1000, timestamp: 7, ...patch });
const detail = (id: string, typeName = '国产动漫'): VideoDetail => ({ episodes: [], videoInfo: { title: id, year: '2024', typeName, sourceKey: 'a', sourceName: 'A' } });
beforeEach(() => { state.rows.clear(); state.follows = []; state.detail.mockReset(); });

it('persists verified native classifications without changing positions, episodes, durations or recency', async () => {
  const old = row('anime'); state.rows.set(old.id, old); state.detail.mockResolvedValue(detail(old.id));
  await syncHistoryKinds();
  expect(state.rows.get(old.id)).toMatchObject({ ...old, kind: 'anime', typeName: '国产动漫' });
  await syncHistoryKinds(); expect(state.detail).toHaveBeenCalledTimes(1);
});
it('shares a bounded two-request queue across repeated calls and backs off unavailable sources', async () => {
  let active = 0, peak = 0;
  for (let i = 0; i < 6; i++) state.rows.set(String(i), row(String(i)));
  state.detail.mockImplementation(async (id: string) => { active++; peak = Math.max(peak, active); await new Promise((resolve) => setTimeout(resolve, 2)); active--; if (id === '0') throw new Error('unavailable'); return detail(id); });
  await Promise.all([syncHistoryKinds(), syncHistoryKinds(), syncHistoryKinds()]);
  expect(peak).toBe(2); expect(state.detail).toHaveBeenCalledTimes(6);
  expect(state.rows.get('0')).toMatchObject({ playbackPosition: 123, timestamp: 7 });
  expect(state.rows.get('0')?.kindCheckedAt).toBeGreaterThan(0);
  await syncHistoryKinds(); expect(state.detail).toHaveBeenCalledTimes(6);
});
it('rejects changed source identities and does not guess from the episode directory', async () => {
  state.rows.set('different', row('different')); state.rows.set('remake', row('remake')); state.rows.set('unknown', row('unknown'));
  state.detail.mockImplementation(async (id: string) => id === 'different' ? detail('another') : id === 'remake' ? { ...detail(id), videoInfo: { ...detail(id).videoInfo, year: '1999' } } : detail(id, ''));
  await syncHistoryKinds();
  for (const old of state.rows.values()) expect(old.kind === 'unknown' || old.kind === undefined).toBe(true);
});
it('never recreates a deleted history row or overwrites classification confirmed while lookup was pending', async () => {
  state.rows.set('deleted', row('deleted')); state.rows.set('confirmed', row('confirmed'));
  state.detail.mockImplementation(async (id: string) => {
    if (id === 'deleted') state.rows.delete(id);
    else state.rows.set(id, { ...state.rows.get(id)!, kind: 'movie', playbackPosition: 456 });
    return detail(id);
  });
  await syncHistoryKinds(); expect(state.rows.has('deleted')).toBe(false);
  expect(state.rows.get('confirmed')).toMatchObject({ kind: 'movie', playbackPosition: 456 });
});
it('fills a unique followed category locally even during lookup backoff', async () => {
  state.rows.set('followed', row('followed', { kindCheckedAt: Date.now() }));
  state.follows = [{ id: 'f', title: 'followed', titleKey: 'followed', year: '2024', kind: 'tv', addedAt: 1, availability: { state: 'waiting', episodeCount: 0, previewLabels: [] }, newUpdate: false }];
  await syncHistoryKinds(); expect(state.rows.get('followed')).toMatchObject({ kind: 'tv', playbackPosition: 123, timestamp: 7 });
  expect(state.detail).not.toHaveBeenCalled();
});
it('does not query sources for known categories, recent misses, removed sources or direct-video links', async () => {
  const rows = [row('known', { kind: 'anime' }), row('native', { typeName: '剧情片' }), row('recent', { kindCheckedAt: Date.now() }), row('missing', { sourceKey: 'missing' }), row('direct', { vodId: 'https://fixture.invalid/video.mp4' })];
  for (const old of rows) state.rows.set(old.id, old);
  await syncHistoryKinds(); expect(state.detail).not.toHaveBeenCalled();
});
