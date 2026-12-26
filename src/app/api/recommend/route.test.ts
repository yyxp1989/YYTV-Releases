vi.mock('@/lib/recommend-ratings', () => ({ rememberCatalogRatings: vi.fn(async () => {}) }));
import { beforeEach, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { GET } from './route';
import { guardRequest } from '@/lib/api-guard';
import { fetchRecommendationCatalog } from '@/lib/recommend-providers';
vi.mock('@/lib/api-guard', () => ({guardRequest: vi.fn(() => null)}));
vi.mock('@/lib/recommend-providers', () => ({fetchRecommendationCatalog: vi.fn(async () => ({items:[],feeds:[]}))}));
beforeEach(() => vi.clearAllMocks());
it('authenticates before making any provider calls', async () => {
  vi.mocked(guardRequest).mockReturnValueOnce(new NextResponse('Unauthorized',{status:401}));
  expect((await GET(new Request('https://app.test/api/recommend'))).status).toBe(401);
  expect(fetchRecommendationCatalog).not.toHaveBeenCalled();
});
it('rejects unsupported filters and invalid offsets instead of ignoring them', async () => {
  for (const query of ['year=1700','kind=movie&format=TV','minImdb=10','pageStart=-1','kind=tv&tvType=series&source=hot-list&hotList=douban_show_global','kind=movie&tvType=variety','kind=movie&source=hot-list&hotList=douban_tv_chinese','kind=anime&source=douban&format=TV','kind=anime&mode=calendar&year=2024','kind=anime&weekday=5']) expect((await GET(new Request(`https://app.test/api/recommend?${query}`))).status).toBe(400);
  expect(fetchRecommendationCatalog).not.toHaveBeenCalled();
});
it('keeps variety inside TV and forwards its subtype and chart to the provider', async () => {
  const response = await GET(new Request('https://app.test/api/recommend?kind=tv&tvType=variety&source=hot-list&hotList=douban_show_global'));
  expect(response.status).toBe(200);
  expect(fetchRecommendationCatalog).toHaveBeenCalledWith(expect.objectContaining({ kind: 'tv', tvType: 'variety', hotList: 'douban_show_global' }), 0);
});
it('forwards validated native history filters and pagination', async () => {
  const response=await GET(new Request('https://app.test/api/recommend?kind=anime&year=2024&quarter=2&pageStart=20'));
  expect(response.status).toBe(200); expect(fetchRecommendationCatalog).toHaveBeenCalledWith(expect.objectContaining({kind:'anime',year:'2024',quarter:'2'}),20);
});
it('forwards the early-year group and rejects a hidden quarter instead of silently ignoring it', async () => {
  expect((await GET(new Request('https://app.test/api/recommend?kind=anime&year=before1990&pageStart=20'))).status).toBe(200);
  expect(fetchRecommendationCatalog).toHaveBeenCalledWith(expect.objectContaining({ kind: 'anime', year: 'before1990', quarter: '' }), 20);
  vi.mocked(fetchRecommendationCatalog).mockClear();
  expect((await GET(new Request('https://app.test/api/recommend?kind=anime&year=before1990&quarter=2'))).status).toBe(400);
  expect(fetchRecommendationCatalog).not.toHaveBeenCalled();
});
