'use client';

import { Suspense, useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { aggregateResults } from '@/lib/catalog';
import { api } from '@/lib/client-api';
import { sourcesForKind } from '@/lib/source-policy';
import { useAppStore } from '@/lib/store';
import type { SearchResultItem } from '@/lib/types';
import { DetailModal } from '@/components/detail-modal';
import { Header } from '@/components/header';
import { SiteFooter } from '@/components/site-footer';
import { EmptyState, LoadingState } from '@/components/states';
import { useVodSources } from '@/components/use-vod-sources';
import { AggregatedCard } from '@/components/video-card';

const SECTIONS = [
  { id: 'all', label: '全部' }, { id: 'short', label: '短剧' },
  { id: 'movie', label: '影片' }, { id: 'anime', label: '动漫' },
] as const;
type Section = (typeof SECTIONS)[number]['id'];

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
  const section = SECTIONS.find(item => item.id === params.get('section'))?.id ?? 'all';
  const navigate = (nextSection: Section, text: string) => {
    const next = new URLSearchParams();
    if (nextSection !== 'all') next.set('section', nextSection);
    if (text) next.set('s', text);
    router.push(next.size ? `/adult?${next.toString()}` : '/adult', { scroll: false });
  };
  return <div className="min-h-screen flex flex-col">
    <Header showSearch={enabled} initialQuery={enabled ? query : ''} searchPlaceholder="搜索片库…" onSearch={text => navigate(section, text)} />
    <main className="search-layout flex-1">
      {enabled ? <AdultLibrary query={query} section={section} onSection={value => navigate(value, query)} />
        : <EmptyState title="成人分页已关闭" description="可在「设置 → 偏好设置 → 首页与内容」中开启。" />}
    </main>
    <SiteFooter />
  </div>;
}

function AdultLibrary({ query, section, onSection }: {
  query: string; section: Section; onSection: (section: Section) => void;
}) {
  const enabled = useVodSources();
  const sources = useMemo(() => sourcesForKind(enabled, 'adult'), [enabled]);
  const [selection, setSelection] = useState<{ item: SearchResultItem; candidates?: SearchResultItem[]; manual?: boolean }>();
  const catalog = useInfiniteQuery({
    queryKey: ['adult-catalog', sources], initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => api.adultCatalog(sources, pageParam, signal),
    getNextPageParam: (_page, _pages, index) => index < 20 ? index + 1 : undefined,
    enabled: !query && !!sources.length, staleTime: 60000,
  });
  const search = useQuery({
    queryKey: ['adult-search', query, sources],
    queryFn: ({ signal }) => api.search(query, sources, false, { signal, kind: 'adult', includeBackups: true }),
    enabled: !!query && !!sources.length, staleTime: 60000,
  });
  const active = query ? search : catalog;
  const list = useMemo(() => {
    const rows = query ? search.data?.list ?? [] : catalog.data?.pages.flatMap(page => page.list) ?? [];
    const unique = new Map<string, SearchResultItem>();
    for (const row of rows) {
      if (!row.isAdult || section !== 'all' && sectionOf(row) !== section) continue;
      unique.set(`${row.sourceKey}:${row.vodId}`, row);
    }
    return aggregateResults([...unique.values()]);
  }, [query, search.data, catalog.data, section]);
  const failures = query ? search.data?.failures.length : catalog.data?.pages.at(-1)?.failures.length;
  return <>
    <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <h1 className="text-2xl font-semibold text-content">成人</h1>
      <div role="group" aria-label="片库分类" className="adult-catalog-filters flex flex-wrap gap-1.5">
        {SECTIONS.map(option => <button type="button" key={option.id} aria-pressed={section === option.id}
          className="btn-ghost" onClick={() => onSection(option.id)}>{option.label}</button>)}
      </div>
    </header>
    {!sources.length ? <EmptyState title="没有已启用的成人点播源" description="到「设置 → 点播源」检查源的成人分类和启用状态。" />
      : active.isPending ? <LoadingState label={query ? '正在搜索片库…' : '正在读取片库…'} />
      : active.isError && !active.data ? <EmptyState title="片库暂时无法加载" action={<button type="button" className="btn-ghost" onClick={() => void active.refetch()}>重试</button>} />
      : <>
        {failures ? <p role="status" className="mb-3 text-sm text-muted">{failures} 个源暂未响应</p> : null}
        {list.length ? <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.map(group => <AggregatedCard key={group.key} group={group} sources={sources} showQuality={false} showAdultBadge={false}
            onOpen={(item, candidates, manual) => setSelection({ item, candidates, manual })} />)}
        </div> : <EmptyState variant="plain" title={query ? '未找到匹配片目' : '当前已加载的目录中没有此类片目'} />}
        {!query && catalog.hasNextPage && <button className="btn-ghost mx-auto mt-5 flex" type="button" disabled={catalog.isFetchingNextPage}
          onClick={() => void catalog.fetchNextPage()}>{catalog.isFetchingNextPage ? '正在加载…' : '加载更多'}</button>}
      </>}
    <DetailModal item={selection?.item ?? null} candidates={selection?.candidates} sources={sources} catalogKind="adult"
      automatic={!selection?.manual} navigationKey={`${section}:${query}`} onClose={() => setSelection(undefined)} />
  </>;
}
