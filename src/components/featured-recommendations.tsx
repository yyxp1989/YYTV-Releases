'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { api } from '@/lib/client-api';
import { RECOMMEND_CATEGORIES, type RecommendKind, type RecommendItem } from '@/lib/recommend-catalog';
import { db, MAX_HISTORY, updateShared } from '@/lib/db';
import { buildWatchUrl, formatTime } from '@/lib/utils';
import { resolveSource, useAppStore } from '@/lib/store';
import { followNames } from '@/lib/following';
import { historyEpisodeNumber, historyKind, knownMediaKind } from '@/lib/history-catalog';
import { syncHistoryKinds } from '@/lib/history-kind-sync';
import { homeActivities, matchesActivity, type HomeActivity } from '@/lib/home-activity';
import { requestShowFollowing } from '@/lib/following-events';
import { homeShortHistoryKey as historyKey, hongguoCoverUrl } from '@/lib/hongguo';
import { refreshShortDramaFollows, useShortDramaFollows, useShortDramaSerials } from '@/lib/short-drama-follows';
import { shortDramaWatchedKey } from './friends/achievement-queries';
import { useDesktopMedia } from './use-desktop-media';
import { useAuth } from './auth';
import { SmartImage } from './smart-image';
import { useWatched, WatchedCheck } from './watched-check';
import { Icon } from './icon';
import styles from './home-rows.module.css';

const staleTime = 300_000;

function useHomeHistory(enabled: boolean) {
  const client = useQueryClient();
  const history = useQuery({
    queryKey: historyKey, queryFn: () => window.libreTVDesktop!.shortDramaHistory(),
    enabled, retry: false, gcTime: 0,
  });
  useEffect(() => {
    const desktop = window.libreTVDesktop;
    if (!enabled || !desktop) return;
    let timer: ReturnType<typeof setTimeout>;
    const progress = desktop.onHongguoEvent(event => {
      if (event.kind !== 'progress' && event.kind !== 'completed') return;
      clearTimeout(timer);
      timer = setTimeout(() => void client.invalidateQueries({ queryKey: historyKey }), 350);
    });
    const account = desktop.onShortDramaFollowChange(reset => {
      if (reset) void client.resetQueries({ queryKey: historyKey });
    });
    return () => { clearTimeout(timer); progress(); account(); };
  }, [client, enabled]);
  return history;
}

