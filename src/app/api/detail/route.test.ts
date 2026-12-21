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

it('uses the same category evidence to isolate mixed-source playback details', async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const id = new URL(String(input)).searchParams.get('ids');
    return Response.json({ list: [{
      vod_name: '验收条目',
      type_id: id === '31' ? 31 : 10,
      type_name: '短剧',
      vod_play_url: '第1集$https://media.example.org/sample.m3u8',
    }] });
  });
  vi.stubGlobal('fetch', fetch);
  const source = { key: 'mixed-detail', name: '综合源', url: 'https://cms.example.com/mixed-detail',
    hasAdultCatalog: true, adultCatalog: { ids: ['31'], names: [] } };
  const detail = (id: string, kind: string) => {
    const params = new URLSearchParams({ id, kind, source: JSON.stringify(source) });
    return GET(new Request('https://local.test/api/detail?' + params, { headers: { cookie: `${SESSION_COOKIE}=${signSession().token}` } }));
  };
  expect((await detail('31', 'adult')).status).toBe(200);
  expect((await detail('31', 'tv')).status).toBe(403);
  expect((await detail('10', 'tv')).status).toBe(200);
  expect((await detail('10', 'adult')).status).toBe(403);
});
