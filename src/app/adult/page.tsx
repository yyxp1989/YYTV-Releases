'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import { skipToken, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient, type InfiniteData, type QueryKey } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { aggregateResults, type AggregatedGroup } from '@/lib/catalog';
import { adultItemTags, adultSectionOf, hasAdultCatalogMetadata, uniqueAdultPlaybacks, uniqueAdultTags, type AdultSection } from '@/lib/adult-catalog';
import { ADULT_CATALOG_TTL_MS, adultCatalogOptions, adultViewRankOptions } from '@/lib/adult-catalog-queries';
import { adultViewRankings } from '@/lib/adult-rankings';
import { adultContentMatcher } from '@/lib/adult-content-filters';
import { captureAdultBrowsePosition, hasAdultBrowsePosition, restoreAdultBrowsePosition } from '@/lib/adult-navigation';
import type { AdultViewing } from '@/lib/adult-library';
import { savePlaybackContext } from '@/lib/auto-playback';
import { buildWatchUrl } from '@/lib/utils';
import { api } from '@/lib/client-api';
import { sourcesForHSection } from '@/lib/adult-source-policy';
import { hgSourceHasRankings, isHgSource } from '@/lib/hg-source';
import { HG_RANKINGS, isHgRankingKind, type HgRankingKind } from '@/lib/hg-rankings';
import { useAppStore } from '@/lib/store';
import type { SearchResponse, SearchResultItem } from '@/lib/types';
import { DetailModal } from '@/components/detail-modal';
import { AdultFilterSettings } from '@/components/adult-filter-settings';
import { AdultFavoriteButton } from '@/components/adult-favorite-button';
import { AdultPersonalLibrary, type AdultPersonalFilter, type AdultPersonalView } from '@/components/adult-personal-library';
import { AdultMasonry } from '@/components/adult-masonry';
import { Header } from '@/components/header';
import { Icon } from '@/components/icon';
import { InfiniteCatalogLoader } from '@/components/infinite-catalog-loader';
import { SiteFooter } from '@/components/site-footer';
import { EmptyState, LoadingState } from '@/components/states';
import { useVodSources } from '@/components/use-vod-sources';
import { AggregatedCard } from '@/components/video-card';

const PERSONAL_TABS = [{ id: 'favorites', label: '收藏' }, { id: 'history', label: '观看历史' }] as const;
const SECTIONS = [
  { id: 'short', label: '短剧' },
  { id: 'movie', label: '影片' }, { id: 'anime', label: '动漫' },
] as const;
type CatalogEntry = { group: AggregatedGroup; rank?: number; metricValue?: number };
type AdultRank = HgRankingKind | 'views';
const DEFAULT_SHORT_RANK = 'hot';
const MEDIA_PRELOAD_DELAY_MS = 1500;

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
  const openPersonal = (value: AdultPersonalView, category: AdultPersonalFilter = 'all') => {
    const next = new URLSearchParams({ view: value });
    if (category !== 'all') next.set('filter', category);
    router.push(`/adult?${next}`, { scroll: false });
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
  const rank = query || requestedRank === 'catalog' ? undefined : mediaSection
    ? requestedRank === 'views' ? requestedRank : undefined
    : isHgRankingKind(requestedRank) ? requestedRank : DEFAULT_SHORT_RANK;
  const viewSource = rank === 'views' ? params.get('source')?.slice(0, 240) || '' : '';
  const navigate = (nextSection: AdultSection, text: string, nextRank?: AdultRank, source?: string) => {
    const next = new URLSearchParams();
    if (nextSection !== 'short') next.set('section', nextSection);
    if (text) next.set('s', text);
    if (nextRank && !text) {
      next.set('rank', nextRank);
      if (nextRank === 'views' && source) next.set('source', source);
    } else if (!text && nextSection === 'short') next.set('rank', 'catalog');
    router.push(next.size ? `/adult?${next.toString()}` : '/adult', { scroll: Boolean(view) });
  };
  return <div className="min-h-screen flex flex-col">
    <Header showSearch={enabled} initialQuery={enabled ? query : ''} searchPlaceholder="搜索片库…"
      onSearch={text => navigate(section, text, section === 'short' ? DEFAULT_SHORT_RANK : undefined)} />
    <main className="search-layout flex-1">
      {enabled ? <AdultLibrary query={query} actor={actor} section={section} rank={rank} viewSource={viewSource} view={view} filter={filter}
        onView={openPersonal} onResume={resume}
        onSection={value => {
          if (value === section && !view) return;
          navigate(value, query, value === 'short' ? DEFAULT_SHORT_RANK : 'views');
        }}
        onRank={(value, source) => navigate(section, '', value, source)}
        onActor={name => router.push(`/adult?${new URLSearchParams({ section: 'movie', actor: name })}`)} />
        : <EmptyState title="H 分页已关闭" description="可在「设置 → 偏好设置 → 首页与内容」中开启。" />}
    </main>
    <SiteFooter />
  </div>;
}

