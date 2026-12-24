import { defaultAnime, rankAnime } from './anime-recommendations';
import { mergeServerRecommendations } from './recommend-merge';
import { fetchSharedUpstream } from './native-upstream';
import { localCalendarDate, premiereMonth } from './premiere-calendar';
import { fetchUpstream, getCache, setCache } from './fetch-utils';
import { bangumiDateRange, BEFORE_1990 } from './recommend-filters';
import { fetchHotList } from './douban-weekly';
import { filterRecommendations, subtitleMetadata, tvContentType, type CatalogFilters, type CatalogResponse, type BangumiScheduleResponse, type RecommendItem, type RecommendKind } from './recommend-catalog';
import { nativeRegionQueries, REGION_METADATA_LABELS } from './recommend-regions';
import { assertCatalogFilterCompatibility, catalogHotLists, hasBangumiConditions, providerSupportsGenre } from './recommend-filter-policy';
import type { DoubanItem } from './types';

const UA = 'YYTV/2.0 (+https://github.com/LibreSpark/LibreTV)';
export const DOUBAN_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1',
  Referer: 'https://movie.douban.com/', Accept: 'application/json',
};
const PAGE_SIZE = 20;
interface Feed { items: RecommendItem[]; total?: number; more: boolean; warning?: string }

/** Union native queries with bounded concurrency, keeping each cursor aligned. */
async function unionFeeds<T>(queries: T[], label: (query: T) => string, fetchQuery: (query: T) => Promise<Feed>): Promise<Feed> {
  if (queries.length === 1) return fetchQuery(queries[0]);
  const values: (Feed | undefined)[] = Array(queries.length);
  const failures: string[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(3, queries.length) }, async () => {
    while (next < queries.length) {
      const index = next++;
      const query = queries[index];
      try { values[index] = await fetchQuery(query); }
      catch (error) { failures.push(`${label(query)}：${error instanceof Error ? error.message : '暂不可用'}`); }
    }
  }));
  const available = values.filter((v): v is Feed => !!v);
  if (!available.length) throw new Error(failures.join('；'));
  return { items: await mergeServerRecommendations(available.flatMap((v) => v.items)), more: available.some((v) => v.more),
    ...(failures.length ? { warning: `部分片库内容暂未获取：${failures.join('；')}` } : {}) };
}

async function groupedRegionFeed(provider: 'douban' | 'bangumi', f: CatalogFilters, fetchRegion: (region: string) => Promise<Feed>): Promise<Feed> {
  return unionFeeds(nativeRegionQueries(provider, f.region), (region) => region || '综合片库', fetchRegion);
}

// Native decade tags verified against both Douban movie/tv recommend endpoints (2026-10-24).
const DOUBAN_EARLY_DECADES = ['80年代', '70年代', '60年代', '更早'];

export function doubanCatalogUrl(type: 'movie' | 'tv', f: CatalogFilters, start: number, yearTag = f.year, varietyGenre?: string): string {
  if (yearTag === BEFORE_1990) throw new Error('早期年份需要按豆瓣原生年代分别查询');
  const tagRegion: Record<string, string> = { 美剧: '美国', 英剧: '英国', 韩剧: '韩国', 日剧: '日本', 国产剧: '中国大陆', 港剧: '中国香港', 日本动画: '日本' };
  const genre = f.kind === 'anime' || f.doubanTag === '日本动画' ? '动画' : varietyGenre || f.genre;
  const region = f.region === '中国' ? '华语' : f.region || tagRegion[f.doubanTag] || '';
  const categories: Record<string, string> = { 类型: genre, 地区: region };
  if (type === 'tv') categories.形式 = varietyGenre ? '综艺' : '电视剧';
  const presetTag = ['热门', '最新', '可播放', '综艺', ...Object.keys(tagRegion)].includes(f.doubanTag) ? '' : f.doubanTag;
  const animeGenre = f.kind === 'anime' ? (f.genre === '恋爱' ? '爱情' : f.genre) : '';
  const tags = [...new Set([genre, varietyGenre ? f.genre : '', animeGenre, region, yearTag, presetTag].filter(Boolean))];
  const sp = new URLSearchParams({ start: String(start), count: String(PAGE_SIZE),
    // U's talk-show query also returns fiction about comedians. Supplement current charts
    // with the native score-ranked talk-show library, then verify each subject's genres.
    sort: f.doubanTag === '最新' || f.sort === 'date' ? 'R' : f.sort === 'douban' || varietyGenre === '脱口秀' ? 'S' : 'U',
    tags: tags.join(','), selected_categories: JSON.stringify(categories), score_range: `${f.minDouban || 0},10`,
  });
  if (f.doubanTag === '可播放') sp.set('playable', 'true');
  return `https://m.douban.com/rexxar/api/v2/${type}/recommend?${sp}`;
}

