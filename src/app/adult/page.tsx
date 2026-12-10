'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { skipToken, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLiveQuery } from 'dexie-react-hooks';
import { aggregateResults, type AggregatedGroup } from '@/lib/catalog';
import { adultItemTags, adultJavDbTagDirectories, adultMediaTagGroups, adultSectionOf, adultTagAliasKey, displayAdultTags, hasAdultCatalogMetadata, isHgCatalogTag, matchesAdultCatalogTags, uniqueAdultPlaybacks, uniqueAdultTags, type AdultSection } from '@/lib/adult-catalog';
import { ADULT_CATALOG_TTL_MS, adultCatalogOptions, adultViewRankOptions, fetchAdultAnimeRankPage, readAdultCoverCatalogPage } from '@/lib/adult-catalog-queries';
import { warmAdultSourceIndex } from '@/lib/adult-cover-source-index';
import { adultViewRankings } from '@/lib/adult-rankings';
import { ADULT_PROFESSIONAL_RANKS, DEFAULT_ADULT_PROFESSIONAL_RANK, isAdultProfessionalRank, javDbAnimePageIsOlder, javDbAnimeRankEntries, javDbAnimeRankYears, javDbAnimeReleaseYear, nextJavDbAnimeRankPage, professionalRankSection, type AdultProfessionalRank, type ProfessionalRankEntry } from '@/lib/adult-professional-rankings';
import { adultContentMatcher } from '@/lib/adult-content-filters';
import { captureAdultBrowsePosition, hasAdultBrowsePosition, restoreAdultBrowsePosition } from '@/lib/adult-navigation';
import { adultItemId, adultRankBindingId, listAdultMetadataBindings, type AdultViewing } from '@/lib/adult-library';
import { adultMetadataCover, applyAdultMetadata, needsAdultMetadata, numberedMovieMetadata, type AdultMetadataCandidate } from '@/lib/adult-metadata';
import { savePlaybackContext } from '@/lib/auto-playback';
import { buildWatchUrl } from '@/lib/utils';
import { api, ApiError } from '@/lib/client-api';
import { matchingAdultSources } from '@/lib/adult-matching-sources';
import { sourcesForHSection } from '@/lib/adult-source-policy';
import { hgSourceHasRankings, isHgSource } from '@/lib/hg-source';
import { HG_RANKINGS, isHgRankingKind, type HgRankingKind } from '@/lib/hg-rankings';
import { useAppStore } from '@/lib/store';
import type { SearchResponse, SearchResultItem, SourceConfig } from '@/lib/types';
import { DetailModal } from '@/components/detail-modal';
import { useAdultPageEnabled, useAuth } from '@/components/auth';
import { usePlaybackVodSources, useLanAdultCatalog, useLanAdultLibrary } from '@/components/lan-adult-library';
import { JavDbLoginPrompt } from '@/components/javdb-login-settings';
import { JavDbAccountGate } from '@/components/javdb-account-gate';
import { AdultSettingsDialog } from '@/components/adult-settings-dialog';
import { AdultMetadataTasks } from '@/components/adult-metadata-tasks';
import { AdultFavoriteButton } from '@/components/adult-favorite-button';
import { AdultPersonalLibrary, type AdultPersonalFilter, type AdultPersonalView } from '@/components/adult-personal-library';
import { AdultGlobalSearch } from '@/components/adult-global-search';
import { AdultMasonry } from '@/components/adult-masonry';
import { AdultSavedCatalog, prepareAdultSavedCatalog } from '@/components/adult-saved-catalog';
import { AdultCatalogTagFilter } from '@/components/adult-catalog-tag-filter';
import { Header } from '@/components/header';
import { Icon } from '@/components/icon';
import { InfiniteCatalogLoader } from '@/components/infinite-catalog-loader';
import { SiteFooter } from '@/components/site-footer';
import { EmptyState, LoadingState } from '@/components/states';
import { useAdultMetadata } from '@/components/use-adult-metadata';
import { useAdultPlaybackBatch } from '@/components/use-adult-playback-batch';
import { AggregatedCard } from '@/components/video-card';

const PERSONAL_TABS = [{ id: 'favorites', label: '收藏' }, { id: 'history', label: '观看历史' }] as const;
const SECTIONS = [
  { id: 'short', label: '短剧' },
  { id: 'movie', label: '影片' }, { id: 'anime', label: '动漫' },
] as const;
type CatalogEntry = { group: AggregatedGroup; professionalEntry?: ProfessionalRankEntry; rank?: number; metricValue?: number; movieMetadata?: AdultMetadataCandidate; catalogTags?: string[] };
type AdultRank = HgRankingKind | AdultProfessionalRank | 'views' | 'library';
const DEFAULT_SHORT_RANK = 'hot';

function pushAdultView(params: URLSearchParams, scrollToTop = false) {
  const href = params.size ? `/adult?${params}` : '/adult';
  if (href === window.location.pathname + window.location.search) return;
  // H uses the query string for client-owned views. Commit each click to history before React paints.
  window.history.pushState(null, '', href);
  if (scrollToTop) window.scrollTo({ top: 0, behavior: 'instant' });
}

function readShortTags(params: Pick<URLSearchParams, 'get' | 'getAll'>): string[] {
  if (params.get('rank') !== 'catalog' || params.get('s')?.trim()) return [];
  const tags = new Map<string, string>();
  for (const value of params.getAll('tag')) {
    const tag = value.trim();
    const key = adultTagAliasKey(tag);
    if (isHgCatalogTag(tag) && !tags.has(key)) tags.set(key, tag);
  }
  return [...tags.values()];
}

function toggleShortCatalogTag(tag?: string) {
  const current = new URLSearchParams(window.location.search);
  const next = new URLSearchParams({ rank: 'catalog' });
  if (tag) {
    const tags = readShortTags(current);
    const key = adultTagAliasKey(tag);
    const selected = tags.some(value => adultTagAliasKey(value) === key);
    const updated = selected ? tags.filter(value => adultTagAliasKey(value) !== key) : [...tags, tag];
    updated.forEach(value => next.append('tag', value));
  }
  pushAdultView(next);
}

export default function AdultPage() {
  return <Suspense><AdultRoute /></Suspense>;
}

