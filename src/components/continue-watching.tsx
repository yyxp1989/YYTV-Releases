'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { type HistoryEntry, db, dismissContinueWatching, undoContinueWatchingDismissal, MAX_HISTORY } from '@/lib/db';
import { resolveSource, useAppStore } from '@/lib/store';
import { buildWatchUrl, formatTime } from '@/lib/utils';
import { historyEpisodeNumber, continueWatchingItems, historyKind } from '@/lib/history-catalog';
import { syncHistoryKinds } from '@/lib/history-kind-sync';
import type { RecommendKind } from '@/lib/recommend-catalog';
import { useAuth } from './auth';
import { MediaShelf } from './media-shelf';
import { SmartImage } from './smart-image';
import { PlayMark } from './catalog-hero';
import { Icon } from './icon';
import { useToast } from './toast';
import { useWatched, WatchedCheck } from './watched-check';
import { FriendShareButton } from './friends-panel';
import { friendWork } from '@/lib/friends';

export function ContinueWatching({ kind }: { kind?: RecommendKind }) {
  const rows = useLiveQuery(() => db.history.orderBy('timestamp').reverse().limit(MAX_HISTORY).toArray(), []);
  const { isWatched } = useWatched();
  const follows = useLiveQuery(() => db.follows.toArray(), []);
  const { verified, lanCategories } = useAuth();
  const { toast } = useToast();
  const [removing, setRemoving] = useState<string | null>(null);
  const mode = useAppStore((s) => s.imageProxyMode), customProxy = useAppStore((s) => s.customImageProxy);
  const customAPIs = useAppStore((s) => s.customAPIs), envSources = useAppStore((s) => s.envSources);
  useEffect(() => {
    if (verified && rows?.some((row) => historyKind(row) === 'unknown')) void syncHistoryKinds().catch(() => {});
  }, [verified, rows, follows, customAPIs, envSources]);
  const allowed = lanCategories ? (rows || []).filter(row => {
    const category = historyKind(row, follows);
    return category !== 'unknown' && lanCategories.includes(category);
  }) : rows || [];
  const history = continueWatchingItems(allowed, kind, follows);
  const dismiss = async (item: HistoryEntry) => {
    const { title } = item;
    if (removing) return;
    setRemoving(title);
    try {
      const dismissed = await dismissContinueWatching(item);
      toast(`已从继续观看移除《${title}》`, 'info', {
        action: {
          label: '撤销',
          onClick: () => {
            void undoContinueWatchingDismissal(dismissed)
              .then(() => toast('已恢复到继续观看', 'success'))
              .catch(() => toast('恢复失败，请重试', 'error'));
          },
        },
      });
    } catch {
      toast('移除失败，请重试', 'error');
    } finally {
      setRemoving(null);
    }
  };
  if (!history?.length) return null;
  return <div className="continue-watching"><MediaShelf title="继续观看">{history.map((item) => {
    const source = resolveSource({ customAPIs, envSources }, item.sourceKey);
    const kind = historyKind(item, follows);
    const watched = isWatched({ ...item, kind });
    const work = friendWork({ ...item, kind, cover: item.pic });
    return <article key={item.id} className="resume-item"><Link href={buildWatchUrl({ sourceKey: item.sourceKey, sourceUrl: source?.url || item.sourceUrl, detail: source?.detail, vodId: item.vodId, title: item.title, index: item.episodeIndex, resume: item, kind, year: item.year })} className="resume-card" aria-label={`继续观看 ${item.title}，第 ${historyEpisodeNumber(item)} 集，${formatTime(item.playbackPosition)}${watched ? '，已看完' : ''}`}>
    <div className="resume-art">{item.pic && <SmartImage url={item.pic} mode={mode} customProxy={customProxy} alt="" className="resume-poster" />}{watched && <WatchedCheck />}<span className="resume-play"><PlayMark /></span><span className="resume-title">{item.title}</span></div>
    <div className="resume-progress" role="progressbar" aria-label={`${item.title}播放进度`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(item.duration > 0 ? Math.min(100, item.playbackPosition / item.duration * 100) : 0)}><span style={{ width: `${item.duration > 0 ? Math.min(100, item.playbackPosition / item.duration * 100) : 0}%` }} /></div>
    <p>{item.totalEpisodes > 1 ? `第 ${historyEpisodeNumber(item)} 集 · ` : ''}{formatTime(item.playbackPosition)}{item.duration > 0 ? ` / ${formatTime(item.duration)}` : ''}</p>
  </Link><FriendShareButton compact className="resume-dismiss resume-share" draft={work && { work, status: 'watching' }} />
  <button type="button" className="resume-dismiss" aria-label={`从继续观看移除《${item.title}》`} title="从继续观看移除（保留历史和进度，可撤销）" disabled={removing === item.title} onClick={() => void dismiss(item)}><Icon name="close" className="w-4 h-4" /></button></article>; })}</MediaShelf></div>;
}
