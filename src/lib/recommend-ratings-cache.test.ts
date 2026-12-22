import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { RecommendItem } from './recommend-catalog';

vi.mock('./fetch-utils', () => ({ fetchUpstream: vi.fn() }));
const film: RecommendItem = { id: 'douban:1292052', title: '肖申克的救赎', year: '1994', doubanId: '1292052', cover: '', kind: 'movie', regions: [], genres: [], providers: ['douban'] };
const index = gzipSync('tconst\taverageRating\tnumVotes\ntt0111161\t9.3\t3255716\n' + Array.from({ length: 1000 }, (_, n) => `tt${String(n + 9000000)}\t7.2\t${n + 1}\n`).join(''));
let root: string;
let service: typeof import('./recommend-ratings');
let upstream: typeof import('./fetch-utils')['fetchUpstream'];
beforeEach(async () => {
  vi.resetModules();
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'libretv-rating-test-'));
  vi.stubEnv('LIBRETV_METADATA_DIR', root);
  upstream = (await import('./fetch-utils')).fetchUpstream;
  vi.mocked(upstream).mockReset().mockImplementation(async (url) => {
    if (url.includes('datasets.imdbws.com')) return new Response(new Uint8Array(index));
    if (url.endsWith('/desc')) return Response.json({ html: '<td>IMDb</td><td>tt0111161</td>' });
    return Response.json({ id: film.doubanId, title: film.title, year: film.year, rating: { value: 9.7 } });
  });
  service = await import('./recommend-ratings');
});
afterEach(async () => { vi.useRealTimers(); vi.unstubAllEnvs(); await fs.rm(root, { recursive: true, force: true }); });

it('cache-only reads never start metadata requests or an IMDb download', async () => {
  expect(await service.cachedRecommendationRatings([film])).toEqual({ items: [], warnings: [] });
  expect(upstream).not.toHaveBeenCalled(); expect(await fs.readdir(root)).toEqual([]);
});

it('joins the exact IMDb identity, persists its genuine score and restores it after server restart', async () => {
  const result = await service.enrichRecommendationRatings([film], true);
  expect(result.items[0]).toMatchObject({ imdbId: 'tt0111161', imdbRating: 9.3, imdbVotes: 3255716, doubanRating: 9.7, imdbState: 'ready' });
  expect(upstream).toHaveBeenCalledTimes(3);
  vi.resetModules(); service = await import('./recommend-ratings');
  const restored = await service.cachedRecommendationRatings([{ ...film, id: 'chart-identity' }]);
  expect(restored.items[0]).toMatchObject({ id: 'chart-identity', imdbRating: 9.3, imdbState: 'ready' });
  expect(upstream).toHaveBeenCalledTimes(3);
});

it('caches confirmed missing IMDb identities without substituting the Douban score', async () => {
  vi.mocked(upstream).mockImplementation(async (url) => url.endsWith('/desc') ? Response.json({ html: '<td>其他编号</td><td>tt0111161</td>' }) : Response.json({ id: film.doubanId, title: film.title, year: film.year, rating: { value: 9.7 } }));
  const result = await service.enrichRecommendationRatings([film], true);
  expect(result.items[0]).toMatchObject({ doubanRating: 9.7, imdbState: 'unavailable' });
  expect(result.items[0].imdbRating).toBeUndefined();
  await service.enrichRecommendationRatings([film], true);
  expect(upstream).toHaveBeenCalledTimes(2);
});

it('serves a stale cached score immediately and preserves it if metadata refresh fails', async () => {
  await service.enrichRecommendationRatings([film], true);
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 4 * 86400000);
  vi.mocked(upstream).mockRejectedValue(new Error('offline'));
  expect((await service.cachedRecommendationRatings([film])).items[0]).toMatchObject({ imdbRating: 9.3 });
  const refreshed = await service.enrichRecommendationRatings([film], true);
  expect(refreshed.items[0]).toMatchObject({ imdbRating: 9.3, imdbState: 'retry' });
  expect(refreshed.items[0].retryAt).toBe(Date.now() + 30000);
});

it('preserves a prior genuine score when the index itself is temporarily unavailable', async () => {
  await service.enrichRecommendationRatings([film], true);
  await fs.rm(path.join(root, 'imdb-title.ratings.tsv.gz'));
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 4 * 86400000);
  const previousImplementation = vi.mocked(upstream).getMockImplementation()!;
  vi.mocked(upstream).mockImplementation(async (...args) => {
    if (args[0].includes('datasets.imdbws.com')) throw new Error('temporary index outage');
    return previousImplementation(...args);
  });
  const refreshed = await service.enrichRecommendationRatings([film], true);
  expect(refreshed.items[0]).toMatchObject({ imdbRating: 9.3, imdbState: 'retry' });
});

it('does not schedule upstream work for an already cancelled list', async () => {
  const controller = new AbortController(); controller.abort();
  expect((await service.enrichRecommendationRatings([film], true, controller.signal)).items).toEqual([]);
  expect(upstream).not.toHaveBeenCalled();
});

it('uses verified description identity when subject details are rate limited, without inventing a Douban score', async () => {
  vi.mocked(upstream).mockImplementation(async (url) => {
    if (url.includes('datasets.imdbws.com')) return new Response(new Uint8Array(index));
    if (url.endsWith('/desc')) return Response.json({ html:'<td>片名</td><td>肖申克的救赎</td><td>上映</td><td>2026-08-28 / 1994-09-10</td><td>IMDb</td><td>tt0111161</td>' });
    return Response.json({code:1309,msg:'subject_ip_rate_limit'}, {status:429});
  });
  const result = await service.enrichRecommendationRatings([film], true);
  expect(result.items[0]).toMatchObject({imdbId:'tt0111161',imdbRating:9.3,imdbState:'ready'});
  expect(result.items[0].doubanRating).toBeUndefined();
  expect(result.warnings).toEqual([]);
});
it('does not attach a description score when its actual title differs from the requested film', async () => {
  vi.mocked(upstream).mockImplementation(async (url) => url.endsWith('/desc') ? Response.json({html:'<td>片名</td><td>另一部电影</td><td>上映</td><td>1994-09-10</td><td>IMDb</td><td>tt0111161</td>'}) : Response.json({code:1309},{status:429}));
  const result = await service.enrichRecommendationRatings([film], true);
  expect(result.items[0]).toMatchObject({imdbState:'retry'}); expect(result.items[0].imdbRating).toBeUndefined();
});

it('persists native Douban scores across restart and uses them to avoid a redundant details request', async () => {
  await service.rememberCatalogRatings([{...film,doubanRating:9.7}]);
  vi.resetModules();service=await import('./recommend-ratings');
  const enriched=await service.enrichRecommendationRatings([film],true);
  expect(enriched.items[0]).toMatchObject({doubanRating:9.7,imdbRating:9.3});
  expect(vi.mocked(upstream).mock.calls.map(([url])=>url)).not.toContain('https://m.douban.com/rexxar/api/v2/movie/1292052');
  expect(upstream).toHaveBeenCalledTimes(2);
  vi.resetModules();service=await import('./recommend-ratings');
  expect((await service.cachedRecommendationRatings([film])).items[0]).toMatchObject({doubanRating:9.7,imdbRating:9.3});
  expect(upstream).toHaveBeenCalledTimes(2);
});
