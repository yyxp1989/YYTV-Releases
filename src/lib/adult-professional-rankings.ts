export const ADULT_PROFESSIONAL_RANKS = {
  movie: [
    { id: 'javdb-daily', label: 'JavDB 日榜', category: 'censored', period: 'daily' },
    { id: 'javdb', label: 'JavDB 周榜', category: 'censored', period: 'weekly' },
    { id: 'javdb-monthly', label: 'JavDB 月榜', category: 'censored', period: 'monthly' },
    { id: 'fc2-daily', label: 'FC2 日榜', category: 'fc2', period: 'daily' },
    { id: 'fc2', label: 'FC2 周榜', category: 'fc2', period: 'weekly' },
    { id: 'fc2-monthly', label: 'FC2 月榜', category: 'fc2', period: 'monthly' },
  ],
  anime: [
    { id: 'javdb-anime', label: 'JavDB 动漫' },
  ],
} as const;
export type AdultProfessionalRank = typeof ADULT_PROFESSIONAL_RANKS[keyof typeof ADULT_PROFESSIONAL_RANKS][number]['id'];
export const DEFAULT_ADULT_PROFESSIONAL_RANK = { movie: 'javdb', anime: 'javdb-anime' } as const;

export interface ProfessionalRankEntry {
  id: string;
  title: string;
  number?: string;
  sourcePath?: string;
  cover?: string;
  year?: string;
  date?: string;
  position?: number;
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
