import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCipheriv } from 'node:crypto';
import { fetchUpstreamWithMeta } from './fetch-utils';
import { probePlayback } from './playback-probe';
vi.mock('./fetch-utils', () => ({ fetchUpstreamWithMeta: vi.fn() }));
const playlist = '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\na.ts\n#EXT-X-ENDLIST';
const ts = new Uint8Array(188 * 4); for (let i = 0; i < ts.length; i += 188) ts[i] = 0x47;
afterEach(() => vi.clearAllMocks());
describe('real media probe', () => {
  it('requires a real segment, resolves final redirect URL, reads bounded bytes and measures throughput', async () => {
    vi.mocked(fetchUpstreamWithMeta).mockImplementation(async (url) => ({
      finalUrl: url.endsWith('root.m3u8') ? 'https://cdn.example/new/index.m3u8' : url,
      res: url.endsWith('root.m3u8') ? new Response(playlist) : new Response(ts, { headers: { 'content-range': 'bytes 0-751/100000', 'content-type': 'video/mp2t' }, status: 206 }),
    }));
    const result = await probePlayback('https://cdn.example/root.m3u8');
    expect(result).toMatchObject({ playable: true, duration: 10, bandwidth: 80000 });
    expect(result.kbps).toBeGreaterThan(0);
    expect(fetchUpstreamWithMeta).toHaveBeenLastCalledWith('https://cdn.example/new/a.ts', expect.objectContaining({ headers: expect.objectContaining({ Range: 'bytes=0-98303' }) }));
  });
  it('a successful manifest does not make a missing or HTML segment playable', async () => {
    vi.mocked(fetchUpstreamWithMeta).mockImplementation(async (url) => ({ finalUrl: url, res: url.endsWith('.m3u8') ? new Response(playlist) : new Response('<html>unavailable</html>', { headers: { 'content-type': 'text/html' } }) }));
    expect(await probePlayback('https://cdn.example/index.m3u8')).toMatchObject({ playable: false });
  });
  it('follows a high quality variant but still verifies media rather than trusting its 4K label', async () => {
    vi.mocked(fetchUpstreamWithMeta).mockImplementation(async (url) => ({ finalUrl: url, res: url.endsWith('root.m3u8') ? new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=20000000,RESOLUTION=3840x2160\n4k.m3u8') : new Response('forbidden', { status: 403 }) }));
    expect(await probePlayback('https://cdn.example/root.m3u8')).toMatchObject({ playable: false, error: 'HTTP 403' });
  });

  it('tries a lower HLS variant on a failed sample and reports the playable variant height', async () => {
    const master = [
      '#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080', 'high.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2600000,RESOLUTION=1280x720', 'medium.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=720x480', 'low.m3u8',
    ].join('\n');
    vi.mocked(fetchUpstreamWithMeta).mockImplementation(async url => ({ finalUrl: url,
      res: url.endsWith('root.m3u8') ? new Response(master)
        : url.endsWith('high.m3u8') ? new Response('not available', { status: 403 })
          : url.endsWith('medium.m3u8') ? new Response(playlist) : new Response(ts),
    }));
    expect(await probePlayback('https://cdn.example/root.m3u8', undefined, false, { fallbackVariant: true }))
      .toMatchObject({ playable: true, height: 720, bandwidth: 2600000 });
    expect(vi.mocked(fetchUpstreamWithMeta).mock.calls.map(([url]) => new URL(url).pathname))
      .toEqual(['/root.m3u8', '/high.m3u8', '/medium.m3u8', '/a.ts']);
  });

  it('includes CDN authorization on its HLS playlist, key and segment, withholds it at other origins', async () => {
    const key = Buffer.alloc(16, 8);
    const encrypted = createCipheriv('aes-128-cbc', key, Buffer.alloc(16));
    encrypted.setAutoPadding(false);
    const payload = Buffer.concat([encrypted.update(ts), encrypted.final()]);
    const secured = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:10,\na.ts';
    vi.mocked(fetchUpstreamWithMeta).mockImplementation(async (url, options) => {
      const headers = options?.headersForUrl?.(url, new Headers(options.headers));
      expect(headers?.get('x-cdn-auth')).toBe('fixture-token');
      expect(options?.headersForUrl?.('https://other.example/redirect', new Headers(options.headers)).has('x-cdn-auth')).toBe(false);
      return { finalUrl: url, res: url.endsWith('root.m3u8') ? new Response(secured)
        : url.endsWith('/key') ? new Response(key) : new Response(payload) };
    });
    expect(await probePlayback('https://cdn.example/root.m3u8', undefined, false, {
      mediaHeaders: { 'x-cdn-auth': 'fixture-token' },
    })).toMatchObject({ playable: true });
    expect(vi.mocked(fetchUpstreamWithMeta).mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/root.m3u8', '/key', '/a.ts']);
  });
});
it('reads a suffix moov for MP4 resume validation without downloading the whole file', async () => {
  const ftyp = Buffer.alloc(16); ftyp.writeUInt32BE(16); ftyp.write('ftyp', 4);
  const mvhd = Buffer.alloc(32); mvhd.writeUInt32BE(32); mvhd.write('mvhd', 4); mvhd.writeUInt32BE(1000, 20); mvhd.writeUInt32BE(1560000, 24);
  const moov = Buffer.concat([Buffer.from([0,0,0,40,109,111,111,118]), mvhd]);
  vi.mocked(fetchUpstreamWithMeta).mockImplementation(async (url, init) => ({ finalUrl: url, res: new Response((init?.headers as Record<string,string>)?.Range?.startsWith('bytes=-') ? moov : ftyp, { status: 206 }) }));
  const result = await probePlayback('https://cdn.example/video.mp4', undefined, true);
  expect(result).toMatchObject({ playable: true, duration: 1560 });
  expect(fetchUpstreamWithMeta).toHaveBeenCalledTimes(2);
  expect(vi.mocked(fetchUpstreamWithMeta).mock.calls[1][1]?.headers).toMatchObject({ Range: 'bytes=-1048576' });
});
