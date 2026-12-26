import { afterEach, expect, it, vi } from 'vitest';
import { handleProxyRequest } from './proxy-handlers';
import { fetchWithSafeRedirects } from './fetch-utils';
vi.mock('./api-guard', () => ({ guardRequest: () => null, jsonError: vi.fn() }));
vi.mock('./ssrf', () => ({ isValidProxyUrl: () => true, isBlockedByDNS: async () => false, checkLiveUrlAllowed: async () => ({ ok: true }) }));
vi.mock('./fetch-utils', () => ({ fetchWithSafeRedirects: vi.fn() }));
afterEach(() => vi.clearAllMocks());
it('streams MP4 with only a header deadline, preserves Range and length, and links cancellation to the client', async () => {
  const req = new Request('https://local.test/api/proxy', { headers: { Range: 'bytes=100-109' } });
  vi.mocked(fetchWithSafeRedirects).mockResolvedValue({ finalUrl: 'https://cdn.example/video.mp4', res: new Response('0123456789', { status: 206, headers: { 'Content-Type': 'video/mp4', 'Content-Length': '10', 'Content-Range': 'bytes 100-109/9999', 'Accept-Ranges': 'bytes' } }) });
  const response = await handleProxyRequest(req, 'https://cdn.example/video.mp4?signature=123');
  const [, init, options] = vi.mocked(fetchWithSafeRedirects).mock.calls[0];
  expect(init?.signal).toBe(req.signal); expect(options).toEqual({ headerTimeoutMs: 15000 });
  expect(init?.headers).toMatchObject({ Range: 'bytes=100-109', 'Accept-Encoding': 'identity' });
  expect(response.status).toBe(206); expect(response.headers.get('Content-Length')).toBe('10'); expect(response.headers.get('Content-Range')).toBe('bytes 100-109/9999');
  expect(response.headers.get('Cache-Control')).toContain('private'); expect(await response.text()).toBe('0123456789');
});
it('does not forward a compressed Content-Length after fetch decompression', async () => {
  vi.mocked(fetchWithSafeRedirects).mockResolvedValue({ finalUrl: 'https://cdn.example/video.mp4', res: new Response('decoded-by-fetch', { headers: { 'Content-Type': 'video/mp4', 'Content-Length': '123', 'Content-Encoding': 'gzip' } }) });
  const response = await handleProxyRequest(new Request('https://local.test'), 'https://cdn.example/video.mp4');
  expect(response.headers.get('Content-Length')).toBeNull(); expect(response.headers.get('Content-Encoding')).toBeNull();
});
it('retains the bounded HLS rewrite path and avoids forwarding its old text length', async () => {
  const req = new Request('https://local.test');
  vi.mocked(fetchWithSafeRedirects).mockResolvedValue({ finalUrl: 'https://cdn.example/new/index.m3u8', res: new Response('#EXTM3U\n#EXTINF:10,\nfile.ts\n', { headers: { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': '31' } }) });
  const response = await handleProxyRequest(req, 'https://cdn.example/index.m3u8');
  expect(vi.mocked(fetchWithSafeRedirects).mock.calls[0][1]?.signal).not.toBe(req.signal);
  expect(vi.mocked(fetchWithSafeRedirects).mock.calls[0][2]).toBeUndefined(); expect(response.headers.get('Content-Length')).toBeNull(); expect(await response.text()).toContain('/api/proxy');
});
