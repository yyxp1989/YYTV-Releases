import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { SqliteSyncPersistence } from './user-state-sqlite';
import { followProgressMatches, followTitleKey, type FollowEntry, type FollowProgress } from './following';
import { applySyncField, entityKey, syncId, validSharedRecord, type SyncDocument, type SyncField, type SyncRequest, type SyncResponse, type SyncTable } from './user-sync-model';

interface Clock { id: string; at: number }
export interface SyncStoredDocument extends SyncDocument { clocks: Record<string, Clock>; birth: number }
export interface SyncState { version: 1; id: string; revision: number; documents: Record<string, SyncStoredDocument>; barriers: Partial<Record<SyncTable, Clock & { revision: number }>>; receipts: string[] }
export type SyncStateMetadata = Omit<SyncState, 'documents'>;
type State = SyncState;
type Stored = SyncStoredDocument;
export interface SyncPersistence {
  read(): Promise<State | undefined>;
  initialize(state: State): Promise<void>;
  commit(metadata: SyncStateMetadata, changed: Array<[string, Stored]>): Promise<void>;
  close(): Promise<void>;
}
const newer = (a: Clock, b?: Clock) => !b || a.at > b.at || (a.at === b.at && a.id > b.id);
const activityField = (table: SyncTable) => table === 'history' ? 'watch' : table === 'progress' ? 'resume' : 'addedAt';
const activityAt = (doc: Stored) => doc.clocks[activityField(doc.table)]?.at ?? doc.birth;
const publicDocument = ({ table, key, revision, deleted, value }: Stored): SyncDocument => ({ table, key, revision, deleted, ...(deleted ? {} : { value }) });
export class SyncReloadRequired extends Error {}

