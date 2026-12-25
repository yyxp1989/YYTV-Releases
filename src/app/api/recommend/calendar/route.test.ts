import { beforeEach, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { GET } from './route';
import { guardRequest } from '@/lib/api-guard';
import { fetchBangumiSchedule } from '@/lib/recommend-providers';
vi.mock('@/lib/api-guard', () => ({ guardRequest: vi.fn() }));
vi.mock('@/lib/recommend-providers', () => ({ fetchBangumiSchedule: vi.fn() }));
beforeEach(() => vi.resetAllMocks());
it('requires the existing app or LAN session before fetching the calendar', async () => {
  vi.mocked(guardRequest).mockReturnValueOnce(new NextResponse('Unauthorized', { status: 401 }));
  expect((await GET(new Request('https://app.test/api/recommend/calendar'))).status).toBe(401);
  expect(fetchBangumiSchedule).not.toHaveBeenCalled();
});
it('returns the complete week independently of saved library constraints', async () => {
  const result = { days: [{ weekday: 1, items: [] }], fetchedAt: 123456 };
  vi.mocked(fetchBangumiSchedule).mockResolvedValue(result);
  const response = await GET(new Request('https://app.test/api/recommend/calendar?year=2024&weekday=5&minImdb=9'));
  expect(response.status).toBe(200); expect(await response.json()).toEqual(result);
});
it('returns a retryable failure without presenting an unavailable schedule as empty', async () => {
  vi.mocked(fetchBangumiSchedule).mockRejectedValueOnce(new Error('Bangumi unavailable'));
  const response = await GET(new Request('https://app.test/api/recommend/calendar'));
  expect(response.status).toBe(502); expect(await response.json()).toEqual({ error: 'Bangumi unavailable' });
});
