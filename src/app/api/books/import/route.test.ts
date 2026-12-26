import { afterEach, expect, it, vi } from 'vitest';
import { POST } from './route';
import { fetchUpstreamWithMeta } from '@/lib/fetch-utils';
vi.mock('@/lib/api-guard', () => ({ guardRequest: (req: Request) => req.headers.get('x-test-auth') === 'yes' ? null : new Response('Unauthorized', { status: 401 }) }));
vi.mock('@/lib/fetch-utils', () => ({ fetchUpstreamWithMeta: vi.fn() }));
afterEach(() => vi.clearAllMocks());
const request = (body: unknown, auth = true) => new Request('http://localhost/api/books/import', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { 'x-test-auth': 'yes' } : {}) }, body: JSON.stringify(body) });
it('requires authentication before downloading a source list', async () => { expect((await POST(request({ url: 'https://example.com/sources.json' }, false))).status).toBe(401); expect(fetchUpstreamWithMeta).not.toHaveBeenCalled(); });
it('returns a parsed preview instead of accepting unrelated JSON or writing any library records', async () => {
  vi.mocked(fetchUpstreamWithMeta).mockResolvedValue({ res: new Response(JSON.stringify([{ bookSourceName: '测试', bookSourceUrl: 'https://books.example.com', ruleSearch: { bookList: '.book' } }])), finalUrl: 'https://example.com/sources.json' });
  const res = await POST(request({ url: 'https://example.com/sources.json' })); expect(res.status).toBe(200);
  expect((await res.json()).result.sources).toHaveLength(1);
  vi.mocked(fetchUpstreamWithMeta).mockResolvedValue({ res: new Response('{"anything":true}'), finalUrl: 'https://example.com/sources.json' });
  expect((await POST(request({ url: 'https://example.com/sources.json' }))).status).toBe(400);
});
it('rejects non-network protocols before attempting a request', async () => { expect((await POST(request({ url: 'file:///private/config.json' }))).status).toBe(400); expect(fetchUpstreamWithMeta).not.toHaveBeenCalled(); });
