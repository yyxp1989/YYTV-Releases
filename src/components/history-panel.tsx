'use client';

import { useFollowingPlayback } from '@/components/following-playback';
import { useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import Link from 'next/link';
import { useWatched, WatchedCheck } from './watched-check';
import { TodayHeading, TodayTitle } from './following-today';
import { PosterDetailsButton } from './poster-details-button';
import { ConfirmDialog } from './confirm-dialog';
import { EmptyState, LoadingState } from './states';
import { Icon } from './icon';
import { SmartImage } from './smart-image';
import { useDesktopMedia } from './use-desktop-media';
import {
  db, clearAllHistory, dismissShortDramaHistory, removeHistory, undoShortDramaHistoryDismissal, upsertHistory, MAX_HISTORY,
  type HistoryEntry,
} from '@/lib/db';
import { buildWatchUrl, formatRelativeTime, formatTime } from '@/lib/utils';
import { useToast } from './toast';
import { resolveSource, useAppStore } from '@/lib/store';
import { historyEpisodeNumber, continueWatchingItems, historyKind } from '@/lib/history-catalog';
import { syncHistoryKinds } from '@/lib/history-kind-sync';
import { homeShortHistoryKey, hongguoCoverUrl, RESUME_SHORT_DRAMA_HISTORY, type HongguoCard, type HongguoHistoryEntry, type HongguoWatchingHistory } from '@/lib/hongguo';
import type { FollowKind } from '@/lib/following';
import { useAuth } from './auth';
import { type FriendWork, friendWork } from '@/lib/friends';
import { FriendShareButton } from './friends-panel';

const LABELS = { all: '全部', movie: '电影', tv: '剧集', anime: '动漫', short: '短剧', unknown: '待分类' } as const;
const VIDEO_FILTERS = ['all', 'movie', 'tv', 'anime'] as const;
const VISIBLE_LIMIT = 50;
type HistoryFilter = (typeof VIDEO_FILTERS)[number] | 'short';
type PanelRow = { kind: FollowKind; item: HistoryEntry } | { kind: 'short'; item: HongguoHistoryEntry; historyKey: string };

export function HistoryPanel({ onClose, watchedShorts, onVideoDetails, onShortDetails }: {
  onClose: () => void; watchedShorts?: HongguoCard[];
  onVideoDetails: (item: HistoryEntry, kind: FollowKind) => void;
  onShortDetails: (seriesId: string) => void;
}) {
  const { isWatched } = useWatched();
  const [expanded, setExpanded] = useState(false);
  const [allHistory, setAllHistory] = useState(false);
  const desktopMedia = useDesktopMedia();
  const { lanCategories } = useAuth();
  const snapshot = useLiveQuery(async () => {
    const [history, follows, meta] = await Promise.all([
      db.history.orderBy('timestamp').reverse().limit(MAX_HISTORY).toArray(),
      db.follows.toArray(),
      db.syncMeta.get('state'),
    ]);
    return { history, follows, meta };
  }, []);
  const { toast } = useToast();
  const [confirmClear, setConfirmClear] = useState(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<HistoryFilter>('all');
  const client = useQueryClient();
  const refreshHistory = useRef<(() => void) | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [nativeHistory, setNativeHistory] = useState<HongguoWatchingHistory>();
  const [nativeReadFailed, setNativeReadFailed] = useState(false);
  const filters: readonly HistoryFilter[] = desktopMedia ? [...VIDEO_FILTERS, 'short']
    : VIDEO_FILTERS.filter(filter => filter === 'all' || !lanCategories || lanCategories.includes(filter));

  useEffect(() => {
    if (snapshot?.history.some(row => historyKind(row) === 'unknown')) void syncHistoryKinds().catch(() => {});
  }, [snapshot?.history]);

  useEffect(() => {
    const native = window.libreTVDesktop;
    if (!desktopMedia || !native?.shortDramaHistory) return;
    let active = true;
    let request = 0;
    let debounce: ReturnType<typeof setTimeout> | undefined;
    let manual = false;
    const load = async (refresh = false) => {
      if (manual) return;
      manual = refresh;
      if (refresh) setRefreshing(true);
      const current = ++request;
      try {
        const history = await native.shortDramaHistory(refresh);
        if (active && current === request) {
          setNativeHistory(history);
          setNativeReadFailed(false);
          if (refresh) client.setQueriesData({ queryKey: homeShortHistoryKey }, history);
        }
      } catch {
        if (active && current === request) setNativeReadFailed(true);
      } finally {
        if (active && current === request && refresh) {
          manual = false;
          setRefreshing(false);
        }
      }
    };
    refreshHistory.current = () => { clearTimeout(debounce); void load(true); };
    void load();
    const stopProgress = native.onHongguoEvent(event => {
      if (event.kind !== 'progress') return;
      clearTimeout(debounce);
      debounce = setTimeout(() => void load(), 350);
    });
    const stopAccount = native.onShortDramaFollowChange(reset => {
      if (!reset) return;
      clearTimeout(debounce);
      manual = false;
      setRefreshing(false);
      setNativeHistory(undefined);
      setNativeReadFailed(false);
      void load();
    });
    return () => { active = false; refreshHistory.current = null; clearTimeout(debounce); stopProgress(); stopAccount(); };
  }, [desktopMedia, client]);

  const timeline = useMemo(() => {
    const rows: PanelRow[] = (snapshot?.history || []).map(item => ({ kind: historyKind(item, snapshot?.follows), item }));
    if (desktopMedia && snapshot) {
      const clearedAt = snapshot.meta?.clears?.history || 0;
      const dismissals = snapshot.meta?.shortDramaHistoryDismissals;
      for (const item of nativeHistory?.rows || []) {
        const historyKey = nativeHistory?.accountId ? `${nativeHistory.accountId}:${item.seriesId}` : item.seriesId;
        if (item.timestamp > Math.max(clearedAt, dismissals?.[historyKey] || 0)) rows.push({ kind: 'short', item, historyKey });
      }
    }
    return rows.filter(row => !lanCategories || row.kind !== 'unknown' && lanCategories.includes(row.kind))
      .sort((a, b) => b.item.timestamp - a.item.timestamp);
  }, [desktopMedia, snapshot, nativeHistory, lanCategories]);

  const keyword = query.trim().toLowerCase();
  const scoped = useMemo(() => {
    const rows = category === 'all' ? timeline : timeline.filter(row => row.kind === category);
    if (allHistory) return rows;
    const videos = rows.flatMap(row => row.kind === 'short' ? [] : [row.item]);
    const resume = new Set(continueWatchingItems(videos, undefined, snapshot?.follows, MAX_HISTORY));
    const completed = new Set(watchedShorts?.map(item => item.seriesId));
    return rows.filter(row => row.kind === 'short' ? !completed.has(row.item.seriesId)
      : resume.has(row.item) && !isWatched({ ...row.item, kind: row.kind }));
  }, [timeline, category, allHistory, snapshot, watchedShorts, isWatched]);
  const visible = keyword ? scoped.filter(({ item }) => item.title.toLowerCase().includes(keyword)) : scoped.slice(0, VISIBLE_LIMIT);
  const loading = !snapshot || (desktopMedia && !nativeHistory && !nativeReadFailed && (category === 'all' || category === 'short') && !visible.length);
  const clear = () => {
    setConfirmClear(false);
    void clearAllHistory().then(() => toast('观看历史已清空', 'success'), () => toast('观看历史暂时无法清空，请重试', 'error'));
  };

  return (
    <>
      <TodayHeading title="正在观看" action={expanded ? '收起' : '展开'} onClick={() => {
        setExpanded(!expanded); setCategory('all'); setQuery('');
      }}>
        {desktopMedia && (nativeHistory?.accountId || nativeReadFailed) && (
          <button type="button" className="history-refresh" aria-label="刷新红果账号观看记录" title="刷新红果账号观看记录"
            disabled={refreshing} aria-busy={refreshing} onClick={() => refreshHistory.current?.()}>
            <Icon name="refresh" className={refreshing ? 'animate-spin' : undefined} />
          </button>
        )}
        <div className="history-filters" role="group" aria-label="观看范围">
          <button type="button" aria-pressed={!allHistory} onClick={() => setAllHistory(false)}>继续观看</button>
          <button type="button" aria-pressed={allHistory} onClick={() => setAllHistory(true)}>全部历史</button>
        </div>
      </TodayHeading>
      {expanded && <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div className="history-filters" role="group" aria-label="观看历史分类">
            {filters.map(filter => (
              <button key={filter} type="button" aria-pressed={category === filter} onClick={() => setCategory(filter)}>{LABELS[filter]}</button>
            ))}
          </div>
          {timeline.length > 0 && (
            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Icon name="search" className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-faint pointer-events-none" />
                <input
                  type="text"
                  className="w-full h-9 pl-8 pr-8 rounded-lg border border-line bg-chip text-base text-content placeholder:text-faint focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent/40"
                  placeholder="搜索观看历史"
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                  aria-label="搜索观看历史"
                />
                {query && (
                  <button type="button" className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-faint hover:text-content hover:bg-hover"
                    onClick={() => setQuery('')} aria-label="清空搜索"><Icon name="close" className="w-3.5 h-3.5" /></button>
                )}
              </div>
              {allHistory && <button
                type="button"
                className="shrink-0 px-2 py-1.5 rounded-md text-sm text-faint hover:text-danger hover:bg-hover transition-colors"
                onClick={() => setConfirmClear(true)}
              >
                清空历史
              </button>}
            </div>
          )}
        </div>}
      {nativeReadFailed && (category === 'all' || category === 'short') && (
        <p className="mb-3 text-sm text-faint" role="status">暂时无法读取短剧观看记录</p>
      )}
      {loading ? (
        <LoadingState />
      ) : visible.length === 0 ? (
        !expanded ? <p className="text-sm text-muted">{allHistory ? '暂无观看记录' : '暂无正在观看的作品'}</p> : <EmptyState variant="plain" title={keyword ? `没有匹配「${query.trim()}」的观看记录` : `暂无${category === 'all' ? '' : LABELS[category]}观看记录`} />
      ) : (
        <>
          {expanded && !keyword && scoped.length > VISIBLE_LIMIT && <p className="text-sm text-faint mb-2">仅显示最近 {VISIBLE_LIMIT} 条，可搜索更早的记录</p>}
          <ul key={expanded ? 'history' : allHistory ? 'all' : 'watching'} className={expanded ? 'following-card-grid' : 'today-strip watching-strip'}
            onScroll={expanded ? undefined : event => {
              const strip = event.currentTarget;
              strip.toggleAttribute('data-browsing', strip.scrollLeft > 1);
            }}>
            {(expanded ? visible : visible.slice(0, 12)).map(row => row.kind === 'short'
              ? <ShortDramaHistoryItem key={`short:${row.historyKey}`} item={row.item} historyKey={row.historyKey}
                  onClose={onClose} onDetails={() => onShortDetails(row.item.seriesId)} />
              : <HistoryItem key={`video:${row.item.id}`} item={row.item} kind={row.kind} onClose={onClose}
                  watched={isWatched({ ...row.item, kind: row.kind })} onDetails={() => onVideoDetails(row.item, row.kind)} />)}
          </ul>
        </>
      )}

      <ConfirmDialog
        open={confirmClear}
        danger
        title="清空全部观看历史？"
        message={desktopMedia
          ? '将清空 YYTV 的观看历史和影视续播位置，并同步影视记录到网页端。短剧模块保留原记录及续播位置。此操作不可撤销。'
          : '将同步清空本机和局域网设备的影视观看历史与续播位置，此操作不可撤销。'}
        confirmLabel="清空"
        onCancel={() => setConfirmClear(false)}
        onConfirm={clear}
      />
    </>
  );
}

function HistoryItem({ item, kind, onClose, watched, onDetails }: {
  item: HistoryEntry; kind: FollowKind; onClose: () => void; watched: boolean; onDetails: () => void;
}) {
  const { start } = useFollowingPlayback();
  const customAPIs = useAppStore(s => s.customAPIs);
  const envSources = useAppStore(s => s.envSources);
  const source = resolveSource({ customAPIs, envSources }, item.sourceKey);

  const hasPercent = item.playbackPosition > 10 && item.duration > 0 && item.playbackPosition < item.duration * 0.95;
  const href = buildWatchUrl({
    sourceKey: item.sourceKey, vodId: item.vodId, index: item.episodeIndex, resume: item, title: item.title,
    sourceUrl: source?.url || item.sourceUrl, detail: source?.detail, kind, year: item.year,
  });

  return <HistoryCard
    title={item.title}
    kind={kind}
    pic={item.pic}
    episode={item.totalEpisodes > 1 ? `第 ${historyEpisodeNumber(item)}/${item.totalEpisodes} 集` : ''}
    position={hasPercent ? item.playbackPosition : 0}
    percent={hasPercent ? Math.round(item.playbackPosition / item.duration * 100) : 0}
    timestamp={item.timestamp}
    work={friendWork({ ...item, kind, cover: item.pic })}
    watched={watched}
    onDetails={onDetails}
    onShare={onClose}
    href={href}
    onNavigate={() => start('/watch')}
    onClick={() => { void upsertHistory({ ...item, timestamp: Date.now() }).catch(() => {}); }}
    remove={async () => {
      await removeHistory(item.sourceKey, item.vodId);
      return () => upsertHistory(item);
    }}
  />;
}

function ShortDramaHistoryItem({ item, historyKey, onClose, onDetails }: {
  item: HongguoHistoryEntry; historyKey: string; onClose: () => void; onDetails: () => void;
}) {
  const { start } = useFollowingPlayback();
  return <HistoryCard
    title={item.title}
    kind="short"
    pic={hongguoCoverUrl(item.cover)}
    episode={item.episode > 0 ? `第 ${item.episode} 集` : ''}
    position={item.seconds}
    timestamp={item.timestamp}
    work={friendWork({ ...item, kind: 'short' })}
    onDetails={onDetails}
    onShare={onClose}
    href={`/short-drama?resume=${encodeURIComponent(item.seriesId)}`}
    onNavigate={event => {
      start('/short-drama');
      if (location.pathname === '/short-drama' && !window.dispatchEvent(new CustomEvent(RESUME_SHORT_DRAMA_HISTORY, {
        detail: item.seriesId, cancelable: true,
      }))) event.preventDefault();
    }}
    remove={async () => {
      const through = await dismissShortDramaHistory(historyKey, item.timestamp);
      return () => undoShortDramaHistoryDismissal(historyKey, through);
    }}
  />;
}

function HistoryCard({ title, kind, pic, episode, position, percent = 0, timestamp, href, onClick, onNavigate, remove, work, onShare, onDetails, watched = false }: {
  title: string;
  kind: FollowKind | 'short';
  pic?: string;
  episode: string;
  position: number;
  percent?: number;
  timestamp: number;
  href: string;
  onClick?: ComponentProps<typeof Link>['onClick'];
  onNavigate?: ComponentProps<typeof Link>['onNavigate'];
  remove: () => Promise<() => Promise<void>>;
  work?: FriendWork;
  watched?: boolean;
  onShare: () => void;
  onDetails: () => void;
}) {
  const imageProxyMode = useAppStore(s => s.imageProxyMode);
  const customImageProxy = useAppStore(s => s.customImageProxy);
  const { toast } = useToast();
  const [failedImage, setFailedImage] = useState<string>();

  const removeWithUndo = async () => {
    try {
      const undo = await remove();
      toast('已删除该记录', 'info', { action: {
        label: '撤销',
        onClick: () => { void undo().then(() => toast('已恢复', 'success'), () => toast('暂时无法恢复记录', 'error')); },
      } });
    } catch {
      toast('暂时无法删除记录，请重试', 'error');
    }
  };

  return (
    <li className="following-card">
      <div className="following-art">
        <Link href={href} onClick={onClick} onNavigate={onNavigate} prefetch={false} className="following-card-cover" aria-label={`继续观看《${title}》${watched ? '，已看完' : ''}`}>
          {pic && pic !== failedImage ? (
            <SmartImage url={pic} mode={kind === 'short' ? 'direct' : imageProxyMode} customProxy={customImageProxy}
              alt="" className="poster-image" onExhausted={() => setFailedImage(pic)} />
          ) : <Icon name="play" className="w-7 h-7" />}
          {watched && <WatchedCheck />}
          <span className="absolute top-2 left-2 rounded bg-black/65 px-2 py-1 text-xs text-white">{LABELS[kind]}</span>
        </Link>
        <PosterDetailsButton className="following-detail-button" title={title} onClick={onDetails} />
        <div className="following-card-actions">
          <button type="button" className="mr-auto" aria-label={`删除《${title}》的记录`} title="删除记录（可撤销）" onClick={() => void removeWithUndo()}>
            <Icon name="close" />
          </button>
          <FriendShareButton compact beforeOpen={onShare} draft={work && { work, status: 'watching' }} />
        </div>
        {percent > 0 && <div className="following-progress"><span style={{width: percent + '%'}} /></div>}
      </div>
      <div className="following-card-copy">
        <TodayTitle as="h2" title={title} />
        <p className="following-meta">{[episode, position > 0 ? formatTime(position) : '', !episode || !position ? formatRelativeTime(timestamp) : ''].filter(Boolean).join(' · ')}</p>
      </div>
    </li>
  );
}
