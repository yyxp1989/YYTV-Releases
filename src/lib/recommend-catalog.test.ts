import { describe, it, expect } from 'vitest';
import { recommendationRatingKey, DEFAULT_CATALOG_FILTERS as defaults, readCatalogFilters, mergeRecommendations, filterRecommendations, sortRecommendations, subtitleMetadata, type RecommendItem } from './recommend-catalog';
import { bangumiDateRange, pageOffset, BEFORE_1990, catalogYearOptions } from './recommend-filters';
import { doubanCatalogUrl, bangumiSearchBody, doubanNativeItem, bangumiNativeItem } from './recommend-providers';
import { aggregateResults } from './catalog';
import { animeSearchAliases, animeTitleKey } from './season-title';
const item = (patch: Partial<RecommendItem> = {}): RecommendItem => ({ id: 'douban:1', title: '杯雪·一战成名', cover: '', kind: 'movie', year: '2026', regions: ['中国大陆'], genres: ['动作'], providers: ['douban'], doubanId: '1', doubanRating: 8, ...patch });
describe('recommendation identity and truthful rating filters', () => {
  it('merges punctuation variants across providers, retaining separate scores and source labels', () => {
    const list = mergeRecommendations([item(), item({ id: 'bangumi:2', title: '杯雪一战成名', doubanId: undefined, bangumiId: '2', providers: ['bangumi'], doubanRating: undefined, bangumiRating: 9 })]);
    expect(list).toHaveLength(1); expect(list[0]).toMatchObject({ doubanRating: 8, bangumiRating: 9, providers: ['douban', 'bangumi'] });
  });
  it('uses the Bangumi poster across pages and keeps both scores for the same anime season', () => {
    const douban = item({ kind: 'anime', id: 'douban:37028588', doubanId: '37028588', title: '欢迎来到实力至上主义教室 第四季', cover: 'db', doubanRating: 7.1 });
    const bgm = bangumiNativeItem({ id: 510710, name_cn: '欢迎来到实力至上主义的教室 第四季', date: '2026-04-01', images: { common: 'bgm' }, rating: { score: 6 } })!;
    for (const pair of [[douban, bgm], [bgm, douban]]) {
      const result = mergeRecommendations(pair);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ id: bgm.id, title: bgm.title, cover: bgm.cover, bangumiId: '510710', doubanId: '37028588', doubanRating: 7.1, bangumiRating: 6 });
      expect(mergeRecommendations([...result, ...pair])).toHaveLength(1);
    }
    expect(mergeRecommendations([douban, { ...bgm, title: bgm.title.replace('第四季', '第三季') }])).toHaveLength(2);
    expect(mergeRecommendations([douban, { ...bgm, year: '2025' }])).toHaveLength(2);
    expect(mergeRecommendations([bgm, { ...bgm, id: 'bangumi:3', bangumiId: '3' }])).toHaveLength(2);
  });
  it('keeps remakes, seasons, categories and unknown-year identities separate', () => {
    expect(mergeRecommendations([item(), item({ id:'other', year:'2025', doubanId:undefined }), item({ id:'s2', title:'杯雪 第二季', doubanId:undefined }), item({ id:'anime', kind:'anime', doubanId:undefined }), item({ id:'unknown', year:undefined, doubanId:undefined })])).toHaveLength(5);
  });
  it('never treats Bangumi score as Douban or IMDb and never accepts unknown metadata', () => {
    const x = item({ doubanRating: undefined, bangumiRating: 9.9 });
    expect(filterRecommendations([x], { ...defaults, minDouban: '8' })).toEqual([]);
    expect(filterRecommendations([x], { ...defaults, minImdb: '8' })).toEqual([]);
    expect(filterRecommendations([item({ year: undefined })], { ...defaults, year: '2026' })).toEqual([]);
  });
  it('combines real score constraints with year, region and genre', () => {
    const x = item({ imdbRating: 7.8 });
    expect(filterRecommendations([x], { ...defaults, year:'2026', region:'华语', genre:'动作', minDouban:'8', minImdb:'7' })).toEqual([x]);
    expect(filterRecommendations([x], { ...defaults, minImdb:'8' })).toEqual([]);
  });
  it.each(['movie', 'tv', 'anime'] as const)('filters the early-year group correctly for %s, excluding 1990 and unknown years', (kind) => {
    const entries = ['1895', '1959', '1965', '1979', '1989', '1990', '2026', undefined, '', 'unknown', '0000'].map((year, i) => item({ id: String(i), kind, year }));
    expect(filterRecommendations(entries, { ...defaults, kind, year: BEFORE_1990 }).map((x) => x.year)).toEqual(['1895', '1959', '1965', '1979', '1989']);
    expect(filterRecommendations(entries, { ...defaults, kind, year: '1990' }).map((x) => x.year)).toEqual(['1990']);
    expect(filterRecommendations(entries, { ...defaults, kind })).toHaveLength(entries.length);
  });
  it('orders only the selected independent score, keeping unknown last', () => {
    const a = item({ id:'a', imdbRating:7.1 }), b = item({ id:'b', imdbRating:9.1, doubanRating:5 }), c = item({id:'c'});
    expect(sortRecommendations([a,b,c], 'imdb').map((x)=>x.id)).toEqual(['b','a','c']);
  });
  it('matches the same anime romance genre across native Douban and Bangumi naming', () => {
    const douban = item({ kind: 'anime', genres: ['爱情', '动画'] });
    const bangumi = item({ id: 'bangumi:2', kind: 'anime', genres: ['恋爱'] });
    expect(filterRecommendations([douban, bangumi], { ...defaults, kind: 'anime', genre: '恋爱' })).toEqual([douban, bangumi]);
    expect(filterRecommendations([item({ genres: ['爱情'] })], { ...defaults, genre: '恋爱' })).toEqual([]);
  });
  it('uses a confirmed animation identity when a chart omitted its genre, regardless of arrival order', () => {
    const chart = item({ providers: ['hot-list'], genres: [] });
    const native = item({ kind: 'anime', genres: ['动画'] });
    for (const entries of [[chart, native], [native, chart]]) {
      const merged = mergeRecommendations(entries);
      expect(merged).toHaveLength(1); expect(merged[0].kind).toBe('anime');
      expect(filterRecommendations(merged, defaults)).toEqual([]);
    }
  });
});
describe('native source contracts', () => {
  it('uses both selected_categories and tags so Douban actually applies native category filters', () => {
    const url = new URL(doubanCatalogUrl('movie', { ...defaults, year:'2024', region:'美国', genre:'喜剧', minDouban:'7', sort:'douban' }, 20));
    expect(JSON.parse(url.searchParams.get('selected_categories')!)).toEqual({ 类型:'喜剧', 地区:'美国' });
    expect(url.searchParams.get('tags')).toBe('喜剧,美国,2024');
    expect(url.searchParams.get('score_range')).toBe('7,10');
    expect(url.searchParams.get('start')).toBe('20'); expect(url.searchParams.get('sort')).toBe('S');
  });
  it('uses Bangumi meta tags rather than imprecise community tags', () => {
    expect(bangumiSearchBody({ ...defaults, kind:'anime', year:'2024', quarter:'2', region:'日本', genre:'恋爱', format:'TV', minBangumi:'7' })).toMatchObject({ filter:{ type:[2], meta_tags:['TV','恋爱','日本'], air_date:['>=2024-04-01','<2024-07-01'], rating:['>=7'] } });
  });
  it('sends the anime genre as an additional Douban native tag instead of silently discarding it', () => {
    const url = new URL(doubanCatalogUrl('tv', { ...defaults, kind: 'anime', source: 'douban', genre: '恋爱', year: '2024' }, 0));
    expect(JSON.parse(url.searchParams.get('selected_categories')!)).toMatchObject({ 类型: '动画', 形式: '电视剧' });
    expect(url.searchParams.get('tags')).toBe('动画,爱情,2024');
  });
  it('rejects non-subject chart cards and includes native variety in TV rather than Movie', () => {
    expect(doubanNativeItem({ id: 'movie_comedy', type: 'chart', title: '高分经典喜剧片榜' }, 'movie')).toBeUndefined();
    expect(doubanNativeItem({ id: '123', type: 'chart', title: '榜单入口' }, 'movie')).toBeUndefined();
    expect(doubanNativeItem({ id: '123', type: 'tv', title: '剧集' }, 'movie')).toBeUndefined();
    expect(doubanNativeItem({ id: '123', type: 'tv', title: '综艺', card_subtitle: '2026 / 中国大陆 / 真人秀' }, 'tv')).toMatchObject({ kind: 'tv', tvType: 'variety' });
    expect(doubanNativeItem({ id: '123', type: 'tv', title: '纪录剧集', card_subtitle: '2026 / 中国大陆 / 纪录片' }, 'tv')).toMatchObject({ kind: 'tv' });
  });
  it('uses a real variety genre together with the requested year, country and secondary genre', () => {
    const url = new URL(doubanCatalogUrl('tv', { ...defaults, kind: 'tv', tvType: 'variety', year: '2024', region: '韩国', genre: '音乐' }, 20, '2024', '真人秀'));
    expect(JSON.parse(url.searchParams.get('selected_categories')!)).toEqual({ 类型: '真人秀', 地区: '韩国', 形式: '综艺' });
    expect(url.searchParams.get('tags')).toBe('真人秀,音乐,韩国,2024');
    expect(url.searchParams.get('start')).toBe('20');
  });
  it('handles every quarter boundary, including the next year', () => {
    expect(bangumiDateRange('2024','')).toEqual(['>=2024-01-01','<2025-01-01']);
    expect(bangumiDateRange('2024','4')).toEqual(['>=2024-10-01','<2025-01-01']);
    expect(bangumiSearchBody({ ...defaults, kind: 'anime', year: BEFORE_1990 })).toMatchObject({ filter: { air_date: ['>=1895-01-01', '<1990-01-01'] } });
  });
  it('preserves native score attribution and metadata without discarding a missing poster', () => {
    expect(doubanNativeItem({ id:'1',title:'x',year:'2024',card_subtitle:'2024 / 美国 日本 / 剧情 动画 / a',rating:{value:8}},'movie')).toMatchObject({kind:'anime',doubanRating:8,regions:['美国','日本'],genres:['剧情','动画'],cover:''});
    expect(bangumiNativeItem({id:2,name:'y',date:'2024-05-01',meta_tags:['TV','日本','恋爱'],platform:'TV',rating:{score:8.5}})).toMatchObject({bangumiRating:8.5,year:'2024',format:'TV',regions:['日本']});
  });
  it('extracts the chart metadata that the old adapter discarded', () => {
    expect(subtitleMetadata('2025 / 英国 美国 / 剧情 爱情 / a')).toEqual({year:'2025',regions:['英国','美国'],genres:['剧情','爱情']});
  });
});
describe('filter validation', () => {
  it('offers individual years through 1990 followed by one early-year option, retaining All and next year', () => {
    const options = catalogYearOptions(2026);
    expect(options).toHaveLength(40);
    expect(options.slice(0, 2)).toEqual([{ value: '', label: '全部年份' }, { value: '2027', label: '2027' }]);
    expect(options.slice(-2)).toEqual([{ value: '1990', label: '1990' }, { value: BEFORE_1990, label: '1990年之前' }]);
    expect(options.some((option) => /^\d{4}$/.test(option.value) && +option.value < 1990)).toBe(false);
    expect(readCatalogFilters(new URLSearchParams({ year: BEFORE_1990 })).year).toBe(BEFORE_1990);
  });
  it('accepts history filters and rejects invalid values and pagination', () => {
    expect(readCatalogFilters(new URLSearchParams('kind=anime&year=1998&quarter=4&format=TV'))).toMatchObject({kind:'anime',year:'1998',quarter:'4',format:'TV'});
    for (const query of ['year=abcd','year=1700','minImdb=99','source=http://localhost','kind=movie&format=TV','kind=anime&quarter=2']) expect(() => readCatalogFilters(new URLSearchParams(query))).toThrow();
    expect(() => pageOffset(new URLSearchParams('pageStart=Infinity'))).toThrow();
  });
});

