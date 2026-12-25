import { beforeEach, expect, it, vi } from 'vitest';
import type Hls from 'hls.js';
const mocks = vi.hoisted(() => ({ read: vi.fn(), touch: vi.fn(), network: vi.fn(), filter: vi.fn() }));
vi.mock('./video-cache', () => ({ buildSegmentCacheKey: (url: string) => url, readCachedSegment: mocks.read, touchMeta: mocks.touch }));
vi.mock('./hls-ad-client', () => ({ filterPlaybackPlaylist: mocks.filter }));
import { createHlsLoader } from './hls-loader';

class NetworkLoader {
  stats = {};
  load(context: unknown, config: unknown, callbacks: { onSuccess: (...args: unknown[]) => void }) { mocks.network(context, config); callbacks.onSuccess({ data: 'network' }, this.stats, context, undefined); }
  abort() {}
  destroy() {}
}
const ctor = { DefaultConfig: { loader: NetworkLoader } } as unknown as typeof Hls;
beforeEach(() => { vi.clearAllMocks(); mocks.read.mockResolvedValue({ data: new ArrayBuffer(4), costMs: 15 }); });

it('browser playback goes to the normal network loader without reading or touching video cache', async () => {
  const Loader = createHlsLoader(ctor, { cache: false }), success = vi.fn();
  new Loader({}).load({ url: 'https://cdn.test/fragment.ts' }, {}, { onSuccess: success });
  await Promise.resolve();
  expect(mocks.read).not.toHaveBeenCalled(); expect(mocks.touch).not.toHaveBeenCalled();
  expect(mocks.network).toHaveBeenCalledOnce(); expect(success.mock.calls[0][0]).toEqual({ data: 'network' });
});
it('native playback still serves an enabled cached fragment without downloading it again', async () => {
  const Loader = createHlsLoader(ctor, { cache: true }), success = vi.fn();
  new Loader({}).load({ url: 'https://cdn.test/fragment.ts' }, {}, { onSuccess: success });
  await Promise.resolve();
  expect(mocks.read).toHaveBeenCalledWith('https://cdn.test/fragment.ts'); expect(mocks.touch).toHaveBeenCalledOnce();
  expect(mocks.network).not.toHaveBeenCalled(); expect(success.mock.calls[0][0].data).toBeInstanceOf(ArrayBuffer);
});
it('filters media playlists with source identity before hls.js sees them', async () => {
  const result = { content: 'filtered', removedSeconds: 20, intervals: [{ start: 10, end: 30 }], ruleVersion: 2, reason: 'rules' };
  mocks.filter.mockResolvedValue(result);
  const Loader = createHlsLoader(ctor, { blockAd: true, cache: false, source: 'baofeng', onFiltered: vi.fn() }), success = vi.fn();
  new Loader({}).load({ type: 'level', url: 'https://cdn.test/index.m3u8' }, {}, { onSuccess: success });
  await vi.waitFor(() => expect(success).toHaveBeenCalledOnce());
  expect(mocks.filter.mock.calls[0].slice(0, 3)).toEqual(['network', 'https://cdn.test/index.m3u8', 'baofeng']);
  expect(success.mock.calls[0][0].data).toBe('filtered');
});
it.each(['abort', 'destroy'] as const)('never delivers an orphan callback after %s during filtering', async method => {
  let complete!: (value: unknown) => void;
  mocks.filter.mockReturnValue(new Promise(resolve => { complete = resolve; }));
  const Loader = createHlsLoader(ctor, { blockAd: true, cache: false }), success = vi.fn(), filtered = vi.fn();
  const loader = new Loader({});
  loader.load({ type: 'manifest', url: 'https://cdn.test/index.m3u8' }, {}, { onSuccess: success });
  loader[method](); complete({ content: 'late', removedSeconds: 20 }); await Promise.resolve(); await Promise.resolve();
  expect(success).not.toHaveBeenCalled(); expect(filtered).not.toHaveBeenCalled();
  expect(mocks.filter.mock.calls[0][3].aborted).toBe(true);
});
