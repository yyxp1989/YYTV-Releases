import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { POST } from './route';
import { SESSION_COOKIE, signSession } from '@/lib/auth';
beforeAll(() => { process.env.PASSWORD = 'test-password-123'; });
afterEach(() => vi.unstubAllGlobals());
it('will not resolve anime playback for movies, TV, missing categories or arbitrary URLs', async () => {
  const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
  for (const body of [{ kind: 'movie', url: 'https://next.xifanacg.com/anime/26/play/101' }, { kind: 'tv', url: 'https://www.2kdm.com/vodplay/23-2-1.html' }, { url: 'https://next.xifanacg.com/anime/26/play/101' }, { kind: 'anime', url: 'https://127.0.0.1/admin' }]) {
    const response = await POST(new Request('https://local.test/api/playback/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: `${SESSION_COOKIE}=${signSession().token}` }, body: JSON.stringify(body) }));
    expect(response.status).toBe(400);
  }
  expect(fetch).not.toHaveBeenCalled();
});
