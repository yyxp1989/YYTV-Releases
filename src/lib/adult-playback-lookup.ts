import type { QueryClient } from '@tanstack/react-query';
import type { AdultMediaSection } from './adult-catalog';
import { readAdultCoverCatalogPage, searchAdultAnimePlayback, searchAdultMoviePlayback } from './adult-catalog-queries';
import { adultContentMatcher } from './adult-content-filters';
import { AdultCoverScan } from './adult-cover-scan';
import { adultItemId, adultItemSource, saveRankPlaybackSources, type BoundAdultMetadata } from './adult-library';
import { adultMetadataCover } from './adult-metadata';
import { resolveMovieNumber } from './adult-movie-number';
import { agreesWithAdultMovieNumber } from './adult-playback-title-match';
import { professionalRankMatches } from './adult-professional-rank-matching';
import { belongsToHSection } from './adult-source-policy';
import { useAppStore } from './store';
import type { SearchResultItem, SourceConfig } from './types';

export function eligibleAdultPlaybackItems(items: SearchResultItem[], sources: SourceConfig[], section: AdultMediaSection) {
  const blocked = adultContentMatcher(useAppStore.getState().adultContentFilters);
  const distinct = new Map<string, SearchResultItem>();
  for (const item of items) {
    const source = adultItemSource(sources, item);
    if (!source || !item.vodId || !item.name || !belongsToHSection(item, source, section) || blocked(item)) continue;
    const id = adultItemId(section, item);
    if (!distinct.has(id)) distinct.set(id, { ...item, sourceKey: source.key, sourceName: source.name, sourceUrl: source.url });
  }
  return [...distinct.values()];
}

export function adultPlaybackCover(section: AdultMediaSection, anchor: BoundAdultMetadata) {
  return adultMetadataCover(section, anchor.match.cover) || anchor.item?.pic || anchor.item?.cmsMetadata?.alternateCover;
}

export function adultPlaybackCoverScan(client: QueryClient, section: AdultMediaSection, sources: SourceConfig[], anchor: BoundAdultMetadata, cover: string) {
  const number = section === 'movie' ? resolveMovieNumber(anchor.match.number, anchor.match.title) : undefined;
  return new AdultCoverScan(section, cover, sources,
    (source, page, signal) => readAdultCoverCatalogPage(client, source, section, page, signal),
    items => eligibleAdultPlaybackItems(items, sources, section).filter(item => agreesWithAdultMovieNumber(item, number)));
}

export async function lookupAdultSavedPlayback(section: AdultMediaSection, sources: SourceConfig[], anchor: BoundAdultMetadata, signal: AbortSignal) {
  const { title, number, aliases, date, year } = anchor.match;
  const search = { id: anchor.match.id, title, number, aliases, date, year };
  const eligible = (items: SearchResultItem[]) => eligibleAdultPlaybackItems(items, sources, section);
  const result = section === 'movie' ? await searchAdultMoviePlayback(search, sources, signal, eligible)
    : await searchAdultAnimePlayback(search, sources, signal, eligible,
      items => professionalRankMatches(section, [search], sources, items)[0]?.candidates ?? []);
  const items = result.found.length ? await saveRankPlaybackSources(anchor, result.found, signal, section) : [];
  return { items, suggestions: result.suggestions.map(item => ({ item })), incomplete: result.incomplete || result.found.length > 0 && !items.length };
}
