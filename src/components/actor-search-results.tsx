'use client';

import { useMemo, useState } from 'react';
import type { UseInfiniteQueryResult, InfiniteData } from '@tanstack/react-query';
import { actorPageItems, type ActorSearchPage, type ActorWork } from '@/lib/actor-search-model';
import { ApiError } from '@/lib/client-api';
import { DoubanCard } from './video-card';
import { InfiniteCatalogLoader } from './infinite-catalog-loader';
import { EmptyState } from './states';
import { useAuth } from './auth';
import { useAutoRecommendRatings } from './use-auto-recommend-ratings';

export function ActorSearchResults({ query, initialKind, onPick, onRestart }: {
  query: UseInfiniteQueryResult<InfiniteData<ActorSearchPage>, Error>;
  initialKind?: 'movie' | 'tv'; onPick: (work: ActorWork) => void; onRestart: () => Promise<unknown>;
}) {
  const [kind, setKind] = useState<'' | 'movie' | 'tv'>(initialKind || '');
  const pages = useMemo(() => query.data?.pages || [], [query.data?.pages]);
  const { lanCategories } = useAuth();
  const works = useMemo(() => actorPageItems(pages).filter(work => !lanCategories || lanCategories.includes(work.kind)), [pages, lanCategories]);
  const visible = works.filter(work => !kind || work.kind === kind);
  const latest = pages.at(-1), actor = pages[0]?.person;
  const ratings = useAutoRecommendRatings(visible, Boolean(actor));
  const expired = query.error instanceof ApiError && query.error.status === 410;
  return <section aria-label="演员参演作品" className="actor-search-results">
    <h1 className="text-2xl font-semibold mb-2">{actor?.name} · 参演作品</h1>
    <p className="text-muted mb-5">已找到 {works.length} 部作品 · 上映／首播时间：新到旧。打开影片可查看详情与播放来源。</p>
    <div role="group" aria-label="作品分类" className="actor-work-filters">
      {([['', '全部'], ['movie', '电影'], ['tv', '剧集']] as const).filter(([value]) => !value || !lanCategories || lanCategories.includes(value)).map(([value, label]) => <button type="button" key={value} className={kind === value ? 'btn-primary' : 'btn-ghost'} aria-pressed={kind === value} onClick={() => setKind(value)}>{label}{value && ` ${works.filter(work => work.kind === value).length}`}</button>)}
    </div>
    {!!latest?.warnings.length && <div role="status" className="actor-search-notice">{latest.warnings.map(warning => <p key={warning}>{warning}</p>)}</div>}
    {visible.length ? <div className="catalog-grid actor-work-grid">{visible.map((work, index) => <DoubanCard key={work.key} item={{ ...ratings.items[index], providerLabels: [work.kind === 'movie' ? '电影' : work.genres.includes('真人秀') || work.genres.includes('脱口秀') ? '剧集 · 综艺' : '剧集'] }} onClick={() => onPick(work)} />)}</div>
      : <EmptyState icon="search" title="当前分类暂未找到作品" description={query.hasNextPage ? '继续向下浏览，查询更多参演作品。' : '可切换作品分类或稍后重新查询。'} />}
    {expired ? <div className="infinite-loader"><p>本次查询已过期，已显示的作品仍可浏览。</p><button type="button" className="btn-ghost" onClick={() => void onRestart()}>重新查询</button></div>
      : query.hasNextPage || query.isFetchNextPageError ? <InfiniteCatalogLoader loading={query.isFetchingNextPage} error={query.isFetchNextPageError} auto onLoad={() => query.fetchNextPage()} />
        : <p className="actor-search-end text-faint">{latest?.limited ? '已达到本次查询上限，可调整点播源后重新搜索。' : '已显示本次可确认的参演作品。'}</p>}
  </section>;
}
