import { beforeEach, expect, it, vi } from 'vitest';
import { fetchScreenDiscovery } from './recommend-discovery';
import { fetchUpstream, setCache } from './fetch-utils';
import { fetchHotList } from './douban-weekly';
import { fetchRecommendationCatalog } from './recommend-providers';
import type { RecommendItem } from './recommend-catalog';

vi.mock('./fetch-utils', () => ({ fetchUpstream: vi.fn(), getCache: vi.fn(), setCache: vi.fn() }));
vi.mock('./douban-weekly', () => ({ fetchHotList: vi.fn() }));
vi.mock('./recommend-providers', async importOriginal => ({ ...await importOriginal<typeof import('./recommend-providers')>(), fetchRecommendationCatalog: vi.fn() }));
beforeEach(() => vi.clearAllMocks());
const item = (id: string, score?: number, patch: Partial<RecommendItem> = {}): RecommendItem => ({ id, title: id, cover: '', kind: 'tv', tvType: 'series', genres: ['剧情'], providers: ['douban'], regions: [], doubanRating: score, ...patch });

it('consumes original Top 250 positions and preserves rank gaps after animation, invalid and low-score filtering', async () => {
  const rows = Array.from({ length: 20 }, () => ({ id: 'ad-card', title: '推广卡', type: 'chart' }));
  Object.assign(rows[0], { id: '1', title: '经典电影', type: 'movie', card_subtitle: '1994 / 美国 / 剧情', rating: { value: 9.7 } });
  Object.assign(rows[1], { id: '2', title: '动画经典', type: 'movie', card_subtitle: '2001 / 日本 / 动画', rating: { value: 9.4 } });
  Object.assign(rows[2], { id: '3', title: '未达分数', type: 'movie', card_subtitle: '2026 / 中国大陆 / 剧情', rating: { value: 7.9 } });
  Object.assign(rows[3], { id: '4', title: '另一经典', type: 'movie', card_subtitle: '1993 / 中国大陆 / 剧情', rating: { value: 9.6 } });
  vi.mocked(fetchUpstream).mockResolvedValue(new Response(JSON.stringify({ subject_collection_items: rows, total: 250 })));
  const result = await fetchScreenDiscovery('movie', 'classics', undefined, 20);
  expect(result.entries.map(entry => [entry.item.id, entry.rank])).toEqual([['douban:1', 21], ['douban:4', 24]]);
  expect(result).toMatchObject({ nextStart: 40, sourceTotal: 250, rankLabel: '豆瓣 Top 250' });
  expect(vi.mocked(fetchUpstream).mock.calls[0][0]).toContain('movie_top250/items?start=20&count=20');
  expect(fetchRecommendationCatalog).not.toHaveBeenCalled();
});

it('stops at the source total rather than inventing more classic pages', async () => {
  vi.mocked(fetchUpstream).mockResolvedValue(new Response(JSON.stringify({ subject_collection_items: Array.from({ length: 10 }, (_, i) => ({ id: String(i + 1), title: '电影' + i, type: 'movie', rating: { value: 9 } })), total: 250 })));
  expect((await fetchScreenDiscovery('movie', 'classics', undefined, 240)).nextStart).toBeUndefined();
});

it('keeps each chart separate and never renumbers items removed by source validation or category filtering', async () => {
  vi.mocked(fetchHotList).mockResolvedValue([
    { id: '1', title: '榜首', cover: '', rank: 1, category: '2026 / 中国大陆 / 剧情' },
    { id: '2', title: '动画', cover: '', rank: 3, category: '2026 / 日本 / 动画' },
    { id: '3', title: '另一电影', cover: '', rank: 5, category: '2025 / 美国 / 剧情' },
  ]);
  const result = await fetchScreenDiscovery('movie', 'ranking', 'douban_movie_weekly');
  expect(result.entries.map(entry => entry.rank)).toEqual([1, 5]);
  expect(result.nextStart).toBeUndefined();
  expect(fetchHotList).toHaveBeenCalledWith('douban_movie_weekly');
});

