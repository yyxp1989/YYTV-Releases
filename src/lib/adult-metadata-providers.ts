import { load } from 'cheerio/slim';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createInterface } from 'node:readline';
import { createZstdDecompress } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import { fetchUpstream, getCache, setCache } from './fetch-utils';
import { catalogYear } from './catalog';
import { plainSynopsis } from './synopsis';
import { animeMainTitleKey, fuzzyAnimeTitleScore, metadataAgrees, metadataTitleKeys, pickAdultMetadata, pickAnimeMainTitle, titleVariants } from './adult-metadata-match';
import { movieNumber, movieNumberQuery, movieTitleWithoutNumber, resolveMovieNumber } from './adult-movie-number';
import { javDbTagFromLink } from './javdb-tag-directory';
import type { AdultMetadataCandidate, AdultMetadataReplaceRequest, AdultMetadataRequest, AdultMetadataResult } from './adult-metadata';

const FILM_ORIGIN = 'https://www.jav321.com';
const JAVDB_ORIGIN = 'https://javdb.com';
const ANIME_INDEX = 'https://github.com/manami-project/anime-offline-database/releases/latest/download/anime-offline-database.jsonl.zst';
const ANIME_TTL = 7 * 24 * 60 * 60_000;
const ANIME_LIMIT = 12 * 1024 * 1024;
const FILM_LIMIT = 1024 * 1024;
const FILM_QUERY_TTL = 12 * 60_000;
const JAVDB_BACKOFF_MS = 5 * 60_000;

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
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

async function readBytes(response: Response, limit: number) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`元数据源暂不可用（HTTP ${response.status}）`);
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
let nextJavDbRequest = 0;
let javDbRetryAt = 0;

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

async function javDbPage(route: string, signal: AbortSignal) {
  const now = Date.now();
  const start = Math.max(now, nextJavDbRequest);
  if (javDbRetryAt > now || start - now > 10_000) throw new Error('JavDB 暂不可用');
  nextJavDbRequest = start + 1000;
  if (start > now) await delay(start - now, undefined, { signal });
  if (javDbRetryAt > Date.now()) throw new Error('JavDB 暂不可用');
  const url = new URL(route, JAVDB_ORIGIN);
  const response = await fetchUpstream(url.href, {
    timeoutMs: 6500, signal,
    headers: { Accept: 'text/html' },
    headersForUrl: (target, headers) => {
      const destination = new URL(target);
      if (destination.origin !== JAVDB_ORIGIN || destination.pathname !== url.pathname) {
        javDbRetryAt = Date.now() + JAVDB_BACKOFF_MS;
        throw new Error('JavDB 跳转到其他页面');
      }
      return headers;
    },
  });
  if ([401, 403, 429].includes(response.status)) javDbRetryAt = Date.now() + JAVDB_BACKOFF_MS;
  return (await readBytes(response, FILM_LIMIT)).toString('utf8');
}

const javDbSearch = (terms: string, signal: AbortSignal) =>
  javDbPage('/search?' + new URLSearchParams({ q: terms, f: 'all' }), signal);

const javDbNumber = (value: string) => movieNumber(movieNumberQuery(value.trim()));

type FilmTags = { tags: string[]; javDbTagKeys?: string[] };

