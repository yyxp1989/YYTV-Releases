import { adultAnimeSourceTerms } from './adult-anime-aliases';
import { splitAdultAnimeTitle } from './adult-anime-episode';
import { isSupplement } from './actor-identity';
import { metadataTitleKeys } from './adult-metadata-match';
import { itemMovieNumber, movieNumber, movieTitleWithoutNumber } from './adult-movie-number';
import type { AdultMetadataCandidate } from './adult-metadata';
import type { SearchResultItem } from './types';

export function adultAnimeTitles(...names: (string | undefined)[]) {
  return [...new Set(names.flatMap(name => name ? metadataTitleKeys(splitAdultAnimeTitle(name).title) : []))];
}

export function adultAnimeLookupTerms(title: string, aliases?: string[]) {
  const base = splitAdultAnimeTitle(title).title.trim();
  return adultAnimeSourceTerms(base, aliases).map(term => splitAdultAnimeTitle(term).title.trim().slice(0, 100)).filter(Boolean);
}

function nearTitle(a: string, b: string) {
  const shorter = Math.min(a.length, b.length);
  const longer = Math.max(a.length, b.length);
  if (shorter < 6 || shorter / longer < 0.72) return false;
  if (a.includes(b) || b.includes(a)) return true;
  const limit = shorter >= 10 ? 2 : 1;
  if (longer - shorter > limit) return false;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(next[j - 1] + 1, previous[j] + 1, previous[j - 1] + Number(a[i - 1] !== b[j - 1]));
    }
    if (Math.min(...next) > limit) return false;
    previous = next;
  }
  return previous[b.length] <= limit;
}

function titleScore(titles: string[], keys: string[]) {
  if (keys.some(key => titles.includes(key))) return 2;
  return keys.some(key => titles.some(title => nearTitle(title, key))) ? 1 : 0;
}

export function prepareAdultAnimeNameMatch(match: Pick<AdultMetadataCandidate, 'title' | 'aliases' | 'number' | 'date' | 'year'>) {
  const titles = adultAnimeTitles(match.title, ...adultAnimeLookupTerms(match.title, match.aliases), ...match.aliases ?? []);
  const episode = splitAdultAnimeTitle(match.title).episode;
  const year = (match.date || match.year)?.match(/^\d{4}/)?.[0];
  return (item: SearchResultItem, keys = adultAnimeTitles(item.name, item.cmsMetadata?.alternateTitle)) => {
    const number = itemMovieNumber(item);
    if (match.number && number && match.number !== number) return 0;
    const itemYear = item.year?.match(/^\d{4}/)?.[0];
    if (year && itemYear && year !== itemYear) return 0;
    const itemEpisode = splitAdultAnimeTitle(item.name).episode;
    if (episode !== undefined && itemEpisode !== undefined && itemEpisode !== episode) return 0;
    return number && number === match.number ? 2 : titleScore(titles, keys);
  };
}

function movieName(value: string) {
  return movieTitleWithoutNumber(value, movieNumber(value));
}

export function adultMovieTitles(...names: (string | undefined)[]) {
  return [...new Set(names.flatMap(name => name ? metadataTitleKeys(movieName(name)) : []))];
}

export function adultMovieLookupTerms(title: string, aliases: string[] = []) {
  const seen = new Set<string>();
  return [title, ...aliases].flatMap(value => {
    const term = movieName(value).slice(0, 100);
    const key = metadataTitleKeys(term)[0];
    if (!key || seen.has(key)) return [];
    seen.add(key);
    return [term];
  }).slice(0, 2);
}

export function agreesWithAdultMovieNumber(item: SearchResultItem, expected?: string) {
  const number = expected && itemMovieNumber(item);
  return !number || number === expected;
}

export function prepareAdultMovieNameMatch(match: Pick<AdultMetadataCandidate, 'title' | 'aliases' | 'number'>) {
  const titles = adultMovieTitles(match.title, ...match.aliases ?? []);
  return (item: SearchResultItem, keys = adultMovieTitles(item.name, item.cmsMetadata?.alternateTitle)) =>
    agreesWithAdultMovieNumber(item, match.number) && !isSupplement(item.name, item.typeName, item.remarks)
      ? titleScore(titles, keys) : 0;
}
