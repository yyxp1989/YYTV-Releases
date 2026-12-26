import type { AdultSection } from './adult-catalog';
import { adultAnimeAlias, sameAdultAnimeAliasEpisode } from './adult-anime-aliases';
import { metadataTitleKeys } from './adult-metadata-match';
import { itemMovieNumber, movieNumber } from './adult-movie-number';
import type { SearchResultItem } from './types';

export const ADULT_SEARCH_ORIGINS = ['片库', '榜单', '源库'] as const;
export type AdultSearchOrigin = typeof ADULT_SEARCH_ORIGINS[number];

export function adultSearchMatcher(query: string) {
  const keys = metadataTitleKeys(query);
  const queryNumber = movieNumber(query);
  return (titles: (string | undefined)[], number?: string) =>
    (!!queryNumber && number === queryNumber) || titles.some(title =>
      title && metadataTitleKeys(title).some(normalized => keys.some(key => normalized.includes(key))));
}

export function adultAnimeSearchMatcher(query: string) {
  const match = adultSearchMatcher(query);
  const alias = adultAnimeAlias(query, true);
  return (titles: (string | undefined)[], number?: string) => {
    if (!alias) return match(titles, number);
    const related = titles.flatMap(title => title ? adultAnimeAlias(title) ?? [] : []);
    return related.length ? related.some(title => title.original === alias.original &&
      (alias.episode === undefined || title.episode === undefined || title.episode === alias.episode)) : match(titles, number);
  };
}

export function adultSearchSourceDate(item: SearchResultItem) {
  const date = item.cmsMetadata?.releaseDate;
  return date && date !== item.cmsMetadata?.updatedDate ? date : undefined;
}

export function adultSearchItemMatches(item: SearchResultItem, matches: ReturnType<typeof adultSearchMatcher>) {
  return matches([item.name, item.cmsMetadata?.alternateTitle, item.actor], itemMovieNumber(item));
}

type SearchIdentity = {
  key: string;
  ids: string[];
  section: AdultSection;
  title: string;
  number?: string;
  date?: string;
  origin: AdultSearchOrigin;
};

export function mergeAdultSearchHits<T extends SearchIdentity>(hits: T[]) {
  const groups: { key: string; hits: T[]; origins: Set<AdultSearchOrigin> }[] = [];
  const titleDates = new Map<T, string[]>();
  for (const hit of hits) {
    const date = hit.date?.match(/^\d{4}-\d{2}-\d{2}(?=$|[ T])/)?.[0];
    const keys = hit.section !== 'short' && date ? metadataTitleKeys(hit.title).map(title => `${title}:${date}`) : [];
    titleDates.set(hit, keys);
    const compatible = (candidate: T) => candidate.section === hit.section &&
      (!candidate.number || !hit.number || candidate.number === hit.number);
    const identityMatch = (candidate: T) => compatible(candidate) && (
      candidate.ids.some(id => hit.ids.includes(id)) || (
        hit.section !== 'short' && (
          (!!hit.number && candidate.number === hit.number) ||
          (hit.section === 'anime' && sameAdultAnimeAliasEpisode(candidate.title, hit.title)) ||
          keys.some(key => titleDates.get(candidate)?.includes(key))
        )
      )
    );
    const found = groups.find(group => group.hits.every(compatible) && group.hits.some(identityMatch));
    if (found) {
      found.hits.push(hit);
      found.origins.add(hit.origin);
    } else {
      groups.push({ key: hit.key, hits: [hit], origins: new Set([hit.origin]) });
    }
  }
  return groups;
}