it('rating keys track native identities but never reuse a moving chart rank for another film', () => {
  const old = item({id:'baidu_0',doubanId:undefined,title:'电影甲'});
  expect(recommendationRatingKey(old)).not.toBe(recommendationRatingKey({...old,title:'电影乙'}));
  expect(recommendationRatingKey(item())).toBe(recommendationRatingKey(item({id:'another-provider'})));
  expect(recommendationRatingKey(item())).not.toBe(recommendationRatingKey(item({year:'2025'})));
});

it('keeps both source names through repeated merges and respects season and part boundaries', () => {
  const db = item({ kind: 'anime', title: '赛博朋克：边缘行者 第二季' });
  const bgm = bangumiNativeItem({ id: 2, name_cn: '赛博朋克：边缘行者 2', date: '2026' })!;
  for (const pair of [[db, bgm], [bgm, db]]) {
    const merged = mergeRecommendations([...pair, ...pair]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ title: bgm.title, titleAliases: [db.title], doubanRating: 8 });
  }
  expect(mergeRecommendations([db, { ...bgm, title: '赛博朋克：边缘行者 3' }])).toHaveLength(2);
  expect(mergeRecommendations([db, { ...bgm, title: '赛博朋克：边缘行者 第二季 后篇' }])).toHaveLength(2);
  expect(mergeRecommendations([{ ...db, title: '无职转生Ⅲ 到了异世界就拿出真本事' },
    { ...bgm, title: '无职转生 第三季 ～到了异世界就拿出真本事～' }])).toHaveLength(1);
});

