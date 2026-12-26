import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { SESSION_COOKIE, signSession } from '@/lib/auth';
import { GET } from './route';

beforeAll(() => { process.env.PASSWORD = 'test-password-123'; });
afterEach(() => vi.unstubAllGlobals());

function get(params: Record<string, string>) {
  return GET(new Request('https://local.test/api/recommend/synopsis?' + new URLSearchParams(params), {
    headers: { cookie: `${SESSION_COOKIE}=${signSession().token}` },
  }));
}

it('uses the confirmed movie ID and returns the catalogue introduction as plain text', async () => {
  const fetchSpy = vi.fn(async () => Response.json({
    id: '36246195', title: '蜘蛛侠：崭新之日', year: '2026', intro: '<p>目录剧情简介</p>',
  }));
  vi.stubGlobal('fetch', fetchSpy);
  const params = { doubanId: '36246195', title: '蜘蛛侠：崭新之日', year: '2026' };
  expect(await (await get(params)).json()).toEqual({ synopsis: '目录剧情简介', provider: 'douban' });
  expect(fetchSpy.mock.calls).toHaveLength(1);
  expect(fetchSpy).toHaveBeenCalledWith('https://m.douban.com/rexxar/api/v2/movie/36246195', expect.anything());
  expect(await (await get({ ...params, title: '同名以外的影片' })).json()).toEqual({});
});

it('uses the Bangumi animation ID even when both catalogues are available', async () => {
  const fetchSpy = vi.fn(async () => Response.json({ id: 9182, type: 2, name_cn: '动画测试', summary: '第一段<br>第二段' }));
  vi.stubGlobal('fetch', fetchSpy);
  const response = await get({ bangumiId: '9182', doubanId: '12', title: '动画测试' });
  expect(await response.json()).toEqual({ synopsis: '第一段\n第二段', provider: 'bangumi' });
  expect(fetchSpy).toHaveBeenCalledOnce();
});

it('checks the exact title and release year before mapping an item without a catalogue ID', async () => {
  const fetchSpy = vi.fn(async (url: string) => url.includes('subject_suggest')
    ? Response.json([{ id: '11', title: '新剧测试', year: '2003' }, { id: '12', title: '新剧测试', year: '2026' }])
    : Response.json({ id: '12', title: '新剧测试', year: '2026', intro: '选中的剧集简介' }));
  vi.stubGlobal('fetch', fetchSpy);
  expect(await (await get({ title: '新剧测试', year: '2026' })).json()).toEqual({ synopsis: '选中的剧集简介', provider: 'douban' });
  expect(fetchSpy.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/j/subject_suggest', '/rexxar/api/v2/movie/12']);
});