/** A single serialized, durable household store; never falls back to empty on damaged data. */
export class UserStateStore {
  private state?: State;
  private queue: Promise<unknown> = Promise.resolve();
  private closing = false;
  constructor(private directory: string, private persistence?: SyncPersistence) {}
  private async read(): Promise<State> {
    if (this.state) return this.state;
    if (this.persistence) {
      const value = await this.persistence.read();
      if (value) return this.state = this.validate(value);
      const legacy = await this.readLegacy();
      const state = legacy?.state ?? this.empty();
      if (legacy?.recovered) state.id = syncId();
      await this.persistence.initialize(state);
      return this.state = state;
    }
    const legacy = await this.readLegacy();
    if (!legacy) return this.state = this.empty();
    if (legacy.recovered) {
      legacy.state.id = syncId();
      await this.save(legacy.state);
    }
    return this.state = legacy.state;
  }
  private async readLegacy() {
    let found = false;
    for (const name of ['state.json', 'state.backup.json']) {
      try {
        const raw = await fs.readFile(path.join(this.directory, name), 'utf8'); found = true;
        const value = this.validate(JSON.parse(raw) as State);
        return { state: value, recovered: name === 'state.backup.json' };
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') found = true; }
    }
    if (found) throw new Error('同步数据无法读取，请保留 Sync 文件夹并从备份恢复');
    return undefined;
  }
  private empty(): State {
    return { version: 1, id: syncId(), revision: 0, documents: {}, barriers: {}, receipts: [] };
  }
  private validate(value: State): State {
    if (value.version !== 1 || !value.id || !Number.isSafeInteger(value.revision) || !value.documents || !value.barriers || !Array.isArray(value.receipts)) throw new Error('invalid state');
    for (const doc of Object.values(value.documents)) if (!doc.clocks || (!doc.deleted && (!doc.value || !validSharedRecord(doc.table, doc.key, doc.value)))) throw new Error('invalid document');
    return value;
  }
  private async save(state: State, changed: ReadonlySet<string> = new Set()): Promise<void> {
    if (this.persistence) {
      const { documents, ...metadata } = state;
      try { await this.persistence.commit(metadata, [...changed].map(key => [key, documents[key]])); }
      catch (error) {
        // A lost reply can follow a successful commit. Reload before accepting a retry.
        this.state = undefined;
        throw error;
      }
      return;
    }
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const file = path.join(this.directory, 'state.json'), temporary = path.join(this.directory, `state-${syncId()}.tmp`);
    const handle = await fs.open(temporary, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify(state)); await handle.sync(); } finally { await handle.close(); }
    // Backup the last readable committed state, including after recovery from a broken primary.
    if (this.state) {
      const backup = path.join(this.directory, 'backup.tmp');
      await fs.writeFile(backup, JSON.stringify(this.state), { mode: 0o600 });
      await fs.rename(backup, path.join(this.directory, 'state.backup.json'));
    }
    await fs.rename(temporary, file);
  }
  exchange(request: SyncRequest, now = Date.now()): Promise<SyncResponse> {
    return this.enqueue(() => this.perform(request, now));
  }
  ready(): Promise<void> {
    return this.enqueue(async () => { await this.read(); });
  }
  async close() {
    this.closing = true;
    await this.queue;
    await this.persistence?.close();
  }
  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error('同步服务正在关闭'));
    const work = this.queue.then(run);
    this.queue = work.catch(() => {});
    return work;
  }
  private async perform(request: SyncRequest, now: number): Promise<SyncResponse> {
    const before = await this.read();
    const reset = request.serverId !== before.id || request.cursor > before.revision;
    // Old cursors and base revisions belong to another epoch. Do not apply or acknowledge them.
    if (request.serverId && reset) {
      if (request.protocol !== 2) throw new SyncReloadRequired('同步资料已恢复，请重新载入页面或更新 YYTV。本机资料已保留。');
      return { serverId: before.id, cursor: before.revision, serverTime: now, acknowledged: [], documents: Object.values(before.documents).map(publicDocument), reset: true };
    }
    const state: State = { ...before, documents: { ...before.documents }, barriers: { ...before.barriers }, receipts: [...before.receipts] };
    const touched = new Set<string>();
    const changed = new Set<string>();
    const receipts = new Set(state.receipts);
    const eventClock = (id: string, at: number): Clock => ({ id, at: now - Math.max(0, request.sentAt - at) });
    const revise = (doc: Stored) => {
      const key = entityKey(doc.table, doc.key);
      doc.revision = ++state.revision;
      state.documents[key] = doc;
      changed.add(key);
    };
    for (const op of request.operations) {
      const entity = entityKey(op.table, op.key); touched.add(entity);
      if (receipts.has(op.id)) continue;
      const intentAt = ['seed', 'put'].includes(op.kind) ? op.fields[activityField(op.table)]?.at ?? op.at : op.at;
      const clock = eventClock(op.id, intentAt), barrier = state.barriers[op.table];
      if (op.kind === 'clear') {
        if (newer(clock, barrier)) {
          state.barriers[op.table] = { ...clock, revision: ++state.revision };
          for (const doc of Object.values(state.documents)) if (doc.table === op.table && !doc.deleted && activityAt(doc) <= clock.at) {
            revise({ ...doc, value: undefined, deleted: true, birth: clock.at, clocks: { deletion: clock } });
          }
        }
      } else {
        const prior = state.documents[entity];
        if (barrier && op.base < barrier.revision && clock.at <= barrier.at) {
          // A table clear also fences keys the server has never seen from an offline device.
          if (!prior) revise({ table: op.table, key: op.key, deleted: true, revision: 0, birth: clock.at, clocks: { deletion: clock } });
        } else if (op.kind === 'delete') {
          if (!prior || (clock.at >= activityAt(prior) && newer(clock, prior.clocks.deletion))) revise({ table: op.table, key: op.key, deleted: true, revision: 0, birth: clock.at, clocks: { deletion: clock } });
        } else if (!(prior?.deleted && (op.kind !== 'put' || reset || (op.base < prior.revision && clock.at <= (prior.clocks.deletion?.at || 0))))) {
          if (!prior && op.kind === 'patch') continue;
          const doc: Stored = prior && !prior.deleted ? structuredClone(prior) : { table: op.table, key: op.key, deleted: false, revision: 0, birth: clock.at, clocks: {}, value: { [op.table === 'progress' ? 'key' : 'id']: op.key } };
          let changed = false;
          for (const [name, field] of Object.entries(op.fields)) {
            const c = eventClock(field.id, field.at);
            if (doc.clocks[name]?.id === c.id || !newer(c, doc.clocks[name])) continue;
            applySyncField(doc.value!, name, field as SyncField); doc.clocks[name] = c; changed = true;
          }
          if (changed && validSharedRecord(op.table, op.key, doc.value!)) revise(doc);
        }
      }
      state.receipts.push(op.id);
      receipts.add(op.id);
    }
    this.reconcileFollowing(state.documents, revise);
    if (Object.keys(state.documents).length > 50000) throw new Error('同步记录数量已达到上限');
    state.receipts = state.receipts.slice(-4096);
    if (state.revision !== before.revision || state.receipts.length !== before.receipts.length || state.receipts.at(-1) !== before.receipts.at(-1)) { await this.save(state, changed); this.state = state; }
    const documents = Object.entries(state.documents).filter(([key, doc]) => reset || doc.revision > request.cursor || touched.has(key)).map(([, doc]) => publicDocument(doc));
    return { serverId: state.id, cursor: state.revision, serverTime: now, acknowledged: request.operations.map(op => op.seq!), documents, ...(reset ? { reset: true } : {}) };
  }
  private reconcileFollowing(documents: State['documents'], revise: (doc: Stored) => void): void {
    const histories = new Map<string, Stored[]>();
    const follows: Stored[] = [];
    for (const doc of Object.values(documents)) {
      if (doc.deleted) continue;
      if (doc.table === 'follows') follows.push(doc);
      if (doc.table !== 'history') continue;
      const key = followTitleKey((doc.value as unknown as FollowProgress).title);
      const entries = histories.get(key);
      if (entries) entries.push(doc);
      else histories.set(key, [doc]);
    }
    for (const follow of follows) {
      const entry = follow.value as unknown as FollowEntry;
      let latest: Stored | undefined;
      for (const history of histories.get(followTitleKey(entry.title)) ?? []) {
        if (latest && (latest.clocks.watch?.at ?? 0) >= (history.clocks.watch?.at ?? 0)) continue;
        if (followProgressMatches(entry, history.value as unknown as FollowProgress)) latest = history;
      }
      const clock = latest?.clocks.watch;
      if (latest && clock && newer(clock, follow.clocks.progress)) {
        revise({ ...follow, value: { ...follow.value, progress: latest.value }, clocks: { ...follow.clocks, progress: clock } });
      }
    }
  }

}

let singleton: UserStateStore | undefined;
export function userStateStore() {
  const directory = process.env.LIBRETV_SYNC_DIR || path.join(os.homedir(), '.local', 'share', 'libretv', 'sync');
  const executable = process.env.LIBRETV_SYNC_STORE_BIN;
  return singleton ??= new UserStateStore(directory, executable ? new SqliteSyncPersistence(directory, executable) : undefined);
}

export const closeUserStateStore = () => singleton?.close();