interface DoubanNative {
  id?: string; title?: string; year?: string; card_subtitle?: string; episodes_info?: string;
  pic?: { large?: string; normal?: string }; rating?: { value?: number }; type?: string;
}
export function doubanNativeItem(raw: DoubanNative, type: 'movie' | 'tv'): RecommendItem | undefined {
  if (!raw.id || !/^\d+$/.test(String(raw.id)) || !raw.title || (raw.type && raw.type !== type)) return undefined;
  const meta = subtitleMetadata(raw.card_subtitle);
  const kind = meta.genres.includes('动画') ? 'anime' : type;
  return {
    id: `douban:${raw.id}`, title: raw.title, cover: raw.pic?.normal || raw.pic?.large || '',
    kind, ...(kind === 'tv' ? { tvType: tvContentType(meta.genres) } : {}), year: raw.year || meta.year,
    ...(kind === 'anime' && /^更新至\s*\d+集/.test(raw.episodes_info || '') ? { ongoing: true } : {}),
    regions: meta.regions, genres: meta.genres, providers: ['douban'], doubanId: raw.id,
    doubanRating: raw.rating?.value && raw.rating.value > 0 ? raw.rating.value : undefined,
  };
}

async function doubanFeed(type: 'movie' | 'tv', f: CatalogFilters, start: number, yearTag: string, varietyGenre?: string): Promise<Feed> {
  const res = await fetchSharedUpstream(doubanCatalogUrl(type, f, start, yearTag, varietyGenre), { timeoutMs: 10000, headers: DOUBAN_HEADERS });
  if (!res.ok) throw new Error(`豆瓣暂不可用 (${res.status})`);
  const raw = await res.json() as { items?: DoubanNative[]; total?: number; message?: string };
  if (!Array.isArray(raw.items)) throw new Error('豆瓣未返回片单，可能暂时限制访问');
  // Douban can ignore its format selector: never relabel returned fiction as variety.
  const items = raw.items.map((x) => doubanNativeItem(x, type)).filter((x): x is RecommendItem => !!x && (!varietyGenre || (x.kind === 'tv' && x.tvType === 'variety')));
  return { items, total: raw.total, more: raw.items.length >= PAGE_SIZE && (raw.total === undefined || start + raw.items.length < raw.total) };
}

/** Official hot variety collection, verified alongside native genre queries (2026-10-24). */
async function doubanHotVarietyFeed(start: number): Promise<Feed> {
  const res = await fetchSharedUpstream(`https://m.douban.com/rexxar/api/v2/subject_collection/tv_variety_show/items?start=${start}&count=${PAGE_SIZE}`, { timeoutMs: 10000, headers: DOUBAN_HEADERS });
  if (!res.ok) throw new Error(`豆瓣热门综艺暂不可用 (${res.status})`);
  const raw = await res.json() as { subject_collection_items?: DoubanNative[]; total?: number };
  if (!Array.isArray(raw.subject_collection_items)) throw new Error('豆瓣未返回热门综艺');
  const items = raw.subject_collection_items.map((x) => doubanNativeItem(x, 'tv')).filter((x): x is RecommendItem => !!x && x.kind === 'tv').map((x) => ({ ...x, tvType: 'variety' as const }));
  return { items, total: raw.total, more: raw.subject_collection_items.length >= PAGE_SIZE && (raw.total === undefined || start + raw.subject_collection_items.length < raw.total) };
}

async function doubanVarietyFeed(f: CatalogFilters, start: number): Promise<Feed> {
  const years = f.year === BEFORE_1990 ? DOUBAN_EARLY_DECADES : [f.year];
  const genres = ['真人秀', '脱口秀'].includes(f.genre) ? [f.genre] : ['真人秀', '脱口秀'];
  const queries: { label: string; run: () => Promise<Feed> }[] = nativeRegionQueries('douban', f.region).flatMap((region) => years.flatMap((yearTag) => genres.map((genre) => ({
    label: [region, yearTag, genre].filter(Boolean).join(' · '),
    run: () => doubanFeed('tv', { ...f, region }, start, yearTag, genre),
  }))));
  if (!f.year && !f.region && !f.genre) queries.unshift({ label: '热门综艺', run: () => doubanHotVarietyFeed(start) });
  return unionFeeds(queries, (query) => query.label, (query) => query.run());
}

