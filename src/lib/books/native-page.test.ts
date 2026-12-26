import { afterEach, expect, it, vi } from 'vitest';
import { fetchNativeBookPage } from '@/lib/native-upstream';
import { BookEngine } from './engine';
import { normalizeBookSource } from './sources';

vi.mock('@/lib/cms-service', () => ({ usesNativeCms: () => true, nativeVodSocket: async () => '/tmp/test-socket' }));
vi.mock('@/lib/native-upstream', () => ({ fetchNativeBookPage: vi.fn(), parseNativeBookPage: vi.fn() }));
vi.mock('@/lib/ssrf', () => ({ checkUpstreamAllowed: async () => ({ ok: true }) }));

const base = 'https://reading.example';
const source = normalizeBookSource({
  bookSourceName: '原生取页测试源',
  bookSourceUrl: base,
  searchUrl: '/search?q={{key}}',
  ruleSearch: { bookList: 'article', name: 'a@text', bookUrl: 'a@href' },
  ruleToc: { chapterList: '-li', chapterName: 'a@text', chapterUrl: 'a@href', nextTocUrl: 'a.next@href' },
})!;
const nativeHop = vi.mocked(fetchNativeBookPage);
const response = (body: BodyInit | null, headers: Record<string, string> = {}, status = 200) =>
  new Response(body, { status, headers: { 'x-yytv-book-page': 'raw', ...headers } });
const active = () => new BookEngine(source, AbortSignal.timeout(2000), '山海', 1, true);

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  active().session.cookies = [];
});

it('resolves search and chapter links against each final URL, keeping the configured directory order', async () => {
  const routes = new Map([
    ['/search', () => response(null, { Location: '/catalog/results/index' }, 302)],
    ['/catalog/results/index', () => response('{"fields":{},"rows":[{"name":"山海","bookUrl":"book/1"}]}', { 'x-yytv-book-page': 'parsed' })],
    ['/catalog/results/book/1', () => response(null, { Location: '/catalog/chapters/page-1' }, 302)],
    ['/catalog/chapters/page-1', () => response('{"fields":{"nextTocUrl":"page-2"},"rows":[{"chapterName":"第二章","chapterUrl":"2"}]}', { 'x-yytv-book-page': 'parsed' })],
    ['/catalog/chapters/page-2', () => response('<ul><li><a href="1">第一章</a></li></ul>')],
  ]);
  nativeHop.mockImplementation(async (_socket, body) => routes.get(new URL(JSON.parse(body).url).pathname)!());
  const ordinaryFetch = vi.fn();
  vi.stubGlobal('fetch', ordinaryFetch);
  const engine = active();
  const [book] = await engine.books('search');
  expect(book.bookUrl).toBe(base + '/catalog/results/book/1');
  expect(await engine.chapters(book)).toEqual([
    { title: '第一章', url: base + '/catalog/chapters/1', index: 0 },
    { title: '第二章', url: base + '/catalog/chapters/2', index: 1 },
  ]);
  expect(nativeHop.mock.calls.map(([, body]) => new URL(JSON.parse(body).url).pathname)).toEqual([...routes.keys()]);
  expect(ordinaryFetch).not.toHaveBeenCalled();
});

it('hands a redirect that sets cookies back to the same session without repeating its first request', async () => {
  const headers = new Headers({ location: '/signed/search' });
  headers.append('set-cookie', 'first=one; Path=/');
  headers.append('set-cookie', 'second=two; Path=/signed');
  headers.set('x-yytv-book-page', 'raw');
  nativeHop.mockResolvedValue(new Response(null, { status: 302, headers }));
  const ordinaryFetch = vi.fn<typeof fetch>().mockImplementation(async () => new Response('<article><a href="book">登录后可读</a></article>'));
  vi.stubGlobal('fetch', ordinaryFetch);
  expect(await active().books('search')).toMatchObject([{ name: '登录后可读', bookUrl: base + '/signed/book' }]);
  expect(nativeHop).toHaveBeenCalledTimes(1);
  expect(ordinaryFetch).toHaveBeenCalledTimes(1);
  expect(ordinaryFetch).toHaveBeenCalledWith(base + '/signed/search', expect.objectContaining({
    headers: expect.any(Headers),
  }));
  const request = ordinaryFetch.mock.calls[0][1];
  expect(new Headers(request?.headers).get('cookie')).toBe('second=two; first=one');
});

it('does not send a failed native fetch again using the ordinary transport', async () => {
  nativeHop.mockRejectedValue(new Error('fetch failed'));
  const ordinaryFetch = vi.fn();
  vi.stubGlobal('fetch', ordinaryFetch);
  await expect(active().books('search')).rejects.toThrow('fetch failed');
  expect(nativeHop).toHaveBeenCalledTimes(1);
  expect(ordinaryFetch).not.toHaveBeenCalled();
});

it('sends oversized plans through the existing transport once', async () => {
  const configured = { ...source, ruleSearch: { ...source.ruleSearch!, name: 'a@text' + ' '.repeat(128 * 1024) } };
  const ordinaryFetch = vi.fn(async () => new Response('<article><a href="/book">山海</a></article>'));
  vi.stubGlobal('fetch', ordinaryFetch);
  const engine = new BookEngine(configured, AbortSignal.timeout(2000), '山海');
  expect(await engine.books('search')).toMatchObject([{ name: '山海' }]);
  expect(nativeHop).not.toHaveBeenCalled();
  expect(ordinaryFetch).toHaveBeenCalledTimes(1);
});

it('uses the existing fetch path for login, verification and script-driven rules', async () => {
  const ordinaryFetch = vi.fn(async () => new Response('<article><a href="/book">山海</a></article>'));
  vi.stubGlobal('fetch', ordinaryFetch);
  for (const variant of [
    { ...source, loginUrl: '/login' },
    { ...source, imageVerification: { kind: 'form', imageUrl: '/captcha' } as const },
    { ...source, ruleSearch: { ...source.ruleSearch!, name: '@js:"山海"' } },
  ]) {
    const engine = new BookEngine(variant, AbortSignal.timeout(2000), '山海');
    expect(await engine.books('search')).toMatchObject([{ name: '山海' }]);
  }
  expect(nativeHop).not.toHaveBeenCalled();
  expect(ordinaryFetch).toHaveBeenCalledTimes(3);
});
