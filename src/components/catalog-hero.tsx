'use client';

import { useCallback, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAppStore } from '@/lib/store';
import type { RecommendItem } from '@/lib/recommend-catalog';
import { SmartImage } from './smart-image';
import { FollowButton } from './follow-button';
import { HeroCarousel } from './hero-carousel';
import { animeRegion, drawAnimeDeck, recentAnime } from '@/lib/anime-recommendations';
import { useHeroDeck } from './use-hero-deck';

export function PlayMark({ className = '' }: { className?: string }) {
  return <svg className={className} width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M7 3.8c0-.8.9-1.3 1.6-.9l12 8.2c.6.4.6 1.4 0 1.8l-12 8.2c-.7.4-1.6-.1-1.6-.9Z" /></svg>;
}

const LOADING_TEXT = '正在加载中';

export function CatalogHero({ items, onPick, label = 'YYTV 精选', scope = 'featured', loading = false, priorityYear = '', balanceAnime = false }: {
  items: RecommendItem[]; onPick: (title: string, item?: RecommendItem) => void; label?: string; scope?: string; loading?: boolean; priorityYear?: string; balanceAnime?: boolean;
}) {
  const storageKey = balanceAnime ? 'yytv-catalog-hero-anime-v2' : scope === 'featured' ? 'yytv-featured-hero-deck-v1'
    : priorityYear ? `yytv-catalog-hero-${scope}-v2-${priorityYear}` : `yytv-catalog-hero-${scope}-v1`;
  const fromPriorityYear = useCallback((item: RecommendItem) => item.year === priorityYear, [priorityYear]);
  const hero = useHeroDeck(loading ? [] : items, storageKey, item => balanceAnime ? animeRegion(item) : item.kind, balanceAnime ? recentAnime : priorityYear ? fromPriorityYear : undefined, balanceAnime ? drawAnimeDeck : undefined);
  if (loading || items.length > 0 && !hero.items.length) return <div className="hero-skeleton" role="status">{LOADING_TEXT}</div>;
  return <HeroCarousel items={hero.items} allowSingleCycle={!!priorityYear && hero.canAdvance} title={item => item.title} label="精选推荐轮播，左右滑动或点击画面切换" onCycle={hero.advance}>{item => <HeroSlide key={item.cover} item={item} onPick={onPick} label={label} />}</HeroCarousel>;
}

function HeroSlide({ item, onPick, label }: { item: RecommendItem; onPick: (title: string, item?: RecommendItem) => void; label: string }) {
  const mode = useAppStore((s) => s.imageProxyMode), customProxy = useAppStore((s) => s.customImageProxy);
  const [failedBackdrop, setFailedBackdrop] = useState(''), [posterFailed, setPosterFailed] = useState(false), [loadedBackdrop, setLoadedBackdrop] = useState('');
  const [loadedPoster, setLoadedPoster] = useState('');
  const artwork = useQuery({ queryKey: ['recommend-backdrop', item.doubanId], enabled: !!item.doubanId, staleTime: 86400000, retry: false,
    queryFn: async ({ signal }) => { const response = await fetch(`/api/recommend/artwork?id=${item.doubanId}`, { signal }); if (!response.ok) throw new Error('Artwork unavailable'); return response.json() as Promise<{ url?: string }>; },
  });
  const backdrop = artwork.data?.url !== failedBackdrop ? artwork.data?.url : undefined;
  const backdropLoaded = !!backdrop && backdrop === loadedBackdrop;
  const showPoster = !backdropLoaded && !posterFailed && !!item.cover;
  const artworkLoading = !backdropLoaded && !loadedPoster && (showPoster || !!backdrop || artwork.isFetching);
  return <section className={`catalog-hero ${backdrop && backdropLoaded ? 'has-backdrop' : 'poster-backdrop'}`} aria-label="精选推荐">
    <div className="hero-art" aria-hidden="true">
      {showPoster && <>
        {loadedPoster && <div className="hero-poster-wash" style={{ backgroundImage: `url(${JSON.stringify(loadedPoster)})` }} />}
        <SmartImage url={item.cover} mode={mode} customProxy={customProxy} alt="" loading="eager" className="hero-poster-image"
          onLoad={setLoadedPoster} onExhausted={() => setPosterFailed(true)} />
      </>}
      {!backdropLoaded && !showPoster && !artworkLoading && <div className="hero-art-empty">YY<span>TV</span></div>}
      {backdrop && <SmartImage key={backdrop} url={backdrop} mode={mode} customProxy={customProxy} alt="" loading="eager" className={`hero-backdrop-image ${backdropLoaded ? 'is-loaded' : ''}`} onLoad={() => setLoadedBackdrop(backdrop)} onExhausted={() => setFailedBackdrop(backdrop)} />}
    </div>
    <div className="hero-shade" />
    {artworkLoading && <span className="hero-art-status" role="status">{LOADING_TEXT}</span>}
    <div className="hero-copy"><p className="hero-eyebrow">{label} <span>·</span> {item.kind === 'movie' ? '电影' : item.kind === 'tv' ? '剧集' : '动漫'}</p><h1 title={item.title}>{item.title}</h1>
      <p className="hero-meta">{[item.year, item.regions.slice(0, 2).join(' / '), item.genres.slice(0, 3).join(' · ')].filter(Boolean).join(' · ')}</p>
      <p className="hero-ratings"><span>豆瓣 <strong>{item.doubanRating?.toFixed(1) || '—'}</strong></span><span>IMDb <strong>{item.imdbRating?.toFixed(1) || '—'}</strong></span>{item.bangumiRating !== undefined && <span>Bangumi <strong>{item.bangumiRating.toFixed(1)}</strong></span>}</p>
      <div className="hero-actions"><button type="button" className="cinema-play" onClick={() => onPick(item.title, item)}><PlayMark />选集播放</button><button type="button" className="cinema-details" onClick={() => onPick(item.title, item)}><span aria-hidden>ⓘ</span>详情</button><FollowButton item={item} /></div>
    </div>
  </section>;
}
