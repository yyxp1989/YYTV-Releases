import { adultSectionOf, type AdultMediaSection } from './adult-catalog';
import { adultItemId, adultItemSource } from './adult-library';
import { metadataTitleKeys } from './adult-metadata-match';
import type { AdultMetadataBinding } from './adult-metadata';
import { resolveMovieNumber } from './adult-movie-number';
import { belongsToHSection } from './adult-source-policy';
import type { SearchResultItem, SourceConfig } from './types';
import type { ProfessionalRankEntry } from './adult-professional-rankings';

export function professionalRankMatches(
  section: AdultMediaSection,
  entries: ProfessionalRankEntry[],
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
    for (const key of new Set([...(number ? [number] : []), ...[item.name, item.cmsMetadata?.alternateTitle ?? '', ...aliases].flatMap(metadataTitleKeys)])) {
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
      const number = resolveMovieNumber(item.cmsMetadata?.catalogNumber, item.name, item.cmsMetadata?.alternateTitle);
      if (number) add(number, { item });
    } else {
      const rawDate = item.cmsMetadata?.releaseDate;
      const date = rawDate && rawDate !== item.cmsMetadata?.updatedDate ? rawDate : undefined;
      indexAnime(item, resolveMovieNumber(item.cmsMetadata?.catalogNumber, item.name, item.cmsMetadata?.alternateTitle), [], date, item.year);
    }
  }

  return entries.flatMap(entry => {
    const number = entry.number;
    const exact = number ? index.get(number)?.filter(row => section === 'movie' || row.number === number) : undefined;
    const date = fullDate(entry.date);
    const candidates = exact?.length ? exact : section === 'movie' ? [] :
      metadataTitleKeys(entry.title).flatMap(key => index.get(key) ?? []).filter(row =>
        (!row.number || row.number === number) && (date ? row.date === date : !!entry.year && row.year === entry.year));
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
