import { beforeEach, expect, it, vi } from 'vitest';
import { fetchFeaturedRecommendations } from './recommend-featured';
import { fetchRecommendationCatalog } from './recommend-providers';
import type { RecommendItem } from './recommend-catalog';
vi.mock('./recommend-providers', () => ({ fetchRecommendationCatalog: vi.fn() }));
const item = (id: string, patch: Partial<RecommendItem> = {}): RecommendItem => ({ id, title: id, cover: '', kind: 'movie', year: '2026', regions: [], genres: [], providers: ['douban'], ...patch });
beforeEach(() => vi.clearAllMocks());

it('balances current movie charts and native recent heat while merging duplicate films', async () => {
  vi.mocked(fetchRecommendationCatalog).mockImplementation(async (filters) => ({ items: filters.source === 'hot-list' ? [item('chart', { doubanId: '1', providers: ['hot-list'] }), item('chart-next')] : [item('native'), item('duplicate', { doubanId: '1', doubanRating: 8 })], feeds: [] }));
  const result = await fetchFeaturedRecommendations('movie');
  expect(result.items.map((entry) => entry.id)).toEqual(['chart', 'native', 'chart-next']);
  expect(result.items[0]).toMatchObject({ providers: ['hot-list', 'douban'], doubanRating: 8 });
  expect(vi.mocked(fetchRecommendationCatalog).mock.calls.every(([filters, start]) => !filters.year && !filters.region && !filters.minImdb && start === 0)).toBe(true);
});
it('includes domestic and overseas variety alongside drama on Home', async () => {
  vi.mocked(fetchRecommendationCatalog).mockResolvedValue({ items: [], feeds: [] });
  await fetchFeaturedRecommendations('tv');
  expect(vi.mocked(fetchRecommendationCatalog).mock.calls.map(([filters]) => filters.hotList)).toEqual(['douban_tv_chinese', 'douban_show_chinese', 'douban_tv_global', 'douban_show_global', 'baidu_teleplay', '']);
});
it.each([[new Date(2026, 9, 23), '2026', '4'], [new Date(2027, 0, 1), '2027', '1']])('limits anime heat to the current season and current-year animation (%s)', async (now, year, quarter) => {
  vi.mocked(fetchRecommendationCatalog).mockResolvedValue({ items: [], feeds: [] });
  await fetchFeaturedRecommendations('anime', now as Date);
  expect(fetchRecommendationCatalog).toHaveBeenNthCalledWith(1, expect.objectContaining({ source: 'bangumi', year, quarter, sort: 'heat' }), 0);
  expect(fetchRecommendationCatalog).toHaveBeenNthCalledWith(2, expect.objectContaining({ source: 'douban', year, doubanTag: '', quarter: '' }), 0);
});
it('keeps a healthy source visible and reports partial outages', async () => {
  vi.mocked(fetchRecommendationCatalog).mockRejectedValueOnce(new Error('chart offline')).mockResolvedValueOnce({ items: [item('native')], feeds: [{ id: 'native', label: '近期热度', count: 1 }] });
  const result = await fetchFeaturedRecommendations('movie');
  expect(result.items).toHaveLength(1); expect(result.feeds).toContainEqual(expect.objectContaining({ error: 'chart offline' }));
});
it('reports a total upstream outage as an error', async () => {
  vi.mocked(fetchRecommendationCatalog).mockRejectedValue(new Error('offline'));
  await expect(fetchFeaturedRecommendations('movie')).rejects.toThrow('当前热门内容暂时无法获取');
});
it('caps each home collection at twelve films', async () => {
  vi.mocked(fetchRecommendationCatalog).mockResolvedValue({ items: Array.from({ length: 20 }, (_, index) => item(`film-${index}`)), feeds: [] });
  expect((await fetchFeaturedRecommendations('movie')).items).toHaveLength(12);
});
