import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { followProgressMatches, type FollowEntry, type FollowProgress } from './following';
import { applySyncField, entityKey, syncId, validSharedRecord, type SyncDocument, type SyncField, type SyncRequest, type SyncResponse, type SyncTable } from './user-sync-model';

interface Clock { id: string; at: number }
interface Stored extends SyncDocument { clocks: Record<string, Clock>; birth: number }
interface State { version: 1; id: string; revision: number; documents: Record<string, Stored>; barriers: Partial<Record<SyncTable, Clock & { revision: number }>>; receipts: string[] }
const newer = (a: Clock, b?: Clock) => !b || a.at > b.at || (a.at === b.at && a.id > b.id);
const activityField = (table: SyncTable) => table === 'history' ? 'watch' : table === 'progress' ? 'resume' : 'addedAt';
const activityAt = (doc: Stored) => doc.clocks[activityField(doc.table)]?.at ?? doc.birth;
const publicDocument = ({ table, key, revision, deleted, value }: Stored): SyncDocument => ({ table, key, revision, deleted, ...(deleted ? {} : { value }) });
export class SyncReloadRequired extends Error {}

/** A single serialized, durable household store; never falls back to empty on damaged data. */
export class UserStateStore {
  private state?: State;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private directory: string) {}
  private async read(): Promise<State> {
    if (this.state) return this.state;
    let found = false;
    for (const name of ['state.json', 'state.backup.json']) {
      try {
        const raw = await fs.readFile(path.join(this.directory, name), 'utf8'); found = true;
        const value = JSON.parse(raw) as State;
        if (value.version !== 1 || !value.id || !Number.isSafeInteger(value.revision) || !value.documents || !value.barriers || !Array.isArray(value.receipts)) throw new Error('invalid state');
        for (const doc of Object.values(value.documents)) if (!doc.clocks || (!doc.deleted && (!doc.value || !validSharedRecord(doc.table, doc.key, doc.value)))) throw new Error('invalid document');
        // Recovery creates a new epoch so clients never mistake rolled-back revisions for current data.
        if (name === 'state.backup.json') { value.id = syncId(); await this.save(value); }
        this.state = value; return value;
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') found = true; }
    }
    if (found) throw new Error('同步数据无法读取，请保留 Sync 文件夹并从备份恢复');
    return this.state = { version: 1, id: syncId(), revision: 0, documents: {}, barriers: {}, receipts: [] };
  }
  private async save(state: State): Promise<void> {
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
    const work = this.queue.then(() => this.perform(request, now));
    this.queue = work.catch(() => {}); return work;
  }
  private async perform(request: SyncRequest, now: number): Promise<SyncResponse> {
    const before = await this.read(), state = structuredClone(before), touched = new Set<string>();
    const reset = request.serverId !== state.id || request.cursor > state.revision;
    // Old cursors and base revisions belong to another epoch. Do not apply or acknowledge them.
    if (request.serverId && reset) {
      if (request.protocol !== 2) throw new SyncReloadRequired('同步资料已恢复，请重新载入页面或更新 YYTV。本机资料已保留。');
      return { serverId: state.id, cursor: state.revision, serverTime: now, acknowledged: [], documents: Object.values(state.documents).map(publicDocument), reset: true };
    }
    const eventClock = (id: string, at: number): Clock => ({ id, at: now - Math.max(0, request.sentAt - at) });
    const revise = (doc: Stored) => { doc.revision = ++state.revision; state.documents[entityKey(doc.table, doc.key)] = doc; };
    for (const op of request.operations) {
      const entity = entityKey(op.table, op.key); touched.add(entity);
      if (state.receipts.includes(op.id)) continue;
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
    }
    // Follow progress comes from the same watch clock even if a follow was added on another device.
    const histories = Object.values(state.documents).filter(d => d.table === 'history' && !d.deleted);
    for (const follow of Object.values(state.documents).filter(d => d.table === 'follows' && !d.deleted)) {
      const matches = histories.filter(h => followProgressMatches(follow.value as unknown as FollowEntry, h.value as unknown as FollowProgress)).sort((a, b) => (b.clocks.watch?.at || 0) - (a.clocks.watch?.at || 0));
      const latest = matches[0], c = latest?.clocks.watch;
      if (c && newer(c, follow.clocks.progress)) { follow.value!.progress = latest.value; follow.clocks.progress = c; revise(follow); }
    }
    if (Object.keys(state.documents).length > 50000) throw new Error('同步记录数量已达到上限');
    state.receipts = state.receipts.slice(-4096);
    if (state.revision !== before.revision || state.receipts.length !== before.receipts.length || state.receipts.at(-1) !== before.receipts.at(-1)) { await this.save(state); this.state = state; }
    const documents = Object.entries(state.documents).filter(([key, doc]) => reset || doc.revision > request.cursor || touched.has(key)).map(([, doc]) => publicDocument(doc));
    return { serverId: state.id, cursor: state.revision, serverTime: now, acknowledged: request.operations.map(op => op.seq!), documents, ...(reset ? { reset: true } : {}) };
  }
}

let singleton: UserStateStore | undefined;
export const userStateStore = () => singleton ??= new UserStateStore(process.env.LIBRETV_SYNC_DIR || path.join(os.homedir(), '.local', 'share', 'libretv', 'sync'));
