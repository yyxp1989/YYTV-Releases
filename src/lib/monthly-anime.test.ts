import { beforeEach, expect, it, vi } from 'vitest';
import { fetchSharedUpstream } from './native-upstream';
vi.mock('./native-upstream', () => ({ fetchSharedUpstream: vi.fn() }));
import { fetchMonthlyAnime } from './monthly-anime';
import { fetchUpstream, getCache, setCache } from './fetch-utils';
vi.mock('./fetch-utils', () => ({ fetchUpstream: vi.fn(), getCache: vi.fn(), setCache: vi.fn() }));
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(fetchSharedUpstream).mockResolvedValue(new Response('{}'));
});
const subject = (id: number, date: string) => ({ id, name_cn: `新番${id}`, name: `Original ${id}`, date, rating: { score: 8 } });
it('queries distinct current-month heat rankings for already-started and upcoming premieres', async () => {
  vi.mocked(fetchUpstream).mockImplementation(async (_url, init) => {
    const range = JSON.parse(init!.body as string).filter.air_date;
    return new Response(JSON.stringify({ data: range[0] === '>=2026-10-01' ? [subject(1, '2026-10-01'), subject(3, '2026-10-24')] : [subject(2, '2026-10-30')] }));
  });
  const response = await fetchMonthlyAnime('2026-10-24');
  expect(response.items.map(item => item.id)).toEqual(['bangumi:1', 'bangumi:2', 'bangumi:3']);
  const bodies = vi.mocked(fetchUpstream).mock.calls.map(([, init]) => JSON.parse(init!.body as string));
  expect(bodies.map(body => body.filter.air_date)).toEqual([['>=2026-10-01', '<2026-10-25'], ['>=2026-10-25', '<2026-11-01']]);
  expect(bodies.every(body => body.sort === 'heat' && body.filter.type[0] === 2 && body.filter.nsfw === false)).toBe(true);
  expect(response.items[0]).toMatchObject({ kind: 'anime', year: '2026', bangumiId: '1' });
});
it('excludes dates outside the current month, the other state, invalid dates, non-anime and duplicates', async () => {
  vi.mocked(fetchUpstream).mockImplementation(async () => new Response(JSON.stringify({ data: [subject(1, '2026-10-01'), subject(1, '2026-10-01'), subject(2, '2026-10-30'), subject(3, '2026-11-01'), subject(4, '1999-10-20'), subject(5, '2026-10-32'), { ...subject(6, '2026-10-01'), type: 6 }, { ...subject(7, '2026-10-01'), nsfw: true }] })));
  const response = await fetchMonthlyAnime('2026-10-24');
  expect(response.items.map(item => item.id)).toEqual(['bangumi:1', 'bangumi:2']);
});
it('does not query an empty upcoming interval on the last day of a year', async () => {
  vi.mocked(fetchUpstream).mockImplementation(async () => new Response(JSON.stringify({ data: [] })));
  await fetchMonthlyAnime('2026-12-31');
  expect(fetchUpstream).toHaveBeenCalledTimes(1);
  expect(JSON.parse(vi.mocked(fetchUpstream).mock.calls[0][1]!.body as string).filter.air_date).toEqual(['>=2026-12-01', '<2027-01-01']);
});
it('keeps a successful group visible during partial failure without caching the failed boundary', async () => {
  vi.mocked(fetchUpstream).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Response(JSON.stringify({ data: [subject(2, '2026-10-30')] })));
  const response = await fetchMonthlyAnime('2026-10-24');
  expect(response.items).toHaveLength(1); expect(response.warnings).toEqual(['已开播新番暂未获取']); expect(setCache).not.toHaveBeenCalled();
});
it('shares concurrent requests, caches successes and allows retry after a full failure', async () => {
  vi.mocked(fetchUpstream).mockRejectedValue(new Error('offline'));
  await expect(fetchMonthlyAnime('2026-10-24')).rejects.toThrow('本月新番暂时无法获取');
  vi.mocked(fetchUpstream).mockImplementation(async () => new Response(JSON.stringify({ data: [] })));
  const [first, second] = await Promise.all([fetchMonthlyAnime('2026-10-24'), fetchMonthlyAnime('2026-10-24')]);
  expect(first).toBe(second); expect(fetchUpstream).toHaveBeenCalledTimes(4);
  expect(setCache).toHaveBeenCalledWith('monthly-anime:v1:2026-10-24', first, 1800000);
  vi.mocked(getCache).mockReturnValueOnce(first); expect(await fetchMonthlyAnime('2026-10-24')).toBe(first);
});
it('supplements only verified domestic premieres and keeps Bangumi dates on matches', async () => {
  vi.mocked(fetchUpstream).mockImplementation(async () => Response.json({ data: [subject(1, '2026-10-01')] }));
  vi.mocked(fetchSharedUpstream).mockImplementation(async url => {
    if (url.includes('subject_collection')) return Response.json({ subject_collection_items: [1, 2, 3, 4].map(id => ({
      id: String(id), title: '新番' + id, year: '2026', card_subtitle: '2026 / 中国大陆 / 动画',
    })) });
    return Response.json({ pubdate: [({ 1: '2026-10-02', 2: '2026-10-31', 3: '2026-09-30', 4: '2026-10-32' } as Record<string, string>)[url.slice(-1)] + '(中国大陆)'] });
  });
  const response = await fetchMonthlyAnime('2026-10-24');
  expect(response.items.map(item => [item.id, item.date])).toEqual([['bangumi:1', '2026-10-01'], ['douban:2', '2026-10-31']]);
  expect(response.items[0].doubanId).toBe('1');
});
