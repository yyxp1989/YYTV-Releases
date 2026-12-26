import { beforeEach, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { recommendationBackdrop } from '@/lib/recommend-artwork';
import { GET } from './route';
vi.mock('@/lib/api-guard', () => ({ guardRequest: vi.fn(() => null) }));
vi.mock('@/lib/recommend-artwork', () => ({ recommendationBackdrop: vi.fn(async () => ({ url: 'https://img1.doubanio.com/photo.jpg' })) }));
beforeEach(() => vi.clearAllMocks());
it('authenticates before looking up any artwork', async () => {
  vi.mocked(guardRequest).mockReturnValueOnce(new NextResponse('Unauthorized', { status: 401 }));
  expect((await GET(new Request('https://app.test/api/recommend/artwork?id=1'))).status).toBe(401);
  expect(recommendationBackdrop).not.toHaveBeenCalled();
});
it('only accepts numeric film identities, never arbitrary upstream URLs', async () => {
  for (const id of ['', 'https://localhost', '1/desc', '1234567890123']) expect((await GET(new Request('https://app.test/api/recommend/artwork?id=' + encodeURIComponent(id)))).status).toBe(400);
  expect(recommendationBackdrop).not.toHaveBeenCalled();
});
it('returns optional artwork for the specified identity', async () => {
  const response = await GET(new Request('https://app.test/api/recommend/artwork?id=1889243'));
  expect(await response.json()).toEqual({ url: 'https://img1.doubanio.com/photo.jpg' });
  expect(recommendationBackdrop).toHaveBeenCalledWith('1889243');
});
