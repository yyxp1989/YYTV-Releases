import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adultCatalogOptions, adultViewRankOptions, collectAdultMetadataBatch, searchProfessionalRankEntry } from './adult-catalog-queries';
import { api } from './client-api';

vi.mock('./client-api', () => ({ api: { adultCatalog: vi.fn(), search: vi.fn() } }));

const source = [{ key: 'test-cms', url: 'https://catalog.example', name: '测试片库' }];
const headings = { list: [{ vodId: '1', name: '样片', sourceKey: 'test-cms', sourceName: '测试片库' }], failures: [], hasMore: true };
const lastPage = { list: [], failures: [], hasMore: false };
const client = new QueryClient();

afterEach(() => { client.clear(); vi.resetAllMocks(); });

describe('H 推荐榜和片库预加载', () => {
  it('预载推荐榜收取两页并为片库保留同一份第一页', async () => {
    vi.mocked(api.adultCatalog).mockResolvedValueOnce(headings).mockResolvedValueOnce(lastPage);
    await client.prefetchQuery(adultViewRankOptions(client, source, 'movie'));
    const catalog = adultCatalogOptions(source, 'movie');
    expect(client.getQueryCache().find({ queryKey: catalog.queryKey })?.gcTime).toBe(120 * 60_000);
    const data = await client.fetchInfiniteQuery(catalog);
    expect(data.pages).toEqual([headings]);
    expect(vi.mocked(api.adultCatalog).mock.calls.map(([, page]) => page)).toEqual([1, 2]);
  });

  it('已有片库第一页时只为推荐榜查询第二页', async () => {
    const catalog = adultCatalogOptions(source, 'anime');
    client.setQueryData(catalog.queryKey, { pages: [headings], pageParams: [1] });
    vi.mocked(api.adultCatalog).mockResolvedValueOnce(lastPage);
    await client.fetchQuery(adultViewRankOptions(client, source, 'anime'));
    expect(api.adultCatalog).toHaveBeenCalledWith(source, 2, expect.any(AbortSignal), 'anime');
    expect(api.adultCatalog).toHaveBeenCalledTimes(1);
  });

  it('120 分钟内复用单页缓存，过期后更新且保留已经加载的多页目录', async () => {
    const catalog = adultCatalogOptions(source, 'movie');
    const rank = adultViewRankOptions(client, source, 'movie');
    const now = Date.now();
    const expired = now - 120 * 60_000 - 1;
    const recent = { ...headings, hasMore: false };
    client.setQueryData(catalog.queryKey, { pages: [recent], pageParams: [1] }, { updatedAt: now - 119 * 60_000 });
    await client.fetchQuery(rank);
    expect(api.adultCatalog).not.toHaveBeenCalled();
    expect(catalog.gcTime).toBe(120 * 60_000);
    client.setQueryData(catalog.queryKey, { pages: [headings], pageParams: [1] }, { updatedAt: expired });
    vi.mocked(api.adultCatalog).mockResolvedValue(lastPage);
    await client.fetchQuery({ ...rank, staleTime: 0 });
    expect(client.getQueryData(catalog.queryKey)?.pages).toEqual([lastPage]);
    client.setQueryData(catalog.queryKey, { pages: [headings, lastPage], pageParams: [1, 2] }, { updatedAt: expired });
    await client.fetchQuery({ ...adultViewRankOptions(client, source, 'movie'), staleTime: 0 });
    expect(client.getQueryData(catalog.queryKey)?.pages).toHaveLength(2);
  });

  it('取消无人查看的预加载时中止请求，也不生成片库缓存', async () => {
    const onAbort = vi.fn();
    vi.mocked(api.adultCatalog).mockImplementation((_sources, _page, signal) => new Promise(() => {
      signal?.addEventListener('abort', onAbort);
    }));
    const rank = adultViewRankOptions(client, source, 'movie');
    const pending = client.prefetchQuery(rank);
    await client.cancelQueries({ queryKey: rank.queryKey, exact: true, type: 'inactive' });
    await pending;
    expect(onAbort).toHaveBeenCalledOnce();
    expect(client.getQueryData(adultCatalogOptions(source, 'movie').queryKey)).toBeUndefined();
  });
});


it('collects one shared batch across both catalogues and stops fetching after 500 accepted titles', async () => {
  const other = [{ key: 'other-source', url: 'https://other.example', name: '另一片库' }];
  vi.mocked(api.adultCatalog).mockImplementation(async (_sources, _page, _signal, section) => ({
    list: Array.from({ length: 100 }, (_, i) => ({ ...headings.list[0], vodId: section + '-' + i })),
    failures: [], hasMore: true,
  }));
  let remaining = 500;
  const callback = vi.fn(async (_section, rows: typeof headings.list) => {
    const accepted = Math.min(remaining, rows.length);
    remaining -= accepted;
    return accepted;
  });
  const result = await collectAdultMetadataBatch(client, { movie: source, anime: other }, callback, 500, new AbortController().signal);
  expect(result).toEqual({ found: 500, failures: 0 });
  expect(vi.mocked(api.adultCatalog).mock.calls.map(([, page, , section]) => [section, page]))
    .toEqual([['movie', 1], ['anime', 1], ['movie', 2], ['anime', 2], ['movie', 3]]);
});

it('checks all enabled sources, including backups, for an individual lower-ranked entry', async () => {
  const sources = Array.from({ length: 6 }, (_, index) => ({ ...source[0], key: String(index), preferred: index === 0 }));
  vi.mocked(api.search).mockResolvedValue({ list: [], failures: [] });
  await searchProfessionalRankEntry({ id: 'XY-777', title: '榜单后排样例', number: 'XY-777', position: 30 },
    sources, 'movie', new AbortController().signal);
  expect(api.search).toHaveBeenCalledWith('XY-777', sources, false,
    { kind: 'adult', hSection: 'movie', signal: expect.any(AbortSignal), includeBackups: true });
});
