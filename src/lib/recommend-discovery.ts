import { fetchSharedUpstream } from './native-upstream';
import { getCache, setCache } from './fetch-utils';
import { fetchHotList } from './douban-weekly';
import { DOUBAN_HEADERS, doubanNativeItem, fetchRecommendationCatalog, hotListRecommendation } from './recommend-providers';
import { filterRecommendations } from './recommend-catalog';
import { SCREEN_DISCOVERY_MAX_OFFSET, SCREEN_DISCOVERY_PAGE_SIZE, screenDiscoveryCharts, screenDiscoveryFilters, screenDiscoverySelection, uniqueScreenDiscoveryEntries, type ScreenDiscoveryResponse, type ScreenDiscoverySelection, type ScreenKind } from './screen-discovery';

const pending = new Map<string, Promise<ScreenDiscoveryResponse>>();

async function fetchTop250(start: number): Promise<ScreenDiscoveryResponse> {
  const res = await fetchSharedUpstream(`https://m.douban.com/rexxar/api/v2/subject_collection/movie_top250/items?start=${start}&count=${SCREEN_DISCOVERY_PAGE_SIZE}`, { headers: DOUBAN_HEADERS, timeoutMs: 10000 });
  if (!res.ok) throw new Error(`高分经典暂不可用 (${res.status})`);
  const raw = await res.json() as { subject_collection_items?: Parameters<typeof doubanNativeItem>[0][]; total?: number };
  if (!Array.isArray(raw.subject_collection_items) || !Number.isSafeInteger(raw.total) || raw.total! < 0) throw new Error('豆瓣 Top 250 数据异常');
  const rows = raw.subject_collection_items.slice(0, SCREEN_DISCOVERY_PAGE_SIZE), filters = screenDiscoveryFilters('movie', 'classics');
  const entries = rows.flatMap((row, index) => {
    const item = doubanNativeItem(row, 'movie');
    return item && filterRecommendations([item], filters).length ? [{ item, rank: start + index + 1 }] : [];
  });
  const next = start + rows.length;
  return { entries: uniqueScreenDiscoveryEntries(entries), rankLabel: '豆瓣 Top 250', sourceTotal: raw.total,
    ...(rows.length && next < Math.min(raw.total!, SCREEN_DISCOVERY_MAX_OFFSET) ? { nextStart: next } : {}),
    feeds: [{ id: 'douban-top250', label: '豆瓣 Top 250', count: entries.length, total: raw.total }], fetchedAt: Date.now() };
}

async function loadDiscovery(kind: ScreenKind, selection: ScreenDiscoverySelection, start: number): Promise<ScreenDiscoveryResponse> {
  if (selection.section === 'classics') return fetchTop250(start);
  const filters = screenDiscoveryFilters(kind, selection.section);
  if (selection.section === 'ranking') {
    const chart = screenDiscoveryCharts(kind).find(chart => chart.id === selection.chart)!;
    const rows = await fetchHotList(chart.id);
    const entries = rows.flatMap((row, index) => {
      const item = hotListRecommendation(chart.id, row);
      return filterRecommendations([item], filters).length ? [{ item, rank: row.rank || index + 1 }] : [];
    });
    return { entries: uniqueScreenDiscoveryEntries(entries), rankLabel: chart.label, feeds: [{ id: chart.id, label: chart.label, count: entries.length }], fetchedAt: Date.now() };
  }
  const result = await fetchRecommendationCatalog(filters, start);
  return { entries: uniqueScreenDiscoveryEntries(filterRecommendations(result.items, filters).map(item => ({ item }))),
    ...(result.nextStart !== undefined && result.nextStart < SCREEN_DISCOVERY_MAX_OFFSET ? { nextStart: result.nextStart } : {}), feeds: result.feeds, fetchedAt: Date.now() };
}

export async function fetchScreenDiscovery(kind: ScreenKind, section: string, chart: string | undefined, start = 0): Promise<ScreenDiscoveryResponse> {
  if (kind !== 'movie' && kind !== 'tv') throw new Error('栏目分类无效');
  const selection = screenDiscoverySelection(kind, section, chart, true);
  if (!Number.isInteger(start) || start < 0 || start >= SCREEN_DISCOVERY_MAX_OFFSET || (selection.section === 'ranking' && start !== 0)) throw new Error('栏目位置无效');
  const key = `screen-discovery:v1:${kind}:${selection.section}:${selection.chart || ''}:${start}`, cached = getCache<ScreenDiscoveryResponse>(key);
  if (cached) return cached;
  if (pending.has(key)) return pending.get(key)!;
  const task = loadDiscovery(kind, selection, start).then(result => {
    if (!result.feeds.some(feed => feed.error)) setCache(key, result, 600000);
    return result;
  }).finally(() => pending.delete(key));
  pending.set(key, task); return task;
}