async function readJavDbFilm(number: string, signal: AbortSignal): Promise<FilmTags & { matched?: AdultMetadataCandidate }> {
  const search = load(await javDbSearch(movieNumberQuery(number), signal));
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
  const detail = load(await javDbPage(path, signal));
  const blocks = detail('.panel-block').toArray();
  const label = (node: typeof blocks[number]) => detail(node).find('strong').first().text().trim().replace(/[:：]$/, '');
  const field = (names: RegExp) => {
    const block = blocks.find(node => names.test(label(node)));
    return detail(block ? [block] : []).find('.value').first();
  };
  const actual = javDbNumber(field(/^(?:番號|番号|識別碼|识别码|品番|ID)$/i).text());
  if (!actual) throw new Error('JavDB 未返回可核对的影片详情');
  if (actual !== number) return { tags: [] };
  const links = field(/^(?:類別|类别|標籤|标签|Tags?|Genres?)$/i).find('a').slice(0, 30).toArray();
  const matches = links.map(node => javDbTagFromLink(detail(node).attr('href')));
  const tags = texts(links.map((node, index) => matches[index]?.label ?? detail(node).text()));
  const keys = [...new Set(matches.flatMap(match => match ? [match.key] : []))];
  const result: FilmTags = { tags, ...(keys.length && { javDbTagKeys: keys }) };
  const title = shortText(detail('h2.title .current-title').first().text());
  if (!title) return result;
  const date = releaseDate(field(/^(?:日期|發行日期|发行日期|Release Date)$/i).text().trim());
  const minutes = Number(/\d{1,4}/.exec(field(/^(?:時長|时长|Duration|Runtime)$/i).text())?.[0]);
  const synopsis = plainSynopsis(field(/^(?:簡介|简介|劇情|剧情|Synopsis)$/i).html());
  const cover = coverUrl(detail('img.video-cover, .video-cover img').first().attr('src') ||
    detail('meta[property="og:image"]').attr('content'), JAVDB_ORIGIN);
  return { ...result, matched: {
    id: 'javdb:' + path.slice(3), provider: 'javdb', number, title, date, year: catalogYear(date), cover, synopsis,
    studio: shortText(field(/^(?:片商|製作商|制作商|Studio|Maker)$/i).text()),
    duration: minutes > 0 ? minutes + ' 分钟' : undefined,
    cast: texts(field(/^(?:演員|演员|Actors?)$/i).find('a').map((_, node) => detail(node).text()).get()),
    ...result, tagSource: tags.length ? 'JavDB' : undefined,
  } };
}

async function findJavDbFilmTags(number: string, signal: AbortSignal): Promise<FilmTags> {
  const key = 'h-javdb-tags:' + number;
  const cached = getCache<FilmTags>(key);
  if (cached) return cached;
  const { tags, javDbTagKeys } = await readJavDbFilm(number, signal);
  const result = { tags, ...(javDbTagKeys && { javDbTagKeys }) };
  setCache(key, result, FILM_QUERY_TTL);
  return result;
}

async function filmByTitle(terms: string, auto: boolean, signal: AbortSignal) {
  // The public title search supplies candidate identifiers that JAV321 independently verifies.
  const rows = parseFilmTitleResults(await javDbSearch(terms, signal));
  const keys = metadataTitleKeys(terms);
  const possible = rows.filter(row => metadataTitleKeys(row.title).some(title =>
    keys.some(key => title === key || (key.length >= 8 && title.startsWith(key)))));
  if (auto && possible.length > 4) return [];
  const results: AdultMetadataCandidate[] = [];
  const shortlist = possible.length || auto ? possible : rows.slice(0, 3);
  let failed = false;
  for (const row of shortlist.slice(0, 4)) {
    const result = await filmPage('/search', signal, movieNumberQuery(row.number))
      .then(html => parseJav321Metadata(html)).catch(() => {
        signal.throwIfAborted();
        failed = true;
        return undefined;
      });
    if (result?.number === row.number && (!row.date || !result.date || row.date === result.date)) {
      results.push({ ...result, aliases: row.title !== result.title ? [row.title] : undefined });
    }
  }
  if (failed && (auto || !results.length)) throw new Error('有候选片目暂未核实');
  return results;
}

