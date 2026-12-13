import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_CATALOG_FILTERS as defaults, filterRecommendations, mergeRecommendations, readCatalogFilters, type RecommendItem } from './recommend-catalog';
import { fetchRecommendationCatalog } from './recommend-providers';
import { fetchUpstream } from './fetch-utils';
import { fetchHotList } from './douban-weekly';
import { BEFORE_1990 } from './recommend-filters';

vi.mock('./fetch-utils', () => ({ fetchUpstream: vi.fn(), getCache: vi.fn(), setCache: vi.fn() }));
vi.mock('./douban-weekly', () => ({ fetchHotList: vi.fn() }));
beforeEach(() => vi.clearAllMocks());
const native = (id: string, genre: string, year = '2026', region = '中国大陆') => ({ id, title: `节目${id}`, type: 'tv', year, card_subtitle: `${year} / ${region} / ${genre}` });
const json = (value: unknown) => new Response(JSON.stringify(value));
const item = (id: string, genres: string[], patch: Partial<RecommendItem> = {}): RecommendItem => ({ id, title: id, cover: '', kind: 'tv', regions: [], genres, providers: ['douban'], ...patch });

it('defaults to series plus variety and round-trips the optional content filter', () => {
  const all = readCatalogFilters(new URLSearchParams('kind=tv'));
  const entries = [item('series', ['剧情']), item('show', ['真人秀']), item('talk', ['脱口秀']), item('show-chart', [], { tvType: 'variety' })];
  expect(all.tvType).toBe('');
  expect(filterRecommendations(entries, all)).toEqual(entries);
  expect(filterRecommendations(entries, { ...all, tvType: 'series' }).map(x => x.id)).toEqual(['series']);
  expect(filterRecommendations(entries, { ...all, tvType: 'variety' }).map(x => x.id)).toEqual(['show', 'talk', 'show-chart']);
  for (const tvType of ['series', 'variety'] as const) {
    const f = { ...all, tvType, year: '2024', minDouban: '7' };
    expect(readCatalogFilters(new URLSearchParams({ ...f }), true)).toEqual(f);
  }
});

it('merges trustworthy variety attribution even when a less specific source arrived first', () => {
  const base = item('same', [], { doubanId: '123', tvType: 'series' });
  const chart = item('chart', [], { doubanId: '123', tvType: 'variety', providers: ['hot-list'] });
  for (const list of [[base, chart], [chart, base]]) {
    const merged = mergeRecommendations(list);
    expect(merged).toHaveLength(1);
    expect(merged[0].tvType).toBe('variety');
    expect(filterRecommendations(merged, { ...defaults, kind: 'tv', tvType: 'series' })).toEqual([]);
  }
});

it('interleaves real series and variety, using a trusted hot collection without trusting the format selector', async () => {
  vi.mocked(fetchUpstream).mockImplementation(async input => {
    const u = new URL(input), tags = u.searchParams.get('tags') || '';
    if (u.pathname.includes('/subject_collection/')) return json({ subject_collection_items: [native('2', '音乐')], total: 1 });
    if (tags === '真人秀') return json({ items: [native('3', '真人秀'), native('90', '剧情')], total: 2 });
    if (tags === '脱口秀') return json({ items: [native('4', '脱口秀')], total: 1 });
    return json({ items: [native('1', '剧情'), native('5', '爱情')], total: 2 });
  });
  const all = await fetchRecommendationCatalog({ ...defaults, kind: 'tv', source: 'douban' }, 0);
  expect(all.items.slice(0, 4).map(x => x.id)).toEqual(['douban:1', 'douban:2', 'douban:5', 'douban:3']);
  expect(all.items.find(x => x.id === 'douban:2')).toMatchObject({ kind: 'tv', tvType: 'variety', genres: ['音乐'] });
  expect(all.items.some(x => x.id === 'douban:90')).toBe(false);
  const variety = await fetchRecommendationCatalog({ ...defaults, kind: 'tv', tvType: 'variety', source: 'douban' }, 0);
  expect(variety.items.map(x => x.id)).toEqual(['douban:2', 'douban:3', 'douban:4']);
  expect(variety.items.every(x => x.kind === 'tv' && x.tvType === 'variety')).toBe(true);
});

