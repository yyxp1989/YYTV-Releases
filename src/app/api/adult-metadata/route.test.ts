import { afterEach, expect, it, vi } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { DELETE, GET, POST } from './route';
import { fetchUpstream } from '@/lib/fetch-utils';
import { resetAdultProviderCache } from '@/lib/adult-metadata-cache';

vi.mock('@/lib/api-guard', async original => ({
  ...await original<typeof import('@/lib/api-guard')>(), guardRequest: () => null,
}));
vi.mock('@/lib/fetch-utils', async original => ({
  ...await original<typeof import('@/lib/fetch-utils')>(), fetchUpstream: vi.fn(),
}));

const origin = 'https://yytv.example/api/adult-metadata';
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j3ioAAAAASUVORK5CYII=', 'base64'));
const poster = (section: string) => new Request(origin + '?' + new URLSearchParams({
  section, cover: 'https://art.example/image.png',
}));
afterEach(() => {
  resetAdultProviderCache('movie');
  resetAdultProviderCache('anime');
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it('serves a bounded cover through a section cache and removes only its section on clear', async () => {
  vi.mocked(fetchUpstream).mockImplementation(async () => new Response(png, {
    headers: { 'Content-Type': 'image/png' },
  }));
  const movie = await GET(poster('movie'));
  expect(movie.headers.get('Cache-Control')).toContain('no-store');
  expect(new Uint8Array(await movie.arrayBuffer())).toEqual(png);
  await GET(poster('movie'));
  await GET(poster('anime'));
  expect(fetchUpstream).toHaveBeenCalledTimes(2);
  const size = await GET(new Request(origin + '?section=movie'));
  expect(await size.json()).toEqual({ cacheBytes: png.length, indexBytes: 0 });
  const removed = await DELETE(new Request(origin + '?section=movie', { method: 'DELETE' }));
  expect(removed.ok).toBe(true);
  expect(await (await GET(new Request(origin + '?section=movie'))).json()).toEqual({ cacheBytes: 0, indexBytes: 0 });
  await GET(poster('anime'));
  expect(fetchUpstream).toHaveBeenCalledTimes(2);
});

it('decodes an encrypted cover even when the CDN declares image/jpeg', async () => {
  const seed = 0x98;
  const encoded = new Uint8Array(png.length + 1);
  encoded[0] = seed;
  encoded.set(png.map(byte => byte ^ seed), 1);
  vi.mocked(fetchUpstream).mockResolvedValue(new Response(encoded, { headers: { 'Content-Type': 'image/jpeg' } }));
  const result = await GET(poster('movie'));
  expect(result.status).toBe(200);
  expect(result.headers.get('Content-Type')).toBe('image/png');
  expect(new Uint8Array(await result.arrayBuffer())).toEqual(png);
});

it('keeps mislabeled HTML upstream responses out of the poster cache', async () => {
  vi.mocked(fetchUpstream).mockResolvedValue(new Response('<p>Not a poster</p>', { headers: { 'Content-Type': 'image/jpeg' } }));
  expect((await GET(poster('movie'))).status).toBe(404);
  expect(await (await GET(new Request(origin + '?section=movie'))).json()).toEqual({ cacheBytes: 0, indexBytes: 0 });
});

it.each(['anime', 'movie'] as const)('caches native H %s covers in opaque files and reuses them across metadata cache clears', async section => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yytv-cover-file-'));
  vi.stubEnv(section === 'anime' ? 'LIBRETV_H_ANIME_COVER_DIR' : 'LIBRETV_H_MOVIE_COVER_DIR', directory);
  vi.stubEnv('LIBRETV_BOOK_LOGIN_TOKEN', 'f'.repeat(64));
  const bytes = await sharp({ create: { width: 48, height: 64, channels: 3, background: '#168bff' } }).png().toBuffer();
  vi.mocked(fetchUpstream).mockImplementation(async () => new Response(Uint8Array.from(bytes)));
  const url = poster(section).url + '&local=source';
  const native = () => new Request(url, { headers: { 'x-yytv-book-login': 'f'.repeat(64) } });
  const inventory = new Request(origin + '?section=' + section + '&local=inventory', { headers: native().headers });
  try {
    expect((await GET(new Request(inventory.url))).status).toBe(403);
    expect(await (await GET(inventory)).json()).toEqual([]);
    expect((await GET(new Request(url))).headers.get('Content-Type')).toBe('image/png');
    expect(await readdir(directory)).toEqual([]);
    const results = await Promise.all([GET(native()), GET(native())]);
    expect(results.map(result => result.headers.get('Content-Type'))).toEqual(['image/webp', 'image/webp']);
    const files = await readdir(directory);
    expect(files).toEqual([expect.stringMatching(/^[a-f0-9]{64}\.yytvcover$/)]);
    const record = await readFile(path.join(directory, files[0]));
    expect(record.subarray(0, 11).toString()).toBe('YYTV-COVER\x01');
    expect(await (await GET(inventory)).json()).toEqual([{ id: files[0].slice(0, 64), bytes: record.length }]);
    resetAdultProviderCache(section);
    const hit = await GET(native());
    expect(new Uint8Array(await hit.arrayBuffer())).toEqual(Uint8Array.from(record.subarray(11)));
    expect(fetchUpstream).toHaveBeenCalledTimes(2);
    const deleteCover = (ids: unknown) => new Request(url, {
      method: 'DELETE', headers: native().headers, body: JSON.stringify(ids),
    });
    const otherCover = 'f'.repeat(64) + '.yytvcover';
    await writeFile(path.join(directory, otherCover), record);
    expect((await DELETE(new Request(url, { method: 'DELETE' }))).status).toBe(403);
    expect((await DELETE(new Request(url, { method: 'DELETE', headers: native().headers }))).status).toBe(400);
    expect((await DELETE(deleteCover([files[0].slice(0, 64), '../outside']))).status).toBe(400);
    expect(await readdir(directory)).toEqual([files[0], otherCover].sort());
    expect((await DELETE(deleteCover([files[0].slice(0, 64)]))).status).toBe(200);
    expect(await (await GET(inventory)).json()).toEqual([{ id: 'f'.repeat(64), bytes: record.length }]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('rejects retired replacement requests', async () => {
  const request = new Request(origin, { method: 'POST',
    body: JSON.stringify({ section: 'movie', mode: 'replace', provider: 'javdb', number: 'XY-901' }) });
  expect((await POST(request)).status).toBe(400);
  expect(fetchUpstream).not.toHaveBeenCalled();
});

const tagsRequest = (number: string, signal?: AbortSignal) => new Request(origin, {
  method: 'POST', signal, body: JSON.stringify({ section: 'movie', mode: 'tags', number }),
});

it('serializes JavDB through the response body and skips cancelled requests', async () => {
  const started = Promise.withResolvers<void>();
  const { readable, writable } = new TransformStream<Uint8Array>();
  const writer = writable.getWriter();
  const starts: number[] = [];
  const upstream = vi.mocked(fetchUpstream).mockImplementation(async () => {
    starts.push(performance.now());
    if (starts.length === 1) {
      started.resolve();
      return new Response(readable);
    }
    return new Response('<div class="movie-list"></div>');
  });

  const first = POST(tagsRequest('XY-901'));
  await started.promise;
  const controller = new AbortController();
  const cancelled = POST(tagsRequest('XY-902', controller.signal));
  const next = POST(tagsRequest('XY-903'));
  await delay(0);
  controller.abort();
  await cancelled;
  await delay(2100);
  expect(upstream).toHaveBeenCalledTimes(1);

  const firstEnd = performance.now();
  await writer.write(new TextEncoder().encode('<div class="movie-list"></div>'));
  await writer.close();
  expect((await first).ok).toBe(true);
  expect((await next).ok).toBe(true);
  expect(upstream.mock.calls.map(([url]) => new URL(url).searchParams.get('q'))).toEqual(['XY-901', 'XY-903']);
  expect(starts[1] - firstEnd).toBeGreaterThanOrEqual(2000);
}, 7500);

it('preserves the JavDB retry deadline across the API and the upstream cooldown', async () => {
  vi.mocked(fetchUpstream).mockImplementation(async () => new Response('Limited', { status: 429, headers: { 'Retry-After': '480' } }));
  const before = Date.now();
  const [first, second] = await Promise.all([POST(tagsRequest('XY-123')), POST(tagsRequest('XY-124'))]);
  const body = await first.json();
  expect(first.status).toBe(429);
  expect(Number(first.headers.get('Retry-After'))).toBeGreaterThanOrEqual(479);
  expect(body.retryAt).toBeGreaterThanOrEqual(before + 480_000);
  expect(second.status).toBe(429);
  expect((await second.json()).retryAt).toBe(body.retryAt);
  expect(fetchUpstream).toHaveBeenCalledTimes(1);
});
