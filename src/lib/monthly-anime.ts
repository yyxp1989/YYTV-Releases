import { fetchUpstream, getCache, setCache } from './fetch-utils';
import { fetchSharedUpstream } from './native-upstream';
import { animeRegion } from './anime-recommendations';
import { DOUBAN_HEADERS, doubanNativeItem, bangumiNativeItem, type BangumiNative } from './recommend-providers';
import { mergeRecommendations, type MonthlyAnimeResponse, type RecommendItem } from './recommend-catalog';
import { isCalendarDate, localCalendarDate, premiereMonth, premiereStatus } from './premiere-calendar';

const pending = new Map<string, Promise<MonthlyAnimeResponse>>();
const UA = 'YYTV/2.0 (+https://github.com/LibreSpark/LibreTV)';

// A listing's year and streaming availability do not establish its premiere date.
async function domesticPremieres(date: string): Promise<RecommendItem[]> {
  const options = { headers: DOUBAN_HEADERS, timeoutMs: 2500 };
  const res = await fetchSharedUpstream('https://m.douban.com/rexxar/api/v2/subject_collection/tv_animation/items?start=0&count=20', options);
  if (!res.ok) return [];
  const raw = await res.json() as { subject_collection_items?: Parameters<typeof doubanNativeItem>[0][] };
  const candidates = raw.subject_collection_items?.map(row => doubanNativeItem(row, 'tv'))
    .filter((item): item is RecommendItem => item?.kind === 'anime' && animeRegion(item) === '中国' && item.year === date.slice(0, 4))
    .slice(0, 4) || [];
  const results = await Promise.allSettled(candidates.map(async item => {
    const detail = await fetchSharedUpstream('https://m.douban.com/rexxar/api/v2/tv/' + item.doubanId, options);
    if (!detail.ok) return;
    const { pubdate } = await detail.json() as { pubdate?: string[] };
    const first = pubdate?.map(value => value.split('(')[0]).filter(isCalendarDate).sort()[0];
    if (first && premiereStatus({ date: first }, date)) return { ...item, date: first };
  }));
  return results.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
}

/** Separate heat rankings keep lower-heat upcoming premieres from being displaced by ongoing ones. */
export async function fetchMonthlyAnime(date = localCalendarDate()): Promise<MonthlyAnimeResponse> {
  const month = premiereMonth(date), key = `monthly-anime:v1:${date}`;
  const cached = getCache<MonthlyAnimeResponse>(key);
  if (cached) return cached;
  if (pending.has(key)) return pending.get(key)!;
  const task = (async () => {
    const plans = [
      { status: 'started' as const, label: '已开播', range: [`>=${month.start}`, `<${month.tomorrow}`] },
      ...(month.tomorrow < month.end ? [{ status: 'upcoming' as const, label: '待开播', range: [`>=${month.tomorrow}`, `<${month.end}`] }] : []),
    ];
    const supplement = domesticPremieres(date).catch(() => []);
    const results = await Promise.allSettled(plans.map(async (plan) => {
      const res = await fetchUpstream('https://api.bgm.tv/v0/search/subjects?limit=20&offset=0', {
        method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/json' }, timeoutMs: 10000,
        body: JSON.stringify({ keyword: '', sort: 'heat', filter: { type: [2], nsfw: false, air_date: plan.range } }),
      });
      if (!res.ok) throw new Error(`Bangumi 暂不可用 (${res.status})`);
      const raw = await res.json() as { data?: (BangumiNative & { type?: number; nsfw?: boolean })[] };
      if (!Array.isArray(raw.data)) throw new Error('Bangumi 未返回新番片单');
      const items = raw.data.filter((value) => value && typeof value === 'object' && (value.type === undefined || value.type === 2) && !value.nsfw)
        .map((value) => bangumiNativeItem(value)).filter((item): item is RecommendItem => !!item && premiereStatus(item, date) === plan.status);
      return [...new Map(items.map((item) => [item.id, item])).values()].slice(0, 20);
    }));
    const lists: RecommendItem[][] = [], warnings: string[] = [];
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') lists.push(result.value);
      else warnings.push(`${plans[index].label}新番暂未获取`);
    });
    const domestic = await supplement;
    if (!lists.length && !domestic.length) throw new Error('本月新番暂时无法获取，请稍后重试');
    const items = Array.from({ length: Math.max(0, ...lists.map((list) => list.length)) }, (_, index) => lists.flatMap((list) => list[index] ? [list[index]] : [])).flat();
    const response = { date, items: mergeRecommendations([...items, ...domestic]), warnings };
    if (!warnings.length) setCache(key, response, 30 * 60 * 1000);
    return response;
  })().finally(() => { pending.delete(key); });
  pending.set(key, task);
  return task;
}
