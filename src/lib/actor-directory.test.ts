import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { actorCredits, actorJson, resolveActor } from './actor-directory';
let folder: string;
const actor = { id: '123', name: '演员甲' };
beforeAll(async () => { folder = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-actor-directory-')); process.env.LIBRETV_METADATA_DIR = folder; });
afterAll(async () => { vi.unstubAllGlobals(); delete process.env.LIBRETV_METADATA_DIR; await fs.rm(folder, { recursive: true, force: true }); });
it('verifies an official person, uses its legacy works ID, persists and reuses both requests', async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const value = url.includes('subject_suggest') ? [{ id: '123', type: 'celebrity', title: '演员甲' }]
      : url.includes('/works?') ? { works: [{ roles: ['演员'], work: { id: '5', title: '作品甲', type: 'movie' } }], total: 1 }
        : { id: '999', title: '演员甲' };
    return new Response(JSON.stringify(value));
  });
  vi.stubGlobal('fetch', fetch);
  const signal = new AbortController().signal;
  expect((await resolveActor('演员甲', signal)).value).toMatchObject(actor);
  expect((await actorCredits(actor, 0, signal)).value.works).toHaveLength(1);
  expect((await resolveActor('演员甲', signal)).value).toMatchObject(actor);
  await actorCredits(actor, 0, signal);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(JSON.parse(await fs.readFile(path.join(folder, 'actor-search.json'), 'utf8'))).toBeTruthy();
});
it('rejects failed responses rather than caching a successful empty library', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('limited', { status: 429 })));
  await expect(resolveActor('演员乙', new AbortController().signal)).rejects.toThrow();
  await expect(actorCredits({ id: '456', name: '演员乙' }, 0, new AbortController().signal)).rejects.toThrow();
});
it('retains stale verified works when the network is unavailable', async () => {
  const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + 2 * 86400000);
  try {
    expect(await actorCredits(actor, 0, new AbortController().signal)).toMatchObject({ stale: true, value: { total: 1 } });
  } finally { vi.restoreAllMocks(); }
});
it('blocks private upstream targets before fetching and rejects oversized responses', async () => {
  const fetch = vi.fn(async () => new Response('x'.repeat(4 * 1024 * 1024 + 1))); vi.stubGlobal('fetch', fetch);
  await expect(actorJson('http://127.0.0.1/api', new AbortController().signal)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  await expect(actorJson('https://example.com/too-large', new AbortController().signal)).rejects.toThrow('过大');
});
