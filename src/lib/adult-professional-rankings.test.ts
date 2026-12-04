import { describe, expect, it, vi } from 'vitest';
import { loadProfessionalRank, parseProfessionalRank } from './adult-professional-rank-providers';
import { readJavDbAnimeCatalog, readJavDbRankingPage } from './adult-metadata-providers';
import { ADULT_PROFESSIONAL_RANKS } from './adult-professional-rankings';
import { professionalRankMatches } from './adult-professional-rank-matching';
import type { SearchResultItem, SourceConfig } from './types';

vi.mock('./adult-metadata-providers', async original => ({
  ...await original<typeof import('./adult-metadata-providers')>(),
  readJavDbRankingPage: vi.fn(),
  readJavDbAnimeCatalog: vi.fn(),
}));

describe('professional H rankings', () => {
  it('preserves JavDB entries and positions when a number is missing', () => {
    const row = (number: string, id = 'sample') => `<div class="item"><a href="/v/${id}"><div class="video-title"><strong>${number}</strong> 榜单片目</div></a></div>`;
    const board = parseProfessionalRank('javdb', `<div class="movie-list">${row('XY-120')}${row('未知', 'noNumber')}${row('XY-400')}</div>`);
    expect(board.entries).toEqual([
      { id: 'XY-120', number: 'XY-120', title: '榜单片目', sourcePath: '/v/sample', position: 1 },
      { id: '/v/noNumber', title: '榜单片目', sourcePath: '/v/noNumber', position: 2 },
      { id: 'XY-400', number: 'XY-400', title: '榜单片目', sourcePath: '/v/sample', position: 3 },
    ]);
  });

  it('sorts the returned JavDB FC2 entries by rating when the page has no high score control', () => {
    const row = (number: string, score: string) => `<div class="item"><a href="/v/item${number}">
      <div class="cover"><img src="/placeholder.jpg" data-src="https://c0.jdbstatic.com/covers/poster.jpg"></div>
      <div class="video-title"><strong>FC2-${number}</strong> 榜单片目</div>
      <div class="score"><span class="value">${score}</span></div></a></div>`;
    const html = '<div class="movie-list">' + row('5008750', '7.25分, 120人評價') + row('5008751', '9.1分, 100人評價') + '</div>';
    const board = parseProfessionalRank('fc2', html);
    expect(board).toMatchObject({ origin: 'JavDB FC2 榜', period: '周榜 · 高评价', entries: [
      { id: 'FC2-PPV-5008751', position: 1, cover: 'https://c0.jdbstatic.com/covers/poster.jpg' },
      { id: 'FC2-PPV-5008750', position: 2 },
    ] });
    expect(parseProfessionalRank('fc2', html, true).entries[0].id).toBe('FC2-PPV-5008750');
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
    expect(urls).toEqual(['censored', 'fc2'].flatMap(type => ['daily', 'weekly', 'monthly'].flatMap(period => [
      `p=${period}&t=${type}`, `p=${period}&t=${type}&f=high_score`,
    ])));
    expect(request.mock.calls.every(([, , native]) => native)).toBe(true);
  });

  it('loads the JavDB anime listing and keeps its upstream order', async () => {
    const row = (id: string, number: string) => `<div class="item"><a href="/v/${id}">
      <div class="video-title"><strong>${number}</strong> 动画像例</div></a></div>`;
    vi.mocked(readJavDbAnimeCatalog).mockResolvedValue('<div class="movie-list">' + row('first', 'XY-120') + row('second', '') + '</div>');
    const signal = new AbortController().signal;
    const board = await loadProfessionalRank('javdb-anime', signal, true);
    expect(readJavDbAnimeCatalog).toHaveBeenCalledWith(signal, true);
    expect(board).toMatchObject({ origin: 'JavDB 动漫', period: '动漫分类', entries: [
      { id: 'XY-120', number: 'XY-120', sourcePath: '/v/first', position: 1 },
      { id: '/v/second', sourcePath: '/v/second' },
    ] });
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

});