async function doubanCatalogFeed(type: 'movie' | 'tv', f: CatalogFilters, start: number): Promise<Feed> {
  // Flatten region × decade so grouped filters still use at most three concurrent requests per feed.
  const years = f.year === BEFORE_1990 ? DOUBAN_EARLY_DECADES : [f.year];
  const queries = nativeRegionQueries('douban', f.region).flatMap((region) => years.map((yearTag) => ({ region, yearTag })));
  return unionFeeds(queries, ({ region, yearTag }) => [region, yearTag].filter(Boolean).join(' · ') || '综合片库',
    ({ region, yearTag }) => doubanFeed(type, { ...f, region }, start, yearTag));
}

export interface BangumiNative {
  id?: number; name?: string; name_cn?: string; date?: string; air_date?: string;
  air_weekday?: number; platform?: string; meta_tags?: string[];
  images?: { large?: string; common?: string; medium?: string } | null;
  rating?: { score?: number };
}
export function bangumiNativeItem(x: BangumiNative, weekday?: number): RecommendItem | undefined {
  if (!x.id || !(x.name_cn || x.name)) return undefined;
  const date = x.date || x.air_date;
  const tags = x.meta_tags || [];
  return {
    id: `bangumi:${x.id}`, title: x.name_cn || x.name!, originalTitle: x.name,
    cover: (x.images?.common || x.images?.large || x.images?.medium || '').replace(/^http:/, 'https:'),
    kind: 'anime', year: date?.slice(0, 4), date, regions: tags.filter((t) => REGION_METADATA_LABELS.includes(t)),
    genres: tags, providers: ['bangumi'], bangumiId: String(x.id),
    bangumiRating: x.rating?.score && x.rating.score > 0 ? x.rating.score : undefined,
    format: x.platform || tags.find((t) => ['TV', 'WEB', 'OVA', '剧场版', '动态漫画', '其他'].includes(t)),
    origin: tags.find((t) => ['原创', '漫画改', '游戏改', '小说改', '动画改', '影视改'].includes(t)), weekday: weekday || x.air_weekday,
  };
}

/** Preserve every weekday membership; a title may air more than once in a week. */
export function bangumiScheduleDays(raw: unknown): BangumiScheduleResponse['days'] {
  if (!Array.isArray(raw)) throw new Error('Bangumi 放送表格式异常');
  const days = Array.from({ length: 7 }, (_, index) => ({ weekday: index + 1, items: [] as RecommendItem[] }));
  let validDays = 0;
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const day = entry as { weekday?: { id?: number }; items?: unknown };
    const weekday = day.weekday?.id;
    if (!Number.isInteger(weekday) || weekday! < 1 || weekday! > 7 || !Array.isArray(day.items)) continue;
    validDays++;
    const bucket = days[weekday! - 1].items;
    for (const value of day.items) {
      if (!value || typeof value !== 'object') continue;
      const subject = value as BangumiNative & { type?: number };
      if (!Number.isSafeInteger(subject.id) || subject.id! <= 0 || (subject.type !== undefined && subject.type !== 2)) continue;
      const text = (value: unknown) => typeof value === 'string' ? value.trim() : undefined;
      // The calendar uses the legacy air_date field; keep older ongoing anime and missing covers.
      const item = bangumiNativeItem({
        id: subject.id, name: text(subject.name), name_cn: text(subject.name_cn),
        air_date: text(subject.air_date), date: text(subject.date),
        images: { common: text(subject.images?.common), large: text(subject.images?.large), medium: text(subject.images?.medium) },
        rating: { score: typeof subject.rating?.score === 'number' && Number.isFinite(subject.rating.score) && subject.rating.score <= 10 ? subject.rating.score : undefined },
      }, weekday);
      if (item && !bucket.some((existing) => existing.id === item.id)) bucket.push(item);
    }
  }
  if (!validDays) throw new Error('Bangumi 放送表数据为空');
  return days;
}

