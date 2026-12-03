import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adultCatalogOptions, adultViewRankOptions } from './adult-catalog-queries';
import { api } from './client-api';

vi.mock('./client-api', () => ({ api: { adultCatalog: vi.fn() } }));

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
