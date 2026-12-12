'use client';

import { useEffect, useMemo, useState, type ComponentProps } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import Link from 'next/link';
import { Drawer } from './drawer';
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
import { historyKind } from '@/lib/history-catalog';
import { syncHistoryKinds } from '@/lib/history-kind-sync';
import { hongguoCoverUrl, RESUME_SHORT_DRAMA_HISTORY, type HongguoHistoryEntry } from '@/lib/hongguo';
import type { FollowKind } from '@/lib/following';
import { useAuth } from './auth';

const LABELS = { all: '全部', movie: '电影', tv: '剧集', anime: '动漫', short: '短剧', unknown: '待分类' } as const;
const VIDEO_FILTERS = ['all', 'movie', 'tv', 'anime'] as const;
const VISIBLE_LIMIT = 50;
type HistoryFilter = (typeof VIDEO_FILTERS)[number] | 'short';
type PanelRow = { kind: FollowKind; item: HistoryEntry } | { kind: 'short'; item: HongguoHistoryEntry };

export function HistoryPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const desktopMedia = useDesktopMedia();
  const { lanCategories } = useAuth();
  const snapshot = useLiveQuery(async () => {
    if (!open) return undefined;
    const [history, follows, meta] = await Promise.all([
      db.history.orderBy('timestamp').reverse().limit(MAX_HISTORY).toArray(),
      db.follows.toArray(),
      db.syncMeta.get('state'),
    ]);
    return { history, follows, meta };
  }, [open]);
  const { toast } = useToast();
  const [confirmClear, setConfirmClear] = useState(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<HistoryFilter>('all');
  const [nativeRows, setNativeRows] = useState<HongguoHistoryEntry[]>();
  const [nativeReadFailed, setNativeReadFailed] = useState(false);
  const filters: readonly HistoryFilter[] = desktopMedia ? [...VIDEO_FILTERS, 'short']
    : VIDEO_FILTERS.filter(filter => filter === 'all' || !lanCategories || lanCategories.includes(filter));

  useEffect(() => {
    if (!open) {
      setQuery('');
      setCategory('all');
      setConfirmClear(false);
    }
  }, [open]);

  useEffect(() => {
    if (open && snapshot?.history.some(row => historyKind(row) === 'unknown')) void syncHistoryKinds().catch(() => {});
  }, [open, snapshot?.history]);

  useEffect(() => {
    const native = window.libreTVDesktop;
    if (!open || !desktopMedia || !native?.shortDramaHistory) return;
    let active = true;
    let request = 0;
    const load = async () => {
      const current = ++request;
      try {
        const rows = await native.shortDramaHistory();
        if (active && current === request) {
          setNativeRows(rows);
          setNativeReadFailed(false);
        }
      } catch {
        if (active && current === request) setNativeReadFailed(true);
      }
    };
    void load();
    const stop = native.onHongguoEvent(event => { if (event.kind === 'progress') void load(); });
    return () => { active = false; stop(); };
  }, [open, desktopMedia]);

  const timeline = useMemo(() => {
    const rows: PanelRow[] = (snapshot?.history || []).map(item => ({ kind: historyKind(item, snapshot?.follows), item }));
    if (desktopMedia && snapshot) {
      const clearedAt = snapshot.meta?.clears?.history || 0;
      const dismissals = snapshot.meta?.shortDramaHistoryDismissals;
      for (const item of nativeRows || []) {
        if (item.timestamp > Math.max(clearedAt, dismissals?.[item.seriesId] || 0)) rows.push({ kind: 'short', item });
      }
    }
    return rows.filter(row => !lanCategories || row.kind !== 'unknown' && lanCategories.includes(row.kind))
      .sort((a, b) => b.item.timestamp - a.item.timestamp);
  }, [desktopMedia, snapshot, nativeRows, lanCategories]);

  const keyword = query.trim().toLowerCase();
  const scoped = category === 'all' ? timeline : timeline.filter(row => row.kind === category);
  const visible = keyword ? scoped.filter(({ item }) => item.title.toLowerCase().includes(keyword)) : scoped.slice(0, VISIBLE_LIMIT);
  const loading = !snapshot || (desktopMedia && !nativeRows && !nativeReadFailed && (category === 'all' || category === 'short') && !visible.length);
  const clear = () => {
    setConfirmClear(false);
    void clearAllHistory().then(() => toast('观看历史已清空', 'success'), () => toast('观看历史暂时无法清空，请重试', 'error'));
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="观看历史"
      width="max-w-lg"
      resetScrollKey={category}
      subheader={
        <div className="space-y-3">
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
              <button
                type="button"
                className="shrink-0 px-2 py-1.5 rounded-md text-sm text-faint hover:text-danger hover:bg-hover transition-colors"
                onClick={() => setConfirmClear(true)}
              >
                清空历史
              </button>
            </div>
          )}
        </div>
      }
    >
      {nativeReadFailed && (category === 'all' || category === 'short') && (
        <p className="mb-3 text-sm text-faint" role="status">暂时无法读取短剧观看记录</p>
      )}
      {loading ? (
        <LoadingState />
      ) : visible.length === 0 ? (
        <EmptyState variant="plain" title={keyword ? `没有匹配「${query.trim()}」的观看记录` : `暂无${category === 'all' ? '' : LABELS[category]}观看记录`} />
      ) : (
        <>
          {!keyword && scoped.length > VISIBLE_LIMIT && <p className="text-sm text-faint mb-2">仅显示最近 {VISIBLE_LIMIT} 条，可搜索更早的记录</p>}
          <ul className="space-y-2">
            {visible.map(row => row.kind === 'short'
              ? <ShortDramaHistoryItem key={`short:${row.item.seriesId}`} item={row.item} onClose={onClose} />
              : <HistoryItem key={`video:${row.item.id}`} item={row.item} kind={row.kind} />)}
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
    </Drawer>
  );
}