let schedulePending: Promise<BangumiScheduleResponse> | undefined;
export async function fetchBangumiSchedule(): Promise<BangumiScheduleResponse> {
  const key = 'recommend-bangumi-weekly-v1';
  const cached = getCache<BangumiScheduleResponse>(key);
  if (cached) return cached;
  if (!schedulePending) schedulePending = (async () => {
    // 周表首字节偶尔超过 10 秒，单独放宽超时，不增加其他推荐源的等待时间。
    const res = await fetchSharedUpstream('https://api.bgm.tv/calendar', { headers: { 'User-Agent': UA, Accept: 'application/json' }, timeoutMs: 20_000 });
    if (!res.ok) throw new Error(`Bangumi 放送表暂不可用 (${res.status})`);
    const result = { days: bangumiScheduleDays(await res.json()), fetchedAt: Date.now() };
    setCache(key, result, 10 * 60 * 1000);
    return result;
  })().finally(() => { schedulePending = undefined; });
  return schedulePending;
}

export function bangumiSearchBody(f: CatalogFilters, heatRange?: string[]): object {
  const metaTags = [f.format, f.genre === '动画' ? '' : f.genre, f.region === '中国大陆' ? '中国' : f.region, f.origin].filter(Boolean);
  return { keyword: '', sort: f.sort === 'bangumi' ? 'score' : 'heat', filter: {
    type: [2], nsfw: false,
    ...(metaTags.length ? { meta_tags: metaTags } : {}),
    ...(heatRange || f.year ? { air_date: heatRange || bangumiDateRange(f.year, f.quarter) } : {}),
    ...(f.minBangumi ? { rating: [`>=${f.minBangumi}`] } : {}),
  } };
}

async function bangumiFeed(f: CatalogFilters, start: number, heatRange?: string[]): Promise<Feed> {
  if (f.mode === 'calendar') {
    if (start) return { items: [], more: false };
    const schedule = await fetchBangumiSchedule();
    const items = schedule.days.filter((day) => !f.weekday || day.weekday === +f.weekday).flatMap((day) => day.items);
    return { items, total: items.length, more: false };
  }
  if (start >= 1000) return { items: [], more: false };
  const url = `https://api.bgm.tv/v0/search/subjects?limit=${PAGE_SIZE}&offset=${start}`;
  const options = {
    method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/json' },
    body: JSON.stringify(bangumiSearchBody(f, heatRange)), timeoutMs: heatRange ? 12000 : 10000,
  };
  // On a transient transport failure retry once via the same client as monthly premieres.
  const res = await fetchSharedUpstream(url, options).catch(error => {
    if (!heatRange) throw error;
    return fetchUpstream(url, { ...options, timeoutMs: 10000 });
  });
  if (!res.ok) throw new Error(`Bangumi 片库暂不可用 (${res.status})`);
  const raw = await res.json() as { data?: BangumiNative[]; total?: number };
  if (!Array.isArray(raw.data)) throw new Error('Bangumi 未返回动画条目');
  return { items: raw.data.map((x) => bangumiNativeItem(x)).filter((x): x is RecommendItem => !!x), total: raw.total,
    more: raw.data.length >= PAGE_SIZE && start + raw.data.length < Math.min(raw.total ?? 1000, 1000) };
}

export function hotListRecommendation(id: string, x: DoubanItem): RecommendItem {
  const parts = x.category?.split('|') || [];
  const meta = subtitleMetadata(parts[0]);
  const kind: RecommendKind = meta.genres.includes('动画') ? 'anime' : id === 'douban_movie_weekly' ? 'movie' : 'tv';
  return { id: `hot:${id}:${x.id}`, title: x.title, cover: x.cover, kind, year: meta.year,
    ...(kind === 'tv' ? { tvType: id.startsWith('douban_show_') ? 'variety' as const : tvContentType(meta.genres) } : {}),
    regions: meta.regions, genres: meta.genres, providers: ['hot-list'],
    ...(id.startsWith('douban') ? { doubanId: x.id, doubanRating: x.rating ? +x.rating : undefined } : {}),
  };
}

async function hotFeed(id: string): Promise<Feed> {
  const items = await fetchHotList(id as Parameters<typeof fetchHotList>[0]);
  return { items: items.map(x => hotListRecommendation(id, x)), more: false };
}

