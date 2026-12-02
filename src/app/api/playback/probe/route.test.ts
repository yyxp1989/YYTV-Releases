import { beforeEach, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { POST } from './route';
import { guardRequest } from '@/lib/api-guard';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import { probePlayback } from '@/lib/playback-probe';
import { hgPlayback } from '@/lib/hg-edge';
import { hgEpisodeReference } from '@/lib/hg-episode-reference';
import { GET as loadHg } from '../../hg/playback/route';
vi.mock('@/lib/api-guard', () => ({ guardRequest: vi.fn(() => null) }));
vi.mock('@/lib/ssrf', () => ({ checkUpstreamAllowed: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/playback-probe', () => ({ probePlayback: vi.fn(async () => ({ playable: true, height: 1080 })) }));
vi.mock('@/lib/hg-edge', () => ({ hgPlayback: vi.fn() }));
const req = (url: unknown) => new Request('https://app.test/api/playback/probe', { method: 'POST', body: JSON.stringify({ url }) });
beforeEach(() => vi.clearAllMocks());
it('requires authentication before any media probe', async () => {
  vi.mocked(guardRequest).mockReturnValueOnce(new NextResponse('Unauthorized', { status: 401 }));
  expect((await POST(req('https://public.test/a.m3u8'))).status).toBe(401);
  expect(probePlayback).not.toHaveBeenCalled();
});
it('rejects malformed targets and private/DNS-blocked networks', async () => {
  expect((await POST(new Request('https://app.test/api/playback/probe', { method: 'POST', body: 'null' }))).status).toBe(400);
  expect((await POST(req(12))).status).toBe(400);
  vi.mocked(checkUpstreamAllowed).mockResolvedValueOnce({ ok: false, reason: 'private network' });
  expect((await POST(req('http://127.0.0.1/'))).status).toBe(400);
  expect(probePlayback).not.toHaveBeenCalled();
});
it('returns no-store real media metrics for a public authenticated target', async () => {
  const response = await POST(req('https://public.test/a.m3u8'));
  expect(await response.json()).toMatchObject({ playable: true, height: 1080 });
  expect(response.headers.get('cache-control')).toBe('no-store');
});

it('hands a successful HG probe to the player once and allows explicit fresh resolution', async () => {
  const reference = hgEpisodeReference({ url: 'https://source.test/list' }, { origin: 'https://source.test' }, '101', 1);
  const next = (query = '') => loadHg(new Request(`https://app.test${reference}${query}`));
  vi.mocked(hgPlayback)
    .mockResolvedValueOnce({ streams: { main: 'https://public.test/first.m3u8' } })
    .mockResolvedValueOnce({ streams: { main: 'https://public.test/second.m3u8' } })
    .mockResolvedValueOnce({ streams: { main: 'https://public.test/third.m3u8' } });
  expect((await POST(req(reference))).status).toBe(200);
  expect(await (await next()).json()).toMatchObject({ url: 'https://public.test/first.m3u8' });
  expect(hgPlayback).toHaveBeenCalledTimes(1);
  expect((await POST(req(reference))).status).toBe(200);
  expect(await (await next('&fresh=1')).json()).toMatchObject({ url: 'https://public.test/third.m3u8' });
  expect(hgPlayback).toHaveBeenCalledTimes(3);
});
