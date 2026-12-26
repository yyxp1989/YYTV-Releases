import type { HistoryEntry, ProgressEntry } from './db';
import { validFollowId, type FollowEntry, type FollowProgress } from './following';
import { artworkUrl } from './artwork-url';
import type { ManualWatch } from './manual-watched';

export const SYNC_TABLES = ['history', 'progress', 'follows'] as const;
export type SyncTable = typeof SYNC_TABLES[number];
export interface SharedEntries { history: HistoryEntry; progress: ProgressEntry; follows: FollowEntry }
export interface SyncField { id: string; at: number; value?: unknown; deleted?: boolean }
export interface SyncOperation { seq?: number; id: string; entity: string; table: SyncTable; key: string; kind: 'put' | 'patch' | 'seed' | 'delete' | 'clear'; base: number; at: number; fields: Record<string, SyncField>; blocked?: string }
export interface SyncMeta { key: string; clientId: string; cursor: number; serverId?: string; bootstrapped?: boolean; removals?: Record<string, { table: SyncTable; key: string; at: number }>; clears?: Partial<Record<SyncTable, number>>; shortDramaHistoryDismissals?: Record<string, number>; manualWatched?: ManualWatch[] }
export interface SyncRequest { clientId: string; serverId?: string; cursor: number; sentAt: number; operations: SyncOperation[]; protocol?: 2 }
export interface SyncDocument { table: SyncTable; key: string; revision: number; deleted: boolean; value?: Record<string, unknown> }
export interface SyncResponse { serverId: string; cursor: number; serverTime: number; acknowledged: number[]; documents: SyncDocument[]; reset?: boolean }
export const SYNC_DIRTY_EVENT = 'libretv:user-data-dirty';
const WATCH = ['episodeIndex', 'episodeLabel', 'totalEpisodes', 'playbackPosition', 'duration', 'timestamp'];
const RESUME = ['position', 'duration', 'updatedAt', 'episodeLabel'];
const ALLOWED: Record<SyncTable, string[]> = {
  history: ['titleAliases', 'sourceKey', 'sourceUrl', 'vodId', 'title', 'year', 'kind', 'typeName', 'kindCheckedAt', 'continueWatchingDismissedAt', 'pic', ...WATCH],
  progress: RESUME,
  follows: ['titleAliases', 'title', 'year', 'kind', 'cover', 'doubanId', 'bangumiId', 'titleKey', 'addedAt', 'availability', 'newUpdate', 'checkedAt', 'checkError', 'progress'],
};
export function syncId(): string { return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join(''); }
export function entityKey(table: SyncTable, key: string): string { return `${table}:${key}`; }
export function sharedKey<T extends SyncTable>(table: T, value: SharedEntries[T]): string {
  return table === 'progress' ? (value as ProgressEntry).key : (value as HistoryEntry | FollowEntry).id;
}
/** Repair optional legacy artwork without discarding the record or changing its operation identity. */
export function normalizeSyncArtwork(operation: SyncOperation, base?: string): SyncOperation {
  const fields = { ...operation.fields }; let changed = false;
  for (const name of ['pic', 'cover']) {
    const field = fields[name]; if (!field || field.deleted) continue;
    const value = artworkUrl(field.value, base || (typeof fields.sourceUrl?.value === 'string' ? fields.sourceUrl.value : undefined));
    if (value === field.value) continue;
    fields[name] = { id: field.id, at: field.at, ...(value === undefined ? { deleted: true } : { value }) }; changed = true;
  }
  return changed ? { ...operation, fields } : operation;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const pick = (value: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter(key => value[key] !== undefined).map(key => [key, value[key]]));

/** Related playback fields share a clock, so a stale position can never attach to a new episode. */
export function sharedChanges(table: SyncTable, before: Record<string, unknown> | undefined, after: Record<string, unknown>, now: number, clientId: string, seed = false): Record<string, SyncField> {
  const fields: Record<string, SyncField> = {}, group = table === 'history' ? WATCH : table === 'progress' ? RESUME : [];
  const make = (value: unknown, at = now): SyncField => ({ id: `${clientId}:${syncId()}`, at, ...(value === undefined ? { deleted: true } : { value }) });
  if (group.length && group.some(key => !same(before?.[key], after[key]))) {
    const at = Number(after[table === 'history' ? 'timestamp' : 'updatedAt']) || now;
    fields[table === 'history' ? 'watch' : 'resume'] = make(pick(after, group), at);
  }
  for (const key of ALLOWED[table].filter(key => !group.includes(key))) {
    if (same(before?.[key], after[key])) continue;
    let at = seed ? Number(key === 'addedAt' ? after.addedAt : after.checkedAt || after.addedAt || after.timestamp || after.updatedAt) || now : now;
    if (table === 'follows' && key === 'progress' && after.progress) at = (after.progress as FollowProgress).timestamp;
    if (table === 'follows' && ['availability', 'checkedAt', 'checkError'].includes(key) && after.checkedAt) at = Number(after.checkedAt);
    fields[key] = make(after[key], at);
  }
  return fields;
}

function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function text(value: unknown, max = 512): value is string { return typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value); }
function number(value: unknown, max = 1e13): value is number { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max; }
function integer(value: unknown, max = 100000): value is number { return number(value, max) && Number.isInteger(value); }
function url(value: unknown): boolean { return typeof value === 'string' && value.length <= 8192 && (!value || /^https?:\/\//.test(value)); }
function validProgress(value: unknown): boolean {
  return object(value) && text(value.sourceKey) && text(value.vodId, 8192) && text(value.title) && integer(value.episodeIndex) && integer(value.totalEpisodes) && number(value.playbackPosition, 1e9) && number(value.duration, 1e9) && number(value.timestamp) && (value.sourceUrl === undefined || url(value.sourceUrl));
}
function validAvailability(value: unknown): boolean {
  if (!object(value) || !['waiting', 'pv', 'feature', 'episodes', 'unknown'].includes(String(value.state)) || !integer(value.episodeCount) || !Array.isArray(value.previewLabels) || value.previewLabels.length > 200 || !value.previewLabels.every(label => text(label))) return false;
  if (value.latestEpisode !== undefined && !integer(value.latestEpisode)) return false;
  if (value.latestLabel !== undefined && !text(value.latestLabel)) return false;
  if (value.completed !== undefined && typeof value.completed !== 'boolean') return false;
  if (value.totalEpisodes !== undefined && (!integer(value.totalEpisodes) || value.totalEpisodes < 1)) return false;
  if (value.totalSource !== undefined && !['source', 'douban', 'imdb'].includes(String(value.totalSource))) return false;
  if (value.reference !== undefined) {
    const r = value.reference;
    if (!object(r) || !text(r.sourceKey) || !text(r.sourceName) || !text(r.vodId) || !text(r.name) || (r.sourceUrl !== undefined && !url(r.sourceUrl))) return false;
  }
  return true;
}
export function validSharedField(table: SyncTable, name: string, value: unknown): boolean {
  if (name === 'watch' && table === 'history') return object(value) && integer(value.episodeIndex) && integer(value.totalEpisodes) && number(value.playbackPosition, 1e9) && number(value.duration, 1e9) && number(value.timestamp) && (value.episodeLabel === undefined || value.episodeLabel === '' || text(value.episodeLabel));
  if (name === 'resume' && table === 'progress') return object(value) && number(value.position, 1e9) && number(value.duration, 1e9) && number(value.updatedAt) && (value.episodeLabel === undefined || value.episodeLabel === '' || text(value.episodeLabel));
  if (!ALLOWED[table].includes(name)) return false;
  // Older poster follows retained the full provider alias list, beyond the four search attempts.
  if (name === 'titleAliases') return Array.isArray(value) && value.length <= 32 && value.every(alias => text(alias, 512));
  if (name === 'progress') return table === 'follows' && validProgress(value);
  if (name === 'availability') return validAvailability(value);
  if (name === 'newUpdate') return typeof value === 'boolean';
  if (['addedAt', 'checkedAt', 'kindCheckedAt', 'continueWatchingDismissedAt'].includes(name)) return number(value);
  if (name === 'kind') return ['movie', 'tv', 'anime', 'unknown'].includes(String(value));
  if (['sourceUrl', 'pic', 'cover'].includes(name)) return url(value);
  if (['doubanId', 'bangumiId'].includes(name)) return typeof value === 'string' && /^\d{1,20}$/.test(value);
  return typeof value === 'string' && value.length <= (name === 'checkError' ? 2048 : name === 'vodId' ? 8192 : 512) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
}
export function validateSyncRequest(input: unknown): SyncRequest {
  if (!object(input) || !text(input.clientId, 80) || !integer(input.cursor, Number.MAX_SAFE_INTEGER) || !number(input.sentAt) || (input.protocol !== undefined && input.protocol !== 2) || (input.serverId !== undefined && !text(input.serverId, 80)) || !Array.isArray(input.operations) || input.operations.length > 200) throw new Error('同步请求格式无效');
  for (const raw of input.operations) {
    if (!object(raw) || !SYNC_TABLES.includes(raw.table as SyncTable) || !text(raw.key, 16384) || !text(raw.id, 100) || !integer(raw.seq, Number.MAX_SAFE_INTEGER) || !integer(raw.base, Number.MAX_SAFE_INTEGER) || !number(raw.at) || !['put', 'patch', 'seed', 'delete', 'clear'].includes(String(raw.kind)) || !object(raw.fields) || raw.entity !== entityKey(raw.table as SyncTable, raw.key)) throw new Error('同步变更格式无效');
    if (raw.kind === 'clear' && raw.key !== '*') throw new Error('清空请求无效');
    for (const [name, change] of Object.entries(raw.fields)) {
      const allowed = raw.table === 'history' && name === 'watch' || raw.table === 'progress' && name === 'resume' || ALLOWED[raw.table as SyncTable].includes(name);
      if (!object(change) || !text(change.id, 100) || !number(change.at) || !allowed || (change.deleted !== true && !validSharedField(raw.table as SyncTable, name, change.value))) throw new Error('同步字段无效');
    }
  }
  return input as unknown as SyncRequest;
}
export function validSharedRecord(table: SyncTable, key: string, value: Record<string, unknown>): boolean {
  if (table === 'history') return (value.titleAliases === undefined || validSharedField(table, 'titleAliases', value.titleAliases)) && value.id === key && key === `${value.sourceKey}_${value.vodId}` && text(value.sourceKey) && text(value.vodId, 8192) && text(value.title) && validSharedField(table, 'watch', pick(value, WATCH)) && (value.continueWatchingDismissedAt === undefined || number(value.continueWatchingDismissedAt));
  if (table === 'progress') return value.key === key && validSharedField(table, 'resume', pick(value, RESUME));
  return (value.titleAliases === undefined || validSharedField(table, 'titleAliases', value.titleAliases)) && value.id === key && text(value.title) && validFollowId(value as unknown as FollowEntry, key) && text(value.titleKey) && number(value.addedAt) && validAvailability(value.availability) && typeof value.newUpdate === 'boolean';
}
export function applySyncField(value: Record<string, unknown>, name: string, change: SyncField): void {
  const group = name === 'watch' ? WATCH : name === 'resume' ? RESUME : undefined;
  if (group) { for (const field of group) delete value[field]; if (!change.deleted) Object.assign(value, pick(change.value as Record<string, unknown>, group)); }
  else if (change.deleted) delete value[name]; else value[name] = change.value;
}
