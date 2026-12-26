import type { AchievementAward } from './achievements';
import type { RecordedWork } from './achievement-storage';
import Dexie, { type EntityTable, type Table } from 'dexie';
import type { SourceConfig } from './types';
// 仅类型引入：store.ts 运行时会引用本模块，反向只取类型不会形成运行时循环
import type { LiveProbeEntry } from './store';
import { PERSIST_KEY, flushPendingPersistStrict, withoutSessionSettings } from './persist-storage';
import { mergeFollow, mergeHistory, mergeProgress, readConfigBackup } from './config-backup';
import { followId, legacyFollowId, followTitleKey, followMatches, followProgressLookup, waitingAvailability, type FollowEntry, type FollowIdentity, type FollowAvailability, type FollowProgress } from './following';
import { historyIdentity, historyKind } from './history-catalog';
import type { FollowKind } from './following';
import { bestAvailability } from './following';
import { sameManualWatch, type ManualWatch, type ManualWatchDetails, type ManualWatchIdentity } from './manual-watched';
import { entityKey, normalizeSyncArtwork, sharedChanges, sharedKey, syncId, SYNC_DIRTY_EVENT, type SharedEntries, type SyncMeta, type SyncOperation, type SyncTable } from './user-sync-model';

/**
 * IndexedDB 持久化（替代旧版 localStorage 数据库）：
 * - 观看历史不再冗余存储全集 URL 列表（旧版长剧 × 50 条极易撑爆 5MB 配额），
 *   只存定位信息（sourceKey+vodId+index），进入播放页时按需重新拉详情，
 *   顺带免费获得「剧集更新同步」能力。
 * - v2：直播测活缓存从 localStorage（随 zustand persist 整体重写）迁入独立表，
 *   高频写入不再拖累设置快照的序列化。
 */

export interface HistoryEntry {
  /** 主键：`${sourceKey}_${vodId}` */
  id: string;
  sourceKey: string;
  sourceUrl?: string;
  vodId: string;
  title: string;
  titleAliases?: string[];
  year?: string;
  kind?: FollowKind;
  typeName?: string;
  /** Back off unresolved legacy metadata without changing viewing recency. */
  kindCheckedAt?: number;
  episodeLabel?: string;
  pic?: string;
  episodeIndex: number;
  totalEpisodes: number;
  playbackPosition: number;
  duration: number;
  timestamp: number;
  /** Hide from the shelf until a later watch, without deleting history or progress. */
  continueWatchingDismissedAt?: number;
}

export interface ProgressEntry {
  episodeLabel?: string;
  key: string; // `${sourceKey}_${vodId}_${episodeIndex}`
  position: number;
  duration: number;
  updatedAt: number;
}

export interface SearchHistoryEntry {
  text: string;
  timestamp: number;
}

export interface CacheVideoIdentity {
  sourceKey: string;
  vodId: string;
  title: string;
  year?: string;
  pic?: string;
  isAdult?: boolean;
}

export interface SegmentMetaEntry {
  /** Cache Storage 中的 key（归一化的分片绝对地址，或同源代理地址） */
  key: string;
  /** 所属剧集：`${source}:${vodId}:${episodeIndex}`，用于按集淘汰 */
  episodeKey: string;
  /** 片段序号（1 基，便于排查） */
  index: number;
  bytes: number;
  /** 预取时记录的真实耗时（毫秒），loader 命中缓存时合成进 hls.js stats 防 ABR 误判 */
  costMs: number;
  lastAccess: number;
  /** Preserve the film name even after its viewing history is evicted. */
  video?: CacheVideoIdentity;
}

export type DownloadStatus = 'waiting' | 'downloading' | 'processing' | 'paused' | 'completed' | 'error';

export interface DownloadTaskEntry {
  sourceKey?: string;
  id: string;
  /** 播放页 m3u8 地址（直连或代理形式，入队时的原样） */
  url: string;
  title: string;
  /** 输出格式 */
  format: 'TS' | 'MP4';
  status: DownloadStatus;
  message?: string;
  finished: number;
  total: number;
  errorNum: number;
  createdAt: number;
  updatedAt: number;
}

