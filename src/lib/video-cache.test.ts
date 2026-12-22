import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SegmentMetaEntry } from './db';

const state = vi.hoisted(() => ({ rows: new Map<string, SegmentMetaEntry>(), metadataFailure: false, hold: undefined as Promise<void> | undefined }));
vi.mock('./db', () => ({ db: { segmentMeta: {
  toArray: async () => [...state.rows.values()],
  put: async (row: SegmentMetaEntry) => { if (state.hold) await state.hold; if (state.metadataFailure) throw new Error('Metadata write failed'); state.rows.set(row.key, row); },
  clear: async () => { state.rows.clear(); },
  delete: async (key: string) => { state.rows.delete(key); },
  bulkDelete: async (keys: string[]) => { for (const key of keys) state.rows.delete(key); },
} } }));
vi.mock('./m3u8-parse', () => ({ parseM3u8Playlist: vi.fn() }));
import { clearVideoCache, DEFAULT_CACHE_SETTINGS, deleteVideoCaches, putCachedSegmentResilient, suspendVideoCacheWrites, videoCacheWritesSuspended, VIDEO_CACHE_NAME } from './video-cache';
import { VideoPrefetcher } from './video-prefetcher';
import { parseM3u8Playlist } from './m3u8-parse';

let cache: Map<string, Response>, failedDeletes: Set<string>, resumes: Array<() => void>, failAll: boolean;
const options = (episodeKey: string) => ({ episodeKey, index: 1, costMs: 20, settings: DEFAULT_CACHE_SETTINGS, video: { sourceKey: 's', vodId: '1', title: '影片' } });
beforeEach(() => {
  cache = new Map(); failedDeletes = new Set(); resumes = []; failAll = false; state.rows.clear(); state.metadataFailure = false; state.hold = undefined;
  vi.stubGlobal('caches', { open: async (name: string) => { expect(name).toBe(VIDEO_CACHE_NAME); return { put: async (key: string, value: Response) => { cache.set(key, value); }, delete: async (key: string) => { if (failedDeletes.has(key)) throw new Error('Delete failed'); return cache.delete(key); } }; }, delete: async (name: string) => { expect(name).toBe(VIDEO_CACHE_NAME); if (failAll) throw new Error('Storage failed'); cache.clear(); return true; } });
});
afterEach(() => { for (const resume of resumes) resume(); vi.unstubAllGlobals(); });

describe('cache management and concurrent writes', () => {
  it('deletes only selected episode groups from both stores', async () => {
    await putCachedSegmentResilient('a', new ArrayBuffer(10), options('s:1:0'));
    await putCachedSegmentResilient('b', new ArrayBuffer(20), options('s:1:1'));
    await putCachedSegmentResilient('c', new ArrayBuffer(30), options('s:2:0'));
    await deleteVideoCaches(['s:1:0', 's:1:1']);
    expect([...cache.keys()]).toEqual(['c']); expect([...state.rows.keys()]).toEqual(['c']);
  });
  it('retains failed deletions for retry and does not report success', async () => {
    await putCachedSegmentResilient('a', new ArrayBuffer(10), options('s:1:0'));
    await putCachedSegmentResilient('b', new ArrayBuffer(10), options('s:1:0'));
    failedDeletes.add('b');
    await expect(deleteVideoCaches(['s:1:0'])).rejects.toThrow('部分缓存');
    expect([...cache.keys()]).toEqual(['b']); expect([...state.rows.keys()]).toEqual(['b']);
    failedDeletes.clear(); await deleteVideoCaches(['s:1:0']); expect(cache.size).toBe(0); expect(state.rows.size).toBe(0);
  });
  it('clears all cache entries including orphaned data but leaves unrelated cache names untouched', async () => {
    await putCachedSegmentResilient('a', new ArrayBuffer(10), options('s:1:0'));
    cache.set('orphan', new Response('orphan'));
    await clearVideoCache({ strict: true }); expect(cache.size).toBe(0); expect(state.rows.size).toBe(0);
  });
  it('surfaces clear-all storage failures and retains metadata for retry', async () => {
    await putCachedSegmentResilient('a', new ArrayBuffer(10), options('s:1:0'));
    failAll = true; await expect(clearVideoCache({ strict: true })).rejects.toThrow('Storage failed'); expect(state.rows.size).toBe(1);
    failAll = false; await clearVideoCache({ strict: true }); expect(state.rows.size).toBe(0);
  });
  it('finishes an in-flight write before clearing and blocks later writes until management closes', async () => {
    let release!: () => void; state.hold = new Promise<void>((resolve) => { release = resolve; });
    const writing = putCachedSegmentResilient('a', new ArrayBuffer(10), options('s:1:0'));
    await vi.waitFor(() => expect(cache.has('a')).toBe(true));
    resumes.push(suspendVideoCacheWrites()); const clearing = clearVideoCache({ strict: true });
    release(); state.hold = undefined; await writing; await clearing;
    expect(cache.size).toBe(0); expect(state.rows.size).toBe(0);
    expect(await putCachedSegmentResilient('b', new ArrayBuffer(10), options('s:1:0'))).toBe('failed');
    expect(cache.size).toBe(0); resumes[0]();
    expect(await putCachedSegmentResilient('b', new ArrayBuffer(10), options('s:1:0'))).toBe('ok');
  });
  it('keeps suspension active until all managers release, and release is idempotent', () => {
    resumes.push(suspendVideoCacheWrites(), suspendVideoCacheWrites());
    resumes[0](); resumes[0](); expect(videoCacheWritesSuspended()).toBe(true);
    resumes[1](); expect(videoCacheWritesSuspended()).toBe(false);
  });
  it('rolls back bytes when metadata cannot be saved and preserves film identity on successful writes', async () => {
    state.metadataFailure = true;
    expect(await putCachedSegmentResilient('a', new ArrayBuffer(10), options('s:1:0'))).toBe('failed'); expect(cache.size).toBe(0);
    state.metadataFailure = false; await putCachedSegmentResilient('a', new ArrayBuffer(10), options('s:1:0'));
    expect(state.rows.get('a')?.video).toMatchObject({ title: '影片', sourceKey: 's', vodId: '1' });
  });
  it('passes film identity from the prefetcher into every persisted segment', async () => {
    vi.mocked(parseM3u8Playlist).mockResolvedValue({ segments: [{ url: 'https://media.invalid/one.ts', duration: 5 }, { url: 'https://media.invalid/two.ts', duration: 5 }], byterange: false, totalDuration: 10, mediaSequence: 0 });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ArrayBuffer(10))));
    const prefetcher = new VideoPrefetcher();
    try {
      prefetcher.ensure({ m3u8Url: 'https://media.invalid/list.m3u8', currentTime: 0, episodeKey: 's:1:0', video: { sourceKey: 's', vodId: '1', title: '完整片名', year: '2026', pic: 'cover' } });
      await vi.waitFor(() => expect(state.rows.size).toBe(2));
      expect([...state.rows.values()].every((row) => row.video?.title === '完整片名' && row.video.year === '2026' && row.video.pic === 'cover')).toBe(true);
    } finally { prefetcher.stop(); }
  });
  it('does not begin network prefetch while cache management is open', () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher); resumes.push(suspendVideoCacheWrites());
    const prefetcher = new VideoPrefetcher();
    prefetcher.ensure({ m3u8Url: 'https://media.invalid/list.m3u8', currentTime: 0, episodeKey: 's:1:0' });
    expect(fetcher).not.toHaveBeenCalled(); expect(prefetcher.getStats().state).toBe('idle'); prefetcher.stop();
  });
});
