import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('../fetch-utils', () => ({ fetchUpstream: vi.fn() }));
let folder: string;
const html = '<h1>每月热门图书榜</h1><li class="media"><div class="rank-info"><strong>1</strong></div><img src="https://img.example/c.jpg"><h2><a href="https://book.douban.com/subject/123/">山海来信</a></h2><p class="subject-abstract">林川 / 2026-10 / 山海出版社 / 40元</p><p class="subject-rating"><span class="font-small">8.8</span></p></li>';
const opts = { board: 'douban-hot', page: 1, category: '', channel: 'male' } as const;
it('loads Zongheng rankings through the public same-origin form endpoint and persists the native metadata', async () => {
  const { fetchUpstream } = await import('../fetch-utils');
  vi.mocked(fetchUpstream).mockReset().mockImplementation(async (url, init) => {
    expect(String(url)).toBe('https://www.zongheng.com/api/rank/details'); expect(init?.method).toBe('POST');
    expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toMatchObject({ rankType: '1', pageNum: '2', cateFineId: '8101' });
    return Response.json({ code: 0, result: { rankType: 1, period: 2, pageNum: 2, pageSize: 20, rankCount: 21, cateList: [{ cateFineId: 8101, cateFineName: '玄幻奇幻' }], resultList: [{ bookId: 123, bookName: '原创测试书', pseudonym: '林川', orderNo: 21, number: 10, serialStatus: 0, cateFineId: 8101 }] } });
  });
  const request = { ...opts, board: 'zongheng-month' as const, page: 2, category: '8101' };
  let service = await import('./catalog-provider'); const first = await service.fetchBookBoard(request);
  expect(first).toMatchObject({ title: '纵横月票榜', hasMore: false, items: [{ author: '林川', catalog: { rank: 21, provider: 'zongheng' } }] });
  vi.resetModules(); service = await import('./catalog-provider'); expect((await service.fetchBookBoard(request)).items).toEqual(first.items); expect(fetchUpstream).toHaveBeenCalledTimes(1);
  await expect(service.fetchBookBoard({ ...request, category: '999' })).rejects.toThrow('参数'); expect(fetchUpstream).toHaveBeenCalledTimes(1);
});
beforeEach(async () => { vi.resetModules(); folder = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-book-catalog-')); vi.stubEnv('LIBRETV_METADATA_DIR', folder); });
afterEach(async () => { vi.useRealTimers(); vi.unstubAllEnvs(); await fs.rm(folder, { recursive: true, force: true }); });
it('deduplicates concurrent board requests and persists successful native metadata across restart', async () => {
  const { fetchUpstream } = await import('../fetch-utils'); vi.mocked(fetchUpstream).mockReset().mockImplementation(async () => new Response(html));
  let { fetchBookBoard } = await import('./catalog-provider'); const values = await Promise.all([fetchBookBoard(opts), fetchBookBoard(opts)]);
  expect(values[0].items[0].catalog?.rating).toBe(8.8); expect(fetchUpstream).toHaveBeenCalledTimes(1);
  vi.resetModules(); ({ fetchBookBoard } = await import('./catalog-provider')); expect((await fetchBookBoard(opts)).items[0].name).toBe('山海来信'); expect(fetchUpstream).toHaveBeenCalledTimes(1);
});
it('retains a dated last successful chart when refresh fails and does not cache failures as empty lists', async () => {
  const { fetchUpstream } = await import('../fetch-utils'); vi.mocked(fetchUpstream).mockReset().mockResolvedValue(new Response(html)); const service = await import('./catalog-provider');
  const original = await service.fetchBookBoard(opts); vi.useFakeTimers(); vi.setSystemTime(Date.now() + 7 * 3600000); vi.mocked(fetchUpstream).mockRejectedValue(new Error('offline'));
  const stale = await service.fetchBookBoard(opts); expect(stale).toMatchObject({ stale: true, fetchedAt: original.fetchedAt }); expect(stale.items).toHaveLength(1);
  await expect(service.fetchBookBoard({ ...opts, category: 'history' })).rejects.toThrow('offline');
});
it('treats Qidian 202 verification responses as unavailable without executing challenges', async () => {
  const { fetchUpstream } = await import('../fetch-utils'); vi.mocked(fetchUpstream).mockReset().mockResolvedValue(new Response('<script src="probe.js"></script>', { status: 202 }));
  const { fetchBookBoard } = await import('./catalog-provider'); await expect(fetchBookBoard({ ...opts, board: 'qidian-month' })).rejects.toThrow('验证'); expect(fetchUpstream).toHaveBeenCalledTimes(1);
});
it('bounds oversized provider responses and rejects catalog detail URLs outside official identities', async () => {
  const { fetchUpstream } = await import('../fetch-utils'); vi.mocked(fetchUpstream).mockReset().mockResolvedValue(new Response('large', { headers: { 'Content-Length': '5000000' } }));
  const { fetchBookBoard, fetchBookCatalogDetail } = await import('./catalog-provider'); await expect(fetchBookBoard(opts)).rejects.toThrow('过大');
  await expect(fetchBookCatalogDetail({ provider: 'douban', itemId: '123', kind: 'publication', url: 'http://127.0.0.1/' })).rejects.toThrow('无效'); expect(fetchUpstream).toHaveBeenCalledTimes(1);
});
it('loads Qidian category pages and distinct subsequent pages with an ephemeral anonymous CSRF session', async () => {
  const { fetchUpstream } = await import('../fetch-utils');
  const row = { bid: 123, bName: '山海来信', bAuth: '林川', catId: 9, cat: '科幻' };
  const ssr = `<script id="vite-plugin-ssr_pageContext" type="application/json">${JSON.stringify({ pageContext: { pageProps: { pageData: { list: { records: [row], pageNum: 1, isLast: 0 } } } } })}</script>`;
  vi.mocked(fetchUpstream).mockReset().mockImplementation(async (input, options) => {
    const url = new URL(String(input));
    if (url.pathname.startsWith('/category/')) { expect(new Headers(options?.headers).has('Referer')).toBe(false); return new Response(ssr, { headers: { 'Set-Cookie': 'unrelated=1; Path=/, _csrfToken=AnonymousFixtureToken; Path=/; Secure' } }); }
    expect(url.hostname).toBe('m.qidian.com'); expect(url.pathname).toBe('/webcommon/category/list');
    expect(options?.cache).toBe('no-store');
    expect(url.searchParams.get('pageNum')).toBe('2'); expect(url.searchParams.get('subCatId')).toBe('253');
    expect(url.searchParams.get('_csrfToken')).toBe('AnonymousFixtureToken');
    expect(new Headers(options?.headers).get('Cookie')).toBe('_csrfToken=AnonymousFixtureToken');
    return Response.json({ code: 0, data: { records: [{ ...row, bid: 124, bName: '另一封信' }], pageNum: 2, isLast: 1 } });
  });
  const service = await import('./catalog-provider'), category = { ...opts, board: 'qidian-category' as const, category: '9-253' };
  const first = await service.fetchBookBoard(category), second = await service.fetchBookBoard({ ...category, page: 2 });
  expect(first.items[0].name).toBe('山海来信'); expect(second.items[0].name).toBe('另一封信'); expect(second.hasMore).toBe(false);
  expect(second.url).toBe('https://m.qidian.com/category/catid9/subcatid253-male/');
  expect(await fs.readFile(path.join(folder, 'books/catalog-v1.json'), 'utf8')).not.toContain('AnonymousFixtureToken');
  expect(fetchUpstream).toHaveBeenCalledTimes(2);
  await expect(service.fetchBookBoard({ ...category, category: '9-9999' })).rejects.toThrow('分类无效');
  expect(fetchUpstream).toHaveBeenCalledTimes(2);
});
it('initializes the same anonymous double-submit token as the official client when SSR did not issue cookies', async () => {
  const { fetchUpstream } = await import('../fetch-utils'); let token = '';
  const data = { records: [{ bid: 123, bName: '山海来信', bAuth: '林川', rankNum: 1 }], pageNum: 1, isLast: 0 };
  vi.mocked(fetchUpstream).mockReset().mockImplementation(async (input, options) => {
    const url = new URL(String(input));
    if (url.pathname.startsWith('/rank/')) return new Response(`<script id="vite-plugin-ssr_pageContext" type="application/json">${JSON.stringify({ pageContext: { pageProps: { pageData: data } } })}</script>`);
    token = url.searchParams.get('_csrfToken')!; expect(token).toMatch(/^[a-f0-9]{40}$/);
    expect(new Headers(options?.headers).get('Cookie')).toBe('_csrfToken=' + token);
    return Response.json({ code: 0, data: { ...data, pageNum: 2, isLast: 1 } });
  });
  const service = await import('./catalog-provider');
  await service.fetchBookBoard({ ...opts, board: 'qidian-month', page: 2 });
  expect(fetchUpstream).toHaveBeenCalledTimes(2); expect(await fs.readFile(path.join(folder, 'books/catalog-v1.json'), 'utf8')).not.toContain(token);
});
it('keeps Fanqie reading and new-book rankings separate using the official rank types', async () => {
  const { fetchUpstream } = await import('../fetch-utils'), types: string[] = [];
  vi.mocked(fetchUpstream).mockReset().mockImplementation(async input => {
    const url = new URL(String(input));
    if (url.pathname.startsWith('/rank/')) return new Response('x={"rank":{"rankCategoryTypeList":{"male":[{"id":8,"name":"科幻末世"}]}}}');
    if (url.pathname.startsWith('/api/')) { const type = url.searchParams.get('rankMold')!; types.push(type); return Response.json({ code: 0, data: { total_num: 1, book_list: [{ bookId: type === '2' ? '123' : '456', currentPos: 1 }] } }); }
    const id = url.pathname.split('/').pop(); return new Response(`x={"page":{"bookId":"${id}","bookName":"书籍${id}","author":"林川"}}`);
  });
  const service = await import('./catalog-provider');
  const reading = await service.fetchBookBoard({ ...opts, board: 'fanqie-read' }), fresh = await service.fetchBookBoard({ ...opts, board: 'fanqie-new' });
  expect(types).toEqual(['2', '1']); expect(reading.items[0].name).not.toBe(fresh.items[0].name);
  expect(reading.url).toContain('/rank/1_2_8'); expect(fresh.url).toContain('/rank/1_1_8');
});
it('uses safe comic API queries, persists comic metadata and rejects a mismatched detail identity', async () => {
  const { fetchUpstream } = await import('../fetch-utils'), id = '829fc3a7-d4f4-42e9-9032-0917083f9e0d';
  const record = { id, attributes: { title: { zh: '山海图卷' }, originalLanguage: 'zh', contentRating: 'safe', status: 'ongoing' }, relationships: [] };
  vi.mocked(fetchUpstream).mockReset().mockImplementation(async (input, init) => {
    const url = new URL(String(input)); expect(url.hostname).toBe('api.mangadex.org');
    const headers = new Headers(init?.headers);
    expect(headers.get('User-Agent')).toMatch(/^YYTV\//);
    expect(headers.get('Accept')).toBe('application/json');
    expect(headers.has('Referer')).toBe(false);
    if (url.pathname === '/manga') { expect(url.searchParams.get('contentRating[]')).toBe('safe'); expect(url.searchParams.getAll('originalLanguage[]')).toEqual(['zh', 'zh-hk']); return Response.json({ result: 'ok', total: 1, data: [record] }); }
    return Response.json({ result: 'ok', data: { ...record, id: '812f9696-048f-496d-9ed4-84c99345d1fb' } });
  });
  const service = await import('./catalog-provider');
  const board = await service.fetchBookBoard({ ...opts, board: 'comic-china' }); expect(board.items[0]).toMatchObject({ contentType: 'comic', name: '山海图卷' });
  await expect(service.fetchBookCatalogDetail(board.items[0].catalog!)).rejects.toThrow('不一致');
  expect((await service.fetchBookBoard({ ...opts, board: 'comic-china' })).items).toHaveLength(1); expect(fetchUpstream).toHaveBeenCalledTimes(2);
});

it('falls back when a comic feed has no usable titles and does not cache an empty first page', async () => {
  const { fetchUpstream } = await import('../fetch-utils');
  const fetch = vi.mocked(fetchUpstream).mockReset();
  fetch.mockResolvedValueOnce(Response.json({ result: 'ok', data: [] }))
    .mockResolvedValueOnce(new Response('<ul id="detail"><li><a href="/comic/123/"><h3>山海图卷</h3></a></li></ul>'));
  const { fetchBookBoard } = await import('./catalog-provider');
  const result = await fetchBookBoard({ ...opts, board: 'comic-japan' });
  expect(result.items[0].catalog?.provider).toBe('manhuagui');
  expect(result.title).toContain('看漫画');
  fetch.mockResolvedValueOnce(new Response(null, { status: 503 })).mockRejectedValueOnce(new Error('fetch failed'));
  await expect(fetchBookBoard({ ...opts, board: 'comic-korea' })).rejects.toThrow('漫画榜单暂时无法加载');
});
