import { load } from 'cheerio';
import { readJavDbAnimeCatalog, readJavDbRankingPage } from './adult-metadata-providers';
import { javDbMovieRank, type AdultProfessionalRank, type ProfessionalRankBoard, type ProfessionalRankEntry } from './adult-professional-rankings';
import { movieNumber } from './adult-movie-number';
import { appAnimeRanking, appMovieRanking } from './javdb-app-api';
import { JAVDB_ORIGIN } from './javdb-session';

const periods = { daily: '日榜', weekly: '周榜', monthly: '月榜' };

const titleText = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 400);
function rankingCover(value: string | undefined) {
  if (!value) return;
  const url = URL.parse(value, JAVDB_ORIGIN);
  if (url?.protocol === 'https:' && !url.username && !url.password && !url.port &&
      /(?:^|\.)(?:jdbstatic\.com|javdb\.com)$/.test(url.hostname) &&
      !/placeholder|no[_-]?(?:image|cover)/i.test(url.pathname)) return url.href;
}

export function parseProfessionalRank(rank: AdultProfessionalRank, html: string, upstreamHighScore = false, page = 1): ProfessionalRankBoard {
  const $ = load(html);
  const entries = new Map<string, ProfessionalRankEntry>();
  const add = (id: string | undefined, title: string, values: Omit<ProfessionalRankEntry, 'id' | 'title'>) => {
    if (id && title && !entries.has(id)) entries.set(id, { id, title, ...values });
  };
  const movieRank = javDbMovieRank(rank);
  const scores = new Map<string, number>();
  const rows = $('.movie-list > .item');
  const emptyAnimePage = rank === 'javdb-anime' && !rows.length && $('.movie-list, .empty-message').length > 0;
  if (!rows.length && !emptyAnimePage) throw new Error('JavDB 榜单不可用');
  rows.each((index, row) => {
    const link = $(row).find('a[href^="/v/"]').first();
    const card = link.find('.video-title');
    const numberText = card.find('strong').text().trim();
    const number = movieNumber(numberText);
    const title = titleText(card.clone().children().remove().end().text()) || numberText || titleText(link.attr('title') ?? '');
    const image = link.find('.cover img').first();
    const cover = rankingCover(image.attr('data-src')) ?? rankingCover(image.attr('src'));
    const href = link.attr('href') ?? '';
    const sourcePath = /^\/v\/[a-z0-9_-]{3,32}$/i.test(href) ? href : undefined;
    const id = number ?? sourcePath;
    if (!id || entries.has(id)) return;
    const date = !movieRank ? link.find('.meta').text().match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0] : undefined;
    add(id, title, { number, cover, sourcePath, position: index + 1, ...(date ? { date } : {}) });
    const rating = Number(link.find('.score .value, .score').first().text().trim().match(/^(\d+(?:\.\d+)?)\s*(?:分|$)/)?.[1]);
    if (rating > 0 && rating <= 10) scores.set(id, rating);
  });
  if (!entries.size && !emptyAnimePage) throw new Error('榜单格式已变更');
  const films = [...entries.values()];
  const sortLocally = !!movieRank && !upstreamHighScore && scores.size > 0;
  const hasNextAnimePage = !movieRank && entries.size > 0 &&
    $('a[href*="page="]').toArray().some(node => {
      const url = URL.parse($(node).attr('href') || '', JAVDB_ORIGIN + '/tags/anime');
      return url?.origin === JAVDB_ORIGIN && url.pathname === '/tags/anime' && url.searchParams.get('c10') === '1' &&
        url.searchParams.get('page') === String(page + 1);
    });
  return {
    origin: !movieRank ? 'JavDB 动漫' : 'JavDB 有码榜',
    period: movieRank ? periods[movieRank.period] + (upstreamHighScore || sortLocally ? ' · 高评价' : '') : '动漫分类',
    entries: sortLocally
      ? films.sort((a, b) => (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0)).map((entry, index) => ({ ...entry, position: index + 1 }))
      : films,
    ...(hasNextAnimePage ? { nextPage: page + 1 } : {}),
  };
}

export async function loadProfessionalRank(rank: AdultProfessionalRank, signal: AbortSignal, nativeJavDb = false,
  chain: 'web' | 'app' = 'web', page = 1) {
  if (chain === 'app') {
    const config = javDbMovieRank(rank);
    return config ? appMovieRanking(config.period, signal) : appAnimeRanking(signal, page);
  }
  if (rank === 'javdb-anime') {
    const html = await readJavDbAnimeCatalog(signal, nativeJavDb, page);
    return parseProfessionalRank(rank, html, false, page);
  }
  const config = javDbMovieRank(rank)!;
  const params = new URLSearchParams({ p: config.period, t: config.category });
  const html = await readJavDbRankingPage(params, signal, nativeJavDb);
  const $ = load(html);
  for (const node of $('a[href*="high_score"]').toArray()) {
    const url = URL.parse($(node).attr('href') ?? '', JAVDB_ORIGIN);
    if (url?.origin !== JAVDB_ORIGIN || url.pathname !== '/rankings/movies' ||
        url.searchParams.get('p') !== config.period || url.searchParams.get('t') !== config.category) continue;
    const sort = [...url.searchParams].find(([, value]) => value === 'high_score');
    if (!sort) continue;
    params.set(...sort);
    return parseProfessionalRank(rank, await readJavDbRankingPage(params, signal, nativeJavDb), true);
  }
  return parseProfessionalRank(rank, html);
}