it('preserves variety identity in the TV chart and supports the separate Baidu chart without fake scores', async () => {
  vi.mocked(fetchHotList).mockResolvedValue([{ id: '123', title: '综艺', cover: '', rank: 1 }]);
  expect((await fetchScreenDiscovery('tv', 'ranking', 'douban_show_global')).entries[0].item).toMatchObject({ kind: 'tv', tvType: 'variety' });
  vi.mocked(fetchHotList).mockResolvedValue([{ id: 'baidu_0', title: '热播剧', cover: '', rank: 1 }]);
  const result = await fetchScreenDiscovery('tv', 'ranking', 'baidu_teleplay');
  expect(result.entries[0].item.doubanId).toBeUndefined();
  expect(result.entries[0].item.doubanRating).toBeUndefined();
});

it('enforces the advertised eight-point TV threshold and excludes anime, variety and unknown scores', async () => {
  vi.mocked(fetchRecommendationCatalog).mockResolvedValue({ items: [item('good', 8), item('low', 7.9), item('unknown'), item('anime', 9, { kind: 'anime' }), item('show', 9, { tvType: 'variety' })], nextStart: 40, feeds: [] });
  const result = await fetchScreenDiscovery('tv', 'acclaimed', undefined, 20);
  expect(result.entries.map(entry => entry.item.id)).toEqual(['good']);
  expect(result.nextStart).toBe(40);
  expect(fetchRecommendationCatalog).toHaveBeenCalledWith(expect.objectContaining({ kind: 'tv', tvType: 'series', source: 'douban', minDouban: '8', sort: 'douban', year: '', region: '' }), 20);
});

it('uses the real cold-film preset, applies its seven-point threshold and retains partial warnings without caching', async () => {
  vi.mocked(fetchRecommendationCatalog).mockResolvedValue({ items: [item('good', 7, { kind: 'movie' }), item('low', 6.9, { kind: 'movie' })], feeds: [{ id: 'douban-movie', label: '豆瓣', count: 2, error: 'partial outage' }] });
  const result = await fetchScreenDiscovery('movie', 'hidden', undefined);
  expect(result.entries.map(entry => entry.item.id)).toEqual(['good']);
  expect(fetchRecommendationCatalog).toHaveBeenCalledWith(expect.objectContaining({ doubanTag: '冷门佳片', minDouban: '7' }), 0);
  expect(result.feeds[0].error).toBe('partial outage');
  expect(setCache).not.toHaveBeenCalled();
});

it('coalesces concurrent requests and clears a failed task so retry can recover', async () => {
  vi.mocked(fetchRecommendationCatalog).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ items: [item('show', 8, { tvType: 'variety' })], feeds: [] });
  const failed = await Promise.allSettled([fetchScreenDiscovery('tv', 'variety', undefined), fetchScreenDiscovery('tv', 'variety', undefined)]);
  expect(failed.every(result => result.status === 'rejected')).toBe(true);
  expect(fetchRecommendationCatalog).toHaveBeenCalledTimes(1);
  expect((await fetchScreenDiscovery('tv', 'variety', undefined)).entries).toHaveLength(1);
  expect(fetchRecommendationCatalog).toHaveBeenCalledTimes(2);
});

it('rejects unsupported categories, conflicting charts and offsets before any upstream call', async () => {
  for (const [kind, section, chart, start] of [['movie', 'variety', undefined, 0], ['tv', 'ranking', 'douban_movie_weekly', 0], ['movie', 'ranking', undefined, 20], ['tv', 'acclaimed', undefined, -1], ['movie', 'classics', undefined, 1000]] as const) await expect(fetchScreenDiscovery(kind, section, chart, start)).rejects.toThrow();
  expect(fetchUpstream).not.toHaveBeenCalled(); expect(fetchRecommendationCatalog).not.toHaveBeenCalled(); expect(fetchHotList).not.toHaveBeenCalled();
});

it('reports malformed or unavailable native sources as errors rather than successful empty lists', async () => {
  vi.mocked(fetchUpstream).mockResolvedValueOnce(new Response(JSON.stringify({ items: [] }))).mockResolvedValueOnce(new Response('offline', { status: 503 }));
  await expect(fetchScreenDiscovery('movie', 'classics', undefined)).rejects.toThrow('数据异常');
  await expect(fetchScreenDiscovery('movie', 'classics', undefined)).rejects.toThrow('503');
});