export const db = new Dexie('libretv') as Dexie & {
  history: EntityTable<HistoryEntry, 'id'>;
  progress: EntityTable<ProgressEntry, 'key'>;
  searchHistory: EntityTable<SearchHistoryEntry, 'text'>;
  liveProbe: EntityTable<LiveProbeEntry & { url: string }, 'url'>;
  segmentMeta: EntityTable<SegmentMetaEntry, 'key'>;
  downloads: EntityTable<DownloadTaskEntry, 'id'>;
  follows: EntityTable<FollowEntry, 'id'>;
  syncOutbox: Table<SyncOperation, number>;
  syncMeta: Table<SyncMeta, string>;
  achievementWorks: EntityTable<RecordedWork, 'key'>;
  achievementAwards: EntityTable<AchievementAward, 'id'>;
};

db.version(1).stores({
  history: 'id, timestamp',
  progress: 'key, updatedAt',
  searchHistory: 'text, timestamp',
});

// v2 仅新增表；Dexie 会自动继承低版本的表结构
db.version(2).stores({
  liveProbe: 'url',
});

// v3：视频片段缓存元数据（Cache Storage 存字节、这里存 LRU 索引）与离线下载任务
db.version(3).stores({
  segmentMeta: 'key, episodeKey, lastAccess',
  downloads: 'id, createdAt',
});
db.version(4).stores({ follows: 'id, titleKey, addedAt, checkedAt, doubanId, bangumiId' });
db.version(5).stores({ syncOutbox: '++seq,&entity,table', syncMeta: 'key' }).upgrade(async transaction => {
  const table = transaction.table<FollowEntry>('follows'), rows = await table.toArray(), merged = new Map<string, FollowEntry>();
  for (const row of rows) {
    const match = [...merged.values()].find(entry => followMatches(entry, row));
    const legacy = legacyFollowId(row);
    const id = match?.id ?? (merged.has(legacy) ? followId(row) : legacy);
    const previous = merged.get(id);
    if (!previous) merged.set(id, { ...row, id, titleKey: followTitleKey(row.title) });
    else {
      const latest = (row.checkedAt || 0) >= (previous.checkedAt || 0) ? row : previous;
      merged.set(id, { ...previous, ...latest, id, titleKey: followTitleKey(latest.title), addedAt: Math.min(row.addedAt, previous.addedAt), availability: bestAvailability([row.availability, previous.availability]), progress: (row.progress?.timestamp || 0) > (previous.progress?.timestamp || 0) ? row.progress : previous.progress });
    }
  }
  await table.clear(); await table.bulkPut([...merged.values()]);
});

db.version(6).stores({ achievementWorks: 'key', achievementAwards: 'id' });

export const MAX_HISTORY = 100;
export const MAX_SEARCH_HISTORY = 10;

