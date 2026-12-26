import { fetchSharedUpstream, nativeImdbRatings } from './native-upstream';
import { usesNativeCms } from './cms-service';
import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { DOUBAN_HEADERS } from './recommend-providers';
import { sameTitle, titleIdentity } from './catalog';
import { imdbSingleSeasonTotal, type FollowEpisodeMetadata } from './follow-episodes';
import type { FollowIdentity } from './following';
import { recommendationRatingKey, type RatingResponse, type RecommendItem, type RecommendationRating } from './recommend-catalog';
import { boundedCacheJSON, CACHE_MAINTENANCE_MS, RECOMMENDATION_CACHE_BYTES } from './cache-budget';

const DAY = 86400000;
const root = () => process.env.LIBRETV_METADATA_DIR || path.join(os.homedir(), '.cache', 'libretv', 'metadata');
type Cached = { expires: number; value: unknown };
const cache = new Map<string, Cached>();
let initialized: Promise<void> | undefined;
let download: Promise<string> | undefined;
let saveQueue = Promise.resolve();
const inFlight = new Map<string, Promise<unknown>>();
let activeLookups = 0;
const lookupWaiters: (() => void)[] = [];
async function metadataFetch(url: string): Promise<Response> {
  if (activeLookups < 4) activeLookups++;
  else await new Promise<void>((resolve) => lookupWaiters.push(resolve));
  try { return await fetchSharedUpstream(url, { timeoutMs: 8000, headers: DOUBAN_HEADERS }); }
  finally { const next = lookupWaiters.shift(); if (next) next(); else activeLookups--; }
}
async function sharedLookup<T>(key: string, work: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T>;
  const result = work().finally(() => inFlight.delete(key));
  inFlight.set(key, result);
  return result;
}

async function init() {
  initialized ??= (async () => {
    await fs.mkdir(root(), { recursive: true });
    let loaded = false;
    try {
      const saved = JSON.parse(await fs.readFile(path.join(root(), 'metadata.json'), 'utf8')) as Record<string, Cached>;
      loaded = true;
      // Expired values remain usable offline while the visible list refreshes in the background.
      for (const [key, entry] of Object.entries(saved)) if (entry.expires + DAY * 30 > Date.now()) cache.set(key, entry);
    } catch { /* First run, or a disposable cache was damaged. */ }
    if (loaded) await save().catch(() => {});
    setInterval(() => { if (loaded || cache.size) void save().catch(() => {}); }, CACHE_MAINTENANCE_MS).unref();
  })();
  return initialized;
}
function get<T>(key: string): T | undefined {
  const entry = cache.get(key);
  return entry && entry.expires > Date.now() ? entry.value as T : undefined;
}
function peek<T>(key: string): { value: T; expires: number } | undefined {
  return cache.get(key) as { value: T; expires: number } | undefined;
}
function set(key: string, value: unknown, ttl = DAY) {
  cache.set(key, { expires: Date.now() + ttl, value });
  while (cache.size > 5000) cache.delete(cache.keys().next().value!);
}
async function save() {
  saveQueue = saveQueue.catch(() => {}).then(async () => {
    const file = path.join(root(), 'metadata.json');
    const json = boundedCacheJSON(cache, { maxBytes: RECOMMENDATION_CACHE_BYTES.ratings, maxEntries: 5000, retain: e => Number.isFinite(e.expires) && e.expires + 30 * DAY > Date.now(), time: e => e.expires });
    await fs.writeFile(`${file}.part`, json);
    await fs.rename(`${file}.part`, file);
  });
  return saveQueue;
}

interface CatalogScore { title: string; year?: string; rating: number }
/** Only server-verified native catalog responses may seed this persistent score cache. */
export async function rememberCatalogRatings(items: RecommendItem[]): Promise<void> {
  await init(); let changed = false;
  for (const item of items) {
    if (!item.doubanId || !/^\d{1,12}$/.test(item.doubanId) || !item.providers.includes('douban') || !item.doubanRating || item.doubanRating > 10) continue;
    const key = `catalog-score:${item.doubanId}`, previous = peek<CatalogScore>(key);
    if (previous && previous.value.rating === item.doubanRating && previous.value.title === item.title && previous.value.year === item.year && previous.expires > Date.now() + DAY / 2) continue;
    set(key, { title: item.title, year: item.year, rating: item.doubanRating }); changed = true;
  }
  if (changed) await save();
}