it('keeps subtype, real country, year and genre constraints on later pages, excluding mismatched native responses', async () => {
  const queries: URL[] = [];
  vi.mocked(fetchUpstream).mockImplementation(async input => {
    const u = new URL(input); queries.push(u);
    const country = JSON.parse(u.searchParams.get('selected_categories')!).地区;
    const talk = u.searchParams.get('tags')!.startsWith('脱口秀');
    const items = Array.from({ length: 20 }, (_, i) => native(`${country === '日本' ? 1 : 2}${talk ? 1 : 2}${i}`, `${talk ? '脱口秀' : '真人秀'} 音乐`, '2024', country));
    items[18] = native('90', '剧情 音乐', '2024', country);
    items[19] = native('91', '真人秀 音乐', '2023', country);
    return json({ items, total: 60 });
  });
  const f = { ...defaults, kind: 'tv' as const, tvType: 'variety' as const, source: 'douban' as const, year: '2024', region: '日韩', genre: '音乐' };
  const result = await fetchRecommendationCatalog(f, 20);
  expect(result.nextStart).toBe(40);
  expect(result.items).toHaveLength(72);
  expect(result.items.every(x => x.tvType === 'variety' && x.year === '2024' && x.genres.includes('音乐'))).toBe(true);
  expect(queries).toHaveLength(4);
  expect(queries.every(u => u.searchParams.get('start') === '20' && u.searchParams.get('tags')!.includes('音乐') && u.searchParams.get('tags')!.endsWith(',2024'))).toBe(true);
  expect(new Set(queries.map(u => JSON.parse(u.searchParams.get('selected_categories')!).地区))).toEqual(new Set(['日本', '韩国']));
  expect(queries.every(u => !u.pathname.includes('/subject_collection/'))).toBe(true);
});

it('bounds the expanded early-year variety query fanout and keeps partial results retryable', async () => {
  let active = 0, max = 0;
  const queried: string[] = [];
  vi.mocked(fetchUpstream).mockImplementation(async input => {
    const tags = new URL(input).searchParams.get('tags')!; queried.push(tags);
    active++; max = Math.max(max, active); await new Promise(resolve => setTimeout(resolve, 2)); active--;
    if (tags.includes('70年代')) throw new Error('temporary outage');
    return json({ items: [native(String(queried.indexOf(tags) + 1), tags.startsWith('真人秀') ? '真人秀' : '脱口秀', '1989', '日本')], total: 1 });
  });
  const result = await fetchRecommendationCatalog({ ...defaults, kind: 'tv', tvType: 'variety', source: 'douban', year: BEFORE_1990 }, 0);
  expect(result.items).toHaveLength(6);
  expect(max).toBeLessThanOrEqual(3);
  expect(queried).toHaveLength(8);
  expect(queried.join(',')).not.toContain(BEFORE_1990);
  expect(result.feeds[0].error).toContain('70年代');
});

it('keeps variety available if the drama feed fails and never leaks it into series-only or Movie', async () => {
  vi.mocked(fetchUpstream).mockImplementation(async input => {
    const u = new URL(input);
    if (u.searchParams.get('tags') === '') throw new Error('drama offline');
    return u.pathname.includes('/subject_collection/') ? json({ subject_collection_items: [native('2', '真人秀')], total: 1 }) : json({ items: [native('2', '真人秀')], total: 1 });
  });
  const result = await fetchRecommendationCatalog({ ...defaults, kind: 'tv', source: 'douban' }, 0);
  expect(result.items.map(x => x.id)).toEqual(['douban:2']);
  expect(result.feeds.find(x => x.id === 'douban-tv')?.error).toBe('drama offline');
  vi.mocked(fetchUpstream).mockImplementation(async () => json({ items: [native('2', '真人秀')], total: 1 }));
  expect((await fetchRecommendationCatalog({ ...defaults, kind: 'tv', tvType: 'series', source: 'douban' }, 0)).items).toEqual([]);
  expect((await fetchRecommendationCatalog({ ...defaults, source: 'douban' }, 0)).items).toEqual([]);
});

it('uses only matching variety charts and preserves their explicit classification when metadata is incomplete', async () => {
  vi.mocked(fetchHotList).mockImplementation(async id => [{ id: id === 'douban_show_chinese' ? '1' : '2', title: id, cover: '', rating: '8' }]);
  const result = await fetchRecommendationCatalog({ ...defaults, kind: 'tv', tvType: 'variety', source: 'hot-list' }, 0);
  expect(vi.mocked(fetchHotList).mock.calls.map(([id]) => id)).toEqual(['douban_show_chinese', 'douban_show_global']);
  expect(result.items.every(x => x.kind === 'tv' && x.tvType === 'variety')).toBe(true);
  expect(fetchUpstream).not.toHaveBeenCalled();
});
