import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { GET } from './route';
import { SESSION_COOKIE, signSession } from '@/lib/auth';
beforeAll(() => { process.env.PASSWORD = 'test-password-123'; });
afterEach(() => vi.unstubAllGlobals());
it('rejects anime-only source details for movie, TV and missing categories before requesting upstream', async () => {
  const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
  for (const kind of ['movie', 'tv', undefined]) {
    const sp = new URLSearchParams({ id: '26', source: JSON.stringify({ key: 'x', name: '稀饭动漫', url: 'https://api.xifanacg.com' }) });
    if (kind) sp.set('kind', kind);
    const response = await GET(new Request('https://local.test/api/detail?' + sp, { headers: { cookie: `${SESSION_COOKIE}=${signSession().token}` } }));
    expect(response.status).toBe(400); expect(await response.text()).toContain('仅用于动漫');
  }
  expect(fetch).not.toHaveBeenCalled();
});
