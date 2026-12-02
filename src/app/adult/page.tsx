'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import { skipToken, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { aggregateResults, type AggregatedGroup } from '@/lib/catalog';
import { adultContentMatcher } from '@/lib/adult-content-filters';
import { hasAdultBrowsePosition, restoreAdultBrowsePosition } from '@/lib/adult-navigation';
import { api } from '@/lib/client-api';
import { sourcesForKind } from '@/lib/source-policy';
import { hgSourceHasRankings, isHgSource } from '@/lib/hg-source';
import { HG_RANKINGS, isHgRankingKind, type HgRankingKind } from '@/lib/hg-rankings';
import { useAppStore } from '@/lib/store';
import type { SearchResponse, SearchResultItem, SourceConfig } from '@/lib/types';
import { DetailModal } from '@/components/detail-modal';
import { AdultFilterSettings } from '@/components/adult-filter-settings';
import { Header } from '@/components/header';
import { Icon } from '@/components/icon';
import { InfiniteCatalogLoader } from '@/components/infinite-catalog-loader';
import { SiteFooter } from '@/components/site-footer';
import { EmptyState, LoadingState } from '@/components/states';
import { useVodSources } from '@/components/use-vod-sources';
import { AggregatedCard } from '@/components/video-card';

const SECTIONS = [
  { id: 'all', label: '全部' }, { id: 'short', label: '短剧' },
  { id: 'movie', label: '影片' }, { id: 'anime', label: '动漫' },
] as const;
type Section = (typeof SECTIONS)[number]['id'];
type CatalogEntry = { group: AggregatedGroup; rank?: number; metricValue?: number };

function sectionOf(row: SearchResultItem): Exclude<Section, 'all'> | undefined {
  const type = row.typeName ?? '';
  if (/里番|裏番|动漫|動漫|動畫|动画|番剧|番劇|漫剧|漫劇|anime|animation/i.test(type)) return 'anime';
  if (/短剧|短劇|短片剧|微剧|微劇|微短剧|微短劇|mini[- ]?drama/i.test(type)) return 'short';
  if (/电影|電影|影片|成人片|伦理|倫理|三级|三級|无码|無碼|有码|有碼|(?:^|[^a-z\d])(?:J?AV)(?=$|[^a-z\d])|\b(?:films?|movies?)\b/i.test(type) || row.totalEpisodes === 1) return 'movie';
}

export default function AdultPage() {
  return <Suspense><AdultRoute /></Suspense>;
}

function AdultRoute() {
  const enabled = useAppStore(state => state.adultPageEnabled);
  const params = useSearchParams();
  const router = useRouter();
  const query = params.get('s')?.trim().slice(0, 100) || '';
  const tag = query ? '' : params.get('tag')?.trim().slice(0, 80) || '';
  const requestedRank = params.get('rank');
  const rank = !query && !tag && isHgRankingKind(requestedRank) ? requestedRank : undefined;
  const section = SECTIONS.find(item => item.id === params.get('section'))?.id ?? 'all';
  const navigate = (nextSection: Section, text: string, nextTag = '', nextRank?: HgRankingKind) => {
    const next = new URLSearchParams();
    if (nextSection !== 'all') next.set('section', nextSection);
    if (text) next.set('s', text);
    else if (nextTag) next.set('tag', nextTag);
    else if (nextRank) next.set('rank', nextRank);
    router.push(next.size ? `/adult?${next.toString()}` : '/adult', { scroll: false });
  };
  return <div className="min-h-screen flex flex-col">
    <Header showSearch={enabled} initialQuery={enabled ? query : ''} searchPlaceholder="搜索片库…" onSearch={text => navigate(section, text)} />
    <main className="search-layout flex-1">
      {enabled ? <AdultLibrary query={query} section={section} tag={tag} rank={rank} onSection={value => navigate(value, query, tag, rank)}
        onTag={value => navigate(section, '', value)} onRank={value => navigate(section, '', '', value)} />
        : <EmptyState title="H 分页已关闭" description="可在「设置 → 偏好设置 → 首页与内容」中开启。" />}
    </main>
    <SiteFooter />
  </div>;
}