export async function ensureSyncMeta(): Promise<SyncMeta> {
  const existing = await db.syncMeta.get('state'); if (existing) return existing;
  const meta: SyncMeta = { key: 'state', clientId: syncId(), cursor: 0 };
  await db.syncMeta.put(meta); return meta;
}
function notifySharedChange() { if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') window.dispatchEvent(new Event(SYNC_DIRTY_EVENT)); }
/** Also called before sending queues written by older clients, which have no removal ledger yet. */
export async function retainSharedIntent(operation: SyncOperation): Promise<void> {
  await db.transaction('rw', db.syncOutbox, db.syncMeta, async () => {
    if (operation.seq !== undefined && (await db.syncOutbox.get(operation.seq))?.id !== operation.id) return;
    const { table, key, entity, kind, at } = operation, current = await ensureSyncMeta();
    if (kind === 'delete') await db.syncMeta.put({ ...current, removals: { ...current.removals, [entity]: { table, key, at: Math.max(at, current.removals?.[entity]?.at || 0) } } });
    else if (kind === 'clear') await db.syncMeta.put({ ...current, clears: { ...current.clears, [table]: Math.max(at, current.clears?.[table] || 0) }, removals: Object.fromEntries(Object.entries(current.removals || {}).filter(([, removal]) => removal.table !== table || removal.at > at)) });
    else if (kind === 'put' && current.removals?.[entity] && at >= current.removals[entity].at) {
      const removals = { ...current.removals }; delete removals[entity]; await db.syncMeta.put({ ...current, removals });
    }
  });
}
async function queueSharedChange(table: SyncTable, key: string, kind: SyncOperation['kind'], fields: SyncOperation['fields'], meta: SyncMeta, at = Date.now()) {
  const entity = entityKey(table, key), prior = await db.syncOutbox.where('entity').equals(entity).first();
  if (prior?.seq) await db.syncOutbox.delete(prior.seq);
  const merge = kind !== 'delete' && kind !== 'clear' && prior && !['delete', 'clear'].includes(prior.kind);
  const operation: SyncOperation = { id: `${meta.clientId}:${syncId()}`, entity, table, key, kind: merge && ['put', 'seed'].includes(prior.kind) ? prior.kind : kind, base: merge ? prior.base : meta.cursor, at, fields: merge ? { ...prior.fields, ...fields } : fields };
  const record = await db[table].get(key) as unknown as Record<string, unknown> | undefined;
  const seq = await db.syncOutbox.add(normalizeSyncArtwork(operation, typeof record?.sourceUrl === 'string' ? record.sourceUrl : undefined));
  // Retain removal intent after acknowledgement, so a rolled-back server cannot revive deleted rows.
  await retainSharedIntent({ ...operation, seq });
}

/** Local state and its pending server change commit atomically. Server pulls use raw tables. */
export async function putShared<T extends SyncTable>(table: T, value: SharedEntries[T]): Promise<void> {
  const records = db[table] as Table<SharedEntries[T], string>, key = sharedKey(table, value);
  let changed = false;
  await db.transaction('rw', records, db.syncOutbox, db.syncMeta, async () => {
    const before = await records.get(key), meta = await ensureSyncMeta();
    const fields = sharedChanges(table, before as unknown as Record<string, unknown>, value as unknown as Record<string, unknown>, Date.now(), meta.clientId);
    if (!Object.keys(fields).length) return;
    await records.put(value); await queueSharedChange(table, key, before ? 'patch' : 'put', fields, meta); changed = true;
  });
  if (changed) notifySharedChange();
}
export async function updateShared<T extends SyncTable>(table: T, key: string, update: Partial<SharedEntries[T]> | ((existing: SharedEntries[T]) => Partial<SharedEntries[T]> | undefined)): Promise<void> {
  const records = db[table] as Table<SharedEntries[T], string>; let changed = false;
  await db.transaction('rw', records, db.syncOutbox, db.syncMeta, async () => {
    const before = await records.get(key); if (!before) return;
    const patch = typeof update === 'function' ? update(before) : update; if (!patch) return;
    const after = { ...before, ...patch }, meta = await ensureSyncMeta();
    const fields = sharedChanges(table, before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>, Date.now(), meta.clientId);
    if (!Object.keys(fields).length) return;
    await records.put(after); await queueSharedChange(table, key, 'patch', fields, meta); changed = true;
  });
  if (changed) notifySharedChange();
}
export async function deleteShared(table: SyncTable, key: string): Promise<void> {
  await db.transaction('rw', db[table], db.syncOutbox, db.syncMeta, async () => {
    const meta = await ensureSyncMeta(); await db[table].delete(key); await queueSharedChange(table, key, 'delete', {}, meta);
  });
  notifySharedChange();
}
export async function clearShared(tables: SyncTable[]): Promise<void> {
  await db.transaction('rw', [...tables.map(table => db[table]), db.syncOutbox, db.syncMeta], async () => {
    const meta = await ensureSyncMeta();
    for (const table of tables) {
      await db[table].clear(); const pending = await db.syncOutbox.where('table').equals(table).primaryKeys(); await db.syncOutbox.bulkDelete(pending);
      await queueSharedChange(table, '*', 'clear', {}, meta);
    }
  });
  notifySharedChange();
}

export async function bootstrapSharedData(recovery?: { serverId: string; cursor: number }): Promise<void> {
  await db.transaction('rw', [db.history, db.progress, db.follows, db.syncOutbox, db.syncMeta], async () => {
    let meta = await ensureSyncMeta(); if (meta.bootstrapped && !recovery) return;
    if (recovery) {
      meta = { ...meta, ...recovery }; await db.syncMeta.put(meta);
    }
    const clearing = new Set((await db.syncOutbox.toArray()).filter(operation => operation.kind === 'clear').map(operation => operation.table));
    for (const table of ['history', 'progress', 'follows'] as const) {
      if (clearing.has(table)) continue;
      const rows = await db[table].toArray();
      for (const row of rows) {
        const key = table === 'progress' ? (row as ProgressEntry).key : (row as HistoryEntry | FollowEntry).id;
        const prior = await db.syncOutbox.where('entity').equals(entityKey(table, key)).first();
        if (prior && ['delete', 'clear'].includes(prior.kind)) continue;
        const fields = sharedChanges(table, undefined, row as unknown as Record<string, unknown>, Date.now(), meta.clientId, true);
        if (prior) { await db.syncOutbox.delete(prior.seq!); await db.syncOutbox.add({ ...prior, seq: undefined, kind: prior.kind === 'patch' ? recovery ? 'seed' : 'put' : prior.kind, fields: { ...fields, ...prior.fields } }); }
        else await queueSharedChange(table, key, 'seed', fields, meta);
      }
    }
    if (recovery) {
      for (const removal of Object.values(meta.removals || {})) if (!await db[removal.table].get(removal.key)) await queueSharedChange(removal.table, removal.key, 'delete', {}, meta, removal.at);
      for (const [table, at] of Object.entries(meta.clears || {})) await queueSharedChange(table as SyncTable, '*', 'clear', {}, meta, at);
      for (const operation of await db.syncOutbox.toArray()) await db.syncOutbox.update(operation.seq!, { id: `${meta.clientId}:${syncId()}`, base: 0 });
    }
    await db.syncMeta.put({ ...await ensureSyncMeta(), bootstrapped: true });
  });
}

export async function upsertHistory(entry: Omit<HistoryEntry, 'id'>): Promise<void> {
  const id = `${entry.sourceKey}_${entry.vodId}`;
  let merged!: HistoryEntry;
  await db.transaction('rw', [db.history, db.progress, db.syncOutbox, db.syncMeta], async () => {
  const existing = await db.history.get(id);
  const saved = await db.progress.get(progressKeyOf(entry.sourceKey, entry.vodId, entry.episodeIndex));
  // Delayed initial metadata must not replace a pause or remote watch that happened after entry.
  const candidate = saved && (!saved.episodeLabel || saved.episodeLabel === entry.episodeLabel) && saved.updatedAt > entry.timestamp ? { ...entry, playbackPosition: saved.position, duration: saved.duration, timestamp: saved.updatedAt } : entry;
  const watch = existing && existing.timestamp > candidate.timestamp ? existing : candidate;
  const sameEpisode = existing?.episodeIndex === watch.episodeIndex &&
    (!existing.episodeLabel || !watch.episodeLabel || existing.episodeLabel === watch.episodeLabel);
  merged = {
    ...existing,
    ...entry,
    id,
    kind: historyKind(entry) !== 'unknown' ? historyKind(entry) : existing?.kind || 'unknown',
    typeName: entry.typeName || existing?.typeName,
    titleAliases: entry.titleAliases?.length ? entry.titleAliases : existing?.titleAliases,
    episodeIndex: watch.episodeIndex,
    episodeLabel: watch.episodeLabel,
    totalEpisodes: watch.totalEpisodes,
    playbackPosition: watch.playbackPosition > 0 ? watch.playbackPosition : sameEpisode ? existing.playbackPosition : 0,
    duration: watch.duration || (sameEpisode ? existing.duration : 0),
    timestamp: watch.timestamp,
  };
  await putShared('history', merged);
  });
  await syncFollowProgress(merged);
  // 淘汰最旧记录
  const count = await db.history.count();
  if (count > MAX_HISTORY) {
    const oldest = await db.history.orderBy('timestamp').limit(count - MAX_HISTORY).toArray();
    await Promise.all(oldest.map(row => deleteShared('history', row.id)));
  }
}

export async function updateHistoryProgress(
  sourceKey: string,
  vodId: string,
  position: number,
  duration: number,
  episode?: Pick<HistoryEntry, 'episodeIndex' | 'episodeLabel' | 'totalEpisodes'>
): Promise<void> {
  // A pause emitted while the media is being restored can report a zero clock.
  if (!duration || position < 1) return;
  const id = `${sourceKey}_${vodId}`;
  let progress: HistoryEntry | undefined;
  await updateShared('history', id, existing => {
    if ((!episode || (existing.episodeIndex === episode.episodeIndex && existing.episodeLabel === episode.episodeLabel)) && Math.abs(existing.playbackPosition - position) < 2 && Math.abs(existing.duration - duration) < 2) return;
    progress = { ...existing, ...episode, playbackPosition: position, duration, timestamp: Date.now() };
    return progress;
  });
  if (progress) await syncFollowProgress(progress);
}

export async function findFollow(identity: FollowIdentity): Promise<FollowEntry | undefined> {
  if (identity.doubanId) { const exact = await db.follows.where('doubanId').equals(identity.doubanId).first(); if (exact) return exact; }
  if (identity.bangumiId) { const exact = await db.follows.where('bangumiId').equals(identity.bangumiId).first(); if (exact && followMatches(exact, identity)) return exact; }
  const pool = identity.kind === 'anime' || identity.bangumiId
    ? await db.follows.toArray() : await db.follows.where('titleKey').equals(followTitleKey(identity.title)).toArray();
  const entries = pool.filter(entry => followMatches(entry, identity));
  return entries.length === 1 ? entries[0] : undefined;
}
export async function addFollow(identity: FollowIdentity, availability?: FollowAvailability): Promise<FollowEntry> {
  const existing = await findFollow(identity);
  if (existing) return existing;
  const aliases = identity.titleAliases?.filter(name => name.trim() && name.length <= 512).slice(0, 4);
  const entry: FollowEntry = { ...identity, titleAliases: aliases, id: followId(identity), titleKey: followTitleKey(identity.title), addedAt: Date.now(), availability: availability || waitingAvailability(), newUpdate: false };
  const owner = followProgressLookup([...(await db.follows.toArray()), entry]);
  const history = (await db.history.toArray()).filter((row) => owner(row) === entry).sort((a, b) => b.timestamp - a.timestamp)[0];
  if (history) entry.progress = history;
  await putShared('follows', entry); return entry;
}
async function syncFollowProgress(progress: FollowProgress): Promise<void> {
  if (progress.playbackPosition < 1 && !progress.duration) return;
  const entries = progress.kind === 'anime' || !progress.kind || progress.kind === 'unknown'
    ? await db.follows.toArray() : await db.follows.where('titleKey').equals(followTitleKey(progress.title)).toArray();
  const entry = followProgressLookup(entries)(progress);
  if (entry) await updateShared('follows', entry.id, { progress });
}

export async function removeHistory(sourceKey: string, vodId: string): Promise<void> {
  await deleteShared('history', `${sourceKey}_${vodId}`);
}

interface ContinueWatchingDismissal {
  id: string;
  dismissedAt: number;
  previousDismissedAt: number;
}

export async function dismissContinueWatching(item: HistoryEntry | string): Promise<ContinueWatchingDismissal[]> {
  return db.transaction('rw', db.history, db.follows, db.syncOutbox, db.syncMeta, async () => {
    const [history, follows] = await Promise.all([db.history.toArray(), db.follows.toArray()]);
    const selected = typeof item === 'string' ? history.find(row => row.title === item) : item;
    if (!selected) return [];
    const key = historyIdentity(selected, follows);
    const rows = history.filter(row => historyIdentity(row, follows) === key);
    const dismissedAt = Math.max(Date.now(), ...rows.map(row => row.timestamp));
    for (const row of rows) await updateShared('history', row.id, { continueWatchingDismissedAt: dismissedAt });
    return rows.map(row => ({ id: row.id, dismissedAt, previousDismissedAt: row.continueWatchingDismissedAt || 0 }));
  });
}

export async function undoContinueWatchingDismissal(rows: ContinueWatchingDismissal[]): Promise<void> {
  await db.transaction('rw', db.history, db.syncOutbox, db.syncMeta, async () => {
    for (const row of rows) await updateShared('history', row.id, current => current.continueWatchingDismissedAt === row.dismissedAt
      ? { continueWatchingDismissedAt: row.previousDismissedAt } : undefined);
  });
}

export async function dismissShortDramaHistory(id: string, timestamp: number): Promise<number> {
  return db.transaction('rw', db.syncMeta, async () => {
    const meta = await ensureSyncMeta();
    const through = Math.max(Date.now(), timestamp, (meta.shortDramaHistoryDismissals?.[id] || 0) + 1);
    await db.syncMeta.put({ ...meta, shortDramaHistoryDismissals: { ...meta.shortDramaHistoryDismissals, [id]: through } });
    return through;
  });
}

export async function findManualWatch(identity: ManualWatchIdentity): Promise<ManualWatch | null> {
  return (await listManualWatches()).find(entry => sameManualWatch(entry, identity)) ?? null;
}

export async function listManualWatches(): Promise<ManualWatch[]> {
  return (await db.syncMeta.get('state'))?.manualWatched ?? [];
}

export async function setManualWatch(identity: ManualWatchDetails, watched: boolean, episodes?: number[]): Promise<void> {
  await db.transaction('rw', db.syncMeta, async () => {
    const meta = await ensureSyncMeta();
    const manualWatched = (meta.manualWatched || []).filter(entry => !sameManualWatch(entry, identity));
    if (watched) manualWatched.unshift({ ...identity, episodes: episodes?.length ? [...new Set(episodes)] : undefined });
    await db.syncMeta.put({ ...meta, manualWatched });
  });
}

export async function undoShortDramaHistoryDismissal(id: string, through: number): Promise<void> {
  await db.transaction('rw', db.syncMeta, async () => {
    const meta = await ensureSyncMeta();
    if (meta.shortDramaHistoryDismissals?.[id] !== through) return;
    const dismissals = { ...meta.shortDramaHistoryDismissals };
    delete dismissals[id];
    await db.syncMeta.put({ ...meta, shortDramaHistoryDismissals: dismissals });
  });
}

export async function clearAllHistory(): Promise<void> {
  // 一并清进度表：否则从历史重新打开时可能取到已清空的旧进度
  await clearShared(['history', 'progress']);
}

export function progressKeyOf(sourceKey: string, vodId: string, episodeIndex: number): string {
  return `${sourceKey}_${vodId}_${episodeIndex}`;
}

export async function saveProgress(sourceKey: string, vodId: string, episodeIndex: number, position: number, duration: number, episodeLabel?: string): Promise<void> {
  if (!duration || position < 1) return;
  await putShared('progress', {
    key: progressKeyOf(sourceKey, vodId, episodeIndex),
    ...(episodeLabel && { episodeLabel }),
    position,
    duration,
    updatedAt: Date.now(),
  });
}

export async function clearProgress(sourceKey: string, vodId: string, episodeIndex: number): Promise<void> {
  await deleteShared('progress', progressKeyOf(sourceKey, vodId, episodeIndex));
}

export async function addSearchHistory(text: string): Promise<void> {
  const t = text.trim().slice(0, 50);
  if (!t) return;
  await db.searchHistory.put({ text: t, timestamp: Date.now() });
  const count = await db.searchHistory.count();
  if (count > MAX_SEARCH_HISTORY) {
    const oldest = await db.searchHistory.orderBy('timestamp').limit(count - MAX_SEARCH_HISTORY).toArray();
    await db.searchHistory.bulkDelete(oldest.map((o) => o.text));
  }
}

export async function removeSearchHistory(text: string): Promise<void> {
  await db.searchHistory.delete(text);
}

export async function clearSearchHistory(): Promise<void> {
  await db.searchHistory.clear();
}

/** 撤销「清空搜索记录」：按原时间戳回填，保持原有顺序 */
export async function restoreSearchHistory(entries: SearchHistoryEntry[]): Promise<void> {
  if (entries.length === 0) return;
  await db.searchHistory.bulkPut(entries);
}

// —— 直播测活缓存（TTL 过滤由调用方负责，本层只管存取） ——

export async function loadLiveProbeResults(): Promise<Record<string, LiveProbeEntry>> {
  const rows = await db.liveProbe.toArray();
  const out: Record<string, LiveProbeEntry> = {};
  for (const r of rows) out[r.url] = r;
  return out;
}

export async function saveLiveProbeResults(entries: Record<string, LiveProbeEntry>): Promise<void> {
  const rows = Object.entries(entries).map(([url, e]) => ({ ...e, url }));
  if (rows.length > 0) await db.liveProbe.bulkPut(rows);
}

export async function clearLiveProbeResultsDb(): Promise<void> {
  await db.liveProbe.clear();
}

// —— 配置与观看资料备份；兼容旧版 LibreTV-Settings ——

export async function exportConfig(): Promise<string> {
  flushPendingPersistStrict();
  const [history, follows, progress] = await db.transaction('r', [db.history, db.follows, db.progress], () => Promise.all([
    db.history.toArray(), db.follows.toArray(), db.progress.toArray(),
  ]));
  const settings = localStorage.getItem(PERSIST_KEY);

  const data: Record<string, unknown> = {
    viewingHistory: JSON.stringify(history),
    followingList: JSON.stringify(follows),
    playbackProgress: JSON.stringify(progress),
  };
  if (settings) data[PERSIST_KEY] = withoutSessionSettings(settings);

  return JSON.stringify({
    name: 'YYTV-Settings',
    time: Date.now().toString(),
    cfgVer: '3.0.0',
    data,
  });
}

export async function importConfig(content: string): Promise<void> {
  const backup = readConfigBackup(content);
  flushPendingPersistStrict();
  let previousSettings: string | null = null, settingsWritten = false;
  try {
    await db.transaction('rw', [db.history, db.progress, db.follows, db.syncOutbox, db.syncMeta], async () => {
      const [history, progress, follows] = await Promise.all([db.history.toArray(), db.progress.toArray(), db.follows.toArray()]);
      const historyMap = new Map(history.map((row) => [row.id, row]));
      const progressMap = new Map(progress.map((row) => [row.key, row]));
      const followsMap = new Map(follows.map((row) => [row.id, row]));
      for (const row of backup.history || []) historyMap.set(row.id, mergeHistory(historyMap.get(row.id), row));
      for (const row of backup.progress || []) progressMap.set(row.key, mergeProgress(progressMap.get(row.key), row));
      for (const [id, row] of backup.progress ? historyMap : []) {
        const resume = progressMap.get(progressKeyOf(row.sourceKey, row.vodId, row.episodeIndex));
        if (resume && (!resume.episodeLabel || resume.episodeLabel === row.episodeLabel) && resume.updatedAt > row.timestamp) historyMap.set(id, { ...row, playbackPosition: resume.position, duration: resume.duration, timestamp: resume.updatedAt });
      }
      if (backup.history) {
        const retained = new Set([...historyMap.values()].sort((a, b) => b.timestamp - a.timestamp).slice(0, MAX_HISTORY).map((row) => row.id));
        for (const id of historyMap.keys()) if (!retained.has(id)) historyMap.delete(id);
      }
      for (const row of backup.follows || []) {
        const matches = [...followsMap.values()].filter(entry => followMatches(entry, row));
        const previous = matches.find(entry => entry.id === row.id) ?? (matches.length === 1 ? matches[0] : undefined);
        const incoming = !previous && followsMap.has(row.id) ? { ...row, id: followId(row) } : row;
        const merged = mergeFollow(previous, incoming);
        followsMap.set(merged.id, merged);
      }
      if (backup.progress) {
        const owner = followProgressLookup([...followsMap.values()]);
        for (const history of historyMap.values()) {
          const row = owner(history);
          if (row && history.timestamp > (followsMap.get(row.id)?.progress?.timestamp || 0))
            followsMap.set(row.id, { ...row, progress: history });
        }
      }
      const meta = await ensureSyncMeta();
      const changes = async <T extends SyncTable>(table: T, beforeRows: SharedEntries[T][], afterRows: SharedEntries[T][]) => {
        const before = new Map(beforeRows.map((row) => [sharedKey(table, row), row])), afterKeys = new Set<string>();
        const records = db[table] as Table<SharedEntries[T], string>;
        for (const row of afterRows) {
          const key = sharedKey(table, row), existing = before.get(key); afterKeys.add(key);
          const fields = sharedChanges(table, existing as unknown as Record<string, unknown>, row as unknown as Record<string, unknown>, Date.now(), meta.clientId);
          if (!Object.keys(fields).length) continue;
          await records.put(row); await queueSharedChange(table, key, existing ? 'patch' : 'put', fields, meta);
        }
        for (const key of before.keys()) if (!afterKeys.has(key)) { await records.delete(key); await queueSharedChange(table, key, 'delete', {}, meta); }
      };
      await changes('history', history, [...historyMap.values()]);
      await changes('progress', progress, [...progressMap.values()]);
      await changes('follows', follows, [...followsMap.values()]);
      // Write settings last: quota errors abort every IndexedDB change, including the sync outbox.
      if (backup.settings !== undefined) {
        flushPendingPersistStrict();
        previousSettings = localStorage.getItem(PERSIST_KEY);
        localStorage.setItem(PERSIST_KEY, backup.settings); settingsWritten = true;
      }
    });
  } catch (error) {
    if (settingsWritten) {
      if (previousSettings === null) localStorage.removeItem(PERSIST_KEY);
      else localStorage.setItem(PERSIST_KEY, previousSettings);
    }
    throw error;
  }
  notifySharedChange();
}

export type { SourceConfig };
