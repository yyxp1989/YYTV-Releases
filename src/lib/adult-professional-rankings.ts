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
export const JAVDB_ANIME_FIRST_YEAR = 2023;

export function javDbAnimeRankYears(year = new Date().getFullYear()) {
  return Array.from({ length: Math.max(0, year - JAVDB_ANIME_FIRST_YEAR + 1) }, (_, index) => String(year - index));
}

export function javDbAnimeReleaseYear(entry: Pick<ProfessionalRankEntry, 'date' | 'year'>) {
  return (entry.date || entry.year)?.match(/^\d{4}/)?.[0];
}

export function javDbAnimePageIsOlder(board: ProfessionalRankBoard, year: string) {
  return !!board.entries.length && board.entries.every(entry => {
    const date = javDbAnimeReleaseYear(entry);
    return date !== undefined && date < year;
  });
}

export interface ProfessionalRankEntry {
  id: string;
  appId?: string;
  title: string;
  number?: string;
  sourcePath?: string;
  cover?: string;
  thumb?: string;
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
      if (!entries.has(row.id)) entries.set(row.id, { ...row, position: entries.size + 1, page: row.page ?? index + 1 });
    }
  });
  return [...entries.values()];
}

export function nextJavDbAnimeRankPage(last: ProfessionalRankBoard, pages: readonly ProfessionalRankBoard[]) {
  if (!last.nextPage || last.nextPage !== pages.length + 1 || !last.entries.length) return;
  const seen = new Set(pages.slice(0, -1).flatMap(page => page.entries.map(entry => entry.id)));
  return last.entries.some(entry => !seen.has(entry.id)) ? last.nextPage : undefined;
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
