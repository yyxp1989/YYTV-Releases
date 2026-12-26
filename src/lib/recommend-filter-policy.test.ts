import { describe, expect, it } from 'vitest';
import { DEFAULT_CATALOG_FILTERS as defaults, readCatalogFilters, type CatalogFilters } from './recommend-catalog';
import { assertCatalogFilterCompatibility, catalogCapabilities, catalogHotLists, normalizeCatalogFilters, transitionCatalogFilters } from './recommend-filter-policy';
import { BEFORE_1990 } from './recommend-filters';

const anime = (patch: Partial<CatalogFilters> = {}): CatalogFilters => ({ ...defaults, kind: 'anime', ...patch });

describe('category, source and mode capabilities', () => {
  it('keeps movie charts separate while TV includes both drama and variety charts', () => {
    expect(catalogHotLists('anime').map((list) => list.id)).toEqual(['douban_movie_weekly']);
    expect(catalogHotLists('movie').map((list) => list.id)).toEqual(['douban_movie_weekly']);
    expect(catalogHotLists('tv').map((list) => list.id)).toEqual(['douban_tv_chinese', 'douban_tv_global', 'douban_show_chinese', 'douban_show_global', 'baidu_teleplay']);
    expect(catalogHotLists('tv', 'series').map((list) => list.id)).toEqual(['douban_tv_chinese', 'douban_tv_global', 'baidu_teleplay']);
    expect(catalogHotLists('tv', 'variety').map((list) => list.id)).toEqual(['douban_show_chinese', 'douban_show_global']);
  });
  it.each(['movie', 'tv'] as const)('never offers anime sources, native fields, romance aliases or Bangumi scoring in %s', (kind) => {
    const c = catalogCapabilities({ ...defaults, kind });
    expect(c.sources.map((source) => source.value)).not.toContain('bangumi');
    expect(c.showNativeAnime || c.showBangumiScore || c.showMode || c.showWeekday).toBe(false);
    expect(c.genres).not.toContain('机战');
    expect(c.genres.includes('真人秀')).toBe(kind === 'tv');
    expect(c.showTvType).toBe(kind === 'tv');
    expect(c.sorts.map((sort) => sort.value)).not.toContain('bangumi');
  });
  it('exposes native anime fields only in All/Bangumi and offers source-compatible genres', () => {
    const all = catalogCapabilities(anime()), bgm = catalogCapabilities(anime({ source: 'bangumi' }));
    const douban = catalogCapabilities(anime({ source: 'douban' })), chart = catalogCapabilities(anime({ source: 'hot-list' }));
    expect(all.showNativeAnime && bgm.showNativeAnime).toBe(true);
    expect(douban.showNativeAnime || douban.showBangumiScore || chart.showMode).toBe(false);
    expect(all.genres).toContain('机战'); expect(douban.genres).not.toContain('机战');
    expect(douban.genres).toContain('恋爱'); expect(bgm.genres).not.toContain('动作');
    expect(all.genres.filter((genre) => ['爱情', '恋爱'].includes(genre))).toEqual(['恋爱']);
  });
  it('removes duplicate country, genre and newest-sort presets from collections', () => {
    const movie = catalogCapabilities({ ...defaults, source: 'douban' });
    const tv = catalogCapabilities({ ...defaults, kind: 'tv', source: 'douban' });
    expect(movie.collections).toEqual(['经典', '可播放', '豆瓣高分', '冷门佳片', '成长']);
    expect(tv.collections).toEqual([]);
    expect(catalogCapabilities(anime({ source: 'douban' })).collections).toEqual(['豆瓣高分']);
  });
});

