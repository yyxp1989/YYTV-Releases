import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fetchUpstream } from './fetch-utils';
import { DOUBAN_HEADERS } from './recommend-providers';
import { personSuggestion, verifyPerson, type ActorPerson } from './actor-search-model';
import { boundedCacheJSON, CACHE_MAINTENANCE_MS, RECOMMENDATION_CACHE_BYTES } from './cache-budget';

const DAY = 86400000;
type Entry = { expires: number; value: unknown };
const cache = new Map<string, Entry>();
let initialized: Promise<void> | undefined, saving = Promise.resolve();
const root = () => process.env.LIBRETV_METADATA_DIR || path.join(os.homedir(), '.cache', 'libretv', 'metadata');
async function init() {
  initialized ??= (async () => {
    try {
      const file = path.join(root(), 'actor-search.json'), stat = await fs.stat(file);
      if (stat.size <= RECOMMENDATION_CACHE_BYTES.actors) {
        const entries = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, Entry>;
        for (const [key, entry] of Object.entries(entries).slice(-300)) if (entry && Number.isFinite(entry.expires) && entry.expires + 30 * DAY > Date.now()) cache.set(key, entry);
      }
    } catch { /* This disposable index never changes user configuration or history. */ }
    await persist();
    setInterval(() => { void persist(); }, CACHE_MAINTENANCE_MS).unref();
  })();
  return initialized;
}
async function store(key: string, value: unknown, ttl: number) {
  cache.delete(key); cache.set(key, { expires: Date.now() + ttl, value });
  while (cache.size > 300) cache.delete(cache.keys().next().value!);
  await persist();
}
async function persist() {
  saving = saving.catch(() => {}).then(async () => {
    await fs.mkdir(root(), { recursive: true });
    const file = path.join(root(), 'actor-search.json');
    const json = boundedCacheJSON(cache, { maxBytes: RECOMMENDATION_CACHE_BYTES.actors, maxEntries: 300, retain: e => Number.isFinite(e.expires) && e.expires + 30 * DAY > Date.now(), time: e => e.expires });
    await fs.writeFile(`${file}.part`, json);
    await fs.rename(`${file}.part`, file);
  });
  await saving.catch(() => {});
}
export async function actorJson(url: string, signal: AbortSignal, headers: Record<string, string> = DOUBAN_HEADERS): Promise<unknown> {
  const response = await fetchUpstream(url, { timeoutMs: 6000, headers, signal });
  if (!response.ok || !response.body) throw new Error('人物或点播索引暂不可用');
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength; if (size > 4 * 1024 * 1024) throw new Error('索引响应过大');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally { await reader.cancel().catch(() => {}); }
}
async function cached<T>(key: string, ttl: number, signal: AbortSignal, load: () => Promise<T>): Promise<{ value: T; stale: boolean }> {
  await init(); signal.throwIfAborted();
  const old = cache.get(key);
  if (old && old.expires > Date.now()) return { value: old.value as T, stale: false };
  try {
    const value = await load(); signal.throwIfAborted(); await store(key, value, ttl);
    return { value, stale: false };
  } catch (error) {
    signal.throwIfAborted();
    if (old && old.value !== null) return { value: old.value as T, stale: true };
    throw error;
  }
}
export function resolveActor(query: string, signal: AbortSignal) {
  const key = 'person:v1:' + crypto.createHash('sha256').update(query.normalize('NFKC').trim().toLocaleLowerCase()).digest('hex');
  return cached<ActorPerson | null>(key, DAY, signal, async () => {
    const suggested = personSuggestion(await actorJson(`https://movie.douban.com/j/subject_suggest?q=${encodeURIComponent(query)}`, signal), query);
    if (!suggested) return null;
    return verifyPerson(await actorJson(`https://m.douban.com/rexxar/api/v2/celebrity/${suggested.id}`, signal), query, suggested);
  });
}
export function actorCredits(person: ActorPerson, start: number, signal: AbortSignal) {
  return cached<{ works: unknown[]; total: number }>(`works:v1:${person.id}:${start}`, DAY, signal, async () => {
    const raw = await actorJson(`https://m.douban.com/rexxar/api/v2/celebrity/${person.id}/works?sortby=vote&start=${start}&count=20`, signal) as { works?: unknown; total?: number };
    if (!raw || !Array.isArray(raw.works)) throw new Error('人物作品暂不可用');
    return { works: raw.works.slice(0, 100), total: Number.isFinite(raw.total) ? Math.max(0, raw.total!) : start + raw.works.length + (raw.works.length >= 20 ? 1 : 0) };
  });
}
