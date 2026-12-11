import { beforeEach, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { GET } from './route';
import { guardRequest } from '@/lib/api-guard';
import { fetchMonthlyAnime } from '@/lib/monthly-anime';
vi.mock('@/lib/api-guard', () => ({ guardRequest: vi.fn() }));
vi.mock('@/lib/monthly-anime', () => ({ fetchMonthlyAnime: vi.fn() }));
beforeEach(() => vi.resetAllMocks());
it('guards the endpoint and rejects invalid dates before making upstream requests', async () => {
  vi.mocked(guardRequest).mockReturnValueOnce(new NextResponse('Unauthorized', { status: 401 }));
  expect((await GET(new Request('https://app.test/api/recommend/monthly-anime?date=2026-10-24'))).status).toBe(401);
  expect((await GET(new Request('https://app.test/api/recommend/monthly-anime?date=2026-02-30'))).status).toBe(400);
  expect(fetchMonthlyAnime).not.toHaveBeenCalled();
});
it('uses the device date independently of popular-library year or region filters', async () => {
  vi.mocked(fetchMonthlyAnime).mockResolvedValue({ date: '2026-10-24', items: [], warnings: [] });
  const response = await GET(new Request('https://app.test/api/recommend/monthly-anime?date=2026-10-24&year=1999&region=中国'));
  expect(response.status).toBe(200); expect(fetchMonthlyAnime).toHaveBeenCalledWith('2026-10-24');
});
it('reports a retryable source outage', async () => {
  vi.mocked(fetchMonthlyAnime).mockRejectedValue(new Error('offline'));
  expect((await GET(new Request('https://app.test/api/recommend/monthly-anime?date=2026-10-24'))).status).toBe(502);
});
