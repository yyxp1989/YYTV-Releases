import type { AdultMediaSection } from './adult-catalog';
import { load } from 'cheerio/slim';
import { readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fetchUpstream } from './fetch-utils';
import { JAVDB_ORIGIN, JavDbLoginRequiredError, javDbCacheKey, manageJavDbSession, withJavDbRequest } from './javdb-session';
import { getAdultProviderCache, metadataCacheBytes, resetAdultProviderCache, setAdultProviderCache } from './adult-metadata-cache';
import { catalogYear } from './catalog';
import { plainSynopsis } from './synopsis';
import { metadataTitleKeys, pickAdultMetadata, titleVariants } from './adult-metadata-match';
import { movieNumber, movieNumberQuery, movieTitleWithoutNumber, resolveMovieNumber } from './adult-movie-number';
import { javDbTagFromLink } from './javdb-tag-directory';
import { JavDbAppAuthError, appLookupAnime, appLookupFilm } from './javdb-app-api';
import { JavDbRateLimitError, type AdultMetadataCandidate, type AdultMetadataReplaceRequest, type AdultMetadataRequest, type AdultMetadataResult } from './adult-metadata';

const FILM_ORIGIN = 'https://www.jav321.com';
const FILM_LIMIT = 1024 * 1024;
const FILM_QUERY_TTL = 12 * 60_000;
const JAVDB_REQUEST_GAP_MS = 2000;
const JAVDB_BACKOFF_MS = 5 * 60_000;

const shortText = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 240) || undefined : undefined;
const texts = (value: unknown, limit = 30) => Array.isArray(value)
  ? [...new Set(value.slice(0, 100).flatMap(item => shortText(item) ?? []))].slice(0, limit) : [];
const positive = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < 10000 ? value : undefined;
const releaseDate = (value: unknown) => typeof value === 'string' ? /^\d{4}-\d{2}-\d{2}/.exec(value)?.[0] : undefined;

function coverUrl(value: unknown, origin?: string) {
  if (typeof value !== 'string' || !value.trim()) return;
  const url = URL.parse(value, origin);
  if (url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.port &&
      !/placeholder|no[_-]?(?:image|cover)|icon_failed/i.test(url.pathname)) {
    url.protocol = 'https:';
    return url.href;
  }
}

export async function readBytes(response: Response, limit: number) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    const message = `元数据源暂不可用（HTTP ${response.status}）`;
    throw response.status >= 500 || response.status === 408 ? new AdultMetadataConnectionError(message) : new Error(message);
  }
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel();
    throw new Error('元数据响应过大');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > limit) throw new Error('元数据响应过大');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

class AdultMetadataConnectionError extends Error {}

export function isAdultMetadataConnectionError(error: unknown) {
  return error instanceof AdultMetadataConnectionError || error instanceof TypeError ||
    error instanceof Error && error.name === 'TimeoutError';
}

function jav321Slug(value: unknown) {
  if (typeof value !== 'string') return;
  const url = URL.parse(value, FILM_ORIGIN);
  return url?.origin === FILM_ORIGIN ? /^\/video\/([a-z0-9-]{3,45})\/?$/i.exec(url.pathname)?.[1].toLowerCase() : undefined;
}