function AdultLibrary({ query, section, tag, rank, onSection, onTag, onRank }: {
  query: string; section: Section; tag: string; rank?: HgRankingKind;
  onSection: (section: Section) => void; onTag: (tag: string) => void; onRank: (rank?: HgRankingKind) => void;
}) {
  const enabled = useVodSources();
  const sources = useMemo(() => sourcesForKind(enabled, 'adult'), [enabled]);
  const hgSources = useMemo(() => sources.filter(isHgSource), [sources]);
  const rankSources = hgSources.filter(source => hgSourceHasRankings(source.hg));
  const rankSource = rankSources.find(source => source.preferred) ?? rankSources[0];
  const rankingIndex = HG_RANKINGS.findIndex(item => item.id === rank);
  const selectedRanking = HG_RANKINGS[rankingIndex];
  const [selection, setSelection] = useState<{ item: SearchResultItem; candidates?: SearchResultItem[]; manual?: boolean }>();
  const [showFilterSettings, setShowFilterSettings] = useState(false);
  const filters = useAppStore(state => state.adultContentFilters);
  const updateSettings = useAppStore(state => state.updateSettings);
  const ruleCount = filters.keywords.length + filters.tags.length;
  const { data: tagGroups = [], isFetching: loadingTags } = useQuery({
    queryKey: ['adult-tag-groups', hgSources],
    queryFn: ({ signal }) => api.adultTagGroups(hgSources, signal),
    enabled: !!hgSources.length, staleTime: 10 * 60_000,
  });
  const queryClient = useQueryClient();
  const catalogKey = ['adult-catalog', sources, tag] as const;
  const catalogSources = tag ? hgSources : sources;
  const catalog = useInfiniteQuery<SearchResponse, Error, InfiniteData<SearchResponse, number>, typeof catalogKey, number>({
    queryKey: catalogKey, initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => api.adultCatalog(catalogSources, pageParam, signal, tag),
    getNextPageParam: (page, _pages, index) => page.hasMore && !page.failures.length ? index + 1 : undefined,
    enabled: !query && !rank && !!catalogSources.length, staleTime: 60000, gcTime: 30 * 60_000,
    refetchOnMount: () => !hasAdultBrowsePosition(),
  });
  const retryCatalogPage = useMutation({
    mutationFn: ({ page, sources, tag }: { key: typeof catalogKey; page: number; sources: SourceConfig[]; tag: string }) =>
      api.adultCatalog(sources, page, undefined, tag),
    onSuccess: (data, { key, page }) => {
      queryClient.setQueryData<InfiniteData<SearchResponse, number>>(key, current => current && ({
        ...current, pages: current.pages.map((previous, i) => current.pageParams[i] === page ? data : previous),
      }));
    },
  });
  const search = useQuery({
    queryKey: ['adult-search', query, sources],
    queryFn: ({ signal }) => api.search(query, sources, false, { signal, kind: 'adult', includeBackups: true }),
    enabled: !!query && !!sources.length, staleTime: 60000,
  });
  const rankings = useQueries({
    queries: HG_RANKINGS.map(({ id }) => ({
      queryKey: ['adult-ranking', rankSource, id],
      queryFn: rankSource ? ({ signal }: { signal: AbortSignal }) => api.adultRanking(rankSource, id, signal) : skipToken,
      staleTime: 5 * 60_000, retry: false,
    })),
  });
  const ranking = rankings[rankingIndex];
  const active = ranking ?? (query ? search : catalog);
  const partialPage = catalog.data?.pages.at(-1);
  const partialPageNumber = partialPage?.failures.length ? catalog.data?.pageParams.at(-1) : undefined;
  const canLoadMore = !rank && !query && (catalog.hasNextPage || catalog.isFetchNextPageError || partialPageNumber !== undefined);
  const groups = useMemo<CatalogEntry[]>(() => {
    const inSection = (row: SearchResultItem) => row.isAdult && (section === 'all' || sectionOf(row) === section);
    if (rank) {
      return (ranking?.data ?? []).filter(({ item }) => inSection(item)).flatMap(({ item, position, metricValue }) =>
        aggregateResults([item]).map(group => ({ group: { ...group, key: `${item.sourceKey}:${item.vodId}` }, rank: position, metricValue })));
    }
    const rows = query ? search.data?.list ?? [] : catalog.data?.pages.flatMap(page => page.list) ?? [];
    const unique = new Map<string, SearchResultItem>();
    for (const row of rows) {
      if (!inSection(row)) continue;
      unique.set(`${row.sourceKey}:${row.vodId}`, row);
    }
    return aggregateResults([...unique.values()], { separateSameSourceTitles: true }).map(group => ({ group }));
  }, [rank, ranking?.data, query, search.data, catalog.data, section]);
  const list = useMemo(() => {
    if (!ruleCount) return groups;
    const blocked = adultContentMatcher(filters);
    return groups.filter(({ group }) => !group.items.some(blocked));
  }, [filters, groups, ruleCount]);
  const allHidden = groups.length > 0 && list.length === 0;
  useEffect(() => {
    if (!active.data) return;
    const frame = requestAnimationFrame(() => restoreAdultBrowsePosition(canLoadMore));
    return () => cancelAnimationFrame(frame);
  }, [active.data, canLoadMore, query, rank, section, tag]);
  const failures = rank ? undefined : query ? search.data?.failures.length : catalog.data?.pages.at(-1)?.failures.length;
  return <>
    <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <h1 className="text-2xl font-semibold text-content">H</h1>
      <div role="group" aria-label="片库分类" className="adult-catalog-filters flex flex-wrap gap-1.5">
        {SECTIONS.map(option => <button type="button" key={option.id} aria-pressed={section === option.id}
          className="btn-ghost" onClick={() => onSection(option.id)}>{option.label}</button>)}
        {!rank && (tag || tagGroups.length > 0) && <select className="input adult-tag-filter" aria-label="按片目标签筛选" value={tag}
          onChange={event => onTag(event.target.value)}>
          <option value="">全部标签</option>
          {tag && !tagGroups.some(group => group.tags.includes(tag)) && <option value={tag}>{tag}</option>}
          {tagGroups.map(group => <optgroup key={group.name} label={group.name}>
            {group.tags.map(name => <option value={name} key={name}>{name}</option>)}
          </optgroup>)}
        </select>}
        <button type="button" className="btn-ghost" aria-haspopup="dialog" onClick={() => setShowFilterSettings(true)}>
          <Icon name="gear" className="w-4 h-4" />屏蔽设置{ruleCount > 0 && <span className="text-muted">{ruleCount}</span>}
        </button>
      </div>
    </header>
    {(rankSource || rank) && <div className="adult-rank-nav" role="group" aria-label="片库与榜单">
      {HG_RANKINGS.map(item => <button key={item.id} type="button" disabled={!rankSource}
        aria-pressed={rank === item.id} onClick={() => onRank(item.id)}>{item.name}</button>)}
      <button type="button" aria-pressed={!rank} onClick={() => onRank()}>片库</button>
    </div>}
    {!sources.length ? <EmptyState title="没有已启用的 H 分页点播源" description="到「设置 → 点播源」检查源的成人分类和启用状态。" />
      : tag && !hgSources.length ? <EmptyState title="当前点播源未提供标签筛选" />
      : rank && !rankSource ? <EmptyState title="当前点播源未提供榜单" />
      : active.isPending ? <LoadingState label={rank ? '正在读取榜单…' : query ? '正在搜索片库…' : '正在读取片库…'} />
      : active.isError && !active.data ? <EmptyState title={rank ? '榜单暂时无法加载' : '片库暂时无法加载'} action={<button type="button" className="btn-ghost" onClick={() => void active.refetch()}>重试</button>} />
      : <>
        {failures ? <p role="status" className="mb-3 text-sm text-muted">{failures} 个源暂未响应</p> : null}
        {list.length ? <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.map(({ group, rank: position, metricValue }) => <AggregatedCard key={group.key} group={group} sources={sources} showQuality={false} showAdultBadge={false}
            ranking={position === undefined ? undefined : { position, metricValue, metricLabel: selectedRanking?.metric }}
            onOpen={(item, candidates, manual) => setSelection({ item, candidates, manual })} />)}
        </div> : !canLoadMore && <EmptyState variant="plain" title={allHidden ? '当前结果均已屏蔽' : rank ? '当前分类下暂无上榜片目' : tag ? '当前分类下没有匹配此标签的片目' : query ? '未找到匹配片目' : '当前已加载的目录中没有此类片目'} />}
        {canLoadMore && <InfiniteCatalogLoader key={tag} loading={catalog.isFetching || retryCatalogPage.isPending}
          error={!retryCatalogPage.isPending && (catalog.isFetchNextPageError || partialPageNumber !== undefined)} auto compact
          onLoad={() => partialPageNumber === undefined ? catalog.fetchNextPage({ cancelRefetch: false })
            : retryCatalogPage.mutateAsync({ key: catalogKey, page: partialPageNumber, sources: catalogSources, tag })} />}
      </>}
    <DetailModal item={selection?.item ?? null} candidates={selection?.candidates} sources={sources} catalogKind="adult"
      automatic={!selection?.manual} navigationKey={JSON.stringify([section, query, tag, rank])} onClose={() => setSelection(undefined)}
      onSelectHgTag={value => { setSelection(undefined); onTag(value); }} />
    {showFilterSettings && <AdultFilterSettings filters={filters} groups={tagGroups} loadingTags={loadingTags}
      discoveredTags={groups.flatMap(({ group }) => group.items.flatMap(item => item.hgMetadata?.tags ?? []))}
      onClose={() => setShowFilterSettings(false)} onSave={value => {
        updateSettings({ adultContentFilters: value });
        setShowFilterSettings(false);
      }} />}
  </>;
}
