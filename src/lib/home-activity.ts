import type { HistoryEntry } from './db';
import { followCategory, followMatches, followProgressLookup, type FollowEntry, type FollowKind } from './following';
import { continueWatchingItems, historyKind } from './history-catalog';
import type { HongguoCard, HongguoHistoryEntry, HongguoReservations, HongguoSerial, HongguoWatchingHistory } from './hongguo';
import type { ManualWatchIdentity } from './manual-watched';
import type { SyncMeta } from './user-sync-model';

export type HomeActivity = {
  key: string; title: string; cover?: string; time: number; badge?: string;
} & (
  | { kind: FollowKind; video?: HistoryEntry; follow?: FollowEntry }
  | { kind: 'short'; seriesId: string; resume?: HongguoHistoryEntry; serial?: HongguoSerial; reservation?: string }
);

interface Inputs {
  history: HistoryEntry[]; follows: FollowEntry[]; meta?: SyncMeta;
  allowed?: readonly string[]; watched: (item: ManualWatchIdentity) => boolean;
  shorts?: HongguoWatchingHistory; completed?: HongguoCard[];
  reservations?: HongguoReservations; serials?: HongguoSerial[];
}

export function homeActivities({ history, follows, meta, allowed, watched, shorts, completed, reservations, serials }: Inputs) {
  const visible = (kind: FollowKind) => !allowed || (kind !== 'unknown' && allowed.includes(kind));
  const videos = history.filter(row => visible(historyKind(row, follows)));
  const rows: HomeActivity[] = [];
  for (const video of continueWatchingItems(videos, undefined, follows, videos.length)) {
    const kind = historyKind(video, follows);
    if (!watched({ ...video, kind })) rows.push({ key: 'video:' + video.id, title: video.title, time: video.timestamp, cover: video.pic, kind, video });
  }
  const owner = followProgressLookup(follows);
  for (const follow of follows) {
    const kind = followCategory(follow);
    if (!visible(kind) || !follow.newUpdate) continue;
    const available = follow.availability;
    if (available.state !== 'episodes' && available.state !== 'feature') continue;
    const latest = available.latestEpisode || available.episodeCount;
    const historyItem = videos.find(item => owner(item) === follow);
    const progress = historyItem || follow.progress;
    const finished = progress && progress.duration > 0 && progress.playbackPosition >= progress.duration - 5 &&
      progress.episodeIndex + 1 >= Math.max(progress.totalEpisodes, latest);
    if (finished || watched({ ...follow, kind })) continue;
    const existing = rows.find(item => item.kind !== 'short' && item.video && owner(item.video) === follow);
    const badge = available.state === 'feature' ? '已上线' : latest ? '更新至 '+latest+' 集' : '有更新';
    if (existing && existing.kind !== 'short') {
      existing.follow = follow;
      existing.badge = badge;
      existing.cover ||= follow.cover;
    } else {
      rows.push({ key: 'follow:' + follow.id, title: follow.title, cover: follow.cover, time: follow.checkedAt || follow.addedAt, kind, follow, badge });
    }
  }
  // 首次读取已看完清单前不闪现旧预约。账号历史的隐藏标记按账号隔离。
  const shortRows = new Map<string, Extract<HomeActivity, { kind: 'short' }>>();
  if (completed && (!allowed || allowed.includes('short'))) {
    const done = new Set(completed.map(row => row.seriesId));
    for (const resume of shorts?.rows || []) {
      const id = resume.seriesId, key = shorts?.accountId ? shorts.accountId + ':' + id : id;
      if (!id || done.has(id) || resume.timestamp <= Math.max(meta?.clears?.history || 0, meta?.shortDramaHistoryDismissals?.[key] || 0)) continue;
      if ((shortRows.get(id)?.time || 0) >= resume.timestamp) continue;
      shortRows.set(id, { key: 'short:' + id, kind: 'short', seriesId: id, title: resume.title, cover: resume.cover, time: resume.timestamp, resume });
    }
    for (const serial of serials || []) {
      if (!serial.unread) continue;
      const id = serial.seriesId || serial.id;
      if (!id) continue;
      const row = shortRows.get(id);
      shortRows.set(id, { key: 'short:' + id, kind: 'short', seriesId: id, title: serial.title, cover: serial.cover, time: serial.checkedAt,
        ...row, serial, badge: serial.total ? '更新至 '+serial.total+' 集' : '有更新' });
    }
    for (const item of reservations?.online || []) {
      const id = item.seriesId;
      if (!id || done.has(id) || item.upcoming) continue;
      const row = shortRows.get(id);
      shortRows.set(id, { key: 'short:' + id, kind: 'short', seriesId: id, title: item.title, cover: item.cover, time: item.date || 0,
        badge: '已上线', ...row, reservation: item.id });
    }
  }
  const recent = rows.concat([...shortRows.values()]).sort((a, b) => b.time - a.time);
  const watching = recent.filter(row => row.kind === 'short' ? row.resume : row.video);
  const result = watching.slice(0, 4);
  const placed = new Set(result);
  // Use release order for reservations even when a merged card also has resume progress.
  const online = (reservations?.online || []).filter(item => !item.upcoming)
    .sort((a, b) => (b.date || 0) - (a.date || 0));
  for (const item of online) {
    const row = shortRows.get(item.seriesId);
    if (!row?.reservation || placed.has(row)) continue;
    result.push(row);
    placed.add(row);
  }
  for (const row of watching.slice(4)) {
    if (!placed.has(row)) result.push(row);
    placed.add(row);
  }
  return result.concat(recent.filter(row => !placed.has(row)));
}

export function matchesActivity(rows: HomeActivity[], item: ManualWatchIdentity) {
  return rows.some(row => row.kind !== 'short' && (row.kind === item.kind || row.kind === 'unknown') &&
    followMatches(row.follow || row.video || row, item));
}