function HistoryItem({ item, kind }: { item: HistoryEntry; kind: FollowKind }) {
  const customAPIs = useAppStore(s => s.customAPIs);
  const envSources = useAppStore(s => s.envSources);
  const source = resolveSource({ customAPIs, envSources }, item.sourceKey);

  const hasPercent = item.playbackPosition > 10 && item.duration > 0 && item.playbackPosition < item.duration * 0.95;
  const href = buildWatchUrl({
    sourceKey: item.sourceKey, vodId: item.vodId, index: item.episodeIndex, title: item.title,
    sourceUrl: source?.url || item.sourceUrl, detail: source?.detail, kind, year: item.year,
  });

  return <HistoryCard
    title={item.title}
    kind={kind}
    pic={item.pic}
    episode={item.totalEpisodes > 0 ? `第 ${item.episodeIndex + 1}/${item.totalEpisodes} 集` : ''}
    position={hasPercent ? item.playbackPosition : 0}
    percent={hasPercent ? Math.round(item.playbackPosition / item.duration * 100) : 0}
    timestamp={item.timestamp}
    href={href}
    onClick={() => { void upsertHistory({ ...item, timestamp: Date.now() }).catch(() => {}); }}
    remove={async () => {
      await removeHistory(item.sourceKey, item.vodId);
      return () => upsertHistory(item);
    }}
  />;
}

function ShortDramaHistoryItem({ item, onClose }: { item: HongguoHistoryEntry; onClose: () => void }) {
  return <HistoryCard
    title={item.title}
    kind="short"
    pic={hongguoCoverUrl(item.cover)}
    episode={`第 ${item.episode} 集`}
    position={item.seconds}
    timestamp={item.timestamp}
    href={`/short-drama?resume=${encodeURIComponent(item.seriesId)}`}
    onNavigate={event => {
      onClose();
      if (location.pathname === '/short-drama' && !window.dispatchEvent(new CustomEvent(RESUME_SHORT_DRAMA_HISTORY, {
        detail: item.seriesId, cancelable: true,
      }))) event.preventDefault();
    }}
    remove={async () => {
      const through = await dismissShortDramaHistory(item.seriesId, item.timestamp);
      return () => undoShortDramaHistoryDismissal(item.seriesId, through);
    }}
  />;
}

function HistoryCard({ title, kind, pic, episode, position, percent = 0, timestamp, href, onClick, onNavigate, remove }: {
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
    <li className="relative group">
      <Link href={href} onClick={onClick} onNavigate={onNavigate} className="block bg-card hover:bg-hover rounded-lg p-3 pr-10 transition-colors">
        <div className="flex items-center gap-3">
          {pic && pic !== failedImage ? (
            <SmartImage url={pic} mode={kind === 'short' ? 'direct' : imageProxyMode} customProxy={customImageProxy}
              alt="" className="w-10 h-14 object-cover rounded bg-chip shrink-0" onExhausted={() => setFailedImage(pic)} />
          ) : (
            <div className="w-10 h-14 rounded bg-chip flex items-center justify-center shrink-0"><Icon name="play" className="w-4 h-4 text-faint" /></div>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-base font-medium text-content truncate" title={title}>{title}</span>
              <span className="history-kind-tag">{LABELS[kind]}</span>
            </div>
            <div className="text-sm text-faint mt-0.5 flex items-center gap-1.5 flex-wrap">
              {[episode, position > 0 ? formatTime(position) : '', formatRelativeTime(timestamp)].filter(Boolean).join(' · ')}
            </div>
            {percent > 0 && (
              <div className="mt-1.5 h-1 bg-hover rounded-full overflow-hidden">
                <div className="h-full bg-accent" style={{ width: `${percent}%` }} />
              </div>
            )}
          </div>
        </div>
      </Link>
      <button
        type="button"
        className="absolute right-2 top-2 p-2 rounded-full text-faint hover:text-danger opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
        aria-label={`删除《${title}》的记录`}
        title="删除记录（可撤销）"
        onClick={() => void removeWithUndo()}
      >
        <Icon name="close" className="w-4 h-4" />
      </button>
    </li>
  );
}
