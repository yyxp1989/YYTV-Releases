import { DEFAULT_CATALOG_FILTERS, type CatalogFilters, type CatalogResponse, type RecommendItem } from './recommend-catalog';
import { HOT_LISTS } from './recommend-filters';
import type { HotListId } from './douban-weekly';

export type ScreenKind = 'movie' | 'tv';
export type ScreenDiscoverySection = 'ranking' | 'classics' | 'hidden' | 'acclaimed' | 'variety';
export const SCREEN_DISCOVERY_PAGE_SIZE = 20;
export const SCREEN_DISCOVERY_MAX_OFFSET = 1000;
export const SCREEN_DISCOVERY_SECTIONS: Record<ScreenKind, { id: ScreenDiscoverySection; title: string; description: string }[]> = {
  movie: [
    { id: 'ranking', title: '一周口碑榜', description: '豆瓣电影周榜 · 按来源真实名次展示' },
    { id: 'classics', title: '高分经典', description: '豆瓣 Top 250 · 发现值得补看的好电影' },
    { id: 'hidden', title: '冷门佳片', description: '豆瓣冷门佳片片单 · 豆瓣 7 分及以上' },
  ],
  tv: [
    { id: 'ranking', title: '热播排行榜', description: '分别查看国产剧、海外剧与综艺榜单' },
    { id: 'acclaimed', title: '口碑剧场', description: '豆瓣 8 分及以上 · 高分电视剧' },
    { id: 'variety', title: '综艺精选', description: '热门综艺与经典节目 · 国内海外一起发现' },
  ],
};
export interface ScreenDiscoverySelection { section: ScreenDiscoverySection; chart?: HotListId }
export interface ScreenDiscoveryEntry { item: RecommendItem; rank?: number }
export interface ScreenDiscoveryResponse {
  entries: ScreenDiscoveryEntry[];
  nextStart?: number;
  sourceTotal?: number;
  rankLabel?: string;
  feeds: CatalogResponse['feeds'];
  fetchedAt: number;
}

export function screenDiscoveryCharts(kind: ScreenKind) {
  return HOT_LISTS.filter(list => kind === 'movie' ? list.type === 'movie' : list.type !== 'movie');
}

/** The same normalized selection drives the page, links and API; old/malformed UI links are recoverable. */
export function screenDiscoverySelection(kind: ScreenKind, rawSection?: string | null, rawChart?: string | null, strict = false): ScreenDiscoverySelection {
  const valid = SCREEN_DISCOVERY_SECTIONS[kind].some(section => section.id === rawSection);
  if (strict && rawSection && !valid) throw new Error('栏目与当前分类不匹配');
  const section = (valid ? rawSection : 'ranking') as ScreenDiscoverySection;
  if (section !== 'ranking') {
    if (strict && rawChart) throw new Error('此栏目不支持榜单条件');
    return { section };
  }
  const charts = screenDiscoveryCharts(kind), chart = charts.find(chart => chart.id === rawChart)?.id;
  if (strict && rawChart && !chart) throw new Error('榜单与当前分类不匹配');
  return { section, chart: chart || charts[0].id };
}

export function screenDiscoveryUrl(kind: ScreenKind, section: ScreenDiscoverySection, chart?: HotListId): string {
  const selected = screenDiscoverySelection(kind, section, chart);
  return `/${kind}/discover?${new URLSearchParams({ section: selected.section, ...(selected.chart ? { chart: selected.chart } : {}) })}`;
}

/** Presets are independent of the main library's saved filters. Top 250 and ranks have separate native feeds. */
export function screenDiscoveryFilters(kind: ScreenKind, section: ScreenDiscoverySection): CatalogFilters {
  screenDiscoverySelection(kind, section, undefined, true);
  const base: CatalogFilters = { ...DEFAULT_CATALOG_FILTERS, kind, source: 'douban' };
  if (section === 'hidden') return { ...base, doubanTag: '冷门佳片', minDouban: '7' };
  if (section === 'acclaimed') return { ...base, tvType: 'series', minDouban: '8', sort: 'douban' };
  if (section === 'variety') return { ...base, tvType: 'variety' };
  if (section === 'classics') return { ...base, minDouban: '8' };
  return { ...base, source: 'hot-list' };
}

export function uniqueScreenDiscoveryEntries(entries: ScreenDiscoveryEntry[]): ScreenDiscoveryEntry[] {
  const seen = new Set<string>();
  return entries.filter(({ item }) => {
    const identity = item.doubanId ? `douban:${item.doubanId}` : item.id;
    if (seen.has(identity)) return false;
    seen.add(identity); return true;
  });
}