export function imdbIdFromDescription(html: string): string | undefined {
  return html.match(/<td[^>]*>\s*IMDb\s*<\/td>\s*<td[^>]*>\s*(?:<[^>]+>\s*)*(tt\d{7,10})\b/i)?.[1];
}

interface DoubanMeta { id: string; title: string; year?: string; years?: string[]; rating?: number; imdbId?: string; descriptionOnly?: boolean }
let detailLimitedUntil = 0;
export function descriptionIdentity(html: string): { title?: string; years: string[] } {
  const text = (value: string) => value.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();
  const rows = new Map([...html.matchAll(/<td[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/gi)].map((row) => [text(row[1]), text(row[2])]));
  const dates = ['上映', '首播', '年份', '年代'].map((label) => rows.get(label) || '').join(' ');
  return { title: rows.get('片名'), years: [...new Set(dates.match(/(?:18|19|20)\d{2}/g) || [])] };
}

/** Exact season title + year, reusing the persistent metadata cache and bounded request queue. */
export async function followEpisodeMetadata(identity: FollowIdentity): Promise<FollowEpisodeMetadata> {
  if (identity.kind === 'movie' || !identity.year) return {};
  await init();
  const item: RecommendItem = { ...identity, titleAliases: identity.titleAliases?.slice(), id: identity.doubanId ? `douban:${identity.doubanId}` : identity.title, kind: identity.kind === 'anime' ? 'anime' : 'tv', cover: identity.cover || '', providers: [], regions: [], genres: [] };
  const key = `follow-episodes:v1:${recommendationRatingKey(item)}:${titleIdentity(identity.title)}`, cached = get<FollowEpisodeMetadata>(key);
  if (cached) return cached;
  return sharedLookup(key, async () => {
    try {
      const id = await findDouban(item); if (!id) { set(key, {}, DAY / 2); await save(); return {}; }
      const response = await metadataFetch(`https://m.douban.com/rexxar/api/v2/movie/${id}/desc`);
      if (!response.ok) throw new Error('集数信息暂不可用');
      const { html = '' } = await response.json() as { html?: string }, verified = descriptionIdentity(html);
      if (!verified.title || !sameTitle(verified.title, identity.title) || !verified.years.includes(identity.year!)) throw new Error('集数条目身份不匹配');
      const count = html.match(/<td[^>]*>\s*集数\s*<\/td>\s*<td[^>]*>\s*(?:<[^>]+>\s*)*(\d{1,5})\s*(?:集)?\s*(?:<\/[^>]+>\s*)*<\/td>/i);
      let result: FollowEpisodeMetadata = count && +count[1] > 0 ? { totalEpisodes: +count[1], totalSource: 'douban' } : {};
      const imdbId = imdbIdFromDescription(html);
      if (!result.totalEpisodes && imdbId) {
        const imdb = await metadataFetch(`https://www.imdb.com/title/${imdbId}/`);
        const total = imdb.ok ? imdbSingleSeasonTotal(await imdb.text(), imdbId, identity.year!) : undefined;
        if (total) result = { totalEpisodes: total, totalSource: 'imdb' };
      }
      set(key, result, result.totalEpisodes ? DAY : DAY / 2); await save(); return result;
    } catch {
      const previous = peek<FollowEpisodeMetadata>(key)?.value || {};
      set(key, previous, 15 * 60000); await save(); return previous;
    }
  });
}
async function doubanMeta(id: string, imdb: boolean): Promise<DoubanMeta> {
  const key = `douban:${id}:${imdb ? 'imdb' : 'rating'}`;
  const native = get<CatalogScore>(`catalog-score:${id}`);
  const cached = get<DoubanMeta>(key);
  if (cached) return { ...cached, rating: native?.rating ?? cached.rating };
  return sharedLookup(key, async () => {
    let raw: { id?: string; title?: string; year?: string; rating?: { value?: number }; code?: number; msg?: string } | undefined = native ? { id, title: native.title, year: native.year, rating: { value: native.rating } } : undefined;
    if (!raw && Date.now() >= detailLimitedUntil) {
      try {
        const res = await metadataFetch(`https://m.douban.com/rexxar/api/v2/movie/${id}`);
        const data = await res.json();
        if (res.status === 429 || data.code === 1309 || data.msg === 'subject_ip_rate_limit') detailLimitedUntil = Date.now() + 300000;
        if (res.ok && data.id === id && data.title) raw = data;
        else if (!imdb) throw new Error(`豆瓣详情暂不可用 (${res.status})`);
      } catch (error) { if (!imdb) throw error; }
    }
    if (!imdb) {
      if (!raw?.title) throw new Error('豆瓣详情暂时限流');
      const result = { id, title: raw.title, year: raw.year, rating: raw.rating?.value };
      set(key, result, DAY * 3); return result;
    }
    // The description endpoint still exposes exact title, release dates and IMDb identity
    // when the more expensive subject-details endpoint temporarily rate-limits this IP.
    const desc = await metadataFetch(`https://m.douban.com/rexxar/api/v2/movie/${id}/desc`);
    if (!desc.ok) throw new Error(`IMDb 编号暂时无法补全 (${desc.status})`);
    const content = await desc.json() as { html?: string };
    const identity = descriptionIdentity(content.html || '');
    if (!raw?.title && (!identity.title || !identity.years.length)) throw new Error('影片身份暂时无法确认');
    const result: DoubanMeta = { id, title: raw?.title || identity.title!, year: raw?.year, years: raw?.year ? undefined : identity.years,
      rating: raw?.rating?.value ?? peek<DoubanMeta>(key)?.value.rating, imdbId: imdbIdFromDescription(content.html || ''), descriptionOnly: !raw?.title };
    set(key, result, result.imdbId ? DAY * 3 : DAY / 2); return result;
  });
}

/** Suggestions are only candidates. Exact name + known year are required before joining scores. */
export function matchDoubanSuggestion(raw: { id?: string; title?: string; year?: string; type?: string }[], item: Pick<RecommendItem, 'title' | 'originalTitle' | 'year'>): string | undefined {
  if (!item.year) return undefined;
  const matches = raw.filter((x) => x.id && /^\d+$/.test(x.id) && x.year === item.year && x.title && (sameTitle(x.title, item.title) || (!!item.originalTitle && sameTitle(x.title, item.originalTitle))));
  return matches.length === 1 ? matches[0].id : undefined;
}
async function findDouban(item: RecommendItem): Promise<string | undefined> {
  if (item.doubanId) return item.doubanId;
  const key = `mapping-v2:${recommendationRatingKey(item)}`;
  const cached = get<string | null>(key);
  if (cached !== undefined) return cached || undefined;
  return sharedLookup(key, async () => {
  const sp = new URLSearchParams({ q: item.title });
  const res = await metadataFetch(`https://movie.douban.com/j/subject_suggest?${sp}`);
  if (!res.ok) throw new Error('豆瓣对应条目暂时无法查询');
  const raw: unknown = await res.json();
  if (!Array.isArray(raw)) throw new Error('豆瓣对应条目返回异常');
  const id = matchDoubanSuggestion(raw, item);
  set(key, id || null, id ? DAY * 7 : DAY / 2);
  return id;
  });
}

/** Download only the ~9 MB official ratings file, never the huge title/alias datasets. */
async function ratingsFile(): Promise<string> {
  if (download) return download;
  download = (async () => {
    await init();
    const target = path.join(root(), 'imdb-title.ratings.tsv.gz');
    const old = await fs.stat(target).catch(() => undefined);
    if (old && Date.now() - old.mtimeMs < DAY) return target;
    const tmp = `${target}.part`;
    try {
      const response = await fetchSharedUpstream('https://datasets.imdbws.com/title.ratings.tsv.gz', { timeoutMs: 45000, retries: 2, headers: { 'User-Agent': 'YYTV/2.0 (+https://github.com/LibreSpark/LibreTV)' } });
      if (!response.ok || !response.body) throw new Error(`IMDb 评分索引下载失败 (${response.status})`);
      let size = 0;
      const limit = new Transform({ transform(chunk, _encoding, callback) {
        size += chunk.length;
        callback(size > 25 * 1024 * 1024 ? new Error('IMDb 评分文件超出预期大小') : null, chunk);
      } });
      await pipeline(Readable.fromWeb(response.body as never), limit, createWriteStream(tmp));
      const handle = await fs.open(tmp, 'r');
      const magic = Buffer.alloc(2);
      try { await handle.read(magic, 0, 2, 0); } finally { await handle.close(); }
      if (size < 1000 || magic[0] !== 0x1f || magic[1] !== 0x8b) throw new Error('IMDb 评分文件格式异常');
      await fs.rename(tmp, target);
      return target;
    } catch (error) {
      await fs.rm(tmp, { force: true });
      if (old) return target;
      console.warn('[LibreTV] IMDb ratings download failed:', error instanceof Error ? error.cause || error.message : error);
      throw new Error('IMDb 评分索引暂时下载失败，请重试');
    }
  })().finally(() => { download = undefined; });
  return download;
}

export function parseImdbRatingLine(line: string): { id: string; rating: number; votes: number } | undefined {
  const [id, score, count] = line.split('\t');
  const rating = +score, votes = +count;
  if (!/^tt\d{7,10}$/.test(id || '') || !(rating > 0 && rating <= 10) || !Number.isSafeInteger(votes) || votes < 1) return undefined;
  return { id, rating, votes };
}
async function imdbRatings(ids: string[]): Promise<Map<string, { rating: number; votes: number }>> {
  const result = new Map<string, { rating: number; votes: number }>();
  const wanted = new Set(ids);
  for (const id of ids) {
    const cached = get<{ rating: number; votes: number } | null>(`imdb:${id}`);
    if (cached !== undefined) { if (cached) result.set(id, cached); wanted.delete(id); }
  }
  if (!wanted.size) return result;
  const file = await ratingsFile();
  if (usesNativeCms() && process.env.LIBRETV_METADATA_DIR) {
    try {
      const ratings = await nativeImdbRatings([...wanted]);
      for (const id of wanted) {
        const entry = ratings[id];
        if (entry) result.set(id, entry);
        set(`imdb:${id}`, entry ?? null);
      }
      return result;
    } catch { /* Reuse the existing index recovery path on read failure. */ }
  }
  const input = createReadStream(file);
  const stream = input.pipe(createGunzip());
  input.on('error', (error) => stream.destroy(error));
  let rest = '';
  try {
    for await (const chunk of stream) {
      const text = rest + chunk.toString();
      let start = 0, end: number;
      while ((end = text.indexOf('\n', start)) >= 0) {
        const line = text.slice(start, end); start = end + 1;
        const tab = line.indexOf('\t');
        if (!wanted.has(line.slice(0, tab))) continue;
        const parsed = parseImdbRatingLine(line);
        if (parsed) { const entry = { rating: parsed.rating, votes: parsed.votes }; result.set(parsed.id, entry); set(`imdb:${parsed.id}`, entry); wanted.delete(parsed.id); }
      }
      rest = text.slice(start);
    }
    for (const id of wanted) set(`imdb:${id}`, null);
  } catch (error) {
    // A truncated file must not poison the cache on every future attempt.
    await fs.rm(file, { force: true });
    throw error;
  } finally {
    input.destroy(); stream.destroy();
  }
  return result;
}

/** Disk/memory cache only: this endpoint must never wait for an external request. */
export async function cachedRecommendationRatings(items: RecommendItem[]): Promise<RatingResponse> {
  await init();
  const result: RecommendationRating[] = [];
  for (const item of items) {
    const native = item.doubanId ? get<CatalogScore>(`catalog-score:${item.doubanId}`) : undefined;
    const saved = peek<RecommendationRating>(`rating-result:${recommendationRatingKey(item)}`);
    if (saved) {
      result.push({ ...saved.value, id: item.id, doubanRating: native?.rating ?? saved.value.doubanRating, retryAt: Math.min(saved.expires, saved.value.retryAt ?? saved.expires) });
      continue;
    }
    // Reuse caches written by earlier App versions, without making users fetch them again.
    const id = item.doubanId || peek<string | null>(`mapping-v2:${recommendationRatingKey(item)}`)?.value ||
      (/^bangumi:\d+$/.test(item.id) ? peek<string | null>(`mapping:${item.id}:${item.year || ''}`)?.value : undefined);
    if (!id) continue;
    const meta = peek<DoubanMeta>(`douban:${id}:imdb`);
    if (!meta || (item.year && meta.value.year !== item.year && !meta.value.years?.includes(item.year))) continue;
    const score = meta.value.imdbId ? peek<{ rating: number; votes: number } | null>(`imdb:${meta.value.imdbId}`) : undefined;
    if (meta.value.imdbId && !score) continue;
    result.push({ id: item.id, doubanId: id, doubanRating: native?.rating ?? meta.value.rating,
      imdbId: meta.value.imdbId, imdbRating: score?.value?.rating, imdbVotes: score?.value?.votes,
      imdbState: score?.value ? 'ready' : 'unavailable', retryAt: Math.min(meta.expires, score?.expires ?? meta.expires),
      updatedAt: score ? score.expires - DAY : meta.expires - DAY / 2,
    });
  }
  return { items: result, warnings: [] };
}

export async function enrichRecommendationRatings(items: RecommendItem[], includeImdb: boolean, signal?: AbortSignal): Promise<RatingResponse> {
  await init();
  const previous = new Map((await cachedRecommendationRatings(items)).items.map((x) => [x.id, x]));
  const warnings = new Set<string>();
  const results: RatingResponse['items'] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, async () => {
    while (next < items.length && !signal?.aborted) {
      const item = items[next++];
      const cached = previous.get(item.id);
      if (includeImdb && cached?.retryAt && cached.retryAt > Date.now()) { results.push(cached); continue; }
      try {
        const id = await findDouban(item);
        if (!id) { results.push({ id: item.id, imdbState: 'unavailable' }); continue; }
        const meta = await doubanMeta(id, includeImdb);
        if (meta.descriptionOnly && !sameTitle(meta.title, item.title) && (!item.originalTitle || !sameTitle(meta.title, item.originalTitle))) throw new Error('影片身份暂时无法准确匹配');
        if (item.year && meta.year !== item.year && !meta.years?.includes(item.year)) { results.push({ id: item.id, imdbState: 'unavailable' }); continue; }
        results.push({ id: item.id, doubanId: id, doubanRating: meta.rating && meta.rating > 0 ? meta.rating : undefined, imdbId: meta.imdbId });
      } catch (error) {
        warnings.add(error instanceof Error ? error.message : '部分评分暂时无法补全');
        results.push({ ...cached, id: item.id, imdbState: 'retry', retryAt: Date.now() + 30000 });
      }
    }
  }));
  if (includeImdb && !signal?.aborted) {
    const ids = results.filter((x) => x.imdbState !== 'retry' && (!x.retryAt || x.retryAt <= Date.now())).map((x) => x.imdbId).filter((x): x is string => !!x);
    if (ids.length) {
      try {
        const ratings = await imdbRatings(ids);
        for (const item of results) {
          if (item.imdbState === 'retry' || (item.retryAt && item.retryAt > Date.now())) continue;
          const rating = item.imdbId ? ratings.get(item.imdbId) : undefined;
          if (rating) { item.imdbRating = rating.rating; item.imdbVotes = rating.votes; }
        }
      } catch (error) {
        warnings.add(error instanceof Error ? error.message : 'IMDb 评分索引暂不可用');
        for (const item of results) if (item.imdbId && (!item.retryAt || item.retryAt <= Date.now())) {
          Object.assign(item, { ...previous.get(item.id), ...item, imdbState: 'retry', retryAt: Date.now() + 30000 });
        }
      }
    }
  }
  if (includeImdb && !signal?.aborted) for (const item of results) {
    const descriptor = items.find((x) => x.id === item.id)!;
    if (!item.imdbState) item.imdbState = item.imdbRating ? 'ready' : 'unavailable';
    if (!item.retryAt || item.retryAt <= Date.now()) item.retryAt = Date.now() + (item.imdbState === 'retry' ? 30000 : item.imdbState === 'unavailable' ? DAY / 2 : DAY);
    item.updatedAt ??= Date.now();
    set(`rating-result:${recommendationRatingKey(descriptor)}`, item, Math.max(1, item.retryAt - Date.now()));
  }
  await save();
  return { items: results, warnings: [...warnings] };
}
