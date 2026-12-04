import { infiniteQueryOptions, queryOptions, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import type { AdultMediaSection, AdultSection } from './adult-catalog';
import type { ProfessionalRankEntry } from './adult-professional-rankings';
import { movieNumberQuery } from './adult-movie-number';
import { ADULT_VIEW_RANK_PAGE_LIMIT } from './adult-rankings';
import { api } from './client-api';
import type { SearchResponse, SourceConfig } from './types';

export const ADULT_CATALOG_TTL_MS = 120 * 60_000;
const CATALOG_KEY = 'adult-catalog';

export function adultCatalogOptions(sources: SourceConfig[], section: AdultSection, hgTag?: string) {
  const queryKey = [CATALOG_KEY, sources, section, hgTag] as const;
  return infiniteQueryOptions<SearchResponse, Error, InfiniteData<SearchResponse, number>, typeof queryKey, number>({
    queryKey,
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => api.adultCatalog(sources, pageParam, signal, section, hgTag),
    getNextPageParam: (page, _pages, index) => page.hasMore && !page.failures.length ? index + 1 : undefined,
    staleTime: ADULT_CATALOG_TTL_MS,
    gcTime: ADULT_CATALOG_TTL_MS,
  });
}

export function adultViewRankOptions(client: QueryClient, sources: SourceConfig[], section: AdultMediaSection) {
  return queryOptions({
    queryKey: ['adult-view-ranks', sources, section] as const,
    queryFn: ({ signal }) => readViewRankCatalog(client, sources, section, signal),
    staleTime: ADULT_CATALOG_TTL_MS,
    gcTime: ADULT_CATALOG_TTL_MS,
    retry: false,
  });
}

async function readViewRankCatalog(client: QueryClient, sources: SourceConfig[], section: AdultMediaSection, signal: AbortSignal) {
  const options = adultCatalogOptions(sources, section);
  let saved = client.getQueryState(options.queryKey);
  if (!saved?.data && saved?.fetchStatus === 'fetching') {
    // A foreground catalogue request already owns the first page.
    await client.fetchInfiniteQuery(options).catch(() => undefined);
    signal.throwIfAborted();
    saved = client.getQueryState(options.queryKey);
  }
  const fresh = saved && Date.now() - saved.dataUpdatedAt < ADULT_CATALOG_TTL_MS ? saved.data : undefined;
  const cachedPage = (page: number) => {
    const index = fresh?.pageParams.indexOf(page) ?? -1;
    const data = fresh?.pages[index];
    return data && !data.failures.length ? data : undefined;
  };
  const first = cachedPage(1) ?? await api.adultCatalog(sources, 1, signal, section);
  signal.throwIfAborted();
  const pages = [first];
  // Every view ranking starts with page one, which can also serve the catalogue without another request.
  const latest = client.getQueryState(options.queryKey);
  const replaceable = !latest?.data || (latest.data.pages.length === 1 && Date.now() - latest.dataUpdatedAt >= ADULT_CATALOG_TTL_MS);
  if (!first.failures.length && replaceable && latest?.fetchStatus !== 'fetching') {
    client.setQueryDefaults([CATALOG_KEY], { staleTime: ADULT_CATALOG_TTL_MS, gcTime: ADULT_CATALOG_TTL_MS });
    client.setQueryData(options.queryKey, { pages: [first], pageParams: [1] });
  }
  let incomplete = false;
  for (let page = 2; page <= ADULT_VIEW_RANK_PAGE_LIMIT && pages.at(-1)?.hasMore; page++) {
    try { pages.push(cachedPage(page) ?? await api.adultCatalog(sources, page, signal, section)); }
    catch {
      signal.throwIfAborted();
      incomplete = true;
      break;
    }
  }
  return { items: pages.flatMap(page => page.list), pages: pages.length,
    failures: new Set(pages.flatMap(page => page.failures.map(failure => failure.sourceKey))).size, incomplete };
}

export async function collectAdultMetadataBatch(client: QueryClient, catalogs: Record<AdultMediaSection, SourceConfig[]>,
  accept: (section: AdultMediaSection, rows: SearchResponse['list']) => Promise<number>,
  limit: number, signal: AbortSignal) {
  const sources = (['movie', 'anime'] as const).map(section =>
    catalogs[section].map(source => ({ section, source, page: 1 })));
  const cursors = sources[0].flatMap((source, index) => sources[1][index] ? [source, sources[1][index]] : [source]);
  cursors.push(...sources[1].slice(sources[0].length));
  let found = 0;
  let failures = 0;
  while (cursors.length && found < limit) {
    signal.throwIfAborted();
    const cursor = cursors.shift()!;
    const { section, source, page } = cursor;
    const options = adultCatalogOptions([source], section);
    const cached = client.getQueryState(options.queryKey);
    const index = cached?.data?.pageParams.indexOf(page) ?? -1;
    const previous = index >= 0 && cached && Date.now() - cached.dataUpdatedAt < ADULT_CATALOG_TTL_MS ? cached.data?.pages[index] : undefined;
    const result = previous && !previous.failures.length ? previous : await api.adultCatalog([source], page, signal, section).catch(() => undefined);
    signal.throwIfAborted();
    if (!result || result.failures.length) failures++;
    if (!result) continue;
    found += await accept(section, result.list);
    if (result.hasMore && !result.failures.length && page < 100) cursors.push({ ...cursor, page: page + 1 });
  }
  return { found, failures };
}

export function searchProfessionalRankEntry(entry: ProfessionalRankEntry, sources: SourceConfig[],
  section: AdultMediaSection, signal: AbortSignal) {
  const title = entry.number ? movieNumberQuery(entry.number) : entry.title.slice(0, 100);
  return api.search(title, sources, false, { kind: 'adult', hSection: section, signal, includeBackups: true });
}
