import type { CatalogFilters, RecommendKind } from './recommend-catalog';
import { BANGUMI_GENRES, DOUBAN_GENRES, HOT_LISTS, BEFORE_1990, FIRST_INDIVIDUAL_YEAR } from './recommend-filters';

const unique = (values: string[]) => [...new Set(values)];
const ANIME_DOUBAN_GENRES = ['剧情', '喜剧', '恋爱', '动作', '科幻', '悬疑', '惊悚', '冒险', '音乐', '历史', '奇幻', '恐怖', '战争', '武侠', '家庭', '运动', '短片'];
const SCREEN_GENRES = unique(['剧情', ...DOUBAN_GENRES.filter((genre) => genre !== '动画'), '家庭', '运动']);
const VARIETY_GENRES = ['真人秀', '脱口秀', '音乐', '歌舞', '喜剧', '纪录片', '冒险', '运动', '家庭'];
const ANIME_BANGUMI_GENRES = unique(BANGUMI_GENRES.map((genre) => genre === '爱情' ? '恋爱' : genre));
const COLLECTIONS: Record<RecommendKind, string[]> = {
  movie: ['经典', '可播放', '豆瓣高分', '冷门佳片', '成长'],
  tv: [],
  anime: ['豆瓣高分'],
};
const LEGACY_REGIONS: Record<string, string> = { 华语: '中国', 欧美: '欧美', 韩国: '日韩', 日本: '日韩', 美剧: '欧美', 英剧: '欧美', 韩剧: '日韩', 日剧: '日韩', 国产剧: '中国', 港剧: '中国', 日本动画: '日韩' };

export function catalogSources(kind: RecommendKind) {
  return [
    { value: 'all', label: '全部来源' },
    { value: 'hot-list', label: kind === 'anime' ? '动画电影榜单' : '影视榜单' },
    { value: 'douban', label: '豆瓣' },
    ...(kind === 'anime' ? [{ value: 'bangumi', label: 'Bangumi' }] : []),
  ];
}

export function catalogHotLists(kind: RecommendKind, tvType: CatalogFilters['tvType'] = '') {
  return HOT_LISTS.filter((list) => kind === 'tv'
    ? (list.type === 'tv' && tvType !== 'variety') || (list.type === 'show' && tvType !== 'series')
    : list.type === 'movie');
}

export function hasBangumiConditions(f: CatalogFilters): boolean {
  return !!(f.quarter || f.format || f.origin || f.minBangumi);
}

export function catalogCapabilities(f: CatalogFilters) {
  const anime = f.kind === 'anime';
  const bangumi = anime && (f.source === 'all' || f.source === 'bangumi');
  const calendar = bangumi && f.mode === 'calendar';
  const bareChart = f.source === 'hot-list' && f.hotList === 'baidu_teleplay';
  const metadata = !calendar && !bareChart;
  const genres = !metadata ? [] : f.kind === 'tv' && f.tvType === 'variety' ? VARIETY_GENRES
    : !anime ? [...SCREEN_GENRES, ...(f.kind === 'tv' ? ['古装', ...(f.tvType !== 'series' ? ['真人秀', '脱口秀'] : [])] : [])]
    : f.source === 'bangumi' || (bangumi && hasBangumiConditions(f)) ? ANIME_BANGUMI_GENRES
      : f.source === 'all' ? unique([...ANIME_BANGUMI_GENRES, ...ANIME_DOUBAN_GENRES]) : ANIME_DOUBAN_GENRES;
  const sorts = [
    { value: 'heat', label: calendar ? '放送表顺序' : '推荐顺序' },
    ...(!bareChart ? [{ value: 'date', label: '年份 / 日期' }] : []),
    { value: 'douban', label: '豆瓣评分' }, { value: 'imdb', label: 'IMDb 评分' },
    ...(bangumi ? [{ value: 'bangumi', label: 'Bangumi 评分' }] : []),
  ];
  return {
    calendar, bangumi, metadata, genres, sorts,
    sources: catalogSources(f.kind), hotLists: catalogHotLists(f.kind, f.tvType),
    collections: f.source === 'douban' ? COLLECTIONS[f.kind] : [],
    showSource: !calendar,
    showTvType: f.kind === 'tv',
    showMode: bangumi,
    showYear: metadata, showRegion: metadata, showGenre: metadata,
    showNativeAnime: bangumi && !calendar,
    showQuarter: bangumi && !calendar && f.year !== BEFORE_1990,
    showWeekday: calendar,
    showBangumiScore: bangumi,
    showHotList: f.source === 'hot-list' && catalogHotLists(f.kind, f.tvType).length > 1,
  };
}

/** Native genre support determines which providers can truthfully fulfill an aggregate query. */
export function providerSupportsGenre(f: CatalogFilters, provider: 'douban' | 'bangumi'): boolean {
  if (!f.genre) return true;
  if (f.kind !== 'anime') return provider === 'douban';
  const genre = f.genre === '爱情' ? '恋爱' : f.genre;
  return (provider === 'bangumi' ? ANIME_BANGUMI_GENRES : ANIME_DOUBAN_GENRES).includes(genre);
}

