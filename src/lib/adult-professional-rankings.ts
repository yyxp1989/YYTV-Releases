export const ADULT_PROFESSIONAL_RANKS = {
  movie: [
    { id: 'javdb-daily', label: 'JavDB 日榜', category: 'censored', period: 'daily' },
    { id: 'javdb', label: 'JavDB 周榜', category: 'censored', period: 'weekly' },
    { id: 'javdb-monthly', label: 'JavDB 月榜', category: 'censored', period: 'monthly' },
  ],
  anime: [
    { id: 'javdb-anime', label: 'JavDB 动漫' },
  ],
} as const;
export type AdultProfessionalRank = typeof ADULT_PROFESSIONAL_RANKS[keyof typeof ADULT_PROFESSIONAL_RANKS][number]['id'];
export const DEFAULT_ADULT_PROFESSIONAL_RANK = { movie: 'javdb', anime: 'javdb-anime' } as const;
export const JAVDB_ANIME_RANK_LIMIT = 200;
export const JAVDB_ANIME_RANK_MAX_PAGE = 12;

export interface ProfessionalRankEntry {
  id: string;
  appId?: string;
  title: string;
  number?: string;
  sourcePath?: string;
  cover?: string;
  year?: string;
  date?: string;
  position?: number;
  page?: number;
}

export interface ProfessionalRankMetadata {
  title: string;
  number?: string;
  cover?: string;
  date?: string;
  tags?: string[];
  match?: AdultMetadataCandidate;
}

export interface ProfessionalRankBoard {
  origin: string;
  period: string;
  entries: ProfessionalRankEntry[];
  nextPage?: number;
}

export function javDbAnimeRankEntries(pages: readonly ProfessionalRankBoard[]) {
  const entries = new Map<string, ProfessionalRankEntry>();
  pages.forEach((board, index) => {
    for (const row of board.entries) {
      if (entries.size === JAVDB_ANIME_RANK_LIMIT) break;
      if (!entries.has(row.id)) entries.set(row.id, { ...row, position: entries.size + 1, page: index + 1 });
    }
  });
  return [...entries.values()];
}

export function nextJavDbAnimeRankPage(last: ProfessionalRankBoard, pages: readonly ProfessionalRankBoard[]) {
  const entries = javDbAnimeRankEntries(pages);
  if (entries.length >= JAVDB_ANIME_RANK_LIMIT || !entries.some(entry => entry.page === pages.length)) return undefined;
  return last.nextPage;
}

export function professionalRankSection(rank: AdultProfessionalRank) {
  return javDbMovieRank(rank) ? 'movie' : 'anime';
}

export function javDbMovieRank(rank: AdultProfessionalRank) {
  return ADULT_PROFESSIONAL_RANKS.movie.find(({ id }) => id === rank);
}

export function isAdultProfessionalRank(value: unknown): value is AdultProfessionalRank {
  return [...ADULT_PROFESSIONAL_RANKS.movie, ...ADULT_PROFESSIONAL_RANKS.anime].some(({ id }) => id === value);
}
import type { AdultMetadataCandidate } from './adult-metadata';
