'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { skipToken, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLiveQuery } from 'dexie-react-hooks';
import { aggregateResults, type AggregatedGroup } from '@/lib/catalog';
import { adultItemTags, adultMediaTagGroups, adultSectionOf, adultTagAliasKey, displayAdultTags, hasAdultCatalogMetadata, isHgCatalogTag, matchesAdultCatalogTags, uniqueAdultPlaybacks, uniqueAdultTags, type AdultMediaSection, type AdultSection } from '@/lib/adult-catalog';
import { ADULT_CATALOG_TTL_MS, adultCatalogOptions, adultViewRankOptions } from '@/lib/adult-catalog-queries';
import { adultViewRankings } from '@/lib/adult-rankings';
import { adultContentMatcher } from '@/lib/adult-content-filters';
import { captureAdultBrowsePosition, hasAdultBrowsePosition, restoreAdultBrowsePosition } from '@/lib/adult-navigation';
import { adultItemId, hasAdultMetadataBindings, listAdultMetadataBindings, type AdultViewing } from '@/lib/adult-library';
import { applyAdultMetadata, numberedMovieMetadata, type AdultMetadataCandidate } from '@/lib/adult-metadata';
import { savePlaybackContext } from '@/lib/auto-playback';
import { buildWatchUrl } from '@/lib/utils';
import { api } from '@/lib/client-api';
import { sourcesForHSection } from '@/lib/adult-source-policy';
import { hgSourceHasRankings, isHgSource } from '@/lib/hg-source';
import { HG_RANKINGS, isHgRankingKind, type HgRankingKind } from '@/lib/hg-rankings';
import { useAppStore } from '@/lib/store';
import type { SearchResponse, SearchResultItem, SourceConfig } from '@/lib/types';
import { DetailModal } from '@/components/detail-modal';
import { AdultFilterSettings } from '@/components/adult-filter-settings';
import { AdultMetadataSettings } from '@/components/adult-metadata-settings';
import { AdultFavoriteButton } from '@/components/adult-favorite-button';
import { AdultPersonalLibrary, type AdultPersonalFilter, type AdultPersonalView } from '@/components/adult-personal-library';
import { AdultMasonry } from '@/components/adult-masonry';
import { AdultSavedCatalog, prepareAdultSavedCatalog } from '@/components/adult-saved-catalog';
import { AdultCatalogTagFilter } from '@/components/adult-catalog-tag-filter';
import { Header } from '@/components/header';
import { Icon } from '@/components/icon';
import { InfiniteCatalogLoader } from '@/components/infinite-catalog-loader';
import { SiteFooter } from '@/components/site-footer';
import { EmptyState, LoadingState } from '@/components/states';
import { useVodSources } from '@/components/use-vod-sources';
import { useAdultMetadata } from '@/components/use-adult-metadata';
import { AggregatedCard } from '@/components/video-card';