it.each([
  ['轨道动画Ⅱ', '轨道动画 II'],
  ['轨道动画：Ⅱ', '轨道动画:II'],
  ['轨道动画 第２季', '轨道动画 第2季'],
  ['轨道动画 Ⅱ 后篇', '轨道动画 第２季 后篇'],
])('merges equivalent anime season titles %s and %s', (doubanTitle, bangumiTitle) => {
  const douban = item({ kind: 'anime', title: doubanTitle });
  const bangumi = bangumiNativeItem({ id: 2, name_cn: bangumiTitle, date: '2026' })!;
  expect(mergeRecommendations([douban, bangumi])).toEqual([
    expect.objectContaining({ title: bangumiTitle, titleAliases: [doubanTitle] }),
  ]);
  const searchResults = [doubanTitle, bangumiTitle, '轨道动画 第3季'].map((name, index) => ({
    name, year: '2026', sourceKey: 'cms', sourceName: 'CMS', vodId: String(index),
  }));
  const groups = aggregateResults(searchResults, { titleKey: row => animeTitleKey(row.name) });
  expect(groups.map(group => group.items.length)).toEqual([2, 1]);
});

it('generates a Roman season alias and leaves ordinary words ending in Roman letters alone', () => {
  expect(animeSearchAliases('轨道动画 第２季')).toContain('轨道动画 II');
  expect(animeSearchAliases('Matrix')).toEqual([]);
});

it.each(['movie','tv','anime'] as const)('keeps distinct %s titles when known IDs disagree', kind => {
  expect(mergeRecommendations([item({kind}), item({kind, doubanId:'2',id:'douban:2'})])).toHaveLength(2);
});
