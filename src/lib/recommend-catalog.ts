import { animeTitleKey } from './season-title';
import { titleIdentity } from './catalog';
import { BANGUMI_FORMATS, BANGUMI_GENRES, BANGUMI_ORIGINS, DOUBAN_GENRES, HOT_LISTS, pageOffset, readYear, yearMatches } from './recommend-filters';
import { REGION_GROUPS, readRegionFilter, regionGroup } from './recommend-regions';
import { assertCatalogFilterCompatibility, genreMatches, restoreCatalogFilterPolicy } from './recommend-filter-policy';

export type RecommendKind = 'movie' | 'tv' | 'anime';
export type TvContentType = 'series' | 'variety';
export const RECOMMEND_CATEGORIES = [{ id: 'movie', label: '电影' }, { id: 'tv', label: '剧集' }, { id: 'anime', label: '动漫' }] as const;
export type RecommendProvider = 'douban' | 'hot-list' | 'bangumi';
export interface CatalogFilters {
  kind: RecommendKind;
  tvType: '' | TvContentType;
  source: 'all' | RecommendProvider;
  year: string; region: string; genre: string;
  sort: 'heat' | 'date' | 'douban' | 'imdb' | 'bangumi';
  minDouban: string; minImdb: string; minBangumi: string;
  mode: 'catalog' | 'calendar';
  quarter: string; weekday: string; format: string; origin: string;
  hotList: string; doubanTag: string;
}
export const DEFAULT_CATALOG_FILTERS: CatalogFilters = {
  kind: 'movie', tvType: '', source: 'all', year: '', region: '', genre: '', sort: 'heat',
  minDouban: '', minImdb: '', minBangumi: '', mode: 'catalog', quarter: '', weekday: '',
  format: '', origin: '', hotList: '', doubanTag: '',
};
export const CATALOG_REGIONS = REGION_GROUPS;
export const CATALOG_GENRES = [...new Set(['剧情', ...DOUBAN_GENRES, ...BANGUMI_GENRES, '古装', '家庭', '真人秀', '脱口秀'])];

export interface RecommendItem {
  id: string; title: string; originalTitle?: string; cover: string;
  kind: RecommendKind; year?: string; date?: string;
  tvType?: TvContentType;
  regions: string[]; genres: string[]; providers: RecommendProvider[];
  doubanId?: string; bangumiId?: string; imdbId?: string;
  doubanRating?: number; bangumiRating?: number; imdbRating?: number; imdbVotes?: number;
  format?: string; origin?: string; weekday?: number; ongoing?: boolean;
  /** Verified release years and alternate titles from merged sources. */
  releaseYears?: string[]; titleAliases?: string[];
}
export interface CatalogResponse {
  items: RecommendItem[]; nextStart?: number;
  feeds: { id: string; label: string; count: number; total?: number; error?: string }[];
}
export interface MonthlyAnimeResponse {
  date: string;
  items: RecommendItem[];
  warnings: string[];
}
export interface BangumiScheduleResponse {
  days: { weekday: number; items: RecommendItem[] }[];
  fetchedAt: number;
}
export interface AnimeRankingEntry {
  rank: number;
  heat?: number;
  item: RecommendItem;
}
export interface AnimeRankingResponse {
  entries: AnimeRankingEntry[];
  total: number;
  nextOffset?: number;
  fetchedAt: number;
}
export interface RecommendationRating {
  id: string; doubanId?: string; doubanRating?: number; imdbId?: string; imdbRating?: number; imdbVotes?: number;
  imdbState?: 'ready' | 'unavailable' | 'retry';
  /** Freshness / retry deadline, independent of whether a previous score is available. */
  retryAt?: number;
  updatedAt?: number;
}
export interface RatingResponse {
  items: RecommendationRating[];
  warnings: string[];
}

export function recommendationRatingKey(item: Pick<RecommendItem, 'id' | 'title' | 'year' | 'doubanId' | 'bangumiId'>): string {
  const identity = item.doubanId ? `douban:${item.doubanId}` : item.bangumiId ? `bangumi:${item.bangumiId}` : /^bangumi:\d+$/.test(item.id) ? item.id : `${item.id}:${titleIdentity(item.title)}`;
  return `${identity}|${item.year || ''}`;
}

export function readCatalogFilters(sp: URLSearchParams, restoring = false): CatalogFilters {
  const f = { ...DEFAULT_CATALOG_FILTERS };
  const check = (key: keyof CatalogFilters, values: readonly string[]) => {
    const v = sp.get(key) || f[key];
    if (!values.includes(v)) {
      if (restoring) return f[key];
      throw new Error(`不支持的筛选条件: ${key}`);
    }
    return v;
  };
  f.kind = check('kind', ['movie', 'tv', 'anime']) as RecommendKind;
  f.tvType = check('tvType', ['', 'series', 'variety']) as CatalogFilters['tvType'];
  f.source = check('source', ['all', 'douban', 'hot-list', 'bangumi']) as CatalogFilters['source'];
  try { f.year = readYear(sp); } catch (error) { if (!restoring) throw error; }
  try { f.region = readRegionFilter(sp.get('region') || ''); } catch (error) { if (!restoring) throw error; }
  f.genre = check('genre', ['', ...CATALOG_GENRES]);
  f.sort = check('sort', ['heat', 'date', 'douban', 'imdb', 'bangumi']) as CatalogFilters['sort'];
  for (const key of ['minDouban', 'minImdb', 'minBangumi'] as const) f[key] = check(key, ['', '6', '7', '8', '9']);
  f.mode = check('mode', ['catalog', 'calendar']) as CatalogFilters['mode'];
  f.quarter = check('quarter', ['', '1', '2', '3', '4']);
  f.weekday = check('weekday', ['', '1', '2', '3', '4', '5', '6', '7']);
  f.format = check('format', ['', ...BANGUMI_FORMATS]);
  f.origin = check('origin', ['', ...BANGUMI_ORIGINS]);
  f.hotList = check('hotList', ['', ...HOT_LISTS.map((l) => l.id)]);
  f.doubanTag = (sp.get('doubanTag') || '').trim();
  if (f.doubanTag.length > 20 || /[<>\r\n]/.test(f.doubanTag)) {
    if (restoring) f.doubanTag = '';
    else throw new Error('豆瓣片单无效');
  }
  if (restoring) return restoreCatalogFilterPolicy(f);
  if (f.kind === 'anime' && f.genre === '爱情') f.genre = '恋爱';
  assertCatalogFilterCompatibility(f);
  pageOffset(sp);
  return f;
}

