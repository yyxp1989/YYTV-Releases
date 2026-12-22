import { mergeServerRecommendations } from './recommend-merge';
import { DEFAULT_CATALOG_FILTERS, type CatalogFilters, type CatalogResponse, type RecommendItem, type RecommendKind } from './recommend-catalog';
import { fetchRecommendationCatalog } from './recommend-providers';

/** The home selection always follows current charts, independently of saved library filters. */
export async function fetchFeaturedRecommendations(kind: RecommendKind, now = new Date()): Promise<CatalogResponse> {
  const base = { ...DEFAULT_CATALOG_FILTERS, kind };
  const plans: { label: string; filters: CatalogFilters }[] = kind === 'anime'
    ? [
      { label: '当季热门动漫', filters: { ...base, source: 'bangumi', year: String(now.getFullYear()), quarter: String(Math.floor(now.getMonth() / 3) + 1) } },
      { label: '近期热门动画', filters: { ...base, source: 'douban', year: String(now.getFullYear()) } },
    ]
    : [
      ...(kind === 'movie' ? ['douban_movie_weekly'] : ['douban_tv_chinese', 'douban_show_chinese', 'douban_tv_global', 'douban_show_global', 'baidu_teleplay']).map((hotList) => ({ label: hotList, filters: { ...base, source: 'hot-list' as const, hotList } })),
      { label: kind === 'movie' ? '近期热门电影' : '近期热播剧集与综艺', filters: { ...base, source: 'douban' } },
    ];
  const settled = await Promise.allSettled(plans.map(({ filters }) => fetchRecommendationCatalog(filters, 0)));
  const lists: RecommendItem[][] = [], feeds: CatalogResponse['feeds'] = [];
  for (const [index, result] of settled.entries()) {
    if (result.status === 'fulfilled') { lists.push(result.value.items); feeds.push(...result.value.feeds); }
    else feeds.push({ id: `featured-${index}`, label: plans[index].label, count: 0, error: result.reason instanceof Error ? result.reason.message : '暂不可用' });
  }
  if (!lists.length) throw new Error('当前热门内容暂时无法获取，请稍后重试');
  // Interleave native rankings without inventing a cross-provider popularity score.
  const ranked = Array.from({ length: Math.max(0, ...lists.map((list) => list.length)) }, (_, rank) => lists.flatMap((list) => list[rank] ? [list[rank]] : [])).flat();
  return { items: (await mergeServerRecommendations(ranked)).slice(0, 12), feeds };
}