/** Each provider receives native constraints; current charts can only filter their current snapshot. */
export async function fetchRecommendationCatalog(f: CatalogFilters, start: number): Promise<CatalogResponse> {
  assertCatalogFilterCompatibility(f);
  const key = `recommend-catalog:${JSON.stringify(f)}:${start}`;
  const cached = getCache<CatalogResponse>(key);
  if (cached) return cached;
  const jobs: { id: string; label: string; run: Promise<Feed> }[] = [];
  const balanced = defaultAnime(f);
  const nativeAnimeFilter = f.kind === 'anime' && hasBangumiConditions(f);
  if ((f.source === 'all' || f.source === 'douban') && f.mode !== 'calendar' && !nativeAnimeFilter && providerSupportsGenre(f, 'douban')) {
    for (const type of f.kind === 'anime' ? ['tv', 'movie'] as const : [f.kind] as ('movie' | 'tv')[]) {
      if (f.kind !== 'tv' || (f.tvType !== 'variety' && !['真人秀', '脱口秀'].includes(f.genre))) jobs.push({ id: `douban-${type}`, label: type === 'movie' ? '豆瓣电影' : '豆瓣剧集', run: doubanCatalogFeed(type, f, start) });
    }
    if (f.kind === 'tv' && f.tvType !== 'series') jobs.push({ id: 'douban-variety', label: '豆瓣综艺', run: doubanVarietyFeed(f, start) });
  }
  if (balanced) {
    // Keep the unrestricted heat chart for older favourites and international titles.
    const now = new Date();
    const since = localCalendarDate(new Date(now.getFullYear() - 1, now.getMonth(), 1));
    const until = '<' + premiereMonth(localCalendarDate(now)).tomorrow;
    jobs.unshift({ id: 'bangumi', label: 'Bangumi 动画', run: unionFeeds(['日本', '中国', ''], region => region || '综合',
      region => bangumiFeed({ ...f, region }, start, region ? ['>=' + since, until] : [until])) });
  } else if ((f.source === 'all' || f.source === 'bangumi') && f.kind === 'anime' && (f.mode === 'calendar' || providerSupportsGenre(f, 'bangumi'))) jobs.push({ id: 'bangumi', label: f.mode === 'calendar' ? 'Bangumi 每周放送' : 'Bangumi 动画', run: f.mode === 'calendar' ? bangumiFeed(f, start) : groupedRegionFeed('bangumi', f, (region) => bangumiFeed({ ...f, region }, start)) });
  if (!balanced && (f.source === 'all' || f.source === 'hot-list') && start === 0 && f.mode !== 'calendar' && !nativeAnimeFilter && providerSupportsGenre(f, 'douban')) {
    for (const list of catalogHotLists(f.kind, f.tvType).filter((list) => !f.hotList || list.id === f.hotList)) {
      jobs.push({ id: list.id, label: list.label, run: hotFeed(list.id) });
    }
  }
  const settled = await Promise.allSettled(jobs.map((j) => j.run));
  const feeds: CatalogResponse['feeds'] = [];
  const lists: RecommendItem[][] = [];
  let more = false;
  settled.forEach((result, i) => {
    const job = jobs[i];
    if (result.status === 'fulfilled') {
      lists.push(result.value.items); more ||= result.value.more;
      feeds.push({ id: job.id, label: job.label, count: result.value.items.length, total: result.value.total, ...(result.value.warning ? { error: result.value.warning } : {}) });
    } else feeds.push({ id: job.id, label: job.label, count: 0, error: result.reason instanceof Error ? result.reason.message : '暂不可用' });
  });
  if (jobs.length && settled.every((result) => result.status === 'rejected')) throw new Error(feeds.map((x) => `${x.label}：${x.error}`).join('；'));
  // Give both series and variety a place near the top without inventing a popularity score.
  const collected = f.kind === 'tv' && !f.tvType
    ? Array.from({ length: Math.max(0, ...lists.map((list) => list.length)) }, (_, index) => lists.flatMap((list) => list[index] ? [list[index]] : [])).flat()
    : lists.flat();
  // Merge animation identities before applying category filters, even when one chart omitted the genre.
  const items = filterRecommendations(await mergeServerRecommendations(collected), f, false);
  const response = { items: balanced ? rankAnime(items) : items, feeds, ...(more ? { nextStart: start + PAGE_SIZE } : {}) };
  // Failures remain retryable instead of being cached for the whole TTL.
  if (!feeds.some((x) => x.error)) setCache(key, response, 10 * 60 * 1000);
  return response;
}