function AdultRoute() {
  const enabled = useAdultPageEnabled();
  const { checked, lanAdultPageEnabled, openLogin } = useAuth();
  const lanLibrary = useLanAdultLibrary();
  const params = useSearchParams();
  const router = useRouter();
  const searchReturn = useRef<string | undefined>(undefined);
  const hidden = useAppStore(state => state.adultHiddenSections);
  const visibleSections = SECTIONS.filter(option => !hidden.includes(option.id));
  const requestedSection = SECTIONS.find(item => item.id === params.get('section'))?.id ?? 'short';
  const section = !hidden.includes(requestedSection) ? requestedSection : visibleSections[0]?.id ?? 'short';
  const sectionChanged = requestedSection !== section;
  const view = PERSONAL_TABS.find(item => item.id === params.get('view'))?.id;
  const filter = SECTIONS.find(item => item.id === params.get('filter'))?.id ?? 'all';
  const shortTags = useMemo(() => section === 'short' && !view && !sectionChanged ? readShortTags(params) : [], [params, section, sectionChanged, view]);
  const openPersonal = (value: AdultPersonalView, category?: AdultPersonalFilter) => {
    if (category === undefined && new URLSearchParams(window.location.search).get('view') === value) return;
    const next = new URLSearchParams({ view: value });
    if (category && category !== 'all') next.set('filter', category);
    pushAdultView(next);
  };
  const resume = (entry: AdultViewing) => {
    const { item } = entry;
    const url = buildWatchUrl({ sourceKey: item.sourceKey, sourceUrl: item.sourceUrl, vodId: item.vodId,
      index: entry.index, title: item.name, kind: 'adult', year: item.year });
    const next = new URLSearchParams(url.split('?')[1]);
    next.set('hSection', entry.section);
    next.set('hOrigin', savePlaybackContext([entry.origin, item]));
    next.set('auto', '0');
    next.set('returnTo', captureAdultBrowsePosition());
    if (entry.episodeLabel) next.set('episode', entry.episodeLabel);
    if (!entry.completed) next.set('position', String(entry.position));
    router.push(`/watch?${next}`);
  };
  const actor = section === 'movie' && !sectionChanged ? params.get('actor')?.trim().slice(0, 100) || '' : '';
  const query = actor || params.get('s')?.trim().slice(0, 100) || '';
  const mediaSection = hasAdultCatalogMetadata(section);
  const requestedRank = sectionChanged ? null : params.get('rank');
  const rank = query ? undefined : mediaSection && requestedRank === 'library' ? 'library'
    : requestedRank === 'catalog' || (mediaSection && !requestedRank && params.has('source') && !sectionChanged)
      ? undefined : mediaSection
        ? requestedRank === 'views' || (isAdultProfessionalRank(requestedRank) && professionalRankSection(requestedRank) === section)
          ? requestedRank : DEFAULT_ADULT_PROFESSIONAL_RANK[section]
        : isHgRankingKind(requestedRank) ? requestedRank : DEFAULT_SHORT_RANK;
  const requestedYear = params.get('animeYear');
  const animeYear = rank === 'javdb-anime' && !view && requestedYear && javDbAnimeRankYears().includes(requestedYear) ? requestedYear : undefined;
  const viewSource = mediaSection && !sectionChanged && !query && rank !== 'library' ? params.get('source')?.slice(0, 240) || '' : '';
  const navigate = (nextSection: AdultSection, text: string, nextRank?: AdultRank, source?: string) => {
    const next = new URLSearchParams();
    if (nextSection !== 'short') next.set('section', nextSection);
    if (text) next.set('s', text);
    if (nextRank && (!text || nextRank === 'library')) {
      next.set('rank', nextRank);
    } else if (!text) next.set('rank', 'catalog');
    if (!text && source) next.set('source', source);
    pushAdultView(next, new URLSearchParams(window.location.search).has('view'));
  };
  const submitSearch = (text: string) => {
    const current = new URLSearchParams(window.location.search);
    if (text) {
      if (!current.has('s') && !current.has('actor')) searchReturn.current = current.toString();
      navigate(section, text);
      return;
    }
    if (searchReturn.current !== undefined) {
      pushAdultView(new URLSearchParams(searchReturn.current));
      searchReturn.current = undefined;
    } else {
      navigate(section, '', section === 'short' ? DEFAULT_SHORT_RANK : DEFAULT_ADULT_PROFESSIONAL_RANK[section]);
    }
  };
  return <div className="min-h-screen flex flex-col">
    <Header showSearch={enabled && !!visibleSections.length} initialQuery={enabled ? query : ''} searchPlaceholder="搜索 H…" onSearch={submitSearch} />
    <main className="search-layout flex-1">
      {enabled && lanLibrary.active && !lanLibrary.data ? lanLibrary.error
        ? <EmptyState title="暂时无法读取 Mac 上的 H 资料"
          action={<button type="button" className="btn-ghost" onClick={() => void lanLibrary.refresh()}>重试</button>} />
        : <LoadingState label="正在读取 Mac 上的 H 资料…" />
        : enabled ? <AdultLibrary query={query} actor={actor} section={section} rank={rank} animeYear={animeYear} shortTags={shortTags} viewSource={viewSource} view={view} filter={filter} hidden={hidden}
        onView={openPersonal} onResume={resume}
        onSection={value => {
          const current = new URLSearchParams(window.location.search);
          if (value === (current.get('section') || 'short') && !current.has('view') && !sectionChanged) return;
          navigate(value, query, value === 'short' ? DEFAULT_SHORT_RANK : rank === 'library' ? rank : DEFAULT_ADULT_PROFESSIONAL_RANK[value]);
        }}
        onRank={(value, source) => navigate(section, '', value, source)}
        onAnimeYear={value => {
          const next = new URLSearchParams({ section: 'anime', rank: 'javdb-anime' });
          if (value) next.set('animeYear', value);
          pushAdultView(next, true);
        }}
        onActor={name => pushAdultView(new URLSearchParams({ section: 'movie', actor: name }))} />
        : !checked ? <LoadingState label="正在读取访问状态…" />
        : lanAdultPageEnabled ? <EmptyState title="验证后访问 H 分页"
          action={<button type="button" className="btn-primary" onClick={openLogin}>输入访问密码</button>} />
        : <EmptyState title="H 分页已关闭" description={lanAdultPageEnabled === false
          ? '可在 Mac 的局域网服务器设置中开启。' : '可在「设置 → 偏好设置 → 首页与内容」中开启。'} />}
    </main>
    <SiteFooter />
  </div>;
}

function AdultSourceSwitcher({ label, sources, selected, onSelect }: {
  label: string; sources: SourceConfig[]; selected?: string; onSelect: (key: string) => void;
}) {
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const button = active.current;
    const rail = button?.parentElement;
    if (!button || !rail) return;
    const item = button.getBoundingClientRect();
    const frame = rail.getBoundingClientRect();
    if (item.left < frame.left) rail.scrollLeft += item.left - frame.left;
    else if (item.right > frame.right) rail.scrollLeft += item.right - frame.right;
  }, [selected]);
  return <div className="adult-rank-source-switcher">
    <span className="shrink-0" aria-hidden="true">{label}</span>
    <div className="adult-rank-source-options" role="group" aria-label={label}>
      {sources.map(source => <button key={source.key} ref={source.key === selected ? active : undefined}
        type="button" className="btn-ghost" title={source.name} aria-pressed={source.key === selected}
        onClick={() => onSelect(source.key)}>{source.name}</button>)}
    </div>
  </div>;
}

