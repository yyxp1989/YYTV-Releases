import { beforeEach, expect, it, vi } from 'vitest';
import sharp from 'sharp';
vi.mock('@/lib/api-guard', () => ({ guardRequest: vi.fn() }));
vi.mock('@/lib/fetch-utils', () => ({ fetchUpstreamWithMeta: vi.fn() }));
import { guardRequest } from '@/lib/api-guard';
import { fetchUpstreamWithMeta } from '@/lib/fetch-utils';
import { GET } from './route';
beforeEach(() => { vi.mocked(guardRequest).mockReturnValue(null); vi.mocked(fetchUpstreamWithMeta).mockReset().mockImplementation(async url => ({ res: new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'image/jpeg' } }), finalUrl: String(url) })); });
it('uses Tencent comic referer only for the exact official cover host', async () => {
  for (const [url, referer] of [['https://manhua.acimg.cn/vertical/cover.jpg/420', 'https://ac.qq.com/'], ['https://images.example/cover.jpg', 'https://images.example/'], ['https://manhua.acimg.cn.example/cover.jpg', 'https://manhua.acimg.cn.example/']]) {
    const result = await GET(new Request('https://local/api/books/cover?url=' + encodeURIComponent(url)));
    expect(result.status).toBe(200); expect(new Headers(vi.mocked(fetchUpstreamWithMeta).mock.lastCall?.[1]?.headers).get('Referer')).toBe(referer);
  }
});
it('retains access control and rejects unsupported image responses', async () => {
  vi.mocked(guardRequest).mockReturnValue(new Response(null, { status: 401 }) as never);
  expect((await GET(new Request('https://local/api/books/cover?url=https://images.example/c.jpg'))).status).toBe(401); expect(fetchUpstreamWithMeta).not.toHaveBeenCalled();
  vi.mocked(guardRequest).mockReturnValue(null); vi.mocked(fetchUpstreamWithMeta).mockResolvedValue({ res: new Response('<html>blocked</html>', { headers: { 'Content-Type': 'text/html' } }), finalUrl: 'https://images.example/' });
  expect((await GET(new Request('https://local/api/books/cover?url=https://images.example/c.jpg'))).status).toBe(400);
});

const mangaOriginal = 'https://uploads.mangadex.org/covers/829fc3a7-d4f4-42e9-9032-0917083f9e0d/cover.jpg';
const mangaThumbnail = `${mangaOriginal}.512.jpg`;
const coverRequest = (url: string, width: number) => new Request(`https://local/api/books/cover?${new URLSearchParams({ url, width: String(width) })}`);

it.each([{ requested: 800, originalWidth: 1800, resultWidth: 800 }, { requested: 1800, originalWidth: 1800, resultWidth: 1800 }, { requested: 1800, originalWidth: 800, resultWidth: 800 }])('serves a $resultWidth px cover for a $requested px request without enlarging the original', async ({ requested, originalWidth, resultWidth }) => {
  const bytes = await sharp({ create: { width: originalWidth, height: originalWidth * 1.5, channels: 3, background: '#1155aa' } }).jpeg().toBuffer();
  vi.mocked(fetchUpstreamWithMeta).mockResolvedValueOnce({ res: new Response(bytes, { headers: { 'Content-Type': 'image/jpeg' } }), finalUrl: mangaOriginal });
  const result = await GET(coverRequest(mangaThumbnail, requested));
  expect(result.status).toBe(200);
  expect(result.headers.get('content-type')).toBe('image/webp');
  expect(await sharp(await result.arrayBuffer()).metadata()).toMatchObject({ width: resultWidth, height: resultWidth * 1.5 });
  expect(vi.mocked(fetchUpstreamWithMeta).mock.calls.map(([url]) => url)).toEqual([mangaOriginal]);
  expect(new Headers(vi.mocked(fetchUpstreamWithMeta).mock.lastCall?.[1]?.headers).has('User-Agent')).toBe(false);
});

it('cancels an oversized original and serves the MangaDex thumbnail instead', async () => {
  const cancelled = vi.fn();
  const large = new Response(new ReadableStream({ cancel: cancelled }), { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': '5381193' } });
  vi.mocked(fetchUpstreamWithMeta).mockResolvedValueOnce({ res: large, finalUrl: mangaOriginal });
  const result = await GET(coverRequest(mangaThumbnail, 1800));
  expect(result.status).toBe(200);
  expect(result.headers.get('content-type')).toBe('image/jpeg');
  expect(cancelled).toHaveBeenCalledOnce();
  expect(vi.mocked(fetchUpstreamWithMeta).mock.calls.map(([url]) => url)).toEqual([mangaOriginal, mangaThumbnail]);
});

it.each([
  ['https://manhua.acimg.cn/vertical/0/example.jpg/420', 'https://manhua.acimg.cn/vertical/0/example.jpg/0'],
  ['https://static.dc.com/cover.jpg?w=640', 'https://static.dc.com/cover.jpg?w=1800'],
  ['https://uploads.mangadex.org.example/covers/829fc3a7-d4f4-42e9-9032-0917083f9e0d/cover.jpg.512.jpg', ''],
  ['https://images.example/cover.jpg?w=640', ''],
])('uses verified image URL variants and preserves the supplied URL on fallback: %s', async (thumbnail, variant) => {
  if (variant) vi.mocked(fetchUpstreamWithMeta).mockRejectedValueOnce(new Error('Unavailable'));
  expect((await GET(coverRequest(thumbnail, 1800))).status).toBe(200);
  expect(vi.mocked(fetchUpstreamWithMeta).mock.calls.map(([url]) => url)).toEqual(variant ? [variant, thumbnail] : [thumbnail]);
});
