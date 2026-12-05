import { beforeEach, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { GET } from './route';
import { guardRequest } from '@/lib/api-guard';
import { fetchFeaturedRecommendations } from '@/lib/recommend-featured';
import { rememberCatalogRatings } from '@/lib/recommend-ratings';
vi.mock('@/lib/api-guard', () => ({ guardRequest: vi.fn() }));
vi.mock('@/lib/recommend-featured', () => ({ fetchFeaturedRecommendations: vi.fn() }));
vi.mock('@/lib/recommend-ratings', () => ({ rememberCatalogRatings: vi.fn() }));
beforeEach(() => vi.clearAllMocks());
it('guards the home endpoint before fetching data', async () => {
  vi.mocked(guardRequest).mockReturnValueOnce(new NextResponse('Unauthorized', { status: 401 }));
  expect((await GET(new Request('https://app.test/api/recommend/featured?kind=movie'))).status).toBe(401);
  expect(fetchFeaturedRecommendations).not.toHaveBeenCalled();
});
it('rejects unsupported categories before fetching upstream', async () => {
  expect((await GET(new Request('https://app.test/api/recommend/featured?kind=invalid'))).status).toBe(400);
  expect(fetchFeaturedRecommendations).not.toHaveBeenCalled();
});
it('does not apply saved library constraints and persists native scores', async () => {
  const result = { items: [], feeds: [] }; vi.mocked(fetchFeaturedRecommendations).mockResolvedValue(result);
  const response = await GET(new Request('https://app.test/api/recommend/featured?kind=movie&year=1994&minImdb=9'));
  expect(response.status).toBe(200); expect(fetchFeaturedRecommendations).toHaveBeenCalledWith('movie'); expect(rememberCatalogRatings).toHaveBeenCalledWith(result.items);
});
it('keeps home data available if the score cache cannot be written', async () => {
  vi.mocked(fetchFeaturedRecommendations).mockResolvedValue({ items: [], feeds: [] }); vi.mocked(rememberCatalogRatings).mockRejectedValueOnce(new Error('disk full'));
  expect((await GET(new Request('https://app.test/api/recommend/featured?kind=anime'))).status).toBe(200);
});
it('returns a retryable failure if all sources fail', async () => {
  vi.mocked(fetchFeaturedRecommendations).mockRejectedValueOnce(new Error('upstreams offline'));
  expect((await GET(new Request('https://app.test/api/recommend/featured?kind=tv'))).status).toBe(502);
});