function Rail({ title, browse, children }: { title: string; browse: () => void; children: ReactNode }) {
  const rail = useRef<HTMLDivElement>(null);
  const drag = useRef<{ start: number; left: number; moved: boolean } | null>(null);
  const [edges, setEdges] = useState([false, false]);
  // Scroll snap follows the old first card when late history is prepended.
  // Keep the start visible until the viewer scrolls away from it.
  const atStart = useRef(true);
  useLayoutEffect(() => {
    const el = rail.current;
    if (el && atStart.current && !drag.current?.moved && el.scrollLeft > 1) el.scrollLeft = 0;
  }, [children]);
  useEffect(() => {
    const el = rail.current!;
    const measure = () => {
      const left = el.scrollLeft > 1, right = el.scrollWidth - el.clientWidth - el.scrollLeft > 1;
      atStart.current = !left;
      setEdges(old => old[0] === left && old[1] === right ? old : [left, right]);
    };
    const size = new ResizeObserver(measure), items = new MutationObserver(measure);
    size.observe(el); items.observe(el, { childList: true }); el.addEventListener('scroll', measure);
    measure();
    return () => { size.disconnect(); items.disconnect(); el.removeEventListener('scroll', measure); };
  }, []);
  const move = (direction: number) => {
    const el = rail.current!;
    el.scrollBy({ left: direction * el.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  return <section className={styles.band} aria-label={title}>
    <div className={styles.label}>
      <button type="button" onClick={browse}>{title}</button>
      {(edges[0] || edges[1]) && <div className={styles.arrows}>
        <button type="button" disabled={!edges[0]} aria-label={'向左浏览'+title} onClick={() => move(-1)}><Icon name="chevronLeft" /></button>
        <button type="button" disabled={!edges[1]} aria-label={'向右浏览'+title} onClick={() => move(1)}><Icon name="chevronRight" /></button>
      </div>}
    </div>
    <div className={styles.rail} ref={rail} onDragStart={e => e.preventDefault()}
      onPointerDown={e => {
        drag.current = e.button === 0 && e.pointerType === 'mouse' ? { start: e.clientX, left: e.currentTarget.scrollLeft, moved: false } : null;
      }}
      onPointerMove={e => {
        const d = drag.current;
        if (!d || !(e.buttons & 1)) return;
        const distance = e.clientX - d.start;
        if (!d.moved && Math.abs(distance) < 6) return;
        if (!d.moved) {
          d.moved = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          e.currentTarget.style.scrollSnapType = 'none';
        }
        e.currentTarget.scrollLeft = d.left - distance;
      }}
      onLostPointerCapture={e => { e.currentTarget.style.scrollSnapType = ''; drag.current = null; }}
      onClickCapture={e => { if (drag.current?.moved && e.detail) e.stopPropagation(); }}>
      {children}
    </div>
  </section>;
}

function Cover({ title, cover, short, watched, badge, percent, note, open }: {
  title: string; cover?: string; short?: boolean; watched?: boolean; badge?: string; percent?: number; note?: string; open: () => void;
}) {
  const mode = useAppStore(s => s.imageProxyMode), proxy = useAppStore(s => s.customImageProxy);
  const [failed, setFailed] = useState('');
  const src = cover && short ? hongguoCoverUrl(cover) : cover;
  return <button type="button" className={styles.cover} onClick={open} aria-label={[title, badge, note, watched && '已看完'].filter(Boolean).join('，')}>
    {src && failed !== src ? <SmartImage url={src} mode={short ? 'direct' : mode} customProxy={proxy} alt="" onExhausted={() => setFailed(src)} /> : title}
    {watched && <WatchedCheck />}
    {badge && <span className={styles.badge}>{badge}</span>}
    <span className={styles.caption}>{title}{note && <span>{note}</span>}</span>
    {!!percent && <span className={styles.progress}><span style={{width: Math.min(100, percent)+'%'}} /></span>}
  </button>;
}

function Retry({ retry }: { retry: () => void }) {
  return <button type="button" className="text-muted text-sm" onClick={retry}>暂时无法加载，点击重试</button>;
}

export function FeaturedRecommendations({ onPick, onBrowse }: { onPick: (title: string, item?: RecommendItem) => void; onBrowse: (kind: RecommendKind) => void }) {
  const { lanCategories, checked, verified } = useAuth();
  const desktop = useDesktopMedia() && checked && !lanCategories;
  const router = useRouter();
  const { isWatched } = useWatched();
  const snapshot = useLiveQuery(async () => {
    const [history, follows, meta] = await Promise.all([
      db.history.orderBy('timestamp').reverse().limit(MAX_HISTORY).toArray(), db.follows.toArray(), db.syncMeta.get('state'),
    ]);
    return { history, follows, meta };
  }, []);
  useEffect(() => {
    if (verified && snapshot?.history.some(row => historyKind(row) === 'unknown')) void syncHistoryKinds().catch(() => {});
  }, [verified, snapshot]);
  const visible = RECOMMEND_CATEGORIES.filter(({ id }) => !lanCategories || lanCategories.includes(id));
  const queries = useQueries({ queries: visible.map(({ id }) => ({
    enabled: checked, queryKey: ['featured-recommendations', id],
    queryFn: ({ signal }: { signal: AbortSignal }) => api.featuredRecommendations(id, signal),
    staleTime, refetchInterval: staleTime,
  })) });
  const shorts = useHomeHistory(desktop);
  const completed = useQuery({ queryKey: shortDramaWatchedKey, enabled: desktop, staleTime: 60_000, retry: false,
    queryFn: () => window.libreTVDesktop!.shortDramaWatched() });
  const serials = useShortDramaSerials();
  const reservations = useShortDramaFollows();
  const hot = useQuery({ queryKey: ['home-short-hot'], enabled: desktop, staleTime, retry: false,
    queryFn: () => window.libreTVDesktop!.homeShortHot() });
  const watch = snapshot && checked ? homeActivities({ ...snapshot, allowed: lanCategories, watched: isWatched,
    shorts: shorts.data, completed: desktop ? completed.data : undefined, reservations, serials: serials.data }) : [];
  const shortIds = new Set(watch.flatMap(row => row.kind === 'short' ? [row.seriesId] : []));
  const done = new Set(completed.data?.map(row => row.seriesId));
  const recommendations = [...new Map(hot.data?.filter(item => !shortIds.has(item.seriesId)).map(item => [item.seriesId, item])).values()];
  const openActivity = (row: HomeActivity) => {
    if (row.kind === 'short') {
      if (row.reservation) void refreshShortDramaFollows(false, row.reservation).catch(() => {});
      if (row.serial) void window.libreTVDesktop!.shortDramaSerials('seen', row.serial.id).catch(() => {});
      router.push('/short-drama?' + (row.resume ? 'resume' : 'detail') + '=' + encodeURIComponent(row.seriesId));
      return;
    }
    const { video, follow } = row;
    if (follow) void updateShared('follows', follow.id, { newUpdate: false });
    if (video) {
      const source = resolveSource(useAppStore.getState(), video.sourceKey);
      router.push(buildWatchUrl({ sourceKey: video.sourceKey, sourceUrl: source?.url || video.sourceUrl, detail: source?.detail,
        vodId: video.vodId, title: video.title, index: video.episodeIndex, resume: video, kind: row.kind, year: video.year }));
    } else if (follow) onPick(follow.title, { ...follow, titleAliases: followNames(follow).slice(1), cover: follow.cover || '', kind: knownMediaKind(row.kind) || 'movie', providers: [], regions: [], genres: [] });
  };
  if (!visible.length && !desktop) return null;
  return <section id="recommend-catalog-panel" className={styles.home} aria-label="首页推荐">
    <Rail title="追看动态" browse={() => requestShowFollowing({ category: 'history' })}>
      {watch.map(row => {
        const video = row.kind !== 'short' ? row.video : undefined;
        const episode = row.kind === 'short' ? row.resume?.episode : video && video.totalEpisodes > 1 ? historyEpisodeNumber(video) : undefined;
        const seconds = row.kind === 'short' ? row.resume?.seconds : video?.playbackPosition;
        const note = [episode && '第 '+episode+' 集', seconds && formatTime(seconds)].filter(Boolean).join(' · ');
        return <Cover key={row.key} title={row.title} cover={row.cover} badge={row.badge} short={row.kind === 'short'}
          percent={video && video.duration > 0 ? video.playbackPosition / video.duration * 100 : undefined}
          note={note} open={() => openActivity(row)} />;
      })}
      {desktop && (shorts.isError || completed.isError) ? <Retry retry={() => { void shorts.refetch(); void completed.refetch(); }} /> :
        !watch.length && <span className="text-muted text-sm">{!snapshot || (desktop && (shorts.isPending || completed.isPending)) ? '加载中…' : '暂无追看动态'}</span>}
    </Rail>
    {visible.map(({ id, label }, index) => {
      const query = queries[index], items = query.data?.items.filter(item => !matchesActivity(watch, item)) || [];
      return <Rail key={id} title={label} browse={() => onBrowse(id)}>
        {items.map(item => <Cover key={item.id} title={item.title} cover={item.cover} watched={isWatched(item)} open={() => onPick(item.title, item)} />)}
        {!items.length && (query.isError ? <Retry retry={() => void query.refetch()} /> : <span className="text-muted text-sm">{query.isPending ? '加载中…' : '暂无更多推荐'}</span>)}
      </Rail>;
    })}
    {desktop && <Rail title="短剧" browse={() => router.push('/short-drama')}>
      {recommendations.map(item => <Cover key={item.seriesId} title={item.title} cover={item.cover} short watched={done.has(item.seriesId)}
        open={() => router.push('/short-drama?detail='+encodeURIComponent(item.seriesId))} />)}
      {!recommendations.length && (hot.isError ? <Retry retry={() => void hot.refetch()} /> : <span className="text-muted text-sm">{hot.isPending ? '加载中…' : '暂无更多推荐'}</span>)}
    </Rail>}
  </section>;
}