function AdultLibrary({ query, actor, section, rank, animeYear, shortTags, viewSource, view, filter, hidden, onView, onResume, onSection, onRank, onAnimeYear, onActor }: {
  query: string; actor: string; section: AdultSection; rank?: AdultRank; animeYear?: string; shortTags: string[]; viewSource: string;
  view?: AdultPersonalView; filter: AdultPersonalFilter; hidden: AdultSection[];
  onView: (view: AdultPersonalView, filter?: AdultPersonalFilter) => void; onResume: (entry: AdultViewing) => void;
  onSection: (section: AdultSection) => void; onRank: (rank?: AdultRank, source?: string) => void; onAnimeYear: (year?: string) => void; onActor: (actor: string) => void;
}) {
  const enabled = usePlaybackVodSources(true);
  const manageMetadata = useAuth().lanAdultPageEnabled === undefined;
  const bySection = useMemo(() => ({
    short: sourcesForHSection(enabled, 'short').filter(isHgSource),
    movie: sourcesForHSection(enabled, 'movie'),
    anime: sourcesForHSection(enabled, 'anime'),
  }), [enabled]);
  const sources = bySection[section];
  const matchSelection = useAppStore(state => state.adultMatchSources);
  const matchMovies = useMemo(() => matchingAdultSources(bySection.movie, matchSelection.movie), [bySection.movie, matchSelection.movie]);
  const matchAnime = useMemo(() => matchingAdultSources(bySection.anime, matchSelection.anime), [bySection.anime, matchSelection.anime]);
  const matchSources = useMemo(() => ({ movie: matchMovies, anime: matchAnime }), [matchMovies, matchAnime]);
  const browseEnabled = !hidden.includes(section) && !view;
  const hgSources = bySection.short;
  const primaryRankSource = hgSources.find(source => hgSourceHasRankings(source.hg));
  const rankSource = section === 'short' ? primaryRankSource : undefined;
  const rankingIndex = HG_RANKINGS.findIndex(item => item.id === rank);
  const selectedRanking = HG_RANKINGS[rankingIndex];
  const [selection, setSelection] = useState<{ item: SearchResultItem; candidates?: SearchResultItem[]; manual?: boolean;
    savedEntryKey?: string; verifiedTags?: string[]; boundEpisode?: number; boundMetadata?: AdultMetadataCandidate; section: AdultSection }>();
  const [showSettings, setShowSettings] = useState(false);
  const [loginPrompt, setLoginPrompt] = useState<'rank' | 'batch'>();
  const [dismissedLoginRequest, setDismissedLoginRequest] = useState(-1);
  const [tagSelection, setTagSelection] = useState<{ scope: string; tags: string[] }>();
  const filters = useAppStore(state => state.adultContentFilters);
  const updateSettings = useAppStore(state => state.updateSettings);
  const metadataChain = useAppStore(state => state.adultMetadataChain);
  const mediaSection = hasAdultCatalogMetadata(section);
  const savedCatalog = rank === 'library';
  const globalSearch = !!query && !actor && browseEnabled;
  const applyBrowseFilters = !rank && (filters.keywords.length > 0 || filters.tags.length > 0);
  const professionalRank = mediaSection && isAdultProfessionalRank(rank) ? rank : undefined;
  const readSavedRows = savedCatalog || !!professionalRank;
  const sharedCatalog = useLanAdultCatalog(readSavedRows && browseEnabled && mediaSection);
  const savedResult = useLiveQuery(async () => manageMetadata && readSavedRows && browseEnabled && mediaSection
    ? { section, rows: await listAdultMetadataBindings(section).catch(() => null) } : undefined,
    [browseEnabled, manageMetadata, mediaSection, readSavedRows, section]);
  const savedRows = mediaSection && !manageMetadata
    ? sharedCatalog.error ? null : sharedCatalog.data?.[section]
    : savedResult?.section === section ? savedResult.rows : undefined;
  const sourceCatalog = mediaSection && !rank && !query;
  const catalogSource = mediaSection ? sources.find(source => source.key === viewSource) ?? sources[0] : undefined;
  const catalogSources = useMemo(() => mediaSection ? catalogSource ? [catalogSource] : [] : sources, [catalogSource, mediaSection, sources]);
  const { data: tagGroups, isFetching: loadingTags, isError: tagError, refetch: refetchTags } = useQuery({
    queryKey: ['adult-tag-groups', hgSources],
    queryFn: ({ signal }) => api.adultTagGroups(hgSources, signal),
    enabled: !!hgSources.length && !hidden.includes('short') && (showSettings || (section === 'short' && !view)),
    staleTime: 10 * 60_000, retry: false,
  });
  const shortTagCatalog = useMemo(() => {
    const rawByKey = new Map<string, string>();
    const groups = (tagGroups ?? []).flatMap(({ name, tags }) => {
      const labels = tags.flatMap(tag => {
        const key = adultTagAliasKey(tag);
        if (!isHgCatalogTag(tag) || !key || rawByKey.has(key)) return [];
        rawByKey.set(key, tag);
        return displayAdultTags([tag]);
      });
      return labels.length ? [{ name, tags: labels }] : [];
    });
    return { groups, rawByKey };
  }, [tagGroups]);
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!hasAdultCatalogMetadata(section) || !browseEnabled || showSettings || !matchSources[section].length || !window.libreTVDesktop) return;
    const controller = new AbortController();
    void warmAdultSourceIndex(section, matchSources[section],
      (source, page, signal) => readAdultCoverCatalogPage(queryClient, source, section, page, signal, false),
      controller.signal).catch(() => {});
    return () => controller.abort();
  }, [browseEnabled, matchSources, queryClient, section, showSettings]);
  const catalogOptions = adultCatalogOptions(catalogSources, section, shortTags[0]);
  const catalog = useInfiniteQuery({
    ...catalogOptions, enabled: browseEnabled && !query && !rank && !!catalogSources.length,
    refetchOnMount: () => !hasAdultBrowsePosition(),
  });
  const retryCatalogPage = useMutation({
    mutationFn: ({ key, page }: { key: typeof catalogOptions.queryKey; page: number }) => api.adultCatalog(key[1], page, undefined, key[2], key[3]),
    onSuccess: (data, { key, page }) => {
      queryClient.setQueryData<InfiniteData<SearchResponse, number>>(key, current => current && ({
        ...current, pages: current.pages.map((previous, i) => current.pageParams[i] === page ? data : previous),
      }));
    },
  });
  const search = useQuery({
    queryKey: ['adult-search', query, sources, section, !!actor],
    queryFn: ({ signal }) => api.search(query, sources, false, { signal, kind: 'adult', includeBackups: true, hSection: section, castOnly: !!actor }),
    enabled: browseEnabled && !!actor && !!sources.length, staleTime: 60000,
  });
  const rankings = useQueries({
    queries: HG_RANKINGS.map(({ id }) => ({
      queryKey: ['adult-ranking', primaryRankSource, id],
      queryFn: primaryRankSource && !hidden.includes('short') ? ({ signal }: { signal: AbortSignal }) => api.adultRanking(primaryRankSource, id, signal) : skipToken,
      staleTime: ADULT_CATALOG_TTL_MS, gcTime: ADULT_CATALOG_TTL_MS, retry: false,
    })),
  });
  const ranking = rankings[rankingIndex];
  const views = rank === 'views';
  const viewOptions = useMemo(() => ({
    movie: adultViewRankOptions(queryClient, bySection.movie, 'movie'),
    anime: adultViewRankOptions(queryClient, bySection.anime, 'anime'),
  }), [queryClient, bySection]);
  const movieCatalog = useQuery({ ...viewOptions.movie, enabled: !hidden.includes('movie') && !!bySection.movie.length });
  const animeCatalog = useQuery({ ...viewOptions.anime, enabled: !hidden.includes('anime') && !!bySection.anime.length });
  const viewCatalog = section === 'anime' ? animeCatalog : movieCatalog;
  const filmBoards = useQueries({
    queries: ADULT_PROFESSIONAL_RANKS.movie.map(({ id }) => {
      const shouldLoad = !hidden.includes('movie') && (globalSearch || id === DEFAULT_ADULT_PROFESSIONAL_RANK.movie || (id === professionalRank && browseEnabled));
      return {
        queryKey: ['adult-professional-board', id, 'movie', metadataChain] as const,
        queryFn: shouldLoad ? ({ signal }: { signal: AbortSignal }) => api.adultProfessionalRank(id, signal, metadataChain) : skipToken,
        staleTime: 60 * 60_000, retry: false,
      };
    }),
  });
  const animeBoards = useInfiniteQuery({
    queryKey: ['adult-professional-board', 'javdb-anime', 'anime', metadataChain] as const,
    queryFn: ({ pageParam }) => fetchAdultAnimeRankPage(queryClient, metadataChain, pageParam),
    initialPageParam: 1,
    enabled: !hidden.includes('anime'),
    getNextPageParam: nextJavDbAnimeRankPage,
    staleTime: 60 * 60_000, retry: false,
  });
  const animeBoard = useMemo(() => {
    const pages = animeBoards.data?.pages;
    const first = pages?.[0];
    return pages && first && { ...first, entries: javDbAnimeRankEntries(pages) };
  }, [animeBoards.data]);
  const animeRank = professionalRank === 'javdb-anime';
  const animeYearBoard = useMemo(() => !animeBoard || !animeYear ? animeBoard : { ...animeBoard,
    entries: animeBoard.entries.filter(entry => javDbAnimeReleaseYear(entry) === animeYear) }, [animeBoard, animeYear]);
  const professional = animeRank ? { ...animeBoards, data: animeYearBoard }
    : filmBoards[ADULT_PROFESSIONAL_RANKS.movie.findIndex(option => option.id === professionalRank)];
  const animePastYear = !!animeYear && metadataChain === 'app' &&
    !!animeBoards.data?.pages.some(board => javDbAnimePageIsOlder(board, animeYear));
  const canLoadMoreAnimeRank = animeRank && browseEnabled && !animePastYear &&
    (animeBoards.hasNextPage || animeBoards.isFetchNextPageError);
  const rankLoginRequired = professional?.error instanceof ApiError && professional.error.status === 428;
  const rankRateLimited = professional?.error instanceof ApiError && professional.error.status === 429;
  const rankBatch = useMemo(() => browseEnabled && professionalRank && professional?.data
    ? { board: professionalRank, rows: professional.data.entries } : undefined,
    [browseEnabled, professional?.data, professionalRank]);
  const movieViewRanks = useMemo(() => adultViewRankings(movieCatalog.data?.items ?? [], 'movie'), [movieCatalog.data]);
  const animeViewRanks = useMemo(() => adultViewRankings(animeCatalog.data?.items ?? [], 'anime'), [animeCatalog.data]);
  const boards = mediaSection ? section === 'movie' ? movieViewRanks : animeViewRanks : undefined;
  const boardSources = boards ? sources.filter(source => boards.has(source.key)) : [];
  const boardSource = boardSources.find(source => source.key === viewSource) ?? boardSources[0];
  const boardEntries = boardSource ? boards?.get(boardSource.key) : undefined;
  const nativeOptions = section === 'short' ? HG_RANKINGS : [];
  const active = professional ?? (views ? viewCatalog : ranking ?? (query ? search : catalog));
  const partialPage = catalog.data?.pages.at(-1);
  const partialPageNumber = partialPage?.failures.length ? catalog.data?.pageParams.at(-1) : undefined;
  const canLoadMore = !rank && !query && (catalog.hasNextPage || catalog.isFetchNextPageError || partialPageNumber !== undefined);
  const groups = useMemo<CatalogEntry[]>(() => {
    const inSection = (row: SearchResultItem) => row.isAdult && adultSectionOf(row) === section;
    if (professionalRank && mediaSection) {
      return (professional?.data?.entries ?? []).map(entry => ({
        group: { key: entry.id, name: entry.title, items: [], pic: adultMetadataCover(section, entry.cover) },
        rank: entry.position, professionalEntry: entry,
      }));
    }
    if (rank) {
      const entries = views ? boardEntries : ranking?.data;
      return (entries ?? []).filter(({ item }) => inSection(item)).flatMap(({ item, position, metricValue }) =>
        aggregateResults([item]).map(group => ({ group: { ...group, key: `${item.sourceKey}:${item.vodId}` }, rank: position, metricValue })));
    }
    const rows = query ? actor ? search.data?.list ?? [] : [] : catalog.data?.pages.flatMap(page => page.list) ?? [];
    // The source already filters by the first selected tag.
    const additionalTags = shortTags.slice(1);
    const unique = new Map<string, SearchResultItem>();
    for (const row of rows) {
      if (!inSection(row) || (additionalTags.length && !matchesAdultCatalogTags(adultItemTags(row), additionalTags))) continue;
      unique.set(`${row.sourceKey}:${row.vodId}`, row);
    }
    return aggregateResults([...unique.values()], { separateSameSourceTitles: true }).map(group => ({ group }));
  }, [professionalRank, professional?.data, mediaSection, rank, ranking?.data, views, boardEntries, query, search.data, catalog.data, section, shortTags, actor]);
  const blocked = useMemo(() => adultContentMatcher(filters), [filters]);
  const savedEntries = useMemo(() => savedCatalog && hasAdultCatalogMetadata(section)
    ? prepareAdultSavedCatalog(savedRows, section, query, blocked) : undefined,
  [savedCatalog, savedRows, section, query, blocked]);
  const savedBindings = useMemo(() => savedEntries?.flatMap(entry => entry.group), [savedEntries]);
  const visibleSourceGroups = useMemo(() => applyBrowseFilters ? groups.filter(({ group }) =>
    !group.items.some(blocked)) : groups, [applyBrowseFilters, blocked, groups]);
  const metadataItems = useMemo(() => visibleSourceGroups.flatMap(({ group }) => group.items), [visibleSourceGroups]);
  const metadataBatches = useMemo(() => hasAdultCatalogMetadata(section) && browseEnabled && !savedCatalog && !professionalRank
    ? [{ section, rows: metadataItems }] : [], [browseEnabled, metadataItems, professionalRank, savedCatalog, section]);
  const automatic = useAppStore(state => state.adultAutoMetadata) && manageMetadata;
  const catalogs = useMemo(() => ({
    movie: hidden.includes('movie') ? [] : bySection.movie,
    anime: hidden.includes('anime') ? [] : bySection.anime,
  }), [bySection, hidden]);
  const metadata = useAdultMetadata({ batches: metadataBatches, rankBatch, catalogs, saved: savedBindings, automatic, blocked,
    onBatchLoginRequired: () => setLoginPrompt('batch') });
  const matches = metadata.matches;
  const { enqueueRank, enqueueSource, snapshot } = metadata;
  const desktop = typeof window !== 'undefined' && !!window.libreTVDesktop;
  const enrichAnimeRank = (entry: ProfessionalRankEntry) => { void enqueueRank('javdb-anime', entry); };
  const playbackBatch = useAdultPlaybackBatch(matchSources, hidden, enrichAnimeRank, desktop, !!metadata.clearing);
  const enrichedGroups = useMemo<CatalogEntry[]>(() => mediaSection && matches.size ? visibleSourceGroups.map(entry => {
    const { group } = entry;
    const matchesForGroup = group.items.map(item => matches.get(adultItemId(section, item)));
    const movieMetadata = section === 'movie' ? matchesForGroup.find(numberedMovieMetadata)
      : matchesForGroup.find(match => match?.provider === 'javdb');
    const catalogTags = (movieMetadata ?? matchesForGroup.find(match => match?.tags?.length))?.tags;
    const items = group.items.map((item, index) => applyAdultMetadata(item, matchesForGroup[index], section));
    return { ...entry, movieMetadata, catalogTags: catalogTags?.length ? catalogTags : undefined, group: { ...group, items, name: movieMetadata?.title || group.name,
      pic: group.pic || items.find(item => item.pic)?.pic,
      year: movieMetadata?.year || movieMetadata?.date?.slice(0, 4) || group.year || items.find(item => item.year)?.year } };
  }) : visibleSourceGroups, [mediaSection, matches, section, visibleSourceGroups]);
  const allowedGroups = useMemo(() => applyBrowseFilters ? enrichedGroups.filter(({ group }) => !group.items.some(blocked)) : enrichedGroups,
    [applyBrowseFilters, blocked, enrichedGroups]);
  const { visibleGroups, checkingSourceMetadata, hasCompletedSourceItems } = useMemo(() => {
    if (!sourceCatalog || metadata.records === null) {
      return { visibleGroups: allowedGroups, checkingSourceMetadata: false, hasCompletedSourceItems: false };
    }
    const records = metadata.records;
    let checkingSourceMetadata = false;
    let hasCompletedSourceItems = false;
    const visibleGroups = allowedGroups.filter(({ group }) => {
      const ids = group.items.filter(item => item.isAdult && item.vodId && item.name).map(item => adultItemId(section, item));
      if (!ids.length) return true;
      if (ids.some(id => !records?.has(id))) {
        checkingSourceMetadata = true;
        return false;
      }
      if (ids.every(id => matches.has(id))) {
        hasCompletedSourceItems = true;
        return false;
      }
      return true;
    });
    return { visibleGroups, checkingSourceMetadata, hasCompletedSourceItems };
  }, [allowedGroups, matches, metadata.records, section, sourceCatalog]);
  const mediaTagDirectories = mediaSection ? adultJavDbTagDirectories[section] : undefined;
  const directoryTags = useMemo(() => new Set(mediaTagDirectories?.flatMap(directory =>
    directory.groups.flatMap(group => group.tags)) ?? []), [mediaTagDirectories]);
  const mediaTagGroups = useMemo(() => mediaSection && savedEntries
    ? adultMediaTagGroups(section, savedEntries.flatMap(entry => entry.tags),
      savedEntries.flatMap(entry => entry.group.flatMap(({ match }) => match.javDbTagKeys ?? [])))
      .map(group => ({ ...group, tags: group.tags.filter(tag => !directoryTags.has(tag)) }))
      .filter(group => group.tags.length)
    : [], [directoryTags, mediaSection, savedEntries, section]);
  const tagOptions = useMemo(() => new Set([...directoryTags, ...mediaTagGroups.flatMap(group => group.tags)]), [directoryTags, mediaTagGroups]);
  const tagScope = JSON.stringify([section, rank, query]);
  const selectedTags = useMemo(() => tagSelection?.scope === tagScope
    ? tagSelection.tags.filter(tag => tagOptions.has(tag)) : [], [tagSelection, tagOptions, tagScope]);
  const filteredSavedEntries = useMemo(() => selectedTags.length
    ? savedEntries?.filter(entry => matchesAdultCatalogTags(entry.tags, selectedTags)) : savedEntries, [savedEntries, selectedTags]);
  const originalItems = useMemo(() => new Map(metadataItems.map(item => [JSON.stringify([item.sourceKey, item.vodId]), item])), [metadataItems]);
  const allHidden = groups.length > 0 && allowedGroups.length === 0;
  useEffect(() => {
    if (view || savedCatalog || !active.data) return;
    const frame = requestAnimationFrame(() => restoreAdultBrowsePosition(canLoadMore || canLoadMoreAnimeRank));
    return () => cancelAnimationFrame(frame);
  }, [active.data, canLoadMore, canLoadMoreAnimeRank, query, rank, savedCatalog, section, view]);
  const failures = views ? viewCatalog.data?.failures : rank ? undefined : query ? search.data?.failures.length : catalog.data?.pages.at(-1)?.failures.length;
  const cards = useMemo(() => {
    const original = (item: SearchResultItem) => originalItems.get(JSON.stringify([item.sourceKey, item.vodId])) ?? item;
    const queued = new Set([...(snapshot?.waiting ?? []), ...(snapshot?.active ?? [])].map(task => task.id));
    const queueButton = (id: string, complete: boolean, add: () => Promise<void>) => {
      const scheduled = queued.has(id);
      const removed = metadata.records?.get(id)?.state === 'removed';
      const label = complete ? '资料已补全' : scheduled ? '已加入补全队列' : removed ? '重新收录' : '加入补全队列';
      return <button type="button" className="adult-card-action" title={label} aria-label={label}
        disabled={complete || scheduled} onClick={() => void add()}>
        <Icon name={complete || scheduled ? 'check' : 'listPlus'} className="h-4 w-4" />
      </button>;
    };
    return visibleGroups.map(({ group, professionalEntry, rank: position, metricValue, movieMetadata, catalogTags }) => {
      const open = (item: SearchResultItem, candidates?: SearchResultItem[], manual?: boolean) =>
        setSelection({ item: original(item), candidates: candidates?.map(original), manual, section });
      const supplementalPosters = section === 'short' ? undefined : group.items.flatMap(item =>
        adultMetadataCover(section, matches.get(adultItemId(section, item))?.cover) || []);
      if (professionalEntry && mediaSection) {
        const id = adultRankBindingId(professionalEntry, section);
        const record = metadata.records?.get(id);
        const match = matches.get(id);
        const cover = adultMetadataCover(section, match?.cover);
        const queueAction = manageMetadata && professionalRank && (professionalEntry.appId || professionalEntry.sourcePath || professionalEntry.number);
        return <AggregatedCard key={group.key} group={{ ...group, name: match?.title || group.name,
          pic: cover || group.pic, year: match?.date || professionalEntry.date, items: [] }}
          showQuality={false} showAdultBadge={false} showSourceFooter={false} catalogSection={section} movieMetadata={match}
          coverAction={queueAction && queueButton(id, !!match && !(record?.state === 'bound' && record.rankIndexOnly),
            () => enqueueRank(professionalRank, professionalEntry, record?.state === 'removed'))}
          catalogTags={match?.tags} supplementalPosters={cover && group.pic && cover !== group.pic ? [group.pic] : undefined}
          ranking={position === undefined ? undefined : { position }} onOpen={open} />;
      }
      const first = original(group.items[0]);
      const firstId = adultItemId(section, first);
      const sourceQueue = hasAdultCatalogMetadata(section) && needsAdultMetadata(section, first) &&
        (views || sourceCatalog && metadata.records?.get(firstId)?.state === 'removed');
      return <AggregatedCard key={group.key} group={{ ...group, items: uniqueAdultPlaybacks(group.items) }}
        sources={sources} showQuality={false} showAdultBadge={false} movieMetadata={movieMetadata} catalogTags={catalogTags}
        supplementalPosters={supplementalPosters}
        catalogSection={section === 'short' ? undefined : section}
        ranking={position === undefined ? undefined : { position, metricValue, metricLabel: views ? '浏览量' : selectedRanking?.metric }}
        coverAction={<div className="flex gap-1">
          {manageMetadata && sourceQueue && hasAdultCatalogMetadata(section) && queueButton(firstId, matches.has(firstId), () => enqueueSource(section, first))}
          <AdultFavoriteButton item={first} candidates={group.items.map(original)} section={section} variant="cover" />
        </div>}
        onOpen={open} />;
    });
  }, [metadata.records, enqueueRank, enqueueSource, manageMetadata, matches, mediaSection, originalItems, professionalRank, section, selectedRanking?.metric, snapshot, sourceCatalog, sources, views, visibleGroups]);
  return <>
    <header className="adult-catalog-header">
      <h1 className="text-2xl font-semibold text-content">{globalSearch ? 'H 搜索' : 'H'}</h1>
      <nav aria-label={globalSearch ? 'H 收藏与历史' : '片库分类'} className="adult-catalog-filters flex justify-center gap-1.5">
        {!globalSearch && SECTIONS.filter(option => !hidden.includes(option.id)).map(option => <button type="button" key={option.id} aria-pressed={!view && section === option.id}
          className="btn-ghost" onClick={() => onSection(option.id)}>{option.label}</button>)}
        {PERSONAL_TABS.map(option => <button type="button" key={option.id} aria-pressed={view === option.id}
          className="btn-ghost" onClick={() => onView(option.id)}>{option.label}</button>)}
      </nav>
      <div className="adult-catalog-actions">
        {manageMetadata && (mediaSection || view) && <AdultMetadataTasks metadata={metadata} automatic={automatic}
          disabled={hidden.includes('movie') && hidden.includes('anime')}
          loadingCatalog={movieCatalog.isFetching || animeCatalog.isFetching} />}
        <button type="button" className="btn-ghost" aria-haspopup="dialog" onClick={() => setShowSettings(true)}>
          <Icon name="gear" className="w-4 h-4" />设置
        </button>
      </div>
    </header>
    {view ? <AdultPersonalLibrary key={view} view={view} filter={filter} onFilter={value => onView(view, value)}
      filters={filters} sources={bySection} onOpen={(item, section, link) => setSelection({
        item, section, candidates: link ? [item] : undefined, savedEntryKey: link?.key,
        manual: link?.manual, boundEpisode: link?.episode, boundMetadata: link?.match,
      })} onResume={onResume} />
      : !browseEnabled ? <EmptyState title="浏览栏目已关闭" description="可在 H 设置中选择要显示的栏目。" />
      : globalSearch ? <AdultGlobalSearch key={query} query={query} sources={bySection} matchSources={matchSources} hidden={hidden} chain={metadataChain}
        filmRanks={filmBoards.flatMap(board => board.data?.entries ?? [])}
        animeRanks={animeBoard?.entries ?? []} shortRanks={rankings.flatMap(board => board.data?.map(row => row.item) ?? [])}
        catalogs={{ movie: movieCatalog.data?.items ?? [], anime: animeCatalog.data?.items ?? [] }}
        rankingItems={{
          movie: [...movieViewRanks.values()].flatMap(rows => rows.map(row => row.item)),
          anime: [...animeViewRanks.values()].flatMap(rows => rows.map(row => row.item)),
        }}
        ranksLoading={(!hidden.includes('movie') && filmBoards.some(board => board.isFetching)) ||
          (!hidden.includes('short') && rankings.some(board => board.isFetching))}
        ranksIncomplete={(!hidden.includes('movie') && filmBoards.some(board => board.isError)) ||
          (!hidden.includes('short') && rankings.some(board => board.isError))}
        blocked={blocked} onOpen={setSelection} /> : <>
    {(mediaSection || rankSource || rank) && <div className={mediaSection ? 'adult-rank-nav adult-media-rank-nav' : 'adult-rank-nav'} role="group" aria-label="片库与榜单">
      {mediaSection && <div className="adult-media-rank-tabs">
        {ADULT_PROFESSIONAL_RANKS[section].map(item => <button type="button" key={item.id}
          aria-pressed={rank === item.id} onClick={() => onRank(item.id)}>{item.label}</button>)}
        <button type="button" aria-pressed={savedCatalog} onClick={() => onRank('library')}>片库</button>
      </div>}
      {nativeOptions.map(item => <button key={item.id} type="button" disabled={!rankSource}
        aria-pressed={rank === item.id} onClick={() => onRank(item.id)}>{item.name}</button>)}
      {mediaSection ? <div className="adult-media-rank-secondary">
        <details key={section + String(views)} className="adult-source-rank-disclosure">
          <summary aria-current={views ? 'page' : undefined}>片源榜</summary>
          <div className="adult-source-rank-menu">
            <button type="button" aria-pressed={views} onClick={() => onRank('views', views ? viewSource : undefined)}>
              {section === 'anime' ? '动漫浏览榜' : '影片浏览榜'}
            </button>
          </div>
        </details>
        <button type="button" aria-pressed={!rank && !query} onClick={() => onRank()}>源库</button>
      </div> : <button type="button" aria-pressed={!rank} onClick={() => onRank()}>片库</button>}
    </div>}
    {animeRank && <div className="adult-catalog-filters mb-3 flex flex-wrap gap-1.5" role="group" aria-label="动漫发行年份">
      <button type="button" className="btn-ghost btn-sm" aria-pressed={!animeYear} onClick={() => onAnimeYear()}>全部年份</button>
      {javDbAnimeRankYears().map(year => <button type="button" key={year} className="btn-ghost btn-sm"
        aria-pressed={animeYear === year} onClick={() => onAnimeYear(year)}>{year}</button>)}
    </div>}
    {manageMetadata && !showSettings && !selection && !view && metadata.chain === 'app' && (section === 'movie' || section === 'anime') &&
      <JavDbAccountGate section={section} signedIn={metadata.appSignedIn} onChanged={metadata.appSessionChanged} />}
    {section === 'short' && <AdultCatalogTagFilter key="short" groups={shortTagCatalog.groups} selected={shortTags} loading={loadingTags}
      emptyLabel={tagError ? '短剧标签暂时无法加载' : '已启用的点播源暂未提供标签'}
      onRetry={tagError ? () => void refetchTags() : undefined} onClear={() => toggleShortCatalogTag()}
      onToggle={tag => toggleShortCatalogTag(shortTagCatalog.rawByKey.get(adultTagAliasKey(tag)))} />}
    {savedCatalog && <AdultCatalogTagFilter key={section} groups={mediaTagGroups} directories={mediaTagDirectories} selected={selectedTags}
      onToggle={tag => setTagSelection(current => {
        const tags = current?.scope === tagScope ? current.tags.filter(value => tagOptions.has(value)) : [];
        return { scope: tagScope, tags: tags.includes(tag) ? tags.filter(value => value !== tag) : [...tags, tag] };
      })} onClear={() => setTagSelection(undefined)} />}
    {actor && <div className="adult-actor-results">
      <h2>{actor} 参演的影片</h2>
      <button type="button" className="btn-ghost btn-sm" onClick={() => onRank()}>返回源库</button>
    </div>}
    {sourceCatalog && sources.length > 0 && <div className="mb-3 text-sm text-muted">
      <AdultSourceSwitcher label="源库来源" sources={sources} selected={catalogSource?.key} onSelect={key => onRank(undefined, key)} />
    </div>}
    {savedCatalog && mediaSection ? sharedCatalog.error
      ? <EmptyState variant="plain" title="暂时无法读取 Mac 上的片库"
        action={<button type="button" className="btn-ghost" onClick={() => void sharedCatalog.retry()}>重试</button>} />
      : <AdultSavedCatalog key={JSON.stringify([section, query])} section={section} entries={filteredSavedEntries}
      allEntries={savedEntries} sources={sources} matchSources={matchSources[section]} query={query} hasSavedRows={!!savedRows?.length} filteringTags={!!selectedTags.length} batch={playbackBatch}
      canDiscoverAnime={section === 'anime' && desktop} onRankEnrich={enrichAnimeRank}
      onOpen={(item, candidates, savedEntryKey, preferred) =>
        setSelection({ item, candidates, savedEntryKey, section, manual: preferred?.manual,
          boundEpisode: preferred?.episode, boundMetadata: preferred?.match })} />
      : !sources.length && !professionalRank ? <EmptyState title={section === 'short' ? '没有已启用的黄果短剧源' : `没有可用于 H ${section === 'movie' ? '影片' : '动漫'}的点播源`}
      description={section === 'short' ? '到「设置 → 点播源」启用黄果短剧。' : '到「设置 → 点播源」测活并核对源内类目。'} />
      : rank && !views && !professionalRank && !rankSource ? <EmptyState title="当前点播源未提供榜单" />
      : active.isPending ? <LoadingState label={shortTags.length ? '正在按标签查找短剧…' : rank ? '正在读取榜单…' : query ? '正在搜索片目…' : sourceCatalog ? '正在读取源库…' : '正在读取片库…'} />
      : active.isError && !active.data ? <EmptyState
        title={rankLoginRequired ? '登录 JavDB 后查看榜单' : rankRateLimited ? 'JavDB 暂时限制访问' : rank ? '榜单暂时无法加载' : sourceCatalog ? '源库暂时无法加载' : '片库暂时无法加载'}
        description={rankLoginRequired && !manageMetadata ? '请在 Mac 上登录 JavDB，再重试榜单。' : undefined}
        action={rankLoginRequired
          ? manageMetadata
            ? (metadata.loginAvailable || metadata.chain === 'app') && <button type="button" className="btn-ghost" onClick={() => setLoginPrompt('rank')}>登录 JavDB</button>
            : <button type="button" className="btn-ghost" onClick={() => void active.refetch()}>重试</button>
          : <button type="button" className="btn-ghost" onClick={() => void active.refetch()}>重试</button>} />
      : <>
        {professional?.data && <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted">
          <span>{professional.data.origin} · {professional.data.period}</span>
        </div>}
        {views && viewCatalog.data && <div className="mb-3 grid gap-1.5 text-sm text-muted">
          {boardSources.length > 1 && <AdultSourceSwitcher label="榜单来源" sources={boardSources}
            selected={boardSource?.key} onSelect={key => onRank('views', key)} />}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {boardSources.length === 1 && boardSource && <span>榜单来源 · {boardSource.name}</span>}
            <span>按片源返回的浏览量排序 · 取自源库前 {viewCatalog.data.pages} 页</span>
            {(viewCatalog.data.incomplete || !!viewCatalog.data.failures) && <button type="button" className="btn-ghost btn-sm"
              disabled={viewCatalog.isFetching} onClick={() => void viewCatalog.refetch()}>{viewCatalog.isFetching ? '正在补查…' : '补查榜单'}</button>}
          </div>
        </div>}
        {failures ? <p role="status" className="mb-3 text-sm text-muted">{failures} 个源暂未响应</p> : null}
        {cards.length ? mediaSection ? <AdultMasonry>{cards}</AdultMasonry> : <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{cards}</div>
          : professionalRank ? canLoadMoreAnimeRank ? null : <EmptyState variant="plain"
            title={animeYear ? `${animeYear} 年暂无条目` : '当前榜单暂无条目'} />
          : checkingSourceMetadata && !canLoadMore ? <LoadingState label="正在读取补全记录…" />
          : !canLoadMore && (hasCompletedSourceItems
            ? <EmptyState title="这个源暂无待补全片目" action={<button type="button" className="btn-ghost" onClick={() => onRank('library')}>查看片库</button>} />
            : <EmptyState variant="plain" title={allHidden ? '当前结果均已屏蔽' : shortTags.length ? '没有符合所选标签的短剧' : views ? '片库样本中暂无可排序的浏览量' : rank ? '当前分类下暂无上榜片目' : actor ? '暂未找到该演员的影片' : query ? '未找到匹配片目' : '当前已加载的目录中没有此类片目'} />)}
        {canLoadMore && <InfiniteCatalogLoader key={JSON.stringify([section, catalogSource?.key, shortTags[0]])}
          loading={checkingSourceMetadata || catalog.isFetching || retryCatalogPage.isPending}
          error={!retryCatalogPage.isPending && (catalog.isFetchNextPageError || partialPageNumber !== undefined)} auto compact
          scan={(sourceCatalog || !!shortTags.length) && !cards.length}
          loadingLabel={sourceCatalog && !cards.length ? checkingSourceMetadata ? '正在读取补全记录…' : '正在查找待补全片目…'
            : shortTags.length ? '正在查找符合所选标签的短剧…' : undefined}
          onLoad={() => partialPageNumber === undefined ? catalog.fetchNextPage({ cancelRefetch: false })
            : retryCatalogPage.mutateAsync({ key: catalogOptions.queryKey, page: partialPageNumber })} />}
        {canLoadMoreAnimeRank && (animeBoards.isFetchNextPageError && rankLoginRequired
          ? manageMetadata
            ? <button type="button" className="btn-ghost" onClick={() => setLoginPrompt('rank')}>登录 JavDB 后加载更多</button>
            : <button type="button" className="btn-ghost" onClick={() => void animeBoards.fetchNextPage({ cancelRefetch: false })}>在 Mac 登录后重试</button>
          : <InfiniteCatalogLoader key={`${metadataChain}:${animeYear ?? 'all'}`} auto compact loading={animeBoards.isFetching}
            scan={!!animeYear && !cards.length}
            error={animeBoards.isFetchNextPageError} loadingLabel={animeYear && !cards.length ? `正在查找 ${animeYear} 年动漫…` : '正在加载更多动漫…'}
            onLoad={() => animeBoards.fetchNextPage({ cancelRefetch: false })} />)}
      </>}
    </>}
    <DetailModal key={selection?.section === 'anime' ? JSON.stringify([selection.item.sourceKey, selection.item.vodId, selection.boundEpisode]) : 'detail'}
      item={selection?.item ?? null} candidates={selection?.candidates}
      sources={bySection[selection?.section ?? section]} catalogKind="adult" hSection={selection?.section ?? section}
      automatic={!selection?.manual} savedCatalog={!!selection?.savedEntryKey}
      boundEpisode={selection?.boundEpisode}
      boundMetadata={selection?.boundMetadata}
      verifiedCatalogTags={selection?.verifiedTags ?? (selection?.savedEntryKey ? savedEntries?.find(entry => entry.key === selection.savedEntryKey)?.verifiedTags : undefined)}
      navigationKey={JSON.stringify([section, query, !!actor, rank, animeYear, viewSource, view, filter, shortTags])} onClose={() => setSelection(undefined)}
      onAnimeRelatedOpen={(item, link) => setSelection({ item, candidates: [item], section: 'anime',
        manual: true, savedEntryKey: link.key, boundEpisode: link.episode, boundMetadata: link.match, verifiedTags: link.match.tags })}
      onActorOpen={(selection?.section ?? section) === 'movie' ? name => { setSelection(undefined); onActor(name); } : undefined} />
    {manageMetadata && !showSettings && !selection && !view && (metadata.loginAvailable || metadata.chain === 'app') && (loginPrompt ||
      (metadata.javDbLoginRequired && !!metadata.snapshot?.moviesWaitingForLogin && dismissedLoginRequest !== metadata.loginRequest)) &&
      <JavDbLoginPrompt forRank={loginPrompt === 'rank'} forBatch={loginPrompt === 'batch'} chain={metadata.chain} onChanged={signedIn => {
        if (metadata.chain === 'app') metadata.appSessionChanged(signedIn);
        else metadata.javDbSessionChanged(signedIn);
        if (signedIn && loginPrompt === 'batch') void metadata.startBatch();
      }} onClose={() => {
        setLoginPrompt(undefined);
        setDismissedLoginRequest(metadata.loginRequest);
      }} />}
    {showSettings && <AdultSettingsDialog hidden={hidden} defaultSection={section} metadata={metadata} sources={bySection}
      onClose={() => setShowSettings(false)}
      onVisibility={(value, visible) => {
        if (!visible) {
          if (selection?.section === value) setSelection(undefined);
          void queryClient.cancelQueries({ predicate: ({ queryKey: [name, , kind, searchKind] }) =>
            (name === 'adult-catalog' || name === 'adult-view-ranks' || name === 'adult-professional-board') && kind === value ||
            name === 'adult-search' && searchKind === value ||
            value === 'short' && (name === 'adult-ranking' || name === 'adult-tag-groups') });
        }
        updateSettings({ adultHiddenSections: visible ? hidden.filter(entry => entry !== value) : [...hidden, value] });
      }}
      blocking={{ filters, groups: tagGroups ?? [], loadingTags,
        discoveredTags: uniqueAdultTags(enrichedGroups.flatMap(({ group, catalogTags }) => catalogTags ?? group.items.flatMap(adultItemTags))
          .concat(savedEntries?.flatMap(entry => entry.tags) ?? [])),
        onSave: value => { updateSettings({ adultContentFilters: value }); setShowSettings(false); },
      }} />}
  </>;
}