describe('explicit user transitions and hidden constraints', () => {
  it('clears incompatible TV charts and genres when selecting a subtype, then hides that subtype outside TV', () => {
    const tv = { ...defaults, kind: 'tv' as const, source: 'hot-list' as const, hotList: 'douban_show_chinese', genre: '真人秀', year: '2026', minImdb: '7' };
    const series = transitionCatalogFilters(tv, { tvType: 'series' });
    expect(series).toMatchObject({ tvType: 'series', hotList: '', genre: '', year: '2026', minImdb: '7' });
    expect(catalogCapabilities(series).genres).not.toContain('真人秀');
    for (const kind of ['movie', 'anime'] as const) {
      const next = transitionCatalogFilters({ ...tv, tvType: 'variety' }, { kind });
      expect(next).toMatchObject({ kind, tvType: '', hotList: '', genre: '' });
      expect(catalogCapabilities(next).showTvType).toBe(false);
      expect(() => assertCatalogFilterCompatibility(next)).not.toThrow();
    }
  });
  it('clears and hides the dependent quarter for the early-year group while preserving other anime conditions', () => {
    const f = transitionCatalogFilters(anime({ year: '2024', quarter: '2', format: 'TV', origin: '原创', region: '日本' }), { year: BEFORE_1990 });
    expect(f).toMatchObject({ year: BEFORE_1990, quarter: '', format: 'TV', origin: '原创', region: '日本' });
    expect(catalogCapabilities(f)).toMatchObject({ showQuarter: false, showNativeAnime: true });
    expect(() => assertCatalogFilterCompatibility(f)).not.toThrow();
    expect(catalogCapabilities(transitionCatalogFilters(f, { year: '1990' })).showQuarter).toBe(true);
    expect(() => assertCatalogFilterCompatibility({ ...f, quarter: '2' })).toThrow('具体年份');
  });
  it('entering weekly calendar retains the chosen All source and clears historical metadata without clearing independent ratings', () => {
    const f = transitionCatalogFilters(anime({ year: '2024', quarter: '2', region: '日本', genre: '恋爱', format: 'TV', origin: '漫画改', minDouban: '7', minImdb: '6', minBangumi: '8' }), { mode: 'calendar' });
    expect(f).toMatchObject({ source: 'all', mode: 'calendar', year: '', quarter: '', region: '', genre: '', format: '', origin: '', minDouban: '7', minImdb: '6', minBangumi: '8' });
    const c = catalogCapabilities(f);
    expect(c.showWeekday && c.showBangumiScore).toBe(true);
    expect(c.showYear || c.showRegion || c.showGenre || c.showNativeAnime || c.showSource).toBe(false);
    expect(transitionCatalogFilters({ ...f, weekday: '5' }, { mode: 'catalog' }).weekday).toBe('');
  });
  it('changing to Douban preserves valid common constraints while removing hidden native conditions and unsupported sorting', () => {
    const f = transitionCatalogFilters(anime({ source: 'bangumi', year: '2024', quarter: '2', format: 'TV', origin: '原创', genre: '机战', minBangumi: '7', minImdb: '6', region: '日本', sort: 'bangumi' }), { source: 'douban' });
    expect(f).toMatchObject({ source: 'douban', year: '2024', region: '日本', minImdb: '6', quarter: '', format: '', origin: '', genre: '', minBangumi: '', sort: 'heat' });
    expect(() => assertCatalogFilterCompatibility(f)).not.toThrow();
  });
  it('quarter selection supplies a year without switching sources; clearing the year clears the dependent quarter', () => {
    const f = transitionCatalogFilters(anime(), { quarter: '3' });
    expect(f).toMatchObject({ source: 'all', quarter: '3', year: String(new Date().getFullYear()) });
    expect(transitionCatalogFilters(f, { year: '' }).quarter).toBe('');
  });
  it('removes a source-incompatible genre when enabling a native Bangumi condition', () => {
    const f = transitionCatalogFilters(anime({ genre: '动作' }), { minBangumi: '7' });
    expect(f.genre).toBe(''); expect(f.source).toBe('all');
    expect(catalogCapabilities(f).genres).not.toContain('动作');
  });
  it('a title-only chart clears unsupported metadata and date sort while retaining independent rating filters', () => {
    const f = transitionCatalogFilters({ ...defaults, kind: 'tv', source: 'hot-list', year: '2024', region: '中国', genre: '剧情', sort: 'date', minImdb: '7' }, { hotList: 'baidu_teleplay' });
    expect(f).toMatchObject({ year: '', region: '', genre: '', sort: 'heat', minImdb: '7' });
    const c = catalogCapabilities(f); expect(c.showYear || c.showRegion || c.showGenre).toBe(false);
    expect(c.sorts.map((sort) => sort.value)).not.toContain('date');
  });
});