export function genreMatches(actual: string[], expected: string, kind: RecommendKind): boolean {
  const canonical = (genre: string) => kind === 'anime' && genre === '爱情' ? '恋爱' : genre;
  return !expected || actual.some((genre) => canonical(genre) === canonical(expected));
}

/** Remove only conditions that the resulting category/source/mode cannot apply. */
export function normalizeCatalogFilters(input: CatalogFilters): CatalogFilters {
  const f = { ...input };
  if (f.kind !== 'tv') f.tvType = '';
  if (!catalogSources(f.kind).some((source) => source.value === f.source)) f.source = 'all';
  const bangumi = f.kind === 'anime' && (f.source === 'all' || f.source === 'bangumi');
  if (!bangumi) {
    f.mode = 'catalog'; f.quarter = ''; f.weekday = ''; f.format = ''; f.origin = ''; f.minBangumi = '';
    if (f.sort === 'bangumi') f.sort = 'heat';
  }
  if (f.source !== 'hot-list' || !catalogHotLists(f.kind, f.tvType).some((list) => list.id === f.hotList)) f.hotList = '';
  if (f.source !== 'douban' || !COLLECTIONS[f.kind].includes(f.doubanTag)) f.doubanTag = '';
  if (f.mode !== 'calendar') f.weekday = '';
  const capabilities = catalogCapabilities(f);
  if (!capabilities.metadata) { f.year = ''; f.region = ''; f.genre = ''; f.quarter = ''; f.format = ''; f.origin = ''; }
  if (!f.year || f.year === BEFORE_1990) f.quarter = '';
  if (f.kind === 'anime' && f.genre === '爱情') f.genre = '恋爱';
  if (!catalogCapabilities(f).genres.includes(f.genre)) f.genre = '';
  if (!catalogCapabilities(f).sorts.some((sort) => sort.value === f.sort)) f.sort = 'heat';
  return f;
}

export function transitionCatalogFilters(current: CatalogFilters, patch: Partial<CatalogFilters>): CatalogFilters {
  const f = { ...current, ...patch };
  if (patch.source !== undefined && patch.source !== current.source) {
    f.mode = 'catalog'; f.weekday = ''; f.hotList = ''; f.doubanTag = '';
  }
  if (patch.quarter && !f.year) f.year = String(new Date().getFullYear());
  return normalizeCatalogFilters(f);
}

/** Upgrade old saved presets into the dedicated region/genre/sort controls. */
export function restoreCatalogFilterPolicy(input: CatalogFilters): CatalogFilters {
  const f = { ...input }, tag = f.doubanTag;
  if (/^\d{4}$/.test(f.year) && +f.year < FIRST_INDIVIDUAL_YEAR) f.year = BEFORE_1990;
  if (f.source === 'douban') {
    if (f.kind === 'tv' && tag === '综艺' && !f.tvType) f.tvType = 'variety';
    if (LEGACY_REGIONS[tag] && !f.region) f.region = LEGACY_REGIONS[tag];
    if (tag === '最新' && f.sort === 'heat') f.sort = 'date';
    if ((DOUBAN_GENRES.includes(tag) || tag === '纪录片') && tag !== '动画' && !f.genre) f.genre = tag;
  }
  return normalizeCatalogFilters(f);
}

/** API requests cannot contain invisible or unsupported constraints. */
export function assertCatalogFilterCompatibility(f: CatalogFilters): void {
  const c = catalogCapabilities(f);
  if (f.tvType && f.kind !== 'tv') throw new Error('内容分类仅适用于剧集');
  if (!c.sources.some((source) => source.value === f.source)) throw new Error('此分类不支持所选推荐来源');
  if (!c.bangumi && (f.mode !== 'catalog' || f.quarter || f.weekday || f.format || f.origin || f.minBangumi || f.sort === 'bangumi')) throw new Error('这些动漫条件仅适用于全部来源或 Bangumi');
  if (f.hotList && (f.source !== 'hot-list' || !c.hotLists.some((list) => list.id === f.hotList))) throw new Error('榜单与当前分类或来源不匹配');
  if (f.doubanTag && !c.collections.includes(f.doubanTag)) throw new Error('片单与当前分类或来源不匹配');
  if (!c.metadata && (f.year || f.region || f.genre || f.quarter || f.format || f.origin)) throw new Error(c.calendar ? '本周放送不支持历史片库筛选，请切换到动画片库' : '此榜单未提供年份、地区或题材');
  if (f.weekday && !c.calendar) throw new Error('放送星期仅适用于本周放送');
  if (f.genre && !c.genres.includes(f.genre)) throw new Error('当前分类和来源不支持此题材');
  if (!c.sorts.some((sort) => sort.value === f.sort)) throw new Error('当前来源不支持此排序');
  if (f.quarter && !f.year) throw new Error('按季度查询时请选择年份');
  if (f.quarter && f.year === BEFORE_1990) throw new Error('按季度查询时请选择具体年份');
}
