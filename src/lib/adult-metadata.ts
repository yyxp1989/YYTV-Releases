import type { AdultMediaSection } from './adult-catalog';
import { uniqueAdultTags } from './adult-catalog';
import { resolveMovieNumber } from './adult-movie-number';
import { catalogYear } from './catalog';
import type { SearchResultItem } from './types';
import { ADULT_METADATA_COVER_PREFIX } from './artwork-url';

export class JavDbRateLimitError extends Error {
  constructor(readonly retryAt: number, status?: number) {
    super(status ? `JavDB 暂不可用（HTTP ${status}）` : 'JavDB 暂不可用');
  }
}

export const H_METADATA_QUERY_LIMIT = 240;
export const H_METADATA_TASK_INTERVAL = { min: 1, max: 300, default: 5 } as const;
export const H_MOVIE_METADATA_RULES = 5;
export const H_ANIME_METADATA_RULES = 2;

export function normalizeAdultMetadataTaskInterval(value: unknown) {
  const { min, max, default: fallback } = H_METADATA_TASK_INTERVAL;
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

export type AdultMetadataProvider = 'jav321' | 'javdb' | 'anime-offline' | 'myanimelist';

export interface AdultMetadataCandidate {
  id: string;
  provider: AdultMetadataProvider;
  title: string;
  aliases?: string[];
  number?: string;
  cover?: string;
  synopsis?: string;
  synopsisProvider?: 'MyAnimeList';
  date?: string;
  year?: string;
  season?: string;
  duration?: string;
  studio?: string;
  series?: string;
  score?: number;
  cast?: string[];
  tags?: string[];
  tagSource?: 'JavDB';
  javDbTagKeys?: string[];
  episodes?: number;
  format?: string;
}

export type AdultMetadataRequest =
  | { section: AdultMediaSection; mode: 'auto'; title: string; alias?: string; number?: string; year?: string; episodes?: number }
  | { section: AdultMediaSection; mode: 'manual'; title: string }
  | { section: 'movie'; mode: 'tags'; number: string };

export interface AdultMetadataResult {
  candidates: AdultMetadataCandidate[];
  matched?: AdultMetadataCandidate;
  tags?: string[];
  javDbTagKeys?: string[];
}

export type AdultMetadataPending = { state: 'pending'; retryAt?: number; reason?: 'unmatched' | 'unavailable' | 'failed'; movieRules?: number; animeRules?: number };

export type AdultManualPlayback = { item: SearchResultItem; episode?: number; updatedAt: number };

export type AdultMetadataBinding = {
  state: 'bound'; match: AdultMetadataCandidate; method: 'auto' | 'manual'; item?: SearchResultItem; updatedAt?: number;
  rankOnly?: true;
  rankIndexOnly?: true;
  manualPlayback?: AdultManualPlayback;
  tagLookup?: { checked: true } | { retryAt: number };
};

export type AdultMetadataRecord = { id: string } & (
  | AdultMetadataBinding
  | AdultMetadataPending
  | { state: 'unbound' }
  | { state: 'removed'; revision: string }
);

export function hasCurrentAdultMetadataOutcome(section: AdultMediaSection | undefined, record: AdultMetadataPending) {
  if (record.reason === 'unavailable' || record.reason === 'failed') return true;
  if (record.reason !== 'unmatched') return false;
  return section === 'movie' ? record.movieRules === H_MOVIE_METADATA_RULES : record.animeRules === H_ANIME_METADATA_RULES;
}

export function needsAdultMetadata(section: AdultMediaSection, item: SearchResultItem) {
  const cms = item.cmsMetadata;
  if (section === 'movie') return !!resolveMovieNumber(cms?.catalogNumber, item.name, cms?.alternateTitle);
  return !!item.name.trim();
}

export function adultMetadataRequestFor(section: AdultMediaSection, item: SearchResultItem): AdultMetadataRequest {
  const cms = item.cmsMetadata;
  // An upload date or the catalogue's bare film year is not a release-year constraint.
  const year = section === 'movie' && (!cms?.releaseDate || cms.releaseDate === cms.updatedDate)
    ? undefined : catalogYear(cms?.releaseDate) ?? catalogYear(item.year);
  return { section, mode: 'auto', title: item.name.trim().slice(0, H_METADATA_QUERY_LIMIT),
    alias: cms?.alternateTitle?.slice(0, H_METADATA_QUERY_LIMIT),
    number: resolveMovieNumber(cms?.catalogNumber, item.name, cms?.alternateTitle),
    year, episodes: section === 'anime' && item.totalEpisodes && item.totalEpisodes <= 10000 ? item.totalEpisodes : undefined };
}

export function adultMetadataCover(section: AdultMediaSection, cover?: string) {
  return cover && `${ADULT_METADATA_COVER_PREFIX}${encodeURIComponent(cover)}&section=${section}`;
}

export function numberedMovieMetadata(match?: AdultMetadataCandidate) {
  return match?.number && (match.provider === 'jav321' || match.provider === 'javdb') ? match : undefined;
}

export function applyAdultMetadata(item: SearchResultItem, match?: AdultMetadataCandidate, section?: AdultMediaSection): SearchResultItem {
  if (!match) return item;
  const cms = item.cmsMetadata;
  const cover = section ? adultMetadataCover(section, match.cover) : match.cover;
  const movie = section !== 'anime' ? numberedMovieMetadata(match) : undefined;
  const anime = section === 'anime' && match.provider === 'javdb' ? match : undefined;
  const tags = uniqueAdultTags(match.tags?.length ? match.tags : cms?.tags ?? []);
  return {
    ...item,
    name: anime?.title || movie?.title || item.name,
    pic: item.pic || cover,
    desc: item.desc || match.synopsis,
    year: anime ? anime.year || catalogYear(anime.date) : movie?.year || movie?.date?.slice(0, 4) || item.year || match.year,
    actor: movie?.cast?.join('、') || item.actor || match.cast?.join('、'),
    totalEpisodes: section === 'anime' ? match.episodes || item.totalEpisodes : item.totalEpisodes || match.episodes,
    cmsMetadata: {
      ...cms,
      alternateTitle: cms?.alternateTitle || (!movie && match.title !== item.name ? match.title : undefined),
      alternateCover: cms?.alternateCover || (item.pic !== match.cover ? cover : undefined),
      catalogNumber: anime ? anime.number : cms?.catalogNumber,
      releaseDate: anime ? anime.date : movie?.date || (section === 'anime' ? match.date : undefined) || cms?.releaseDate || match.date,
      duration: anime ? anime.duration : cms?.duration || match.duration,
      productionCompany: anime ? anime.studio : cms?.productionCompany || match.studio,
      series: anime ? anime.series : cms?.series,
      score: anime ? anime.score : cms?.score,
      scoreVotes: anime ? undefined : cms?.scoreVotes,
      tags,
    },
  };
}

export const adultMetadataLabel = (provider: AdultMetadataProvider) => ({
  jav321: 'JAV321', javdb: 'JavDB', 'anime-offline': 'Anime Offline Database', myanimelist: 'MyAnimeList',
})[provider];
