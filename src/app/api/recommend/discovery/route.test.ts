import { beforeEach, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { GET } from './route';
import { guardRequest } from '@/lib/api-guard';
import { fetchScreenDiscovery } from '@/lib/recommend-discovery';
import { rememberCatalogRatings } from '@/lib/recommend-ratings';
vi.mock('@/lib/api-guard', () => ({ guardRequest: vi.fn(() => null) }));
vi.mock('@/lib/recommend-discovery', () => ({ fetchScreenDiscovery: vi.fn(async () => ({ entries: [], feeds: [], fetchedAt: 1 })) }));
vi.mock('@/lib/recommend-ratings', () => ({ rememberCatalogRatings: vi.fn(async () => {}) }));
beforeEach(() => vi.clearAllMocks());

it('authenticates before parsing or fetching any collection', async () => {
  vi.mocked(guardRequest).mockReturnValueOnce(new NextResponse('Unauthorized', { status: 401 }));
  expect((await GET(new Request('https://app.test/api/recommend/discovery?kind=movie'))).status).toBe(401);
  expect(fetchScreenDiscovery).not.toHaveBeenCalled();
});
it('forwards a valid independent collection cursor and defaults to the appropriate native chart', async () => {
  expect((await GET(new Request('https://app.test/api/recommend/discovery?kind=movie&section=classics&start=20'))).status).toBe(200);
  expect(fetchScreenDiscovery).toHaveBeenLastCalledWith('movie', 'classics', undefined, 20);
  expect((await GET(new Request('https://app.test/api/recommend/discovery?kind=tv'))).status).toBe(200);
  expect(fetchScreenDiscovery).toHaveBeenLastCalledWith('tv', 'ranking', 'douban_tv_chinese', 0);
});
it.each(['kind=anime', 'kind=movie&section=variety', 'kind=tv&section=classics', 'kind=movie&chart=douban_tv_chinese', 'kind=tv&section=acclaimed&chart=douban_show_global', 'kind=movie&start=20', 'kind=tv&section=acclaimed&start=-1', 'kind=movie&section=classics&start=1000', 'kind=movie&section=classics&start=Infinity'])('rejects malformed and cross-category requests: %s', async query => {
  expect((await GET(new Request('https://app.test/api/recommend/discovery?' + query))).status).toBe(400);
  expect(fetchScreenDiscovery).not.toHaveBeenCalled();
});
it('returns recoverable failures and tolerates unavailable persistent rating storage', async () => {
  vi.mocked(fetchScreenDiscovery).mockRejectedValueOnce(new Error('upstream offline'));
  const response = await GET(new Request('https://app.test/api/recommend/discovery?kind=movie'));
  expect(response.status).toBe(502); expect(await response.json()).toEqual({ error: 'upstream offline' });
  vi.mocked(rememberCatalogRatings).mockRejectedValueOnce(new Error('disk full'));
  expect((await GET(new Request('https://app.test/api/recommend/discovery?kind=movie'))).status).toBe(200);
});