// Adapted from OpenAver's JAV321 metadata scraper (MIT), with a page-verified identifier.
export function parseJav321Metadata(html: string, pathId?: string): AdultMetadataCandidate | undefined {
  const $ = load(html);
  const heading = $('.panel h3').first();
  if (!heading.length) return;
  const root = heading.closest('.panel');
  const labels = new Map<string, string>();
  for (const label of root.find('.col-md-9 b').toArray()) {
    const segments: string[] = [];
    for (let cursor = label.next; cursor && !('name' in cursor && ['b', 'br'].includes(cursor.name)); cursor = cursor.next) {
      segments.push($(cursor).text());
    }
    labels.set($(label).text().trim().replace(/[:：]$/, ''), segments.join(' ').replace(/^\s*[:：]\s*/, '').trim());
  }
  const number = movieNumber(labels.get('品番') ?? labels.get('番號') ?? heading.find('small').text());
  const slug = pathId ?? jav321Slug($('link[rel=canonical]').attr('href')) ?? number;
  if (!number || !slug || (movieNumber(slug) && movieNumber(slug) !== number)) return;
  heading.find('small').remove();
  const title = shortText(heading.text());
  if (!title) return;
  const date = releaseDate(labels.get('配信開始日') ?? labels.get('発売日') ?? labels.get('發行日期'));
  const duration = /\d{1,3}/.exec(labels.get('収録時間') ?? '')?.[0];
  const synopsis = root.find('.panel-body .row .col-md-12').toArray()
    .map(node => plainSynopsis($(node).html())).find(Boolean);
  const cover = coverUrl(root.find('.col-md-3 img').first().attr('src'), FILM_ORIGIN);
  const cast = root.find('a[href*="/star/"]').map((_, node) => $(node).text()).get();
  return {
    id: 'jav321:' + slug, provider: 'jav321', number, title, synopsis,
    cover: cover?.replace(/\/pt\//, '/pl/').replace(/ps\.jpg(?=($|\?))/, 'pl.jpg'),
    date, year: catalogYear(date),
    duration: duration && Number(duration) ? `${Number(duration)} 分钟` : undefined,
    studio: shortText(labels.get('メーカー')),
    cast: texts(cast.length ? cast : (labels.get('出演者') ?? '').split(/[、,，／/]/)),
    tags: texts(root.find('a[href*="/genre/"]').map((_, node) => $(node).text()).get()),
  };
}

let nextFilmRequest = 0;
let javDbRequestTail = Promise.resolve();
let javDbLastRequestEnd = -Infinity;
const javDbCooldowns = new Map<string, { until: number; login?: boolean }>();

async function filmPage(route: string, signal: AbortSignal, terms?: string) {
  const start = Math.max(Date.now(), nextFilmRequest);
  if (start - Date.now() > 11_000) throw new Error('影片资料源忙，请稍后重试');
  nextFilmRequest = start + 500;
  if (start > Date.now()) await delay(start - Date.now(), undefined, { signal });
  const response = await fetchUpstream(FILM_ORIGIN + route, {
    method: terms ? 'POST' : 'GET',
    body: terms ? new URLSearchParams({ sn: terms }) : undefined,
    redirect: 'manual',
    signal, timeoutMs: 9500,
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36', Accept: 'text/html' },
    headersForUrl: (url, headers) => {
      if (new URL(url).origin !== FILM_ORIGIN) throw new Error('影片元数据跳转地址无效');
      return headers;
    },
  });
  if (response.status === 404) { await response.body?.cancel(); return ''; }
  return (await readBytes(response, FILM_LIMIT)).toString('utf8');
}

export function parseFilmTitleResults(html: string) {
  const $ = load(html);
  const results = new Map<string, { number: string; title: string; date?: string }>();
  for (const card of $('a.box[href^="/v/"]').toArray()) {
    const heading = $(card).find('.video-title').first();
    const number = movieNumber(heading.find('strong').first().text());
    heading.find('strong').remove();
    const title = shortText(heading.text()) || shortText($(card).attr('title'));
    if (number && title && !results.has(number)) {
      results.set(number, { number, title, date: releaseDate($(card).find('.meta').text().trim()) });
    }
  }
  return [...results.values()];
}

async function withJavDbSlot<T>(signal: AbortSignal, ensureAvailable: () => void, request: () => Promise<T>) {
  signal.throwIfAborted();
  const job = javDbRequestTail.then(async () => {
    signal.throwIfAborted();
    ensureAvailable();
    const wait = Math.ceil(javDbLastRequestEnd + JAVDB_REQUEST_GAP_MS - performance.now());
    if (wait > 0) await delay(wait, undefined, { signal });
    signal.throwIfAborted();
    ensureAvailable();
    try {
      return await request();
    } finally {
      javDbLastRequestEnd = performance.now();
    }
  });
  // A cancelled caller can return immediately while the slot stays held until the request settles.
  javDbRequestTail = job.then(() => {}, () => {});
  const { promise, reject } = Promise.withResolvers<never>();
  const abort = () => reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await Promise.race([job, promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function javDbPage(route: string, signal: AbortSignal, native: boolean, cacheKey: string, limit = FILM_LIMIT) {
  const now = Date.now();
  for (const [key, value] of javDbCooldowns) if (value.until <= now) javDbCooldowns.delete(key);
  const ensureAvailable = () => {
    const cooldown = javDbCooldowns.get(cacheKey);
    if (!cooldown || cooldown.until <= Date.now()) return;
    if (cooldown.login) throw new JavDbLoginRequiredError('请登录 JavDB');
    throw new JavDbRateLimitError(cooldown.until);
  };
  ensureAvailable();
  const url = new URL(route, JAVDB_ORIGIN);
  return withJavDbSlot(signal, ensureAvailable, () => withJavDbRequest(native, signal, async session => {
    const response = await fetchUpstream(url.href, {
      timeoutMs: 6500, signal,
      headers: { Accept: 'text/html' },
      headersForUrl: (target, headers) => {
        const destination = new URL(target);
        if (destination.origin === JAVDB_ORIGIN && destination.pathname === '/login') {
          throw new JavDbLoginRequiredError('请登录 JavDB');
        }
        if (destination.origin !== JAVDB_ORIGIN || destination.pathname !== url.pathname) {
          const until = Date.now() + JAVDB_BACKOFF_MS;
          javDbCooldowns.set(cacheKey, { until });
          throw new JavDbRateLimitError(until);
        }
        if ([...url.searchParams].some(([key, value]) => destination.searchParams.get(key) !== value)) {
          throw new Error('JavDB 请求参数发生跳转');
        }
        return session?.headers(target, headers) ?? headers;
      },
      onResponse: (target, upstream) => session?.capture(target, upstream),
    });
    if (response.status === 401) {
      await response.body?.cancel();
      throw new JavDbLoginRequiredError('请登录 JavDB');
    }
    if ([403, 429].includes(response.status)) {
      await response.body?.cancel();
      const now = Date.now();
      const retryAfter = response.headers.get('retry-after')?.trim() ?? '';
      const requested = /^\d+$/.test(retryAfter) ? now + Number(retryAfter) * 1000 : Date.parse(retryAfter);
      const until = Math.max(now + JAVDB_BACKOFF_MS, Number.isFinite(requested) ? requested : 0);
      javDbCooldowns.set(cacheKey, { until });
      throw new JavDbRateLimitError(until, response.status);
    }
    const html = (await readBytes(response, limit)).toString('utf8');
    if (/<form\b[^>]*action=["']\/auth\/signin["']/i.test(html)) throw new JavDbLoginRequiredError('请登录 JavDB');
    return html;
  }).catch(error => {
    if (error instanceof JavDbLoginRequiredError) javDbCooldowns.set(cacheKey, { until: Date.now() + JAVDB_BACKOFF_MS, login: true });
    throw error;
  }));
}

export function readJavDbRankingPage(query: URLSearchParams, signal: AbortSignal, native: boolean) {
  return javDbPage('/rankings/movies?' + query, signal, native, javDbCacheKey(native), 4 * 1024 * 1024);
}

export function readJavDbAnimeCatalog(signal: AbortSignal, native: boolean, page = 1) {
  return javDbPage('/tags/anime?c10=1&page=' + page, signal, native, javDbCacheKey(native), 4 * 1024 * 1024);
}

function javDbAccess(native: boolean) {
  const cacheKey = javDbCacheKey(native);
  const page = (route: string, signal: AbortSignal) => javDbPage(route, signal, native, cacheKey);
  return { cacheKey, page, search: (terms: string, signal: AbortSignal) =>
    page('/search?' + new URLSearchParams({ q: terms, f: 'all' }), signal) };
}

type JavDbAccess = ReturnType<typeof javDbAccess>;

const javDbNumber = (value: string) => movieNumber(movieNumberQuery(value.trim()));

type FilmTags = { tags: string[]; javDbTagKeys?: string[] };

async function readJavDbFilm(number: string, signal: AbortSignal, javDb: JavDbAccess): Promise<FilmTags & { matched?: AdultMetadataCandidate }> {
  const search = load(await javDb.search(movieNumberQuery(number), signal));
  const paths = new Set<string>();
  for (const card of search('a.box[href^="/v/"]').toArray()) {
    const href = search(card).attr('href') ?? '';
    if (/^\/v\/[a-z0-9_-]{3,32}$/i.test(href) && javDbNumber(search(card).find('.video-title strong').first().text()) === number) {
      paths.add(href);
    }
  }
  if (!paths.size && !search('.movie-list, .empty-message').length) throw new Error('JavDB 未返回影片列表');
  const [path] = paths;
  if (paths.size !== 1) return { tags: [] };
  return readJavDbDetail(path, number, signal, javDb);
}

async function readJavDbDetail(path: string, number: string | undefined, signal: AbortSignal, javDb: JavDbAccess,
  anime: 'verified-list' | 'verify-detail' | undefined = undefined): Promise<FilmTags & { matched?: AdultMetadataCandidate }> {
  const detail = load(await javDb.page(path, signal));
  const blocks = detail('.panel-block').toArray();
  const label = (node: typeof blocks[number]) => detail(node).find('strong').first().text().trim().replace(/[:：]$/, '');
  const field = (names: RegExp) => {
    const block = blocks.find(node => names.test(label(node)));
    return detail(block ? [block] : []).find('.value').first();
  };
  const actual = javDbNumber(field(/^(?:番號|番号|識別碼|识别码|品番|ID)$/i).text());
  if (!actual && !anime) throw new Error('JavDB 未返回可核对的影片详情');
  if (number && actual !== number) return { tags: [] };
  if (anime === 'verify-detail') {
    const type = field(/^(?:類型|类型|類別|类别|Type)$/i).text().trim();
    if (!detail('.panel-block a[href^="/tags/anime"], .video-meta-panel a[href*="/tags/anime"]').length &&
        !/^(?:動畫|动画|動漫|动漫|Anime)$/i.test(type)) return { tags: [] };
  }
  const links = field(/^(?:類別|类别|標籤|标签|Tags?|Genres?)$/i).find('a').slice(0, 30).toArray();
  const matches = links.map(node => javDbTagFromLink(detail(node).attr('href')));
  const tags = texts(links.map((node, index) => matches[index]?.label ?? detail(node).text()));
  const keys = [...new Set(matches.flatMap(match => match ? [match.key] : []))];
  const result: FilmTags = { tags, ...(keys.length && { javDbTagKeys: keys }) };
  const title = shortText(detail('h2.title .current-title, h2.title .origin-title').first().text());
  if (!title) return result;
  const date = releaseDate(field(/^(?:日期|發行日期|发行日期|Release Date)$/i).text().trim());
  const runtime = field(/^(?:時長|时长|Duration|Runtime)$/i).text().trim();
  const hours = /([0-9]+)\s*(?:小時|小时|時間|hours?\b|h\b)/i.exec(runtime);
  const minutes = hours ? Number(hours[1]) * 60 + Number(/(\d+)\s*(?:分|min)/i.exec(runtime)?.[1] ?? 0)
    : Number(/\d{1,4}/.exec(runtime)?.[0]);
  const score = Number(field(/^(?:評分|评分|Score|Rating)$/i).text().trim().match(/^(\d+(?:\.\d+)?)/)?.[1]);
  const episodes = positive(Number(field(/^(?:集數|集数|Episodes)$/i).text().trim().match(/^\d+/)?.[0]));
  const synopsis = plainSynopsis(field(/^(?:簡介|简介|劇情|剧情|Synopsis)$/i).html());
  const cover = coverUrl(detail('img.video-cover, .video-cover img').first().attr('src') ||
    detail('meta[property="og:image"]').attr('content'), JAVDB_ORIGIN);
  return { ...result, matched: {
    id: 'javdb:' + path.slice(3), provider: 'javdb', number: actual, title, date, year: catalogYear(date), cover, synopsis,
    aliases: texts(detail('h2.title .current-title, h2.title .origin-title').map((_, node) => detail(node).text().trim())
      .get().filter(value => value !== title)),
    studio: shortText(field(/^(?:片商|製作商|制作商|Studio|Maker)$/i).text()),
    series: shortText(field(/^(?:系列|Series)$/i).text()),
    score: score > 0 && score <= 10 ? score : undefined,
    episodes,
    duration: minutes > 0 ? minutes + ' 分钟' : undefined,
    cast: texts(field(/^(?:演員|演员|Actors?)$/i).find('a').map((_, node) => detail(node).text()).get()),
    ...result, tagSource: tags.length ? 'JavDB' : undefined,
  } };
}

async function findJavDbFilmTags(number: string, signal: AbortSignal, javDb: JavDbAccess): Promise<FilmTags> {
  const key = 'h-javdb-tags:' + javDb.cacheKey + ':' + number;
  const cached = getAdultProviderCache<FilmTags>('movie', key);
  if (cached) return cached;
  const { tags, javDbTagKeys } = await readJavDbFilm(number, signal, javDb);
  const result = { tags, ...(javDbTagKeys && { javDbTagKeys }) };
  setAdultProviderCache('movie', key, result, FILM_QUERY_TTL, signal);
  return result;
}

async function filmByTitle(terms: string, auto: boolean, signal: AbortSignal, javDb: JavDbAccess) {
  // The public title search supplies candidate identifiers that JAV321 independently verifies.
  const rows = parseFilmTitleResults(await javDb.search(terms, signal));
  const keys = metadataTitleKeys(terms);
  const possible = rows.filter(row => metadataTitleKeys(row.title).some(title =>
    keys.some(key => title === key || (key.length >= 8 && title.startsWith(key)))));
  if (auto && possible.length > 4) return [];
  const results: AdultMetadataCandidate[] = [];
  const shortlist = possible.length || auto ? possible : rows.slice(0, 3);
  let failed: unknown;
  for (const row of shortlist.slice(0, 4)) {
    const result = await filmPage('/search', signal, movieNumberQuery(row.number))
      .then(html => parseJav321Metadata(html)).catch(error => {
        signal.throwIfAborted();
        failed = error;
        return undefined;
      });
    if (result?.number === row.number && (!row.date || !result.date || row.date === result.date)) {
      results.push({ ...result, aliases: row.title !== result.title ? [row.title] : undefined });
    }
  }
  if (failed && (auto || !results.length)) throw failed;
  return results;
}

async function searchFilm(terms: string, signal: AbortSignal, auto: boolean, javDb: JavDbAccess, number?: string) {
  const key = JSON.stringify(['h-jav321', terms, auto, number, number ? '' : javDb.cacheKey]);
  const cached = getAdultProviderCache<AdultMetadataCandidate[]>('movie', key);
  if (cached) return cached;
  let titleSearchFailed: unknown;
  if (!number) {
    try {
      const results = await filmByTitle(terms, auto, signal, javDb);
      if (results.length) {
        setAdultProviderCache('movie', key, results, FILM_QUERY_TTL, signal);
        return results;
      }
    } catch (error) {
      signal.throwIfAborted();
      titleSearchFailed = error;
    }
  }
  let html: string;
  try {
    html = await filmPage('/search', signal, terms);
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof TypeError || error instanceof Error && error.name === 'TimeoutError')) throw error;
    const ordinaryNumber = /^([a-z]{2,12})-(\d{1,5})$/i.exec(number ?? '');
    if (!ordinaryNumber) throw error;
    // The public search redirect normally lands at the distributor's padded catalogue ID.
    const slug = ordinaryNumber[1].toLowerCase() + ordinaryNumber[2].padStart(5, '0');
    const detail = await filmPage('/video/' + slug, signal).catch(() => { throw error; });
    const result = parseJav321Metadata(detail, slug);
    if (!result || result.number !== number) throw error;
    setAdultProviderCache('movie', key, [result], FILM_QUERY_TTL, signal);
    return [result];
  }
  const direct = parseJav321Metadata(html);
  if (direct) {
    setAdultProviderCache('movie', key, [direct], FILM_QUERY_TTL, signal);
    return [direct];
  }
  const $ = load(html);
  const links = new Set<string>();
  for (const link of $('.row .item a[href*="/video/"], .row a[href*="/video/"]').toArray()) {
    const slug = jav321Slug($(link).attr('href'));
    if (slug) links.add(slug);
  }
  const exact = number ? [...links].filter(slug => movieNumber(slug) === number) : [...links];
  // A truncated list cannot establish that an automatic match is unique.
  if (auto && exact.length > 4) return [];
  const results: AdultMetadataCandidate[] = [];
  for (const slug of exact.slice(0, auto ? 4 : 6)) {
    const result = parseJav321Metadata(await filmPage('/video/' + slug, signal), slug);
    if (result) results.push(result);
  }
  if (!results.length && titleSearchFailed) throw titleSearchFailed;
  setAdultProviderCache('movie', key, results, FILM_QUERY_TTL, signal);
  return results;
}

const animeIndexFile = () => path.join(process.env.LIBRETV_METADATA_DIR || path.join(os.homedir(), '.cache', 'libretv', 'metadata'),
  'catalog', 'anime-offline.jsonl.zst');

export async function adultProviderStorage(section: AdultMediaSection) {
  const index = section === 'anime' ? (await stat(animeIndexFile()).catch(() => undefined))?.size ?? 0 : 0;
  return { cacheBytes: metadataCacheBytes(section), indexBytes: index };
}

export async function clearAdultProviderStorage(section: AdultMediaSection) {
  resetAdultProviderCache(section);
  if (section !== 'anime') return;
  const file = animeIndexFile();
  const dir = path.dirname(file);
  const temporary = await readdir(dir).catch(() => []);
  await Promise.all([rm(file, { force: true }), ...temporary
    .filter(name => /^anime-offline\.jsonl\.zst\.\d+\.tmp$/.test(name))
    .map(name => rm(path.join(dir, name), { force: true }))]);
}

async function replacementMetadata(input: AdultMetadataReplaceRequest, signal: AbortSignal, javDb: JavDbAccess) {
  if (input.provider === 'javdb') return (await readJavDbFilm(input.number, signal, javDb)).matched;
  const candidates = await searchFilm(movieNumberQuery(input.number), signal, true, javDb, input.number);
  return candidates.find(candidate => candidate.number === input.number);
}

async function findJavDbAnime(input: Extract<AdultMetadataRequest, { mode: 'auto' | 'manual' }>,
  signal: AbortSignal, javDb: JavDbAccess) {
  const number = input.mode === 'auto' ? input.number : movieNumber(input.title);
  const original = movieTitleWithoutNumber(input.title, number);
  const alias = input.mode === 'auto' ? input.alias : undefined;
  const names = new Set([original, alias ?? ''].flatMap(metadataTitleKeys));
  const terms = number ? [movieNumberQuery(number)] : [...new Set([
    ...titleVariants(alias || original).reverse(), ...titleVariants(original),
  ])].slice(0, 2);
  const key = JSON.stringify(['javdb-anime', javDb.cacheKey, input]);
  const cached = getAdultProviderCache<AdultMetadataCandidate[]>('anime', key);
  if (cached) return cached;
  const paths = new Map<string, string | undefined>();
  for (const query of terms) {
    const $ = load(await javDb.search(query, signal));
    if (!$('.movie-list, .empty-message').length) throw new Error('JavDB 未返回动漫列表');
    for (const card of $('a.box[href^="/v/"]').toArray()) {
      const anchor = $(card);
      const path = anchor.attr('href') ?? '';
      if (!/^\/v\/[a-z0-9_-]{3,32}$/i.test(path)) continue;
      const heading = anchor.find('.video-title').first();
      const code = javDbNumber(heading.find('strong').first().text());
      heading.find('strong').remove();
      const title = heading.text().trim();
      const exact = metadataTitleKeys(title).some(name => names.has(name));
      if (number ? number === code : exact || input.mode === 'manual') paths.set(path, code);
    }
    if (paths.size) break;
  }
  if (input.mode === 'auto' && paths.size > 4) return [];
  const results: AdultMetadataCandidate[] = [];
  for (const [path, code] of [...paths].slice(0, 4)) {
    const detail = (await readJavDbDetail(path, code, signal, javDb, 'verify-detail')).matched;
    if (detail) results.push(detail);
  }
  setAdultProviderCache('anime', key, results, FILM_QUERY_TTL, signal);
  return results;
}

export async function lookupAdultMetadata(input: AdultMetadataRequest, signal: AbortSignal, nativeJavDb = false,
  chain: 'web' | 'app' = 'web'): Promise<AdultMetadataResult> {
  const javDb = javDbAccess(nativeJavDb);
  if (chain === 'app' && input.section === 'anime') {
    return appLookupAnime(input, signal).catch(error => {
      signal.throwIfAborted();
      if (error instanceof JavDbAppAuthError) throw new JavDbLoginRequiredError('APP-API 需要登录');
      throw error;
    });
  }
  // APP-API 链路：只走 APP-API。查不到就是未匹配，不回退网页 Cookie。
  if (chain === 'app' && input.mode === 'auto' && input.section === 'movie') {
    const number = resolveMovieNumber(input.number, input.title, input.alias);
    if (!number) return { candidates: [] };
    const matched = await appLookupFilm(number, signal).catch(error => {
      signal.throwIfAborted();
      if (error instanceof JavDbAppAuthError) throw new JavDbLoginRequiredError('APP-API 需要登录');
      throw error;
    });
    signal.throwIfAborted();
    return matched ? { candidates: [], matched } : { candidates: [] };
  }
  if (chain === 'app' && input.mode === 'tags') {
    const number = resolveMovieNumber(input.number);
    if (!number) return { candidates: [], tags: [] };
    const candidate = await appLookupFilm(number, signal).catch(error => {
      signal.throwIfAborted();
      if (error instanceof JavDbAppAuthError) throw new JavDbLoginRequiredError('APP-API 需要登录');
      throw error;
    });
    signal.throwIfAborted();
    return { candidates: [], tags: candidate?.tags ?? [] };
  }
  if (input.mode === 'replace') return { candidates: [], matched: await replacementMetadata(input, signal, javDb) };
  if (input.mode === 'tags') return { candidates: [], ...await findJavDbFilmTags(input.number, signal, javDb) };
  if (input.section === 'anime') {
    if (!nativeJavDb || !(await manageJavDbSession('status', undefined, signal)).hasSession) {
      throw new JavDbLoginRequiredError('请登录 JavDB');
    }
    const candidates = await findJavDbAnime(input, signal, javDb);
    return input.mode === 'manual' ? { candidates } : { candidates: [], matched: pickAdultMetadata(candidates.filter(candidate =>
      (!input.year || !candidate.year || input.year === candidate.year)
      && (!input.episodes || !candidate.episodes || input.episodes === candidate.episodes)), input) };
  }
  if (input.mode === 'auto') {
    const number = resolveMovieNumber(input.number, input.title, input.alias);
    if (!number) return { candidates: [] };
    if (!nativeJavDb || !(await manageJavDbSession('status', undefined, signal)).hasSession) {
      throw new JavDbLoginRequiredError('请登录 JavDB');
    }
    const { matched } = await readJavDbFilm(number, signal, javDb);
    return { candidates: [], matched };
  }

  const number = movieNumber(input.title);
  const title = movieTitleWithoutNumber(input.title, number);
  const numberQueries = number ? [...new Set([movieNumberQuery(number), number])] : [];
  const queries = [...numberQueries.map(terms => ({ terms, identifier: number })),
    ...titleVariants(title).slice(0, 4).map(terms => ({ terms, identifier: undefined }))];
  const found = new Map<string, AdultMetadataCandidate>();
  let failedLookup: unknown;
  for (const query of queries) {
    signal.throwIfAborted();
    const candidates = await searchFilm(query.terms, signal, false, javDb, query.identifier).catch(error => {
      signal.throwIfAborted();
      failedLookup = error;
      return [];
    });
    for (const candidate of candidates) found.set(candidate.id, candidate);
    if (found.size >= 8 || (number && candidates.some(candidate => candidate.number === number)) ||
        pickAdultMetadata(candidates, { title, number })) break;
  }
  const candidates = [...found.values()];
  if (!candidates.length && failedLookup) throw failedLookup;
  return { candidates: (number ? candidates.filter(candidate => candidate.number === number) : candidates).slice(0, 8) };
}

export async function lookupRankDisplayMetadata(number: string | undefined, sourcePath: string | undefined,
  signal: AbortSignal, nativeJavDb: boolean, section: AdultMediaSection = 'movie', chain: 'web' | 'app' = 'web') {
  if (chain === 'app') {
    if (!number) return undefined;
    return appLookupFilm(number, signal).catch(error => {
      signal.throwIfAborted();
      if (error instanceof JavDbAppAuthError) throw new JavDbLoginRequiredError('APP-API 需要登录');
      throw error;
    });
  }
  const access = javDbAccess(nativeJavDb);
  const key = JSON.stringify(['javdb-rank', access.cacheKey, number, sourcePath]);
  const cached = getAdultProviderCache<AdultMetadataCandidate>(section, key);
  if (cached) return cached;
  const read = sourcePath && /^\/v\/[a-z0-9_-]{3,32}$/i.test(sourcePath)
    ? readJavDbDetail(sourcePath, number, signal, access, section === 'anime' ? 'verified-list' : undefined)
    : number ? readJavDbFilm(number, signal, access) : undefined;
  const primary = await read?.then(result => result.matched).catch(error => {
    if (error instanceof JavDbRateLimitError || error instanceof JavDbLoginRequiredError || isAdultMetadataConnectionError(error)) throw error;
    return undefined;
  });
  signal.throwIfAborted();
  const backup = section === 'movie' && number && (!primary || !primary.cover)
    ? await searchFilm(movieNumberQuery(number), signal, true, access, number)
      .then(rows => rows.find(row => row.number === number)).catch(() => undefined)
    : undefined;
  signal.throwIfAborted();
  const result = primary ? { ...primary, cover: primary.cover ?? backup?.cover } : backup;
  if (result) setAdultProviderCache(section, key, result, FILM_QUERY_TTL, signal);
  return result;
}