describe('saved preference migration and request validation', () => {
  it.each(['movie', 'tv', 'anime'] as const)('migrates saved pre-1990 %s filters to the new group without resetting other preferences', (kind) => {
    const f = readCatalogFilters(new URLSearchParams({ kind, year: '1989', region: '欧美', minImdb: '7', ...(kind === 'anime' ? { quarter: '2', format: 'TV' } : {}) }), true);
    expect(f).toMatchObject({ kind, year: BEFORE_1990, region: '欧美', minImdb: '7', quarter: '' });
    if (kind === 'anime') expect(f.format).toBe('TV');
    expect(readCatalogFilters(new URLSearchParams({ kind, year: '1990' }), true).year).toBe('1990');
    expect(readCatalogFilters(new URLSearchParams({ kind, year: '1989' })).year).toBe('1989');
    expect(() => assertCatalogFilterCompatibility(f)).not.toThrow();
  });
  it('restores valid fields even when another old field is invalid or belongs to a different source', () => {
    const f = readCatalogFilters(new URLSearchParams('kind=anime&source=douban&year=2024&region=日本&quarter=2&format=TV&minImdb=99&genre=机战&sort=bangumi'), true);
    expect(f).toMatchObject({ kind: 'anime', source: 'douban', year: '2024', region: '日本', quarter: '', format: '', minImdb: '', genre: '', sort: 'heat' });
  });
  it.each([
    ['kind=tv&source=douban&doubanTag=韩剧', { kind: 'tv', region: '韩国', doubanTag: '' }],
    ['kind=tv&source=douban&doubanTag=美剧&year=2024', { kind: 'tv', region: '欧美', year: '2024', doubanTag: '' }],
    ['kind=movie&source=douban&doubanTag=动作&minImdb=7', { kind: 'movie', genre: '动作', minImdb: '7', doubanTag: '' }],
    ['kind=anime&source=douban&doubanTag=日本动画', { kind: 'anime', region: '日本', doubanTag: '' }],
    ['kind=movie&source=douban&doubanTag=最新', { kind: 'movie', sort: 'date', doubanTag: '' }],
    ['kind=tv&source=hot-list&hotList=douban_show_chinese&year=2024', { kind: 'tv', hotList: 'douban_show_chinese', year: '2024' }],
    ['kind=tv&source=douban&doubanTag=综艺&year=2024', { kind: 'tv', tvType: 'variety', doubanTag: '', year: '2024' }],
  ])('migrates a legacy preset without resetting unrelated preferences: %s', (query, expected) => {
    const f = readCatalogFilters(new URLSearchParams(query), true);
    expect(f).toMatchObject(expected); expect(() => assertCatalogFilterCompatibility(f)).not.toThrow();
  });
  it.each([
    'kind=anime&source=hot-list&hotList=douban_show_global',
    'kind=movie&source=hot-list&hotList=douban_tv_global',
    'kind=tv&tvType=series&source=hot-list&hotList=douban_show_chinese',
    'kind=tv&tvType=variety&source=hot-list&hotList=baidu_teleplay',
    'kind=movie&tvType=variety',
    'kind=anime&tvType=variety',
    'kind=tv&tvType=other',
    'kind=anime&source=douban&format=TV',
    'kind=anime&source=douban&sort=bangumi',
    'kind=anime&source=douban&genre=机战',
    'kind=anime&mode=calendar&year=2024',
    'kind=anime&weekday=5',
    'kind=movie&source=all&doubanTag=经典',
    'kind=tv&source=douban&doubanTag=综艺',
    'kind=tv&source=hot-list&hotList=baidu_teleplay&region=中国',
    'kind=tv&source=hot-list&hotList=baidu_teleplay&sort=date',
  ])('rejects an invisible or incompatible API constraint: %s', (query) => {
    expect(() => readCatalogFilters(new URLSearchParams(query))).toThrow();
  });
  it('normalization is idempotent and every restored category/source/mode can round-trip through API validation', () => {
    for (const kind of ['anime', 'movie', 'tv'] as const) for (const source of ['all', 'douban', 'bangumi', 'hot-list'] as const) for (const mode of ['catalog', 'calendar'] as const) {
      const f = normalizeCatalogFilters({ ...defaults, kind, source, mode, year: '2024', region: '日本', quarter: '2', weekday: '5', format: 'TV', origin: '原创', genre: '机战', minBangumi: '8', minDouban: '7', sort: 'bangumi', hotList: 'douban_show_chinese', doubanTag: '美剧' });
      expect(normalizeCatalogFilters(f)).toEqual(f);
      expect(readCatalogFilters(new URLSearchParams({ ...f }))).toEqual(f);
    }
  });
});