function AdultLibrary({ query, actor, section, rank, viewSource, view, filter, onView, onResume, onSection, onRank, onActor }: {
  query: string; actor: string; section: AdultSection; rank?: AdultRank; viewSource: string;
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
  const rankSources = hgSources.filter(source => hgSourceHasRankings(source.hg));
  const rankSource = section === 'short' ? rankSources[0] : undefined;
  const rankingIndex = HG_RANKINGS.findIndex(item => item.id === rank);
  const selectedRanking = HG_RANKINGS[rankingIndex];
  const [selection, setSelection] = useState<{ item: SearchResultItem; candidates?: SearchResultItem[]; manual?: boolean; section: AdultSection }>();
  const [showFilterSettings, setShowFilterSettings] = useState(false);
  const filters = useAppStore(state => state.adultContentFilters);
  const updateSettings = useAppStore(state => state.updateSettings);
  const ruleCount = filters.keywords.length + filters.tags.length;
  const mediaSection = hasAdultCatalogMetadata(section);
  const { data: tagGroups = [], isFetching: loadingTags } = useQuery({
    queryKey: ['adult-tag-groups', hgSources],
    queryFn: ({ signal }) => api.adultTagGroups(hgSources, signal),
    enabled: showFilterSettings && !!hgSources.length, staleTime: 10 * 60_000,
  });
  const queryClient = useQueryClient();
  const catalogOptions = adultCatalogOptions(sources, section);
  const catalog = useInfiniteQuery({
    ...catalogOptions, enabled: !view && !query && !rank && !!sources.length,
    refetchOnMount: () => !hasAdultBrowsePosition(),
  });
  const retryCatalogPage = useMutation({
    mutationFn: ({ key, page }: { key: typeof catalogOptions.queryKey; page: number }) => api.adultCatalog(key[1], page, undefined, key[2]),
    onSuccess: (data, { key, page }) => {
      queryClient.setQueryData<InfiniteData<SearchResponse, number>>(key, current => current && ({
        ...current, pages: current.pages.map((previous, i) => current.pageParams[i] === page ? data : previous),
      }));
    },
  });
  const search = useQuery({
    queryKey: ['adult-search', query, sources, section, !!actor],
    queryFn: ({ signal }) => api.search(query, sources, false, { signal, kind: 'adult', includeBackups: true, hSection: section, castOnly: !!actor }),
    enabled: !view && !!query && !!sources.length, staleTime: 60000,
  });
  const rankings = useQueries({
    queries: HG_RANKINGS.map(({ id }) => ({
      queryKey: ['adult-ranking', rankSource, id],
      queryFn: rankSource ? ({ signal }: { signal: AbortSignal }) => api.adultRanking(rankSource, id, signal) : skipToken,
      enabled: !view, staleTime: ADULT_CATALOG_TTL_MS, gcTime: ADULT_CATALOG_TTL_MS, retry: false,
    })),
  });
  const ranking = rankings[rankingIndex];
  const views = rank === 'views';
  const viewOptions = useMemo(() => ({
    movie: adultViewRankOptions(queryClient, bySection.movie, 'movie'),
    anime: adultViewRankOptions(queryClient, bySection.anime, 'anime'),
  }), [queryClient, bySection]);
  const viewCatalog = useQuery({ ...viewOptions[section === 'anime' ? 'anime' : 'movie'], enabled: !view && views && !!sources.length });
  useEffect(() => {
    if (view) return;
    let disposed = false;
    let pending: QueryKey | undefined;
    const preload = async () => {
      for (const options of Object.values(viewOptions)) {
        if (disposed) return;
        if (!options.queryKey[1].length) continue;
        pending = options.queryKey;
        await queryClient.prefetchQuery(options);
        pending = undefined;
      }
    };
    const timer = window.setTimeout(() => void preload(), MEDIA_PRELOAD_DELAY_MS);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      if (pending) void queryClient.cancelQueries({ queryKey: pending, exact: true, type: 'inactive' });
    };
  }, [queryClient, view, viewOptions]);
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
    const unique = new Map<string, SearchResultItem>();
    for (const row of rows) {
      if (!inSection(row)) continue;
      unique.set(`${row.sourceKey}:${row.vodId}`, row);
    }
    return aggregateResults([...unique.values()], { separateSameSourceTitles: true }).map(group => ({ group }));
  }, [rank, ranking?.data, views, boardEntries, query, search.data, catalog.data, section]);
  const visibleGroups = useMemo(() => {
    if (!ruleCount) return groups;
    const blocked = adultContentMatcher(filters);
    return groups.filter(({ group }) => !group.items.some(blocked));
  }, [filters, groups, ruleCount]);
  const allHidden = groups.length > 0 && visibleGroups.length === 0;
  useEffect(() => {
    if (view || !active.data) return;
    const frame = requestAnimationFrame(() => restoreAdultBrowsePosition(canLoadMore));
    return () => cancelAnimationFrame(frame);
  }, [active.data, canLoadMore, query, rank, section, view]);
  const failures = views ? viewCatalog.data?.failures : rank ? undefined : query ? search.data?.failures.length : catalog.data?.pages.at(-1)?.failures.length;
  const cards = visibleGroups.map(({ group, rank: position, metricValue }) => <AggregatedCard key={group.key}
    group={{ ...group, items: uniqueAdultPlaybacks(group.items) }} sources={sources} showQuality={false} showAdultBadge={false}
    catalogSection={section === 'short' ? undefined : section}
    ranking={position === undefined ? undefined : { position, metricValue, metricLabel: views ? '浏览量' : selectedRanking?.metric }}
    coverAction={<AdultFavoriteButton item={group.items[0]} candidates={group.items} section={section} variant="cover" />}
    onOpen={(item, candidates, manual) => setSelection({ item, candidates, manual, section })} />);
  return <>
    <header className="adult-catalog-header">
      <h1 className="text-2xl font-semibold text-content">H</h1>
      <nav aria-label="片库分类" className="adult-catalog-filters flex justify-center gap-1.5">
        {SECTIONS.map(option => <button type="button" key={option.id} aria-pressed={!view && section === option.id}
          className="btn-ghost" onClick={() => onSection(option.id)}>{option.label}</button>)}
        {PERSONAL_TABS.map(option => <button type="button" key={option.id} aria-pressed={view === option.id}
          className="btn-ghost" onClick={() => { if (view !== option.id) onView(option.id); }}>{option.label}</button>)}
      </nav>
      <button type="button" className="adult-catalog-settings btn-ghost" aria-haspopup="dialog" onClick={() => setShowFilterSettings(true)}>
        <Icon name="gear" className="w-4 h-4" />屏蔽设置
      </button>
    </header>
    {view ? <AdultPersonalLibrary key={view} view={view} filter={filter} onFilter={value => onView(view, value)}
      filters={filters} sources={bySection} onOpen={(item, section) => setSelection({ item, section })} onResume={onResume} />
      : <>
    {(mediaSection || rankSource || rank) && <div className="adult-rank-nav" role="group" aria-label="片库与榜单">
      {mediaSection && <button type="button" aria-pressed={views} onClick={() => onRank('views')}>
        {section === 'anime' ? '动漫浏览榜' : '影片浏览榜'}
      </button>}
      {nativeOptions.map(item => <button key={item.id} type="button" disabled={!rankSource}
        aria-pressed={rank === item.id} onClick={() => onRank(item.id)}>{item.name}</button>)}
      <button type="button" aria-pressed={!rank} onClick={() => onRank()}>片库</button>
    </div>}
    {actor && <div className="adult-actor-results">
      <h2>{actor} 参演的影片</h2>
      <button type="button" className="btn-ghost btn-sm" onClick={() => onRank()}>返回片库</button>
    </div>}
    {!sources.length ? <EmptyState title={section === 'short' ? '没有已启用的黄果短剧源' : `没有可用于 H ${section === 'movie' ? '影片' : '动漫'}的点播源`}
      description={section === 'short' ? '到「设置 → 点播源」启用黄果短剧。' : '到「设置 → 点播源」测活并核对源内类目。'} />
      : rank && !views && !rankSource ? <EmptyState title="当前点播源未提供榜单" />
      : active.isPending ? <LoadingState label={rank ? '正在读取榜单…' : query ? '正在搜索片库…' : '正在读取片库…'} />
      : active.isError && !active.data ? <EmptyState title={rank ? '榜单暂时无法加载' : '片库暂时无法加载'} action={<button type="button" className="btn-ghost" onClick={() => void active.refetch()}>重试</button>} />
      : <>
        {views && viewCatalog.data && <div className="mb-3 grid gap-1.5 text-sm text-muted">
          {boardSources.length > 1 && <div className="adult-rank-source-switcher">
            <span className="shrink-0" aria-hidden="true">榜单来源</span>
            <div className="adult-rank-source-options" role="group" aria-label="榜单来源">
              {boardSources.map(source => {
                const selected = source.key === boardSource?.key;
                return <button key={source.key} type="button" className="btn-ghost" title={source.name}
                  aria-pressed={selected} onClick={() => { if (!selected) onRank('views', source.key); }}>{source.name}</button>;
              })}
            </div>
          </div>}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {boardSources.length === 1 && boardSource && <span>榜单来源 · {boardSource.name}</span>}
            <span>按片源返回的浏览量排序 · 取自片库前 {viewCatalog.data.pages} 页</span>
            {(viewCatalog.data.incomplete || !!viewCatalog.data.failures) && <button type="button" className="btn-ghost btn-sm"
              disabled={viewCatalog.isFetching} onClick={() => void viewCatalog.refetch()}>{viewCatalog.isFetching ? '正在补查…' : '补查榜单'}</button>}
          </div>
        </div>}
        {failures ? <p role="status" className="mb-3 text-sm text-muted">{failures} 个源暂未响应</p> : null}
        {cards.length ? mediaSection ? <AdultMasonry>{cards}</AdultMasonry> : <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{cards}</div>
          : !canLoadMore && <EmptyState variant="plain" title={allHidden ? '当前结果均已屏蔽' : views ? '片库样本中暂无可排序的浏览量' : rank ? '当前分类下暂无上榜片目' : actor ? '暂未找到该演员的影片' : query ? '未找到匹配片目' : '当前已加载的目录中没有此类片目'} />}
        {canLoadMore && <InfiniteCatalogLoader key={section} loading={catalog.isFetching || retryCatalogPage.isPending}
          error={!retryCatalogPage.isPending && (catalog.isFetchNextPageError || partialPageNumber !== undefined)} auto compact
          onLoad={() => partialPageNumber === undefined ? catalog.fetchNextPage({ cancelRefetch: false })
            : retryCatalogPage.mutateAsync({ key: catalogOptions.queryKey, page: partialPageNumber })} />}
      </>}
    </>}
    <DetailModal item={selection?.item ?? null} candidates={selection?.candidates}
      sources={bySection[selection?.section ?? section]} catalogKind="adult" hSection={selection?.section ?? section}
      automatic={!selection?.manual} navigationKey={JSON.stringify([section, query, !!actor, rank, viewSource, view, filter])} onClose={() => setSelection(undefined)}
      onActorOpen={(selection?.section ?? section) === 'movie' ? name => { setSelection(undefined); onActor(name); } : undefined} />
    {showFilterSettings && <AdultFilterSettings filters={filters} groups={tagGroups} loadingTags={loadingTags}
      discoveredTags={uniqueAdultTags(groups.flatMap(({ group }) => group.items.flatMap(adultItemTags)))}
      onClose={() => setShowFilterSettings(false)} onSave={value => {
        updateSettings({ adultContentFilters: value });
        setShowFilterSettings(false);
      }} />}
  </>;
}
