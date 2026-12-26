import { beforeEach, expect, it, vi } from 'vitest';
import { compactAnimeItem, fetchAnimeRanking, parseAnimeRanking } from './anime-ranking';
import { fetchUpstream, getCache, setCache } from './fetch-utils';
vi.mock('./fetch-utils', () => ({ fetchUpstream: vi.fn(), getCache: vi.fn(), setCache: vi.fn() }));
beforeEach(() => vi.resetAllMocks());
const subject = (id: number, extra = {}) => ({ id, type: 2, name: `Original ${id}`, nameCN: `动画 ${id}`, info: '12话 / 2026年10月3日 / 原作', metaTags: ['TV', '日本', '漫画改'], images: { common: 'https://example.com/poster.jpg' }, rating: { rank: 955, score: 7.51 }, ...extra });

it('keeps heat rank and count separate from a subject rating rank, preserving names and dates', () => {
  const result = parseAnimeRanking({ total: 1000, data: [{ subject: subject(1), count: 13121 }, { subject: subject(2), count: 0 }] }, 24, true);
  expect(result.entries).toEqual([
    { rank: 25, heat: 13121, item: expect.objectContaining({ id: 'bangumi:1', title: '动画 1', originalTitle: 'Original 1', date: '2026-10-03', year: '2026', bangumiRating: 7.51, regions: ['日本'], kind: 'anime' }) },
    { rank: 26, heat: 0, item: expect.anything() },
  ]);
  expect(result.nextOffset).toBe(26);
});
it('skips adult, non-anime, locked, duplicate or malformed records without renumbering or repeating positions', () => {
  const result = parseAnimeRanking({ total: 2000, data: [{ subject: subject(1, { nsfw: true }) }, { subject: subject(2, { type: 6 }) }, { subject: subject(3) }, { subject: subject(3) }, { subject: subject(4, { locked: true }) }, { subject: subject(5, { name: ' ', nameCN: 7 }) }, null, { subject: subject(6), count: '100' }] }, 0, true);
  expect(result.entries.map(entry => [entry.rank, entry.item.id, entry.heat])).toEqual([[3, 'bangumi:3', undefined], [8, 'bangumi:6', undefined]]);
  expect(result.total).toBe(1000); expect(result.nextOffset).toBe(8);
  expect(compactAnimeItem(subject(1, { nsfw: true }), false)?.id).toBe('bangumi:1');
});
it('does not fabricate dates or scores and stops at an empty or final upstream page', () => {
  expect(compactAnimeItem(subject(1, { info: '2026年', rating: { score: 99 }, metaTags: [null, '日本'], images: null }))).toMatchObject({ year: '2026', date: undefined, bangumiRating: undefined });
  expect(compactAnimeItem(subject(1, { info: '2026年2月30日' }))?.date).toBeUndefined();
  expect(parseAnimeRanking({ total: 1000, data: [] }, 24, true).nextOffset).toBeUndefined();
  expect(parseAnimeRanking({ total: 1000, data: [{ subject: subject(1) }] }, 999, true, 1).nextOffset).toBeUndefined();
  for (const raw of [null, {}, { total: -1, data: [] }, { total: 1, data: {} }]) expect(() => parseAnimeRanking(raw, 0, true)).toThrow();
});
it('shares concurrent page requests, caches by offset and filtering, and constrains the final page', async () => {
  vi.mocked(fetchUpstream).mockImplementation(async () => new Response(JSON.stringify({ total: 1000, data: [{ subject: subject(1), count: 100 }] })));
  const [first, same] = await Promise.all([fetchAnimeRanking(48), fetchAnimeRanking(48)]);
  expect(first).toBe(same); expect(fetchUpstream).toHaveBeenCalledTimes(1);
  expect(fetchUpstream).toHaveBeenCalledWith('https://next.bgm.tv/p1/trending/subjects?type=2&limit=24&offset=48', expect.anything());
  expect(setCache).toHaveBeenCalledWith('anime-ranking:v1:48:1', first, 600000);
  await fetchAnimeRanking(48, false); expect(setCache).toHaveBeenCalledWith('anime-ranking:v1:48:0', expect.anything(), 600000);
  await fetchAnimeRanking(999); expect(vi.mocked(fetchUpstream).mock.calls[2][0]).toContain('limit=1&offset=999');
  vi.mocked(getCache).mockReturnValueOnce(first); expect(await fetchAnimeRanking(48)).toBe(first); expect(fetchUpstream).toHaveBeenCalledTimes(3);
});
it('allows retry after failed requests and rejects invalid cursors before network access', async () => {
  for (const offset of [-1, 1.5, 1000, NaN]) await expect(fetchAnimeRanking(offset)).rejects.toThrow('排行榜位置无效');
  expect(fetchUpstream).not.toHaveBeenCalled();
  vi.mocked(fetchUpstream).mockResolvedValueOnce(new Response('', { status: 503 })); await expect(fetchAnimeRanking()).rejects.toThrow('503'); expect(setCache).not.toHaveBeenCalled();
  vi.mocked(fetchUpstream).mockResolvedValueOnce(new Response(JSON.stringify({ total: 0, data: [] }))); expect((await fetchAnimeRanking()).total).toBe(0);
});
