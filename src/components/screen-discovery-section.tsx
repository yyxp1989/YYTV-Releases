'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { SCREEN_DISCOVERY_SECTIONS, screenDiscoverySelection, screenDiscoveryUrl, type ScreenDiscoveryEntry, type ScreenDiscoverySection, type ScreenKind } from '@/lib/screen-discovery';
import type { RecommendItem } from '@/lib/recommend-catalog';
import { MediaShelf } from './media-shelf';
import { DoubanCard } from './video-card';
import { ScreenDiscoveryLinks } from './screen-discovery-links';
import { useScreenDiscovery } from './use-screen-discovery';
import { useAutoRecommendRatings } from './use-auto-recommend-ratings';
import { useInView } from './use-in-view';
import { Icon } from './icon';

export function ScreenDiscoverySection({ kind, onPick }: { kind: ScreenKind; onPick: (item: RecommendItem) => void }) {
  if (kind === 'movie') return <ScreenDiscoveryLinks kind={kind} />;
  return <div className="screen-discovery-preview" aria-label="剧集推荐栏目">
    <ScreenDiscoveryLinks kind={kind} />
    {SCREEN_DISCOVERY_SECTIONS[kind].map(section => <DiscoveryPreview key={`${kind}:${section.id}`} kind={kind} section={section} onPick={onPick} />)}
  </div>;
}

function DiscoveryPreview({ kind, section, onPick }: { kind: ScreenKind; section: { id: ScreenDiscoverySection; title: string; description: string }; onPick: (item: RecommendItem) => void }) {
  const { ref, inView } = useInView<HTMLDivElement>(true, 0);
  const { query, entries, warnings } = useScreenDiscovery(kind, screenDiscoverySelection(kind, section.id), inView);
  const preview = useMemo(() => entries.slice(0, 12), [entries]);
  return <div ref={ref} data-discovery-section={section.id}><MediaShelf title={section.title} hint={section.description} controls action={<Link className="discovery-view-all" href={screenDiscoveryUrl(kind, section.id)} aria-label={`查看全部${section.title}`}>查看全部<span aria-hidden="true"> →</span></Link>}>
    {query.isPending ? Array.from({ length: 8 }, (_, index) => <div key={index} className="discovery-poster-skeleton animate-pulse" aria-hidden="true" />)
      : preview.length ? <DiscoveryCards entries={preview} ranked={section.id === 'ranking'} rankLabel={query.data?.pages[0]?.rankLabel} onPick={onPick} />
        : <div className="discovery-shelf-empty" role="status"><p>{query.isError ? '此栏目暂时无法加载' : '此栏目暂无可展示的影片'}</p><button type="button" className="btn-ghost" disabled={query.isFetching} onClick={() => void query.refetch()}>重试</button></div>}
  </MediaShelf>{(query.isError && entries.length > 0 || warnings.length > 0) && <p className="discovery-preview-warning" role="status">部分内容暂未刷新，已保留可浏览的片单。<button type="button" disabled={query.isFetching} onClick={() => void query.refetch()}>重试</button></p>}</div>;
}

export function DiscoveryCards({ entries, ranked = false, rankLabel, onPick }: { entries: ScreenDiscoveryEntry[]; ranked?: boolean; rankLabel?: string; onPick: (item: RecommendItem) => void }) {
  const items = useMemo(() => entries.map(entry => entry.item), [entries]);
  const ratings = useAutoRecommendRatings(items, true), rated = new Map(ratings.items.map(item => [item.id, item]));
  return entries.map(({ item, rank }) => {
    const showRank = ranked && rank !== undefined;
    const trophy = showRank && rank >= 1 && rank <= 3 ? rank === 1 ? 'gold' : rank === 2 ? 'silver' : 'bronze' : undefined;
    return <article key={item.id} className="screen-discovery-card" aria-label={showRank ? `${rankLabel || '来源榜单'}第 ${rank} 名 ${item.title}` : undefined}>
      <DoubanCard item={{ ...(rated.get(item.id) || item), providerLabels: item.providers.map(provider => provider === 'douban' ? '豆瓣' : provider === 'hot-list' ? '榜单' : 'Bangumi') }} posterBadge={trophy ? <span className={`discovery-trophy is-${trophy}`} data-rank={rank} title={`第 ${rank} 名 · ${trophy === 'gold' ? '金' : trophy === 'silver' ? '银' : '铜'}杯`} aria-hidden="true"><Icon name="trophy" className="w-6 h-6" /></span> : undefined} onClick={() => onPick(item)} />
    </article>;
  });
}
