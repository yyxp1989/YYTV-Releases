'use client';

import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import { RECOMMEND_CATEGORIES, type RecommendKind, type RecommendItem } from '@/lib/recommend-catalog';
import { useAutoRecommendRatings } from './use-auto-recommend-ratings';
import { CatalogHero } from './catalog-hero';
import { ContinueWatching } from './continue-watching';
import { useAuth } from './auth';
import { DoubanCard } from './video-card';

const TITLES = { movie: '热门电影', tv: '热播剧集与综艺', anime: '热门动漫' };
export function FeaturedRecommendations({ onPick, onBrowse }: { onPick: (title: string, item?: RecommendItem) => void; onBrowse: (kind: RecommendKind) => void }) {
  const { lanCategories, checked } = useAuth();
  const visible = RECOMMEND_CATEGORIES.filter(({ id }) => !lanCategories || lanCategories.includes(id));
  const queries = useQueries({ queries: visible.map(({ id }) => ({ enabled: checked, queryKey: ['featured-recommendations', id], queryFn: ({ signal }: { signal: AbortSignal }) => api.featuredRecommendations(id, signal), staleTime: 300_000, refetchInterval: 300_000, refetchOnMount: 'always' as const })) });
  const movie = queries[visible.findIndex(row => row.id === 'movie')]?.data;
  const tv = queries[visible.findIndex(row => row.id === 'tv')]?.data;
  const anime = queries[visible.findIndex(row => row.id === 'anime')]?.data;
  const raw = useMemo(() => [movie, tv, anime].flatMap((result) => result?.items || []), [movie, tv, anime]);
  const ratings = useAutoRecommendRatings(raw, true);
  const groups = visible.map(({ id }) => ratings.items.filter((item) => item.kind === id));
  // Wait for initial category requests to settle before pruning persisted shuffle history.
  // A slow category must not make its previously seen films look new on every launch.
  const heroReady = queries.every((query) => !query.isPending);
  if (!visible.length) return null;
  return <section aria-label="热门精选" id="recommend-catalog-panel">
    <CatalogHero items={ratings.items} onPick={onPick} label="热门精选" loading={!heroReady} />
    <ContinueWatching />
    <div className="featured-library">
      {visible.map(({ id, label }, index) => {
        const query = queries[index], items = groups[index];
        return <section key={id} className="featured-category" aria-label={TITLES[id]} data-featured-kind={id}>
          <div className="catalog-heading"><h3>{TITLES[id]}</h3><button type="button" className="featured-browse" onClick={() => onBrowse(id)}>浏览{label}<span aria-hidden> →</span></button></div>
          {query.isPending ? <div className="catalog-grid" aria-label={`正在加载${label}`}>{Array.from({ length: 8 }, (_, n) => <div key={n} className="aspect-[2/3] bg-chip animate-pulse rounded" />)}</div>
            : query.isError && !items.length ? <div className="catalog-warning" role="alert"><p>{query.error.message}</p><button className="btn-ghost" type="button" onClick={() => void query.refetch()}>重试{label}</button></div>
              : items.length ? <><div className="catalog-grid">{items.map((item) => <DoubanCard key={item.id} item={{ ...item, providerLabels: item.providers.map((provider) => provider === 'douban' ? '豆瓣' : provider === 'bangumi' ? 'Bangumi' : '榜单') }} onClick={() => onPick(item.title, item)} />)}</div>{query.data?.feeds.some((feed) => feed.error) && <div className="featured-warning" role="status">部分热门来源暂不可用<button type="button" onClick={() => void query.refetch()}>重试来源</button></div>}</>
                : <p className="catalog-empty">当前暂无{label}热门内容，稍后再来看看。</p>}
        </section>;
      })}
    </div>
  </section>;
}
