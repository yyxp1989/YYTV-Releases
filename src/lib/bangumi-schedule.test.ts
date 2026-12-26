import { beforeEach, expect, it, vi } from 'vitest';
import { bangumiScheduleDays, fetchBangumiSchedule } from './recommend-providers';
import { fetchUpstream, getCache, setCache } from './fetch-utils';
vi.mock('./fetch-utils', () => ({ fetchUpstream: vi.fn(), getCache: vi.fn(), setCache: vi.fn() }));
beforeEach(() => vi.resetAllMocks());
const subject = { id: 975, type: 2, name: 'ONE PIECE', name_cn: '航海王', air_date: '1999-10-20', rating: { score: 8.2 } };

it('returns seven ordered days and preserves old ongoing anime, identity and missing-cover titles', () => {
  const days = bangumiScheduleDays([{ weekday: { id: 3 }, items: [subject] }]);
  expect(days.map(day => day.weekday)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(days[2].items).toEqual([expect.objectContaining({ id: 'bangumi:975', bangumiId: '975', title: '航海王', originalTitle: 'ONE PIECE', year: '1999', weekday: 3, kind: 'anime', bangumiRating: 8.2, cover: '' })]);
  expect(days[0].items).toEqual([]);
});
it('deduplicates only inside a weekday and keeps a title airing twice in one week', () => {
  const days = bangumiScheduleDays([{ weekday: { id: 1 }, items: [subject, subject] }, { weekday: { id: 1 }, items: [subject, { ...subject, id: 2 }] }, { weekday: { id: 5 }, items: [subject] }]);
  expect(days[0].items.map(item => item.id)).toEqual(['bangumi:975', 'bangumi:2']);
  expect(days[4].items).toEqual([expect.objectContaining({ id: 'bangumi:975', weekday: 5 })]);
});
it('skips invalid weekdays, non-anime and dirty records without hiding the remaining schedule', () => {
  const days = bangumiScheduleDays([null, { weekday: { id: 8 }, items: [subject] }, { weekday: { id: 1.5 }, items: [subject] }, { weekday: { id: 2 }, items: [null, {}, { ...subject, id: -1 }, { ...subject, type: 6 }, { id: 2, name: '   ' }, { id: 3, name_cn: 123 }, { ...subject, name_cn: '  ', images: null }, { id: 4, name: 'No score', rating: { score: 11 } }] }]);
  expect(days[1].items).toHaveLength(2);
  expect(days[1].items[0].title).toBe('ONE PIECE');
  expect(days[1].items[1].bangumiRating).toBeUndefined();
});
it('distinguishes a valid empty day from unavailable or malformed upstream data', () => {
  expect(bangumiScheduleDays([{ weekday: { id: 1 }, items: [] }])).toHaveLength(7);
  for (const invalid of [null, {}, [], [{ weekday: { id: 8 }, items: [] }], [{ weekday: { id: 1 }, items: 'invalid' }]]) expect(() => bangumiScheduleDays(invalid)).toThrow();
});
it('shares concurrent calendar requests and caches the complete successful schedule', async () => {
  vi.mocked(fetchUpstream).mockResolvedValue(new Response(JSON.stringify([{ weekday: { id: 3 }, items: [subject] }])));
  const [a, b] = await Promise.all([fetchBangumiSchedule(), fetchBangumiSchedule()]);
  expect(a).toBe(b); expect(a.fetchedAt).toBeGreaterThan(0);
  expect(fetchUpstream).toHaveBeenCalledTimes(1);
  expect(fetchUpstream).toHaveBeenCalledWith('https://api.bgm.tv/calendar', expect.objectContaining({ timeoutMs: 20_000 }));
  expect(setCache).toHaveBeenCalledWith('recommend-bangumi-weekly-v1', a, 600000);
  vi.mocked(getCache).mockReturnValueOnce(a);
  expect(await fetchBangumiSchedule()).toBe(a); expect(fetchUpstream).toHaveBeenCalledTimes(1);
});
it('does not cache failures and permits a fresh retry', async () => {
  vi.mocked(fetchUpstream).mockResolvedValueOnce(new Response('', { status: 503 }));
  await expect(fetchBangumiSchedule()).rejects.toThrow('503'); expect(setCache).not.toHaveBeenCalled();
  vi.mocked(fetchUpstream).mockResolvedValueOnce(new Response(JSON.stringify([{ weekday: { id: 3 }, items: [subject] }])));
  expect((await fetchBangumiSchedule()).days[2].items).toHaveLength(1);
  expect(fetchUpstream).toHaveBeenCalledTimes(2);
});
