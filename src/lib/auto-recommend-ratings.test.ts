import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AutoRecommendationRatings } from './auto-recommend-ratings';
import { recommendationRatingKey, type RecommendItem, type RatingResponse } from './recommend-catalog';

const item = (n: number): RecommendItem => ({ id: `douban:${n}`, doubanId: `${n}`, title: `影片${n}`, year: '2024', cover: '', kind: 'movie', regions: [], genres: [], providers: ['douban'] });
const response = (items: RecommendItem[]): RatingResponse => ({ items: items.map(({ id }) => ({ id, imdbRating: 8.2, imdbState: 'ready' })), warnings: [] });
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-23T00:00:00Z')); });
afterEach(() => vi.useRealTimers());

it('publishes persisted scores first, prioritizes visible films and progressively enriches small sequential batches', async () => {
  const items = Array.from({ length: 19 }, (_, n) => item(n));
  const fetcher = vi.fn(async (batch: RecommendItem[], cacheOnly: boolean) => cacheOnly ? response(batch.slice(0, 1)) : response(batch));
  const loader = new AutoRecommendationRatings(fetcher);
  const changes: number[] = [];
  loader.subscribe(() => changes.push(items.filter((x) => loader.get(x)).length));
  const work = loader.load(items, { signal: new AbortController().signal, priority: () => new Set([recommendationRatingKey(items[18])]) });
  await vi.runAllTimersAsync(); await work;
  expect(fetcher.mock.calls.map(([batch, cached]) => [batch.length, cached])).toEqual([[19, true], [8, false], [8, false], [2, false]]);
  expect(fetcher.mock.calls[1][0][0].id).toBe(items[18].id);
  expect(changes).toEqual([1, 9, 17, 19]);
});

it('reuses film identities across lists and only queries newly appended films', async () => {
  const fetcher = vi.fn(async (batch: RecommendItem[], cached: boolean) => cached ? { items: [], warnings: [] } : response(batch));
  const loader = new AutoRecommendationRatings(fetcher);
  const first = loader.load([item(1)], { signal: new AbortController().signal });
  await vi.runAllTimersAsync(); await first;
  fetcher.mockClear();
  const second = loader.load([{ ...item(1), id: 'chart-slot-1' }, item(2)], { signal: new AbortController().signal });
  await vi.runAllTimersAsync(); await second;
  expect(fetcher.mock.calls.map(([batch]) => batch.map((x) => x.id))).toEqual([['douban:2'], ['douban:2']]);
});

it('does not repeatedly request a verified missing rating until its negative cache expires', async () => {
  const fetcher = vi.fn(async (batch: RecommendItem[], cached: boolean): Promise<RatingResponse> => cached ? { items: [], warnings: [] } : { items: batch.map(({ id }) => ({ id, imdbState: 'unavailable' })), warnings: [] });
  const loader = new AutoRecommendationRatings(fetcher);
  const run = () => loader.load([item(1)], { signal: new AbortController().signal });
  let work = run(); await vi.runAllTimersAsync(); await work;
  fetcher.mockClear(); await run(); expect(fetcher).not.toHaveBeenCalled();
  vi.advanceTimersByTime(12 * 3600000);
  work = run(); await vi.runAllTimersAsync(); await work;
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('automatically retries a transient failure after backoff, bounded to two attempts per list', async () => {
  const fetcher = vi.fn(async (_batch: RecommendItem[], cached: boolean): Promise<RatingResponse> => {
    if (cached) return { items: [], warnings: [] };
    throw new Error('temporary network failure');
  });
  const loader = new AutoRecommendationRatings(fetcher);
  const work = loader.load([item(1)], { signal: new AbortController().signal });
  await vi.advanceTimersByTimeAsync(29999);
  expect(fetcher.mock.calls.filter(([, cached]) => !cached)).toHaveLength(1);
  await vi.runAllTimersAsync(); await work;
  expect(fetcher.mock.calls.filter(([, cached]) => !cached)).toHaveLength(2);
  expect(loader.get(item(1))?.imdbState).toBe('retry');
});

it('keeps a stale genuine score visible during temporary refresh failure', async () => {
  const fetcher = vi.fn(async (batch: RecommendItem[], cached: boolean): Promise<RatingResponse> => {
    if (cached) return { items: [{ id: batch[0].id, imdbRating: 9.3, imdbState: 'ready', retryAt: Date.now() - 1 }], warnings: [] };
    throw new Error('offline');
  });
  const loader = new AutoRecommendationRatings(fetcher);
  const work = loader.load([item(1)], { signal: new AbortController().signal });
  await vi.runAllTimersAsync(); await work;
  expect(loader.get(item(1))).toMatchObject({ imdbRating: 9.3, imdbState: 'retry' });
});

it('cancels an obsolete list without applying late results or scheduling its next batch', async () => {
  let finish!: (result: RatingResponse) => void;
  const fetcher = vi.fn(async (_batch: RecommendItem[], cached: boolean): Promise<RatingResponse> => cached ? { items: [], warnings: [] } : new Promise((resolve) => { finish = resolve; }));
  const loader = new AutoRecommendationRatings(fetcher), controller = new AbortController();
  const work = loader.load(Array.from({ length: 20 }, (_, n) => item(n)), { signal: controller.signal });
  await vi.advanceTimersByTimeAsync(0);
  controller.abort(); finish(response([item(0)])); await work;
  expect(loader.get(item(0))).toBeUndefined(); expect(fetcher).toHaveBeenCalledTimes(2);
});
