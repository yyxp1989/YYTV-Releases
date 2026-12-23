import { infiniteQueryOptions, queryOptions, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import type { AdultMediaSection, AdultSection } from './adult-catalog';
import { adultAnimeSourceTerms } from './adult-anime-aliases';
import { adultAnimeLookupTerms, adultMovieLookupTerms, prepareAdultAnimeNameMatch, prepareAdultMovieNameMatch } from './adult-playback-title-match';
import { indexedAdultSourcePages } from './adult-cover-source-index';
import { javDbAnimeRankEntries, nextJavDbAnimeRankPage, type ProfessionalRankBoard, type ProfessionalRankEntry } from './adult-professional-rankings';
import { itemMovieNumber, movieNumberQuery, resolveMovieNumber } from './adult-movie-number';
import { indexedJavDbAnimeEntries, indexedJavDbAnimePage } from './javdb-anime-index';
import { ADULT_VIEW_RANK_PAGE_LIMIT } from './adult-rankings';
import { api } from './client-api';
import type { SearchResponse, SearchResultItem, SourceConfig } from './types';

export const ADULT_CATALOG_TTL_MS = 120 * 60_000;
export const ADULT_RANK_TTL_MS = 60 * 60_000;
const CATALOG_KEY = 'adult-catalog';

export function cachedAdultCatalogItems(client: QueryClient, sources: SourceConfig[], section: AdultMediaSection): SearchResultItem[] {
  const loaded = client.getQueriesData<InfiniteData<SearchResponse>>({ queryKey: [CATALOG_KEY] })
    .flatMap(([key, data]) => key[2] === section ? data?.pages.flatMap(page => page.list) ?? [] : []);
  return loaded.length ? loaded : client.getQueryData(adultViewRankOptions(client, sources, section).queryKey)?.items ?? [];
}

export async function readAdultCoverCatalogPage(client: QueryClient, source: SourceConfig, section: AdultMediaSection,
  page: number, signal: AbortSignal, remember = true) {
  const options = adultCatalogOptions([source], section);
  const state = client.getQueryState(options.queryKey);
  const index = state?.data?.pageParams.indexOf(page) ?? -1;
  const fromCatalog = state && Date.now() - state.dataUpdatedAt < ADULT_CATALOG_TTL_MS
    ? state.data?.pages[index] : undefined;
  const key = ['adult-cover-catalog-page', section, source, page] as const;
  const saved = client.getQueryState<SearchResponse>(key);
  const cached = fromCatalog ?? (saved && Date.now() - saved.dataUpdatedAt < ADULT_CATALOG_TTL_MS ? saved.data : undefined);
  if (cached && !cached.failures.length) return cached;
  const fresh = await api.adultCatalog([source], page, signal, section);
  signal.throwIfAborted();
  if (remember && !fresh.failures.length) {
    client.setQueryDefaults(['adult-cover-catalog-page'], { gcTime: ADULT_CATALOG_TTL_MS });
    client.setQueryData(key, fresh);
  }
  return fresh;
}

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

export function searchProfessionalRankEntry(entry: ProfessionalRankEntry & { aliases?: string[] }, sources: SourceConfig[],
  section: AdultMediaSection, signal: AbortSignal) {
  const title = entry.number ? movieNumberQuery(entry.number) : entry.title.slice(0, 100);
  if (section === 'anime' && !entry.number) return searchAdultSources(title, sources, section, signal, entry.aliases);
  return api.search(title, sources, false, { kind: 'adult', hSection: section, signal, includeBackups: true,
    exactMovieNumber: section === 'movie' && !!entry.number });
}

export async function searchAdultSources(query: string, sources: SourceConfig[], section: AdultSection, signal: AbortSignal, aliases?: string[]) {
  const search = (word: string) => api.search(word, sources, false, {
    kind: 'adult', hSection: section, includeBackups: true, signal,
  });
  const terms = section === 'anime' ? adultAnimeSourceTerms(query, aliases) : [query];
  const first = await search(terms[0]);
  if (first.list.length || !terms[1]) return first;
  return search(terms[1]);
}

export async function searchAdultAnimePlayback(entry: ProfessionalRankEntry & { aliases?: string[] }, sources: SourceConfig[],
  signal: AbortSignal, eligible: (items: SearchResultItem[]) => SearchResultItem[],
  confirmed: (items: SearchResultItem[]) => SearchResultItem[]) {
  const score = prepareAdultAnimeNameMatch(entry);
  const matches = new Map<string, { item: SearchResultItem; score: number }>();
  const add = (item: SearchResultItem, keys?: string[]) => {
    const confidence = score(item, keys);
    if (!confidence) return;
    matches.set(JSON.stringify([item.sourceKey, item.vodId]), { item, score: confidence });
  };
  const candidates = () => eligible([...matches.values()].sort((a, b) => b.score - a.score).map(row => row.item));
  if (typeof window !== 'undefined' && window.libreTVDesktop) {
    for await (const { entries } of indexedAdultSourcePages('anime', sources, signal)) {
      for (const { item, titles } of entries) add(item, titles);
    }
  }
  let incomplete = false;
  let suggestions = candidates();
  let found = confirmed(suggestions);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  for (const term of adultAnimeLookupTerms(entry.title, entry.aliases)) {
    if (found.length) break;
    try {
      const result = await api.search(term, sources, false, { kind: 'adult', hSection: 'anime', includeBackups: true, signal: deadline });
      for (const item of result.list) add(item);
      incomplete ||= !!result.failures.length;
      suggestions = candidates();
      found = confirmed(suggestions);
    } catch {
      signal.throwIfAborted();
      incomplete = true;
      if (deadline.aborted) break;
    }
  }
  return { found, suggestions: suggestions.slice(0, 16), incomplete };
}

export async function searchAdultMoviePlayback(entry: ProfessionalRankEntry & { aliases?: string[] }, sources: SourceConfig[],
  signal: AbortSignal, eligible: (items: SearchResultItem[]) => SearchResultItem[]) {
  const number = resolveMovieNumber(entry.number, entry.title);
  const exact = (items: SearchResultItem[]) => number ? eligible(items.filter(item => itemMovieNumber(item) === number)) : [];
  let incomplete = false;
  if (number) {
    try {
      const result = await searchProfessionalRankEntry({ ...entry, number }, sources, 'movie',
        AbortSignal.any([signal, AbortSignal.timeout(25_000)]));
      incomplete = !!result.failures.length;
      const found = exact(result.list);
      if (found.length) return { found, suggestions: [], incomplete };
    } catch {
      signal.throwIfAborted();
      incomplete = true;
    }
  }

  const score = prepareAdultMovieNameMatch({ ...entry, number });
  const matches = new Map<string, { item: SearchResultItem; score: number }>();
  const add = (item: SearchResultItem, keys?: string[]) => {
    const confidence = score(item, keys);
    if (confidence) matches.set(JSON.stringify([item.sourceKey, item.vodId]), { item, score: confidence });
  };
  if (typeof window !== 'undefined' && window.libreTVDesktop) {
    const indexed = new Map<string, SearchResultItem>();
    for await (const { entries } of indexedAdultSourcePages('movie', sources, signal)) {
      for (const { item, titles } of entries) {
        if (number && itemMovieNumber(item) === number) indexed.set(JSON.stringify([item.sourceKey, item.vodId]), item);
        else add(item, titles);
      }
    }
    const found = eligible([...indexed.values()]);
    if (found.length) return { found, suggestions: [], incomplete };
  }

  const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  for (const term of adultMovieLookupTerms(entry.title, entry.aliases)) {
    try {
      const result = await api.search(term, sources, false, { kind: 'adult', hSection: 'movie', includeBackups: true,
        fuzzyMovieTitle: true, signal: deadline });
      incomplete ||= !!result.failures.length;
      const found = exact(result.list);
      if (found.length) return { found, suggestions: [], incomplete };
      for (const item of result.list) add(item);
      if (eligible(result.list.filter(item => score(item) === 2)).length) break;
    } catch {
      signal.throwIfAborted();
      incomplete = true;
      if (deadline.aborted) break;
    }
  }
  const suggestions = eligible([...matches.values()].sort((a, b) => b.score - a.score).map(row => row.item));
  return { found: [], suggestions: suggestions.slice(0, 16), incomplete };
}

function animeRankPageOptions(chain: 'web' | 'app', page: number) {
  return queryOptions({
    queryKey: ['adult-anime-rank-page', chain, page] as const,
    queryFn: ({ signal }) => {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
      return indexedJavDbAnimePage(chain, page, () => api.adultProfessionalRank('javdb-anime', deadline, chain, page), deadline);
    },
    staleTime: ADULT_RANK_TTL_MS,
    gcTime: ADULT_RANK_TTL_MS,
    retry: false,
  });
}

export function fetchAdultAnimeRankPage(client: QueryClient, chain: 'web' | 'app', page: number) {
  return client.fetchQuery(animeRankPageOptions(chain, page));
}

export async function readAdultAnimeRankForSearch(client: QueryClient, chain: 'web' | 'app', signal: AbortSignal) {
  const pages: ProfessionalRankBoard[] = [];
  let page: number | undefined = 1;
  let incomplete = false;
  while (page !== undefined && page <= 5) {
    signal.throwIfAborted();
    const board: ProfessionalRankBoard | undefined = await fetchAdultAnimeRankPage(client, chain, page).catch(() => undefined);
    signal.throwIfAborted();
    if (!board) {
      incomplete = true;
      break;
    }
    pages.push(board);
    const next = nextJavDbAnimeRankPage(board, pages);
    page = next !== undefined && next > page ? next : undefined;
  }
  const local = await indexedJavDbAnimeEntries(chain);
  signal.throwIfAborted();
  const entries = new Map([...javDbAnimeRankEntries(pages), ...local].map(entry => [entry.id, entry]));
  return { entries: [...entries.values()], incomplete };
}