const PERSONAL_TABS = [{ id: 'favorites', label: '收藏' }, { id: 'history', label: '观看历史' }] as const;
const SECTIONS = [
  { id: 'short', label: '短剧' },
  { id: 'movie', label: '影片' }, { id: 'anime', label: '动漫' },
] as const;
type CatalogEntry = { group: AggregatedGroup; rank?: number; metricValue?: number; movieMetadata?: AdultMetadataCandidate; catalogTags?: string[] };
type AdultRank = HgRankingKind | 'views' | 'library';
const DEFAULT_SHORT_RANK = 'hot';
const MEDIA_SECTIONS = ['movie', 'anime'] as const;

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
  const enabled = useAppStore(state => state.adultPageEnabled);
  const params = useSearchParams();
  const router = useRouter();
  const section = SECTIONS.find(item => item.id === params.get('section'))?.id ?? 'short';
  const view = PERSONAL_TABS.find(item => item.id === params.get('view'))?.id;
  const filter = SECTIONS.find(item => item.id === params.get('filter'))?.id ?? 'all';
  const shortTags = useMemo(() => section === 'short' && !view ? readShortTags(params) : [], [params, section, view]);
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
  const actor = section === 'movie' ? params.get('actor')?.trim().slice(0, 100) || '' : '';
  const query = actor || params.get('s')?.trim().slice(0, 100) || '';
  const mediaSection = hasAdultCatalogMetadata(section);
  const requestedRank = params.get('rank');
  const rank = mediaSection && requestedRank === 'library' ? 'library'
    : query || requestedRank === 'catalog' ? undefined : mediaSection
      ? requestedRank === 'views' ? requestedRank : undefined
      : isHgRankingKind(requestedRank) ? requestedRank : DEFAULT_SHORT_RANK;
  const viewSource = mediaSection && !query && rank !== 'library' ? params.get('source')?.slice(0, 240) || '' : '';
  const navigate = (nextSection: AdultSection, text: string, nextRank?: AdultRank, source?: string) => {
    const next = new URLSearchParams();
    if (nextSection !== 'short') next.set('section', nextSection);
    if (text) next.set('s', text);
    if (nextRank && (!text || nextRank === 'library')) {
      next.set('rank', nextRank);
    } else if (!text && nextSection === 'short') next.set('rank', 'catalog');
    if (!text && source) next.set('source', source);
    pushAdultView(next, new URLSearchParams(window.location.search).has('view'));
  };
  return <div className="min-h-screen flex flex-col">
    <Header showSearch={enabled} initialQuery={enabled ? query : ''} searchPlaceholder="搜索片库…"
      onSearch={text => navigate(section, text, rank === 'library' ? rank : section === 'short' ? DEFAULT_SHORT_RANK : undefined)} />
    <main className="search-layout flex-1">
      {enabled ? <AdultLibrary query={query} actor={actor} section={section} rank={rank} shortTags={shortTags} viewSource={viewSource} view={view} filter={filter}
        onView={openPersonal} onResume={resume}
        onSection={value => {
          const current = new URLSearchParams(window.location.search);
          if (value === (current.get('section') || 'short') && !current.has('view')) return;
          navigate(value, query, value === 'short' ? DEFAULT_SHORT_RANK : rank === 'library' ? rank : 'views');
        }}
        onRank={(value, source) => navigate(section, '', value, source)}
        onActor={name => pushAdultView(new URLSearchParams({ section: 'movie', actor: name }))} />
        : <EmptyState title="H 分页已关闭" description="可在「设置 → 偏好设置 → 首页与内容」中开启。" />}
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

function AdultMetadataTasks({ metadata, loadingCatalog }: { metadata: ReturnType<typeof useAdultMetadata>; loadingCatalog: boolean }) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  const pinned = useRef(false);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const details = disclosure.current;
      if (details?.open && !details.contains(event.target as Node)) {
        details.open = false;
        pinned.current = false;
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, []);

  const { matches, unmatched, failed, remaining, active, tagRemaining, tagging, tagSuspended } = metadata;
  const checked = matches.size + unmatched + failed;
  const total = checked + remaining;
  const pending = remaining + tagRemaining;
  const status = metadata.storageUnavailable ? '暂时无法读取补全记录'
    : active.length ? `正在匹配 · ${checked} / ${total}`
    : tagging ? '正在补全标签' : tagSuspended ? '标签资料源暂不可用'
    : remaining > 0 ? '后台处理中' : loadingCatalog ? '正在读取源库…' : checked ? `已检查 ${checked} 项` : '暂无待补全片目';
  const currentTitles = active.join(' · ');

  return <details className="adult-metadata-tasks" ref={disclosure} onPointerLeave={event => {
    if (event.pointerType === 'mouse' && !pinned.current) event.currentTarget.open = false;
  }} onKeyDown={event => {
    if (event.key !== 'Escape' || !event.currentTarget.open) return;
    event.preventDefault();
    event.stopPropagation();
    pinned.current = false;
    event.currentTarget.open = false;
    event.currentTarget.querySelector('summary')?.focus();
  }}>
    <summary className="btn-ghost" aria-label={`自动补全，${pending} 项待处理`}
      onPointerEnter={event => { if (event.pointerType === 'mouse' && disclosure.current) disclosure.current.open = true; }}
      onClick={event => {
        event.preventDefault();
        if (!disclosure.current) return;
        pinned.current = !pinned.current;
        disclosure.current.open = pinned.current;
      }}>
      自动补全 <span className="adult-metadata-badge" data-pending={pending > 0}>{pending}</span>
    </summary>
    <div className="adult-metadata-status" role="status" aria-label="补全进度">
      <strong>{status}</strong>
      <p>从源库中补全片元信息后存入片库</p>
      {currentTitles && <span className="adult-metadata-current" title={currentTitles}>{currentTitles}</span>}
      <div className="adult-metadata-counts">
        <span>已补全 {matches.size}</span>
        {unmatched > 0 && <span>未匹配 {unmatched}</span>}
        {failed > 0 && <span>查询失败 {failed}</span>}
        {tagRemaining > 0 && <span>标签待补全 {tagRemaining}</span>}
      </div>
    </div>
  </details>;
}