async function searchFilm(terms: string, signal: AbortSignal, auto: boolean, number?: string) {
  const key = JSON.stringify(['h-jav321', terms, auto, number]);
  const cached = getCache<AdultMetadataCandidate[]>(key);
  if (cached) return cached;
  let titleSearchFailed = false;
  if (!number) {
    try {
      const results = await filmByTitle(terms, auto, signal);
      if (results.length) {
        setCache(key, results, FILM_QUERY_TTL);
        return results;
      }
    } catch {
      signal.throwIfAborted();
      titleSearchFailed = true;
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
    setCache(key, [result], FILM_QUERY_TTL);
    return [result];
  }
  const direct = parseJav321Metadata(html);
  if (direct) {
    setCache(key, [direct], FILM_QUERY_TTL);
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
  if (!results.length && titleSearchFailed) throw new Error('影片名称查询暂不可用');
  setCache(key, results, FILM_QUERY_TTL);
  return results;
}

interface AnimeEntry { candidate: AdultMetadataCandidate; keys: string[]; mainTitles: string[]; malId?: string }
let animeMemo: { entries: AnimeEntry[]; until: number } | undefined;
let animeRequest: Promise<AnimeEntry[]> | undefined;

export function offlineAnimeEntry(value: unknown) {
  const row = object(value);
  const title = shortText(row.title);
  const tags = texts(row.tags, 100);
  if (!title || !tags.some(tag => /^(?:hentai|adult audience only)$/i.test(tag))) return;
  const aliases = texts(row.synonyms, 30).filter(alias => alias !== title);
  const sources = texts(row.sources, 20);
  const malId = sources.map(url => /^https:\/\/myanimelist\.net\/anime\/(\d{1,10})\/?$/.exec(url)?.[1]).find(Boolean);
  const providerId = malId ? 'mal-' + malId : sources.map(url => URL.parse(url))
    .filter((url): url is URL => url?.protocol === 'https:' && !!url.hostname)
    .map(url => url.hostname + url.pathname).sort()[0];
  if (!providerId) return;
  const seconds = object(row.duration).unit === 'SECONDS' ? positive(object(row.duration).value) : undefined;
  const year = catalogYear(String(object(row.animeSeason).year ?? ''));
  const studio = texts(row.studios, 4).join('、') || texts(row.producers, 4).join('、') || undefined;
  const candidate: AdultMetadataCandidate = {
    id: 'anime-offline:' + providerId, provider: 'anime-offline', title, aliases, year, studio,
    cover: coverUrl(row.picture) || coverUrl(row.thumbnail), episodes: positive(row.episodes),
    duration: seconds ? `约 ${Math.max(1, Math.round(seconds / 60))} 分钟 / 集` : undefined,
    format: shortText(row.type), tags: tags.slice(0, 24),
  };
  const keys = [...new Set([title, ...aliases].flatMap(metadataTitleKeys))];
  const mainTitles = [...new Set([title, ...aliases].flatMap(value => animeMainTitleKey(value) ?? []))];
  return { candidate, keys, mainTitles, malId };
}

async function readAnimeArchive(archive: Buffer) {
  const input = Readable.from([archive]).pipe(createZstdDecompress());
  const lines = createInterface({ input, crlfDelay: Infinity });
  const rows = new Map<string, AnimeEntry>();
  let size = 0;
  try {
    for await (const line of lines) {
      size += Buffer.byteLength(line) + 1;
      if (size > 110 * 1024 * 1024 || rows.size > 10_000) throw new Error('动漫资料索引过大');
      if (!line.trim()) continue;
      const entry = offlineAnimeEntry(JSON.parse(line));
      if (entry) rows.set(entry.candidate.id, entry);
    }
  } finally {
    lines.close();
    input.destroy();
  }
  if (!rows.size) throw new Error('动漫资料索引为空');
  return [...rows.values()];
}

async function loadAnimeIndex() {
  const folder = path.join(process.env.LIBRETV_METADATA_DIR || path.join(os.homedir(), '.cache', 'libretv', 'metadata'), 'catalog');
  const file = path.join(folder, 'anime-offline.jsonl.zst');
  const before = await stat(file).catch(() => undefined);
  const saved = before?.isFile() && before.size <= ANIME_LIMIT ? await readFile(file).catch(() => undefined) : undefined;
  if (saved && before && Date.now() - before.mtimeMs < ANIME_TTL) {
    const rows = await readAnimeArchive(saved).catch(() => undefined);
    if (rows) return { entries: rows, until: before.mtimeMs + ANIME_TTL };
  }
  try {
    const response = await fetchUpstream(ANIME_INDEX, { timeoutMs: 70_000 });
    const archive = await readBytes(response, ANIME_LIMIT);
    const rows = await readAnimeArchive(archive);
    const temporary = file + '.' + process.pid + '.tmp';
    await mkdir(folder, { recursive: true, mode: 0o700 }).then(async () => {
      await writeFile(temporary, archive, { mode: 0o600 });
      await rename(temporary, file);
    }).catch(() => rm(temporary, { force: true }).catch(() => {}));
    return { entries: rows, until: Date.now() + ANIME_TTL };
  } catch (error) {
    if (saved) return { entries: await readAnimeArchive(saved), until: Date.now() + 30 * 60_000 };
    throw error;
  }
}

function animeIndex() {
  if (animeMemo && animeMemo.until > Date.now()) return Promise.resolve(animeMemo.entries);
  // All queries share the first index download, including when the initiating catalogue tab closes.
  animeRequest ??= loadAnimeIndex().then(index => (animeMemo = index).entries).finally(() => { animeRequest = undefined; });
  return animeRequest;
}

let nextAnimeDetailRequest = 0;

async function readMyAnimeList(entry: AnimeEntry, signal: AbortSignal): Promise<AdultMetadataCandidate | undefined> {
  if (!entry.malId) return;
  const wait = Math.max(0, nextAnimeDetailRequest - Date.now());
  if (wait > 1200) throw new Error('MyAnimeList 暂不可用');
  nextAnimeDetailRequest = Date.now() + wait + 750;
  if (wait) await delay(wait, undefined, { signal });
  try {
    const response = await fetchUpstream('https://myanimelist.net/anime/' + entry.malId, {
      signal, timeoutMs: 3500, headers: { Accept: 'text/html', 'User-Agent': 'Mozilla/5.0' },
    });
    const $ = load((await readBytes(response, FILM_LIMIT)).toString('utf8'));
    const canonical = URL.parse($('link[rel=canonical]').attr('href') ?? '');
    const title = shortText($('h1.title-name').first().text());
    if (canonical?.origin !== 'https://myanimelist.net' || canonical.pathname.split('/')[2] !== entry.malId ||
        !title || !metadataTitleKeys(title).some(key => entry.keys.includes(key))) return;
    const rows = $('.spaceit_pad').toArray();
    const field = (name: string) => {
      const row = rows.find(node => $(node).find('.dark_text').first().text().trim() === name + ':');
      return $(row ? [row] : []);
    };
    const value = (name: string) => shortText(field(name).text().trim().slice(name.length + 1));
    const day = /^([A-Z][a-z]{2} \d{1,2}, \d{4})/.exec(value('Aired') ?? '')?.[1];
    const timestamp = day ? Date.parse(day + ' UTC') : NaN;
    const date = Number.isFinite(timestamp) ? new Date(timestamp).toISOString().slice(0, 10) : undefined;
    const synopsis = plainSynopsis($('[itemprop=description]').first().html());
    const hours = Number(/(\d+)\s*hr/.exec(value('Duration') ?? '')?.[1] ?? 0);
    const minutes = hours * 60 + Number(/(\d+)\s*min/.exec(value('Duration') ?? '')?.[1] ?? 0);
    return { id: entry.candidate.id, provider: 'myanimelist', title, date, year: catalogYear(date), synopsis,
      synopsisProvider: synopsis ? 'MyAnimeList' : undefined, format: value('Type'), episodes: positive(Number(value('Episodes'))),
      aliases: texts([value('Japanese'), value('English')].filter(alias => alias !== title)),
      cover: coverUrl($('meta[property="og:image"]').attr('content'), canonical.origin),
      studio: shortText(field('Studios').find('a').first().text()),
      duration: minutes > 0 ? '约 ' + minutes + ' 分钟 / 集' : undefined,
      tags: texts($('[itemprop=genre]').map((_, node) => $(node).text()).get()),
    };
  } catch (error) {
    signal.throwIfAborted();
    nextAnimeDetailRequest = Math.max(nextAnimeDetailRequest, Date.now() + 60_000);
    throw error;
  }
}

async function expandAnime(entry: AnimeEntry, signal: AbortSignal) {
  const candidate = entry.candidate;
  if (!entry.malId) return candidate;
  const key = 'h-anime-detail:' + entry.malId;
  const cached = getCache<AdultMetadataCandidate>(key);
  if (cached) return cached;
  const details = await readMyAnimeList(entry, signal).catch(() => {
    signal.throwIfAborted();
    return undefined;
  });
  if (!details) return candidate;
  const result = { ...candidate, date: details.date, year: details.year || candidate.year,
    synopsis: details.synopsis, synopsisProvider: details.synopsisProvider };
  setCache(key, result, FILM_QUERY_TTL);
  return result;
}

async function replacementMetadata(input: AdultMetadataReplaceRequest, signal: AbortSignal): Promise<AdultMetadataCandidate | undefined> {
  if (input.section === 'movie') {
    if (input.provider === 'javdb') return (await readJavDbFilm(input.number, signal)).matched;
    const candidates = await searchFilm(movieNumberQuery(input.number), signal, true, input.number);
    return candidates.find(candidate => candidate.number === input.number);
  }
  const entry = (await animeIndex()).find(item => item.candidate.id === input.id);
  signal.throwIfAborted();
  if (!entry) return;
  return input.provider === 'anime-offline' ? entry.candidate : readMyAnimeList(entry, signal);
}

export async function lookupAdultMetadata(input: AdultMetadataRequest, signal: AbortSignal): Promise<AdultMetadataResult> {
  if (input.mode === 'replace') return { candidates: [], matched: await replacementMetadata(input, signal) };
  if (input.mode === 'tags') return { candidates: [], ...await findJavDbFilmTags(input.number, signal) };
  if (input.section === 'anime') {
    const index = await animeIndex();
    signal.throwIfAborted();
    if (input.mode === 'expand') {
      const entry = index.find(item => item.candidate.id === input.id);
      return { candidates: entry ? [await expandAnime(entry, signal)] : [] };
    }
    const rawKeys = new Set(metadataTitleKeys(input.title));
    if (input.mode === 'auto' && input.alias) for (const key of metadataTitleKeys(input.alias)) rawKeys.add(key);
    const keys = [...rawKeys];
    const exact = index.filter(item => item.keys.some(key => rawKeys.has(key)));
    if (input.mode === 'auto') {
      let entry: AnimeEntry | undefined;
      if (exact.length) {
        const matched = pickAdultMetadata(exact.map(item => item.candidate), input);
        entry = exact.find(item => item.candidate.id === matched?.id);
      } else {
        const near = index.filter(item => metadataAgrees(item.candidate, input) && fuzzyAnimeTitleScore(keys, item.keys) === 2);
        if (near.length === 1) [entry] = near;
        else if (!near.length) entry = pickAnimeMainTitle(index, input);
      }
      return { candidates: [], matched: entry ? await expandAnime(entry, signal) : undefined };
    }
    const mainTitle = animeMainTitleKey(input.title);
    const results = exact.length ? exact : index.map(item => ({ item,
      score: mainTitle && item.mainTitles.includes(mainTitle) ? 3 : fuzzyAnimeTitleScore(keys, item.keys) }))
      .filter(value => value.score > 0).sort((a, b) => b.score - a.score).map(value => value.item);
    return { candidates: results.slice(0, 8).map(item => item.candidate) };
  }

  const number = input.mode === 'auto'
    ? resolveMovieNumber(input.number, input.title, input.alias)
    : movieNumber(input.title);
  if (input.mode === 'auto' && !number) return { candidates: [] };
  const identity = { ...input, number, title: movieTitleWithoutNumber(input.title, number),
    alias: input.mode === 'auto' && input.alias ? movieTitleWithoutNumber(input.alias, number) : undefined };
  const numberQueries = number ? [...new Set([movieNumberQuery(number), number])] : [];
  const titleQueries = [...new Set([identity.title, identity.alias ?? ''].flatMap(titleVariants))].slice(0, 4);
  const queries = [...numberQueries.map(terms => ({ terms, identifier: number })),
    ...titleQueries.map(terms => ({ terms, identifier: undefined }))];
  const found = new Map<string, AdultMetadataCandidate>();
  let failedLookup = false;
  for (const query of queries) {
    signal.throwIfAborted();
    const candidates = await searchFilm(query.terms, signal, input.mode === 'auto', query.identifier).catch(() => {
      signal.throwIfAborted();
      failedLookup = true;
      return [];
    });
    for (const candidate of candidates) found.set(candidate.id, candidate);
    if ((input.mode === 'manual' && number && candidates.some(candidate => candidate.number === number)) ||
        found.size >= 8 || pickAdultMetadata(candidates, identity)) break;
  }
  const candidates = [...found.values()];
  if (!candidates.length && failedLookup) throw new Error('影片资料源暂不可用');
  return input.mode === 'manual' ? { candidates: (number ? candidates.filter(candidate => candidate.number === number) : candidates).slice(0, 8) } :
    { candidates: [], matched: pickAdultMetadata(candidates, identity) };
}
