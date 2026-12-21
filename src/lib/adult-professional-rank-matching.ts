import { adultSectionOf, type AdultMediaSection } from './adult-catalog';
import { adultAnimeAlias, sameAdultAnimeAliasEpisode } from './adult-anime-aliases';
import { adultItemId, adultItemSource } from './adult-library';
import { metadataTitleKeys } from './adult-metadata-match';
import type { AdultMetadataBinding } from './adult-metadata';
import { itemMovieNumber } from './adult-movie-number';
import { belongsToHSection } from './adult-source-policy';
import type { SearchResultItem, SourceConfig } from './types';
import type { ProfessionalRankEntry } from './adult-professional-rankings';

export function professionalRankMatches(
  section: AdultMediaSection,
  entries: (ProfessionalRankEntry & { aliases?: string[] })[],
  sources: SourceConfig[],
  items: SearchResultItem[],
  bindings: AdultMetadataBinding[] = [],
) {
  type Candidate = { item: SearchResultItem; number?: string; date?: string; year?: string };
  const index = new Map<string, Candidate[]>();
  const add = (key: string, row: Candidate) => {
    const candidates = index.get(key);
    if (candidates) candidates.push(row);
    else index.set(key, [row]);
  };
  const activeItem = (item: SearchResultItem, binding = false) => {
    const source = adultItemSource(sources, item);
    if (!source || !item.vodId || !item.name || !item.isAdult || adultSectionOf(item) !== section) return;
    // Legacy bindings without type data can be opened through enabled adult-only sources.
    if (!belongsToHSection(item, source, section) &&
        !(binding && !item.typeId && !item.typeName && (source.adultOnly || source.isAdult))) return;
    return { ...item, sourceKey: source.key, sourceName: source.name, sourceUrl: source.url };
  };

  const indexAnime = (item: SearchResultItem, number: string | undefined, aliases: string[], date: string | undefined, year: string | undefined) => {
    const titles = [item.name, item.cmsMetadata?.alternateTitle ?? '', ...aliases];
    const episodes = titles.flatMap(title => {
      const alias = adultAnimeAlias(title);
      return alias?.episode !== undefined ? ['alias:' + alias.original + ':' + alias.episode] : [];
    });
    for (const key of new Set([...(number ? [number] : []), ...titles.flatMap(metadataTitleKeys), ...episodes])) {
      add(key, { item, number, date: fullDate(date), year: year?.match(/^\d{4}/)?.[0] });
    }
  };

  for (const { item: original, match } of bindings) {
    if (!original) continue;
    const item = activeItem(original, true);
    if (!item) continue;
    if (section === 'movie') {
      if (match.number) add(match.number, { item });
    } else {
      indexAnime(item, match.number, [match.title, ...(match.aliases ?? [])], match.date, match.year);
    }
  }

  for (const original of items) {
    const item = activeItem(original);
    if (!item) continue;
    if (section === 'movie') {
      const number = itemMovieNumber(item);
      if (number) add(number, { item });
    } else {
      const rawDate = item.cmsMetadata?.releaseDate;
      const date = rawDate && rawDate !== item.cmsMetadata?.updatedDate ? rawDate : undefined;
      indexAnime(item, itemMovieNumber(item), [], date, item.year);
    }
  }

  return entries.flatMap(entry => {
    const number = entry.number;
    const exact = number ? index.get(number)?.filter(row => section === 'movie' || row.number === number) : undefined;
    const date = fullDate(entry.date);
    const alias = section === 'anime' ? adultAnimeAlias(entry.title) : undefined;
    const translated = alias?.episode !== undefined ? index.get('alias:' + alias.original + ':' + alias.episode)?.filter(row =>
      (!row.number || !number || row.number === number) && [row.item.name, row.item.cmsMetadata?.alternateTitle ?? '']
        .some(title => sameAdultAnimeAliasEpisode(title, entry.title))) : undefined;
    const candidates = exact?.length ? exact : section === 'movie' ? [] :
      [...translated ?? [], ...[entry.title, ...(entry.aliases ?? [])].flatMap(metadataTitleKeys).flatMap(key => index.get(key) ?? []).filter(row =>
        (!row.number || row.number === number) && (date ? row.date === date : !!entry.year && row.year === entry.year))];
    const unique = new Map<string, SearchResultItem>();
    for (const { item } of candidates) {
      const id = adultItemId(section, item);
      if (item.pic || !unique.has(id)) unique.set(id, item);
    }
    return unique.size ? [{ ...entry, candidates: [...unique.values()] }] : [];
  });
}

function fullDate(value: string | undefined) {
  return value?.match(/^\d{4}-\d{2}-\d{2}(?=$|[T ])/i)?.[0];
}
