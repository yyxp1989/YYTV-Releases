import { describe, expect, it, vi } from 'vitest';
import { loadProfessionalRank, parseProfessionalRank } from './adult-professional-rank-providers';
import { readJavDbAnimeCatalog, readJavDbRankingPage } from './adult-metadata-providers';
import { ADULT_PROFESSIONAL_RANKS, isAdultProfessionalRank, javDbAnimePageIsOlder, javDbAnimeRankEntries, javDbAnimeRankYears, nextJavDbAnimeRankPage, type ProfessionalRankBoard } from './adult-professional-rankings';
import { professionalRankMatches } from './adult-professional-rank-matching';
import type { SearchResultItem, SourceConfig } from './types';

vi.mock('./adult-metadata-providers', async original => ({
  ...await original<typeof import('./adult-metadata-providers')>(),
  readJavDbRankingPage: vi.fn(),
  readJavDbAnimeCatalog: vi.fn(),
}));

describe('professional H rankings', () => {
  it('keeps only supported movie rankings available by URL', () => {
    expect(ADULT_PROFESSIONAL_RANKS.movie.map(rank => rank.id)).toEqual(['javdb-daily', 'javdb', 'javdb-monthly']);
    for (const id of ['fc2-daily', 'fc2', 'fc2-monthly']) expect(isAdultProfessionalRank(id)).toBe(false);
  });

  it('preserves JavDB entries and positions when a number is missing', () => {
    const row = (number: string, id = 'sample') => `<div class="item"><a href="/v/${id}"><div class="video-title"><strong>${number}</strong> 榜单片目</div></a></div>`;
    const board = parseProfessionalRank('javdb', `<div class="movie-list">${row('XY-120')}${row('未知', 'noNumber')}${row('XY-400')}</div>`);
    expect(board.entries).toEqual([
      { id: 'XY-120', number: 'XY-120', title: '榜单片目', sourcePath: '/v/sample', position: 1 },
      { id: '/v/noNumber', title: '榜单片目', sourcePath: '/v/noNumber', position: 2 },
      { id: 'XY-400', number: 'XY-400', title: '榜单片目', sourcePath: '/v/sample', position: 3 },
    ]);
  });

  it('loads each period and category from JavDB and follows its same-board high_score option', async () => {
    const request = vi.mocked(readJavDbRankingPage);
    const urls: string[] = [];
    request.mockImplementation(async query => {
      urls.push(query.toString());
      const sort = query.get('f');
      return (sort ? '' : `<a href="/rankings/movies?${query}&amp;f=high_score">高評價</a>`) +
        '<div class="movie-list"><div class="item"><a href="/v/example"><div class="video-title"><strong>XY-120</strong> 榜单片目</div></a></div></div>';
    });
    for (const rank of ADULT_PROFESSIONAL_RANKS.movie) {
      const board = await loadProfessionalRank(rank.id, new AbortController().signal, true);
      expect(board.period).toContain('高评价');
    }
    expect(urls).toEqual(['daily', 'weekly', 'monthly'].flatMap(period => [
      `p=${period}&t=censored`, `p=${period}&t=censored&f=high_score`,
    ]));
    expect(request.mock.calls.every(([, , native]) => native)).toBe(true);
  });

  it('loads the JavDB anime listing and keeps its upstream order', async () => {
    const row = (id: string, number: string) => `<div class="item"><a href="/v/${id}">
      <div class="video-title"><strong>${number}</strong> 动画像例</div></a></div>`;
    vi.mocked(readJavDbAnimeCatalog).mockResolvedValue('<div class="movie-list">' + row('first', 'XY-120').replace('</a>', '<div class="meta">2024-11-02</div></a>') + row('second', '') +
      '</div><a href="?c10=1&amp;page=3">下一页</a>');
    const signal = new AbortController().signal;
    const board = await loadProfessionalRank('javdb-anime', signal, true, 'web', 2);
    expect(readJavDbAnimeCatalog).toHaveBeenCalledWith(signal, true, 2);
    expect(board).toMatchObject({ origin: 'JavDB 动漫', period: '动漫分类', nextPage: 3, entries: [
      { id: 'XY-120', number: 'XY-120', sourcePath: '/v/first', position: 1, date: '2024-11-02' },
      { id: '/v/second', sourcePath: '/v/second' },
    ] });
  });

  it('merges anime pages in chronological order, carrying each source page and without a 200-entry cap', () => {
    const makePage = (start: number, page: number): ProfessionalRankBoard => ({
      origin: 'JavDB 动漫', period: '最新发布', nextPage: page + 1,
      entries: Array.from({ length: 48 }, (_, index) => ({ id: String(start + index), title: String(start + index) })),
    });
    const pages = [1, 48, 96, 144, 192].map((start, index) => makePage(start, index + 1));
    const merged = javDbAnimeRankEntries(pages);
    expect(merged).toHaveLength(239);
    expect(merged[47]).toMatchObject({ id: '48', page: 1, position: 48 });
    expect(merged[48]).toMatchObject({ id: '49', page: 2, position: 49 });
    expect(merged[199]).toMatchObject({ id: '200', page: 5, position: 200 });
    expect(nextJavDbAnimeRankPage(pages[3], pages.slice(0, 4))).toBe(5);
    expect(nextJavDbAnimeRankPage(pages[4], pages)).toBe(6);
    expect(nextJavDbAnimeRankPage({ ...pages[4], nextPage: undefined }, pages)).toBeUndefined();
    expect(nextJavDbAnimeRankPage(pages[0], [pages[0], pages[0]])).toBeUndefined();
  });

  it('recognizes years from confirmed release dates and stops only beyond the selected range', () => {
    expect(javDbAnimeRankYears(2026)).toEqual(['2026', '2025', '2024', '2023']);
    const board: ProfessionalRankBoard = { origin: 'JavDB', period: '最新发布', entries: [{ id: '1', title: '样例', date: '2022-12-01' }] };
    expect(javDbAnimePageIsOlder(board, '2023')).toBe(true);
    expect(javDbAnimePageIsOlder(board, '2022')).toBe(false);
    expect(javDbAnimePageIsOlder({ ...board, entries: [...board.entries, { id: '2', title: '日期未提供' }] }, '2023')).toBe(false);
  });

  const source: SourceConfig = { key: 'h-source', name: '片源', url: 'https://source.example/api', isAdult: true,
    hCatalogs: {
      movie: { ids: ['31'], names: [] },
      anime: { ids: ['32'], names: [] },
    } };
  const item: SearchResultItem = { sourceKey: source.key, sourceName: source.name, sourceUrl: source.url, vodId: '1',
    hSection: 'movie', isAdult: true, typeId: '31', name: '源内 XY-120' };
  it('matches an exact film number only in an enabled and correctly classified source', () => {
    const sameTitle = { ...item, vodId: '2', name: '榜单同名影片', cmsMetadata: { catalogNumber: 'XY-121' } };
    const entries = [{ id: 'a', number: 'XY-120', title: '榜单同名影片', position: 8 }];
    expect(professionalRankMatches('movie', entries, [source], [sameTitle, item])).toEqual([{ ...entries[0], candidates: [item] }]);
    expect(professionalRankMatches('movie', entries, [], [item])).toEqual([]);
    expect(professionalRankMatches('movie', entries, [source], [{ ...item, typeId: '32' }])).toEqual([]);
  });

  it('requires the same JavDB number or a matching title and confirmed date', () => {
    const anime = { ...item, hSection: 'anime' as const, typeId: '32', name: '電視動畫 第2季', year: '2012' };
    const entry = { id: 'javdb:sample', number: 'AN-1234', title: '电视动画 第2季', position: 12 };
    const exact = { ...anime, cmsMetadata: { catalogNumber: 'AN-1234' } };
    const different = { ...anime, cmsMetadata: { catalogNumber: 'AN-1235', releaseDate: '2026-04-03' } };
    const dateMatch = { ...anime, cmsMetadata: { releaseDate: '2026-04-03' } };
    const datedEntry = { ...entry, date: '2026-04-03' };
    expect(professionalRankMatches('anime', [entry], [source], [anime])).toEqual([]);
    expect(professionalRankMatches('anime', [entry], [source], [exact])[0]?.candidates).toEqual([exact]);
    expect(professionalRankMatches('anime', [datedEntry], [source], [dateMatch])[0]?.candidates).toEqual([dateMatch]);
    expect(professionalRankMatches('anime', [datedEntry], [source], [different])).toEqual([]);
    expect(professionalRankMatches('anime', [datedEntry], [source], [{ ...dateMatch, name: '电视动画 第1季' }])).toEqual([]);
  });

  it('用已确认的译名绑定相同集数，整部条目和其他集不绑定', () => {
    const anime = { ...item, hSection: 'anime' as const, typeId: '32' };
    const entry = { id: 'rank-84', title: 'OVA田舎にはこれくらいしか娯楽がない ＃1', date: '2026-08-27' };
    const firstEpisode = { ...anime, name: '鄉下幾乎沒有娛樂活動 第1話' };
    const secondEpisode = { ...anime, vodId: '2', name: '乡下几乎没有娱乐活动 第2集' };
    const series = { ...anime, vodId: '3', name: '乡下几乎没有娱乐活动' };
    expect(professionalRankMatches('anime', [entry], [source], [series, secondEpisode, firstEpisode])[0]?.candidates)
      .toEqual([firstEpisode]);
  });

});