// 长篇动漫译名有时只差一个助词。保留季数和副标题，避免把续作并入本篇。
export function recommendationTitleKey(item: RecommendItem): string {
  return item.kind === 'anime' ? animeTitleKey(item.title) : titleIdentity(item.title);
}

export function mergeRecommendations(items: RecommendItem[]): RecommendItem[] {
  const result: RecommendItem[] = [];
  const keys = new Map<RecommendItem, string>();
  for (const item of items) {
    const title = recommendationTitleKey(item);
    const existing = result.find((x) =>
      (x.doubanId && x.doubanId === item.doubanId) || (x.bangumiId && x.bangumiId === item.bangumiId) ||
      (x.kind === item.kind && keys.get(x) === title && !!x.year && x.year === item.year &&
        (item.kind !== 'anime' || (!(x.bangumiId && item.bangumiId) && !(x.doubanId && item.doubanId))))
    );
    if (!existing) {
      const row = { ...item, providers: [...item.providers], regions: [...item.regions], genres: [...item.genres] };
      keys.set(row, title);
      result.push(row);
      continue;
    }
    const names = new Set([existing.title, item.title, ...(existing.titleAliases || []), ...(item.titleAliases || [])]);
    if (item.kind === 'anime' && item.bangumiId && !existing.bangumiId) {
      existing.id = item.id;
      existing.title = item.title;
      existing.cover = item.cover || existing.cover;
      keys.set(existing, title);
    }
    names.delete(existing.title);
    if (names.size) existing.titleAliases = [...names];
    for (const [key, value] of Object.entries(item)) {
      if (value !== undefined && value !== '' && !Array.isArray(value) && !existing[key as keyof RecommendItem]) Object.assign(existing, { [key]: value });
    }
    existing.providers = [...new Set([...existing.providers, ...item.providers])];
    existing.regions = [...new Set([...existing.regions, ...item.regions])];
    existing.genres = [...new Set([...existing.genres, ...item.genres])];
    // A native animation identity must not stay in Movie/TV because a chart omitted its genre.
    if (item.kind === 'anime') existing.kind = 'anime';
    if (item.tvType === 'variety') existing.tvType = 'variety';
  }
  return result;
}

export const TV_VARIETY_GENRES = ['真人秀', '脱口秀', '综艺'];
export function tvContentType(genres: string[]): TvContentType {
  return genres.some((genre) => TV_VARIETY_GENRES.includes(genre)) ? 'variety' : 'series';
}

export function regionMatches(regions: string[], expected: string): boolean {
  if (!expected) return true;
  const group = regionGroup(expected);
  return !!group && regions.some((region) => regionGroup(region) === group);
}

/** Unknown metadata never passes an active constraint. Rating providers never substitute for each other. */
export function filterRecommendations(items: RecommendItem[], f: CatalogFilters, ratings = true): RecommendItem[] {
  return items.filter((x) => {
    if (x.kind !== f.kind || (f.source !== 'all' && !x.providers.includes(f.source))) return false;
    if (f.kind === 'tv' && f.tvType && (x.tvType || tvContentType(x.genres)) !== f.tvType) return false;
    if (!yearMatches(x.year, f.year)) return false;
    if (!regionMatches(x.regions, f.region)) return false;
    if (!genreMatches(x.genres, f.genre, f.kind)) return false;
    if (f.format && x.format !== f.format) return false;
    if (f.origin && x.origin !== f.origin) return false;
    if (f.quarter && (!x.date || Math.floor((+x.date.slice(5, 7) - 1) / 3) + 1 !== +f.quarter)) return false;
    if (f.weekday && x.weekday !== +f.weekday) return false;
    return !ratings || ((!f.minDouban || (x.doubanRating ?? -1) >= +f.minDouban) && (!f.minImdb || (x.imdbRating ?? -1) >= +f.minImdb) && (!f.minBangumi || (x.bangumiRating ?? -1) >= +f.minBangumi));
  });
}

export function sortRecommendations(items: RecommendItem[], sort: CatalogFilters['sort']): RecommendItem[] {
  if (sort === 'heat') return items;
  return [...items].sort((a, b) => sort === 'date'
    ? (b.date || b.year || '').localeCompare(a.date || a.year || '')
    : ((sort === 'douban' ? b.doubanRating : sort === 'imdb' ? b.imdbRating : b.bangumiRating) ?? -1) - ((sort === 'douban' ? a.doubanRating : sort === 'imdb' ? a.imdbRating : a.bangumiRating) ?? -1));
}

export function subtitleMetadata(subtitle?: string): { year?: string; regions: string[]; genres: string[] } {
  const parts = subtitle?.split('/').map((x) => x.trim()) || [];
  return { year: parts[0]?.match(/(?:18|19|20)\d{2}/)?.[0], regions: parts[1]?.split(/\s+/).filter(Boolean) || [], genres: parts[2]?.split(/\s+/).filter(Boolean) || [] };
}
