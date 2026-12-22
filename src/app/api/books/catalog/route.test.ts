import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('@/lib/api-guard', () => ({ guardRequest: vi.fn() }));
vi.mock('@/lib/books/catalog-provider', () => ({ fetchBookBoard: vi.fn(), fetchBookCatalogDetail: vi.fn() }));
import { guardRequest } from '@/lib/api-guard';
import { fetchBookBoard, fetchBookCatalogDetail } from '@/lib/books/catalog-provider';
import { GET, POST } from './route';
beforeEach(() => { vi.mocked(guardRequest).mockReset().mockReturnValue(null); vi.mocked(fetchBookBoard).mockReset(); vi.mocked(fetchBookCatalogDetail).mockReset(); });
it('guards both board and detail requests before any network access', async () => {
  vi.mocked(guardRequest).mockReturnValue(new Response(null, { status: 401 }) as never);
  expect((await GET(new Request('https://local/api/books/catalog'))).status).toBe(401);
  expect((await POST(new Request('https://local/api/books/catalog', { method: 'POST', body: '{}' }))).status).toBe(401); expect(fetchBookBoard).not.toHaveBeenCalled(); expect(fetchBookCatalogDetail).not.toHaveBeenCalled();
});
it('rejects invalid board parameters, oversized JSON and non-catalog targets before the provider', async () => {
  expect((await GET(new Request('https://local/api/books/catalog?board=invalid'))).status).toBe(400);
  for (const body of ['{"url":"http://127.0.0.1"}', ' '.repeat(12001)]) expect((await POST(new Request('https://local/api/books/catalog', { method: 'POST', body }))).status).toBe(400);
  expect(fetchBookBoard).not.toHaveBeenCalled(); expect(fetchBookCatalogDetail).not.toHaveBeenCalled();
});
it('returns provider failures as failures and keeps dated successful data intact', async () => {
  vi.mocked(fetchBookBoard).mockRejectedValue(new Error('暂不可用')); expect((await GET(new Request('https://local/api/books/catalog?board=qidian-month'))).status).toBe(502);
  vi.mocked(fetchBookBoard).mockResolvedValue({ items: [], hasMore: false, title: '已验证的空分类', url: 'https://book.douban.com/chart', fetchedAt: 1, categories: [], category: '' });
  const result = await GET(new Request('https://local/api/books/catalog?board=douban-hot')); expect((await result.json()).fetchedAt).toBe(1);
});
