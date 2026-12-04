import type { AdultMediaSection } from './adult-catalog';
import { uniqueAdultTags } from './adult-catalog';
import { resolveMovieNumber } from './adult-movie-number';
import { catalogYear } from './catalog';
import type { SearchResultItem } from './types';

export const H_METADATA_QUERY_LIMIT = 240;
export const H_MOVIE_METADATA_RULES = 4;
export const H_ANIME_METADATA_RULES = 1;

export const adultMetadataProviders = {
  movie: ['jav321', 'javdb'],
  anime: ['anime-offline', 'myanimelist'],
} as const;
export type AdultMetadataProvider = typeof adultMetadataProviders[AdultMediaSection][number];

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
  duration?: string;
  studio?: string;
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
  | { section: 'anime'; mode: 'expand'; id: string }
  | { section: 'movie'; mode: 'tags'; number: string }
  | { section: 'movie'; mode: 'replace'; provider: typeof adultMetadataProviders.movie[number]; number: string }
  | { section: 'anime'; mode: 'replace'; provider: typeof adultMetadataProviders.anime[number]; id: string };

export type AdultMetadataReplaceRequest = Extract<AdultMetadataRequest, { mode: 'replace' }>;
export const adultOfflineAnimeId = /^anime-offline:[a-z0-9.\/-]{1,140}$/i;
export const adultMyAnimeListId = /^anime-offline:mal-(\d{1,10})$/;

export interface AdultMetadataResult {
  candidates: AdultMetadataCandidate[];
  matched?: AdultMetadataCandidate;
  tags?: string[];
  javDbTagKeys?: string[];
}

export type AdultMetadataPending = { state: 'pending'; retryAt?: number; reason?: 'unmatched' | 'unavailable' | 'failed'; movieRules?: number; animeRules?: number };

export type AdultMetadataBinding = {
  state: 'bound'; match: AdultMetadataCandidate; method: 'auto' | 'manual'; item?: SearchResultItem; updatedAt?: number;
  tagLookup?: { checked: true } | { retryAt: number };
};

export type AdultMetadataRecord = { id: string } & (
  | AdultMetadataBinding
  | AdultMetadataPending
  | { state: 'unbound' }
);

export function hasCurrentAdultMetadataOutcome(section: AdultMediaSection | undefined, record: AdultMetadataPending) {
  if (record.reason === 'unavailable' || record.reason === 'failed') return true;
  if (record.reason !== 'unmatched') return false;
  return section === 'movie' ? record.movieRules === H_MOVIE_METADATA_RULES : record.animeRules === H_ANIME_METADATA_RULES;
}

export function needsAdultMetadata(section: AdultMediaSection, item: SearchResultItem) {
  const cms = item.cmsMetadata;
  if (section === 'movie') return !!resolveMovieNumber(cms?.catalogNumber, item.name, cms?.alternateTitle);
  return !item.pic || !item.desc || !cms?.releaseDate || !cms.duration || !cms.productionCompany || !cms.tags?.length ||
    !item.totalEpisodes;
}

export function adultMetadataRequestFor(section: AdultMediaSection, item: SearchResultItem): AdultMetadataRequest {
  const cms = item.cmsMetadata;
  // An upload date or the catalogue's bare film year is not a release-year constraint.
  const year = section === 'movie' && (!cms?.releaseDate || cms.releaseDate === cms.updatedDate)
    ? undefined : catalogYear(cms?.releaseDate) ?? catalogYear(item.year);
  return { section, mode: 'auto', title: item.name.trim().slice(0, H_METADATA_QUERY_LIMIT),
    alias: cms?.alternateTitle?.slice(0, H_METADATA_QUERY_LIMIT),
    number: section === 'movie' ? resolveMovieNumber(cms?.catalogNumber, item.name, cms?.alternateTitle) : undefined,
    year, episodes: section === 'anime' && item.totalEpisodes && item.totalEpisodes <= 10000 ? item.totalEpisodes : undefined };
}

export function numberedMovieMetadata(match?: AdultMetadataCandidate) {
  return match?.number && (match.provider === 'jav321' || match.provider === 'javdb') ? match : undefined;
}

export function applyAdultMetadata(item: SearchResultItem, match?: AdultMetadataCandidate): SearchResultItem {
  if (!match) return item;
  const cms = item.cmsMetadata;
  const movie = numberedMovieMetadata(match);
  const tags = uniqueAdultTags(match.tags?.length ? match.tags : cms?.tags ?? []);
  return {
    ...item,
    name: movie?.title || item.name,
    pic: item.pic || match.cover,
    desc: item.desc || match.synopsis,
    year: movie?.year || movie?.date?.slice(0, 4) || item.year || match.year,
    actor: movie?.cast?.join('、') || item.actor || match.cast?.join('、'),
    totalEpisodes: item.totalEpisodes || match.episodes,
    cmsMetadata: {
      ...cms,
      alternateTitle: cms?.alternateTitle || (!movie && match.title !== item.name ? match.title : undefined),
      alternateCover: cms?.alternateCover || (item.pic !== match.cover ? match.cover : undefined),
      releaseDate: movie?.date || cms?.releaseDate || match.date,
      duration: cms?.duration || match.duration,
      productionCompany: cms?.productionCompany || match.studio,
      tags,
    },
  };
}

export const adultMetadataLabel = (provider: AdultMetadataProvider) => ({
  jav321: 'JAV321', javdb: 'JavDB', 'anime-offline': 'Anime Offline Database', myanimelist: 'MyAnimeList',
})[provider];
