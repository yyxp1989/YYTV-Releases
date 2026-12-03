import type { CacheVideoIdentity, HistoryEntry, SegmentMetaEntry } from './db';
import { titleIdentity } from './catalog';

export interface CachedVideoGroup {
  id: string;
  title: string;
  year?: string;
  pic?: string;
  bytes: number;
  segments: number;
  episodes: number;
  lastAccess: number;
  episodeKeys: string[];
  sourceKeys: string[];
  isAdult: boolean;
  unclassified: boolean;
}

export type LegacyVideoCacheSources = ReadonlyMap<string, 'adult' | 'mixed' | 'film'>;

export function formatCacheBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const unit = Math.max(0, Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024))));
  const amount = bytes / 1024 ** unit;
  return `${amount.toFixed(unit && amount < 100 ? 1 : 0)} ${['B', 'KB', 'MB', 'GB'][unit]}`;
}

/** Legacy segments inherit identity from viewing history or newer segments of the same film. */
export function groupVideoCache(metas: SegmentMetaEntry[], history: HistoryEntry[], legacySources?: LegacyVideoCacheSources): CachedVideoGroup[] {
  const identities = new Map<string, CacheVideoIdentity>();
  for (const row of history) identities.set(`${row.sourceKey}:${row.vodId}`, row);
  const historyKeys = new Set(identities.keys());
  for (const row of metas) if (row.video) {
    const key = `${row.video.sourceKey}:${row.video.vodId}`;
    const previous = identities.get(key);
    identities.set(key, { ...previous, ...row.video, year: row.video.year || previous?.year, pic: row.video.pic || previous?.pic,
      isAdult: previous?.isAdult === true ? true : row.video.isAdult ?? previous?.isAdult });
  }
  const groups = new Map<string, CachedVideoGroup>();
  for (const row of metas) {
    const prefix = row.episodeKey.replace(/:[^:]*$/, '');
    const identity = identities.get(prefix);
    const sourceKey = identity?.sourceKey || prefix.slice(0, prefix.lastIndexOf(':'));
    const legacy = legacySources?.get(sourceKey);
    const isAdult = identity?.isAdult ?? (legacy === 'adult' || (legacy === 'mixed' && !historyKeys.has(prefix)));
    const unclassified = identity?.isAdult === undefined && !legacy && !historyKeys.has(prefix);
    const scope = isAdult ? 'h' : 'film';
    const id = identity?.title && !unclassified ? `${scope}:${titleIdentity(identity.title)}:${identity.year || ''}` : `${scope}:legacy:${prefix}`;
    const group = groups.get(id) || { id, title: identity?.title || '旧版视频缓存', year: identity?.year, pic: identity?.pic, bytes: 0, segments: 0, episodes: 0, lastAccess: 0, episodeKeys: [], sourceKeys: [], isAdult, unclassified };
    group.bytes += Math.max(0, Number.isFinite(row.bytes) ? row.bytes : 0);
    group.segments += 1; group.lastAccess = Math.max(group.lastAccess, row.lastAccess);
    if (!group.episodeKeys.includes(row.episodeKey)) group.episodeKeys.push(row.episodeKey);
    if (identity && !group.sourceKeys.includes(identity.sourceKey)) group.sourceKeys.push(identity.sourceKey);
    if (!group.pic && identity?.pic) group.pic = identity.pic;
    group.episodes = group.episodeKeys.length;
    groups.set(id, group);
  }
  return [...groups.values()].sort((a, b) => b.lastAccess - a.lastAccess || a.id.localeCompare(b.id));
}
