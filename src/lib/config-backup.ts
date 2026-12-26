import type { HistoryEntry, ProgressEntry } from './db';
import { bestAvailability, followId, validFollowId, followTitleKey, type FollowEntry, type FollowProgress } from './following';
import { PERSIST_KEY, withoutSessionSettings } from './persist-storage';
import { validSharedField, validSharedRecord } from './user-sync-model';

export interface ConfigBackup {
  settings?: string;
  history?: HistoryEntry[];
  follows?: FollowEntry[];
  progress?: ProgressEntry[];
}
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const fail = (label: string): never => { throw new Error(`${label}格式不正确，请检查备份文件`); };
const keyOf = (row: Pick<FollowProgress, 'sourceKey' | 'vodId' | 'episodeIndex'>) => `${row.sourceKey}_${row.vodId}_${row.episodeIndex}`;

export function mergeHistory(before: HistoryEntry | undefined, incoming: HistoryEntry): HistoryEntry {
  if (!before) return incoming;
  return before.timestamp >= incoming.timestamp ? { ...incoming, ...before } : { ...before, ...incoming };
}
export function mergeProgress(before: ProgressEntry | undefined, incoming: ProgressEntry): ProgressEntry {
  return before && before.updatedAt >= incoming.updatedAt ? before : incoming;
}
export function mergeFollow(before: FollowEntry | undefined, incoming: FollowEntry): FollowEntry {
  if (!before) return incoming;
  const latest = (before.checkedAt || 0) >= (incoming.checkedAt || 0) ? before : incoming;
  return { ...before, ...incoming, ...latest, id: before.id, titleKey: followTitleKey(incoming.title),
    addedAt: Math.min(before.addedAt, incoming.addedAt), availability: bestAvailability([before.availability, incoming.availability]),
    progress: (before.progress?.timestamp || 0) >= (incoming.progress?.timestamp || 0) ? before.progress : incoming.progress,
    newUpdate: before.newUpdate || incoming.newUpdate };
}

/** Validate every section before any settings, records or sync operations can change. */
export function readConfigBackup(content: string): ConfigBackup {
  let config: unknown;
  try { config = JSON.parse(content); } catch { throw new Error('文件不是合法的 JSON'); }
  if (!object(config) || !['YYTV-Settings', 'LibreTV-Settings'].includes(String(config.name)) || !object(config.data)) throw new Error('不是兼容的配置文件');
  if (config.cfgVer !== undefined && (typeof config.cfgVer !== 'string' || !/^[123]\.\d+\.\d+$/.test(config.cfgVer))) throw new Error('此备份版本暂不支持，请使用对应或更新的 YYTV');
  const data = config.data, result: ConfigBackup = {};
  const rows = (key: string, label: string): Record<string, unknown>[] | undefined => {
    if (data[key] === undefined) return undefined;
    let value: unknown;
    try { value = typeof data[key] === 'string' ? JSON.parse(data[key]) : data[key]; } catch { return fail(label); }
    if (!Array.isArray(value) || !value.every(object)) return fail(label);
    return value;
  };
  if (data[PERSIST_KEY] !== undefined) {
    if (typeof data[PERSIST_KEY] !== 'string') fail('偏好设置');
    let settings: unknown;
    try { settings = JSON.parse(data[PERSIST_KEY] as string); } catch { return fail('偏好设置'); }
    if (!object(settings) || !object(settings.state)) fail('偏好设置');
    result.settings = withoutSessionSettings(data[PERSIST_KEY] as string);
  }
  const history = rows('viewingHistory', '观看历史');
  if (history) result.history = history.map((row) => {
    const sourceKey = String(row.sourceKey ?? row.sourceCode ?? row.sourceName ?? ''), vodId = String(row.vodId ?? row.vod_id ?? '');
    const value = { ...row, id: `${sourceKey}_${vodId}`, sourceKey, vodId, title: row.title ?? row.vod_name ?? '未知视频',
      episodeIndex: row.episodeIndex ?? 0, totalEpisodes: row.totalEpisodes ?? (Array.isArray(row.episodes) ? row.episodes.length : 0),
      playbackPosition: row.playbackPosition ?? 0, duration: row.duration ?? 0, timestamp: row.timestamp ?? Date.now() };
    // The legacy playlist can be large and is fetched again from the source when needed.
    for (const key of ['sourceCode', 'sourceName', 'vod_id', 'vod_name', 'episodes']) delete (value as Record<string, unknown>)[key];
    if (!validSharedRecord('history', value.id, value)) fail('观看历史');
    return value as unknown as HistoryEntry;
  });
  const follows = rows('followingList', '关注列表');
  if (follows) result.follows = follows.map((row) => {
    if (typeof row.title !== 'string') return fail('关注列表');
    const identity = row as unknown as FollowEntry;
    const value = { ...identity, id: validFollowId(identity, identity.id) ? identity.id : followId(identity), titleKey: followTitleKey(identity.title) };
    if (!validSharedRecord('follows', value.id, value as unknown as Record<string, unknown>) || (value.progress !== undefined && !validSharedField('follows', 'progress', value.progress))) fail('关注列表');
    return value;
  });
  const progress = rows('playbackProgress', '逐集播放进度');
  if (progress) result.progress = progress.map((row) => {
    if (typeof row.key !== 'string' || !row.key || !validSharedRecord('progress', row.key, row)) fail('逐集播放进度');
    return row as unknown as ProgressEntry;
  });
  if (!Object.keys(result).length) throw new Error('该文件未包含可导入的数据');
  // Older exports only carried the last watched episode in history/follow records.
  if (result.history || result.follows || result.progress) {
    const merged = new Map<string, ProgressEntry>();
    for (const row of result.progress || []) merged.set(row.key, mergeProgress(merged.get(row.key), row));
    for (const row of [...(result.history || []), ...(result.follows || []).flatMap((follow) => follow.progress ? [follow.progress] : [])]) {
      if (row.playbackPosition <= 0 && row.duration <= 0) continue;
      const key = keyOf(row), entry = { key, ...(row.episodeLabel && { episodeLabel: row.episodeLabel }), position: row.playbackPosition, duration: row.duration, updatedAt: row.timestamp };
      merged.set(key, mergeProgress(merged.get(key), entry));
    }
    result.progress = [...merged.values()];
  }
  return result;
}

export function configBackupSummaryItems(content: string): string[] {
  const backup = readConfigBackup(content), parts: string[] = [];
  if (backup.settings) {
    const state = JSON.parse(backup.settings).state;
    for (const [field, label] of [['customAPIs', '个点播源'], ['liveSubscriptions', '个直播源'], ['subscriptions', '个订阅']]) parts.push(`${Array.isArray(state[field]) ? state[field].length : 0} ${label}`);
    parts.push('偏好设置');
  }
  if (backup.follows) parts.push(`${new Set(backup.follows.map((row) => row.id)).size} 部关注影片`);
  if (backup.history) parts.push(`${new Set(backup.history.map((row) => row.id)).size} 条观看历史`);
  if (backup.progress) parts.push(`${backup.progress.length} 条逐集播放进度`);
  return parts;
}

export function summarizeConfigBackup(content: string): string {
  return `该文件包含 ${configBackupSummaryItems(content).join('、')}`;
}
