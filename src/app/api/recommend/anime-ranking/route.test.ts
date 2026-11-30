import { beforeEach, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { GET } from './route';
import { guardRequest } from '@/lib/api-guard';
import { fetchAnimeRanking } from '@/lib/anime-ranking';
vi.mock('@/lib/api-guard', () => ({ guardRequest: vi.fn() }));
vi.mock('@/lib/anime-ranking', () => ({ fetchAnimeRanking: vi.fn(), ANIME_RANKING_LIMIT: 1000 }));
beforeEach(() => vi.resetAllMocks());
it('requires a session and validates cursors before making requests', async () => {
  vi.mocked(guardRequest).mockReturnValueOnce(new NextResponse('Unauthorized', { status: 401 }));
  expect((await GET(new Request('https://app.test/api/recommend/anime-ranking'))).status).toBe(401);
  for (const offset of ['-1', '1.5', '1e2', 'NaN', '1000', 'https://private.test']) expect((await GET(new Request('https://app.test/api/recommend/anime-ranking?offset=' + offset))).status).toBe(400);
  expect(fetchAnimeRanking).not.toHaveBeenCalled();
});
it('passes the cursor and content setting without inheriting saved catalog filters', async () => {
  vi.mocked(fetchAnimeRanking).mockResolvedValue({ entries: [], total: 0, fetchedAt: 1 });
  expect((await GET(new Request('https://app.test/api/recommend/anime-ranking?offset=24&filterAdult=false&year=1999&region=中国'))).status).toBe(200);
  expect(fetchAnimeRanking).toHaveBeenCalledWith(24, false);
});
it('returns a retryable failure instead of fabricating a ranking', async () => {
  vi.mocked(fetchAnimeRanking).mockRejectedValue(new Error('offline'));
  expect((await GET(new Request('https://app.test/api/recommend/anime-ranking'))).status).toBe(502);
});
