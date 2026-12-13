import { fetchUpstream, getCache, setCache } from './fetch-utils';
import { bangumiNativeItem, type BangumiNative } from './recommend-providers';
import type { MonthlyAnimeResponse, RecommendItem } from './recommend-catalog';
import { localCalendarDate, premiereMonth, premiereStatus } from './premiere-calendar';

const pending = new Map<string, Promise<MonthlyAnimeResponse>>();
const UA = 'YYTV/2.0 (+https://github.com/LibreSpark/LibreTV)';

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
    if (!lists.length) throw new Error('本月新番暂时无法获取，请稍后重试');
    const items = Array.from({ length: Math.max(0, ...lists.map((list) => list.length)) }, (_, index) => lists.flatMap((list) => list[index] ? [list[index]] : [])).flat();
    const response = { date, items: [...new Map(items.map((item) => [item.id, item])).values()], warnings };
    if (!warnings.length) setCache(key, response, 30 * 60 * 1000);
    return response;
  })().finally(() => { pending.delete(key); });
  pending.set(key, task);
  return task;
}