function AdultLibrary({ query, actor, section, rank, shortTags, viewSource, view, filter, onView, onResume, onSection, onRank, onActor }: {
  query: string; actor: string; section: AdultSection; rank?: AdultRank; shortTags: string[]; viewSource: string;
  view?: AdultPersonalView; filter: AdultPersonalFilter;
  onView: (view: AdultPersonalView, filter?: AdultPersonalFilter) => void; onResume: (entry: AdultViewing) => void;
  onSection: (section: AdultSection) => void; onRank: (rank?: AdultRank, source?: string) => void; onActor: (actor: string) => void;
}) {
  const enabled = useVodSources();
  const bySection = useMemo(() => ({
    short: sourcesForHSection(enabled, 'short').filter(isHgSource),
    movie: sourcesForHSection(enabled, 'movie'),
    anime: sourcesForHSection(enabled, 'anime'),
  }), [enabled]);
  const sources = bySection[section];
  const hgSources = bySection.short;
  const primaryRankSource = hgSources.find(source => hgSourceHasRankings(source.hg));
  const rankSource = section === 'short' ? primaryRankSource : undefined;
  const rankingIndex = HG_RANKINGS.findIndex(item => item.id === rank);
  const selectedRanking = HG_RANKINGS[rankingIndex];
  const [selection, setSelection] = useState<{ item: SearchResultItem; candidates?: SearchResultItem[]; manual?: boolean;
    savedEntryKey?: string; section: AdultSection }>();
  const [showFilterSettings, setShowFilterSettings] = useState(false);
  const [metadataSettingsSection, setMetadataSettingsSection] = useState<AdultMediaSection>();
  const [tagSelection, setTagSelection] = useState<{ scope: string; tags: string[] }>();
  const [emptyLibrariesAtEntry, setEmptyLibrariesAtEntry] = useState<AdultMediaSection[]>([]);
  useEffect(() => {
    let active = true;
    void Promise.all(MEDIA_SECTIONS.map(async section => await hasAdultMetadataBindings(section) ? [] : [section]))
      .then(empty => { if (active) setEmptyLibrariesAtEntry(empty.flat()); }).catch(() => {});
    return () => { active = false; };
  }, []);
  const filters = useAppStore(state => state.adultContentFilters);
  const updateSettings = useAppStore(state => state.updateSettings);
  const ruleCount = filters.keywords.length + filters.tags.length;
  const mediaSection = hasAdultCatalogMetadata(section);
  const savedCatalog = rank === 'library';
  const metadataSettingsOpen = mediaSection && !view && metadataSettingsSection === section;
  const savedResult = useLiveQuery(async () => (savedCatalog || metadataSettingsOpen) && !view && mediaSection
    ? { section, rows: await listAdultMetadataBindings(section).catch(() => null) } : undefined,
    [mediaSection, metadataSettingsOpen, savedCatalog, section, view]);
  const savedRows = savedResult?.section === section ? savedResult.rows : undefined;
  const sourceCatalog = mediaSection && !rank && !query;
  const catalogSource = mediaSection ? sources.find(source => source.key === viewSource) ?? sources[0] : undefined;
  const catalogSources = useMemo(() => mediaSection ? catalogSource ? [catalogSource] : [] : sources, [catalogSource, mediaSection, sources]);
  const { data: tagGroups, isFetching: loadingTags, isError: tagError, refetch: refetchTags } = useQuery({
    queryKey: ['adult-tag-groups', hgSources],
    queryFn: ({ signal }) => api.adultTagGroups(hgSources, signal),
    enabled: !!hgSources.length && (showFilterSettings || (section === 'short' && !view)),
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
  const catalogOptions = adultCatalogOptions(catalogSources, section, shortTags[0]);
  const catalog = useInfiniteQuery({
    ...catalogOptions, enabled: !view && !query && !rank && !!catalogSources.length,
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
    enabled: !view && !savedCatalog && !!query && !!sources.length, staleTime: 60000,
  });
  const rankings = useQueries({
    queries: HG_RANKINGS.map(({ id }) => ({
      queryKey: ['adult-ranking', primaryRankSource, id],
      queryFn: primaryRankSource ? ({ signal }: { signal: AbortSignal }) => api.adultRanking(primaryRankSource, id, signal) : skipToken,
      staleTime: ADULT_CATALOG_TTL_MS, gcTime: ADULT_CATALOG_TTL_MS, retry: false,
    })),
  });
  const ranking = rankings[rankingIndex];
  const views = rank === 'views';
  const viewOptions = useMemo(() => ({
    movie: adultViewRankOptions(queryClient, bySection.movie, 'movie'),
    anime: adultViewRankOptions(queryClient, bySection.anime, 'anime'),
  }), [queryClient, bySection]);
  const movieCatalog = useQuery({ ...viewOptions.movie, enabled: !!bySection.movie.length });
  const animeCatalog = useQuery({ ...viewOptions.anime, enabled: !!bySection.anime.length });
  const viewCatalog = section === 'anime' ? animeCatalog : movieCatalog;
  const boards = useMemo(() => mediaSection && viewCatalog.data ? adultViewRankings(viewCatalog.data.items, section) : undefined,
    [mediaSection, section, viewCatalog.data]);
  const boardSources = boards ? sources.filter(source => boards.has(source.key)) : [];
  const boardSource = boardSources.find(source => source.key === viewSource) ?? boardSources[0];
  const boardEntries = boardSource ? boards?.get(boardSource.key) : undefined;
  const nativeOptions = section === 'short' ? HG_RANKINGS : [];
  const active = views ? viewCatalog : ranking ?? (query ? search : catalog);
  const partialPage = catalog.data?.pages.at(-1);
  const partialPageNumber = partialPage?.failures.length ? catalog.data?.pageParams.at(-1) : undefined;
  const canLoadMore = !rank && !query && (catalog.hasNextPage || catalog.isFetchNextPageError || partialPageNumber !== undefined);
  const groups = useMemo<CatalogEntry[]>(() => {
    const inSection = (row: SearchResultItem) => row.isAdult && adultSectionOf(row) === section;
    if (rank) {
      const entries = views ? boardEntries : ranking?.data;
      return (entries ?? []).filter(({ item }) => inSection(item)).flatMap(({ item, position, metricValue }) =>
        aggregateResults([item]).map(group => ({ group: { ...group, key: `${item.sourceKey}:${item.vodId}` }, rank: position, metricValue })));
    }
    const rows = query ? search.data?.list ?? [] : catalog.data?.pages.flatMap(page => page.list) ?? [];
    // The source already filters by the first selected tag.
    const additionalTags = shortTags.slice(1);
    const unique = new Map<string, SearchResultItem>();
    for (const row of rows) {
      if (!inSection(row) || (additionalTags.length && !matchesAdultCatalogTags(adultItemTags(row), additionalTags))) continue;
      unique.set(`${row.sourceKey}:${row.vodId}`, row);
    }
    return aggregateResults([...unique.values()], { separateSameSourceTitles: true }).map(group => ({ group }));
  }, [rank, ranking?.data, views, boardEntries, query, search.data, catalog.data, section, shortTags]);
  const blocked = useMemo(() => adultContentMatcher(filters), [filters]);
  const savedEntries = useMemo(() => savedCatalog && hasAdultCatalogMetadata(section)
    ? prepareAdultSavedCatalog(savedRows, section, query, blocked) : undefined,
  [savedCatalog, savedRows, section, query, blocked]);
  const filmTagBindings = useMemo(() => section === 'movie'
    ? savedEntries && savedEntries.flatMap(entry => entry.group) : undefined, [savedEntries, section]);
  const visibleSourceGroups = useMemo(() => ruleCount ? groups.filter(({ group }) => !group.items.some(blocked)) : groups,
    [blocked, groups, ruleCount]);
  const metadataItems = useMemo(() => visibleSourceGroups.flatMap(({ group }) => group.items), [visibleSourceGroups]);
  const metadataBatches = useMemo(() => {
    const background = { movie: movieCatalog.data, anime: animeCatalog.data };
    return [
      ...(hasAdultCatalogMetadata(section) && !view && !savedCatalog ? [{ section, rows: metadataItems }] : []),
      ...emptyLibrariesAtEntry.map(section => ({
        section,
        rows: (background[section]?.items ?? []).filter(item => adultSectionOf(item) === section && !blocked(item)),
      })),
    ];
  }, [animeCatalog.data, blocked, emptyLibrariesAtEntry, metadataItems, movieCatalog.data, savedCatalog, section, view]);
  const metadata = useAdultMetadata(metadataBatches, filmTagBindings);
  const matches = metadata.matches;
  const enrichedGroups = useMemo<CatalogEntry[]>(() => mediaSection && matches.size ? visibleSourceGroups.map(entry => {
    const { group } = entry;
    const matchesForGroup = group.items.map(item => matches.get(adultItemId(section, item)));
    const movieMetadata = section === 'movie' ? matchesForGroup.find(numberedMovieMetadata) : undefined;
    const catalogTags = (section === 'movie' ? movieMetadata : matchesForGroup.find(match => match?.tags?.length))?.tags;
    const items = group.items.map((item, index) => applyAdultMetadata(item, matchesForGroup[index]));
    return { ...entry, movieMetadata, catalogTags: catalogTags?.length ? catalogTags : undefined, group: { ...group, items, name: movieMetadata?.title || group.name,
      pic: group.pic || items.find(item => item.pic)?.pic,
      year: movieMetadata?.year || movieMetadata?.date?.slice(0, 4) || group.year || items.find(item => item.year)?.year } };
  }) : visibleSourceGroups, [mediaSection, matches, section, visibleSourceGroups]);
  const visibleGroups = useMemo(() => ruleCount ? enrichedGroups.filter(({ group }) => !group.items.some(blocked)) : enrichedGroups,
    [blocked, enrichedGroups, ruleCount]);
  const mediaTagGroups = useMemo(() => mediaSection && savedEntries
    ? adultMediaTagGroups(section, savedEntries.flatMap(entry => entry.tags),
      savedEntries.flatMap(entry => entry.group.flatMap(({ match }) => match.javDbTagKeys ?? [])))
    : [], [mediaSection, savedEntries, section]);
  const tagOptions = useMemo(() => mediaTagGroups.flatMap(group => group.tags), [mediaTagGroups]);
  const tagScope = JSON.stringify([section, rank, query]);
  const selectedTags = useMemo(() => tagSelection?.scope === tagScope
    ? tagSelection.tags.filter(tag => tagOptions.includes(tag)) : [], [tagSelection, tagOptions, tagScope]);
  const filteredSavedEntries = useMemo(() => selectedTags.length
    ? savedEntries?.filter(entry => matchesAdultCatalogTags(entry.tags, selectedTags)) : savedEntries, [savedEntries, selectedTags]);
  const originalItems = useMemo(() => new Map(metadataItems.map(item => [JSON.stringify([item.sourceKey, item.vodId]), item])), [metadataItems]);
  const allHidden = groups.length > 0 && visibleGroups.length === 0;
  useEffect(() => {
    if (view || savedCatalog || !active.data) return;
    const frame = requestAnimationFrame(() => restoreAdultBrowsePosition(canLoadMore));
    return () => cancelAnimationFrame(frame);
  }, [active.data, canLoadMore, query, rank, savedCatalog, section, view]);
  const failures = views ? viewCatalog.data?.failures : rank ? undefined : query ? search.data?.failures.length : catalog.data?.pages.at(-1)?.failures.length;
  const cards = useMemo(() => {
    const original = (item: SearchResultItem) => originalItems.get(JSON.stringify([item.sourceKey, item.vodId])) ?? item;
    return visibleGroups.map(({ group, rank: position, metricValue, movieMetadata, catalogTags }) => {
      const ids = mediaSection ? group.items.map(item => adultItemId(section, item)) : undefined;
      return <AggregatedCard key={group.key} group={{ ...group, items: uniqueAdultPlaybacks(group.items) }}
        sources={sources} showQuality={false} showAdultBadge={false} movieMetadata={movieMetadata} catalogTags={catalogTags}
        metadataKeys={ids ? JSON.stringify(ids) : undefined}
        supplementalPosters={ids?.flatMap(id => matches.get(id)?.cover || [])}
        catalogSection={section === 'short' ? undefined : section}
        ranking={position === undefined ? undefined : { position, metricValue, metricLabel: views ? '浏览量' : selectedRanking?.metric }}
        coverAction={<AdultFavoriteButton item={original(group.items[0])} candidates={group.items.map(original)} section={section} variant="cover" />}
        onOpen={(item, candidates, manual) => setSelection({ item: original(item), candidates: candidates?.map(original), manual, section })} />;
    });
  }, [matches, mediaSection, originalItems, section, selectedRanking?.metric, sources, views, visibleGroups]);
  return <>
    <header className="adult-catalog-header">
      <h1 className="text-2xl font-semibold text-content">H</h1>
      <nav aria-label="片库分类" className="adult-catalog-filters flex justify-center gap-1.5">
        {SECTIONS.map(option => <button type="button" key={option.id} aria-pressed={!view && section === option.id}
          className="btn-ghost" onClick={() => onSection(option.id)}>{option.label}</button>)}
        {PERSONAL_TABS.map(option => <button type="button" key={option.id} aria-pressed={view === option.id}
          className="btn-ghost" onClick={() => onView(option.id)}>{option.label}</button>)}
      </nav>
      <div className="adult-catalog-actions">
        {!view && <AdultMetadataTasks metadata={metadata} loadingCatalog={movieCatalog.isFetching || animeCatalog.isFetching} />}
        {!view && mediaSection && <button type="button" className="btn-ghost" aria-haspopup="dialog"
          onClick={() => setMetadataSettingsSection(section)}>补全设置</button>}
        <button type="button" className="btn-ghost" aria-haspopup="dialog" onClick={() => setShowFilterSettings(true)}>
          <Icon name="gear" className="w-4 h-4" />屏蔽设置
        </button>
      </div>
    </header>
    {view ? <AdultPersonalLibrary key={view} view={view} filter={filter} onFilter={value => onView(view, value)}
      filters={filters} sources={bySection} onOpen={(item, section) => setSelection({ item, section })} onResume={onResume} />
      : <>
    {(mediaSection || rankSource || rank) && <div className={mediaSection ? 'adult-rank-nav adult-media-rank-nav' : 'adult-rank-nav'} role="group" aria-label="片库与榜单">
      {mediaSection && <button type="button" aria-pressed={views} onClick={() => onRank('views')}>
        {section === 'anime' ? '动漫浏览榜' : '影片浏览榜'}
      </button>}
      {nativeOptions.map(item => <button key={item.id} type="button" disabled={!rankSource}
        aria-pressed={rank === item.id} onClick={() => onRank(item.id)}>{item.name}</button>)}
      {mediaSection && <button type="button" aria-pressed={savedCatalog} onClick={() => onRank('library')}>片库</button>}
      <button type="button" aria-pressed={!rank && (!mediaSection || !query)} onClick={() => onRank()}>{mediaSection ? '源库' : '片库'}</button>
    </div>}
    {section === 'short' && <AdultCatalogTagFilter key="short" groups={shortTagCatalog.groups} selected={shortTags} loading={loadingTags}
      emptyLabel={tagError ? '短剧标签暂时无法加载' : '已启用的点播源暂未提供标签'}
      onRetry={tagError ? () => void refetchTags() : undefined} onClear={() => toggleShortCatalogTag()}
      onToggle={tag => toggleShortCatalogTag(shortTagCatalog.rawByKey.get(adultTagAliasKey(tag)))} />}
    {savedCatalog && <AdultCatalogTagFilter key={section} groups={mediaTagGroups} selected={selectedTags}
      onToggle={tag => setTagSelection(current => {
        const tags = current?.scope === tagScope ? current.tags.filter(value => tagOptions.includes(value)) : [];
        return { scope: tagScope, tags: tags.includes(tag) ? tags.filter(value => value !== tag) : [...tags, tag] };
      })} onClear={() => setTagSelection(undefined)} />}
    {actor && <div className="adult-actor-results">
      <h2>{actor} 参演的影片</h2>
      <button type="button" className="btn-ghost btn-sm" onClick={() => onRank()}>返回源库</button>
    </div>}
    {sourceCatalog && sources.length > 0 && <div className="mb-3 text-sm text-muted">
      <AdultSourceSwitcher label="源库来源" sources={sources} selected={catalogSource?.key} onSelect={key => onRank(undefined, key)} />
    </div>}
    {savedCatalog && mediaSection ? <AdultSavedCatalog key={JSON.stringify([section, query])} section={section} entries={filteredSavedEntries}
      sources={sources} query={query} hasSavedRows={!!savedRows?.length} filteringTags={!!selectedTags.length}
      onOpen={(item, candidates, savedEntryKey) => setSelection({ item, candidates, savedEntryKey, section })} />
      : !sources.length ? <EmptyState title={section === 'short' ? '没有已启用的黄果短剧源' : `没有可用于 H ${section === 'movie' ? '影片' : '动漫'}的点播源`}
      description={section === 'short' ? '到「设置 → 点播源」启用黄果短剧。' : '到「设置 → 点播源」测活并核对源内类目。'} />
      : rank && !views && !rankSource ? <EmptyState title="当前点播源未提供榜单" />
      : active.isPending ? <LoadingState label={shortTags.length ? '正在按标签查找短剧…' : rank ? '正在读取榜单…' : query ? '正在搜索片目…' : sourceCatalog ? '正在读取源库…' : '正在读取片库…'} />
      : active.isError && !active.data ? <EmptyState title={rank ? '榜单暂时无法加载' : sourceCatalog ? '源库暂时无法加载' : '片库暂时无法加载'} action={<button type="button" className="btn-ghost" onClick={() => void active.refetch()}>重试</button>} />
      : <>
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
          : !canLoadMore && <EmptyState variant="plain" title={allHidden ? '当前结果均已屏蔽' : shortTags.length ? '没有符合所选标签的短剧' : views ? '片库样本中暂无可排序的浏览量' : rank ? '当前分类下暂无上榜片目' : actor ? '暂未找到该演员的影片' : query ? '未找到匹配片目' : '当前已加载的目录中没有此类片目'} />}
        {canLoadMore && <InfiniteCatalogLoader key={JSON.stringify([section, catalogSource?.key, shortTags[0]])} loading={catalog.isFetching || retryCatalogPage.isPending}
          error={!retryCatalogPage.isPending && (catalog.isFetchNextPageError || partialPageNumber !== undefined)} auto compact
          scan={!!shortTags.length && !cards.length} loadingLabel={shortTags.length ? '正在查找符合所选标签的短剧…' : undefined}
          onLoad={() => partialPageNumber === undefined ? catalog.fetchNextPage({ cancelRefetch: false })
            : retryCatalogPage.mutateAsync({ key: catalogOptions.queryKey, page: partialPageNumber })} />}
      </>}
    </>}
    <DetailModal item={selection?.item ?? null} candidates={selection?.candidates}
      sources={bySection[selection?.section ?? section]} catalogKind="adult" hSection={selection?.section ?? section}
      automatic={!selection?.manual} savedCatalog={!!selection?.savedEntryKey}
      verifiedCatalogTags={selection?.savedEntryKey ? savedEntries?.find(entry => entry.key === selection.savedEntryKey)?.verifiedTags : undefined}
      navigationKey={JSON.stringify([section, query, !!actor, rank, viewSource, view, filter, shortTags])} onClose={() => setSelection(undefined)}
      onActorOpen={(selection?.section ?? section) === 'movie' ? name => { setSelection(undefined); onActor(name); } : undefined} />
    {metadataSettingsOpen && <AdultMetadataSettings key={section} section={section} rows={savedRows} progress={metadata.replacement}
      onStart={metadata.startReplacement} onClose={() => setMetadataSettingsSection(undefined)} />}
    {showFilterSettings && <AdultFilterSettings filters={filters} groups={tagGroups ?? []} loadingTags={loadingTags}
      discoveredTags={uniqueAdultTags(enrichedGroups.flatMap(({ group, catalogTags }) => catalogTags ?? group.items.flatMap(adultItemTags))
        .concat(savedEntries?.flatMap(entry => entry.tags) ?? []))}
      onClose={() => setShowFilterSettings(false)} onSave={value => {
        updateSettings({ adultContentFilters: value });
        setShowFilterSettings(false);
      }} />}
  </>;
}
