import { afterEach, beforeEach, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { SqliteSyncPersistence } from './user-state-sqlite';
import { SyncReloadRequired, UserStateStore } from './user-state-store';
import { entityKey, sharedChanges, validateSyncRequest, type SyncOperation, type SyncRequest, type SyncResponse, type SyncTable } from './user-sync-model';
import { followId, followTitleKey, waitingAvailability } from './following';

let root: string, server: UserStateStore, seq: number;
const now = 1800000000000;
const history = (position = 20, time = now) => ({ id: 'a_1', sourceKey: 'a', sourceUrl: 'https://fixture.invalid/cms', vodId: '1', title: 'Shared Film', year: '2024', kind: 'tv', episodeIndex: 0, totalEpisodes: 10, playbackPosition: position, duration: 1000, timestamp: time });
const follow = () => ({ id: followId({ title: 'Shared Film', year: '2024' }), titleKey: followTitleKey('Shared Film'), title: 'Shared Film', year: '2024', addedAt: now, availability: waitingAvailability(), newUpdate: false });
function op(table: SyncTable, value: Record<string, unknown>, kind: SyncOperation['kind'] = 'put', at = now, base = 0, before?: Record<string, unknown>): SyncOperation {
  const key = String(table === 'progress' ? value.key : value.id);
  return { seq: ++seq, id: `op-${seq}`, entity: entityKey(table, key), table, key, kind, base, at, fields: ['put', 'patch', 'seed'].includes(kind) ? sharedChanges(table, before, value, at, 'fixture', kind === 'seed') : {} };
}
const request = (operations: SyncOperation[] = [], previous?: SyncResponse, sentAt = now): SyncRequest => validateSyncRequest({ clientId: 'fixture', cursor: previous?.cursor || 0, serverId: previous?.serverId, sentAt, operations });
const value = (result: SyncResponse, table = 'history', key = 'a_1') => result.documents.find(doc => doc.table === table && doc.key === key);
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-sync-unit-')); server = new UserStateStore(root); seq = 0; });
afterEach(async () => { await server.close(); await fs.rm(root, { recursive: true, force: true }); });

it('merges old records on first connection and returns only deltas thereafter', async () => {
  const first = await server.exchange(request([op('history', history(), 'seed')]), now);
  expect(first.reset).toBe(true); expect(value(first)?.value).toMatchObject(history());
  expect((await server.exchange(request([], first), now)).documents).toEqual([]);
  expect(value(await server.exchange(request(), now))?.value).toMatchObject(history());
});
it('preserves a newer playback tuple while independently applying delayed classification', async () => {
  const first = await server.exchange(request([op('history', history())]), now);
  const watched = { ...history(200, now + 200), episodeIndex: 3, episodeLabel: '第4集' };
  await server.exchange(request([op('history', watched, 'patch', now + 200, first.cursor, history())], first, now + 200), now + 200);
  const result = await server.exchange(request([op('history', { ...history(), typeName: '国产剧' }, 'patch', now + 100, first.cursor, history())], first, now + 300), now + 300);
  expect(value(result)?.value).toMatchObject({ ...watched, typeName: '国产剧' });
});
it('uses the last viewing operation rather than the largest position, including clock skew', async () => {
  const first = await server.exchange(request([op('history', history(800))]), now);
  const at = now + 1000 + 3600000;
  const result = await server.exchange(request([op('history', history(30, at), 'patch', at, first.cursor, history(800))], first, at), now + 1000);
  expect(value(result)?.value?.playbackPosition).toBe(30);
  const stale = await server.exchange(request([op('history', history(900, now + 100), 'patch', now + 100, first.cursor, history(800))], first, now + 2000), now + 2000);
  expect(value(stale)?.value?.playbackPosition).toBe(30);
});
it('returns corrective documents for stale writes and makes a retried batch idempotent', async () => {
  const operations = [op('history', history())], first = await server.exchange(request(operations), now);
  const second = await server.exchange(request(operations, first, now + 100), now + 100);
  expect(second.cursor).toBe(first.cursor); expect(value(second)?.value).toEqual(value(first)?.value); expect(second.acknowledged).toEqual([1]);
});
it('does not retimestamp coalesced fields already acknowledged in an earlier batch', async () => {
  const initial = op('history', history()), first = await server.exchange(request([initial]), now);
  const second = await server.exchange(request([op('history', history(200, now + 100), 'patch', now + 100, first.cursor, history())], first, now + 100), now + 100);
  const coalesced = { ...initial, id: 'coalesced', seq: ++seq, fields: { ...initial.fields, ...sharedChanges('history', history(), { ...history(), kind: 'movie' }, now + 200, 'other') } };
  const result = await server.exchange(request([coalesced], second, now + 200), now + 200);
  expect(value(result)?.value).toMatchObject({ playbackPosition: 200, kind: 'movie' });
});
it('propagates deletion, fences offline seeds and patches, and permits an explicit new follow', async () => {
  const entry = follow(), first = await server.exchange(request([op('follows', entry)]), now);
  const deleted = await server.exchange(request([op('follows', entry, 'delete', now + 100, first.cursor)], first, now + 100), now + 100);
  expect(value(deleted, 'follows', entry.id)?.deleted).toBe(true);
  for (const kind of ['seed', 'patch'] as const) {
    const stale = await server.exchange(request([op('follows', { ...entry, newUpdate: true }, kind, now, first.cursor)], first, now + 200), now + 200);
    expect(value(stale, 'follows', entry.id)?.deleted).toBe(true);
  }
  const restored = await server.exchange(request([op('follows', entry, 'put', now + 300, deleted.cursor)], deleted, now + 300), now + 300);
  expect(value(restored, 'follows', entry.id)?.deleted).toBe(false);
});
it('clear fences unknown offline keys and preserves items explicitly added after clearing', async () => {
  const first = await server.exchange(request([op('history', history())]), now);
  const clear: SyncOperation = { ...op('history', { id: '*' }, 'clear', now + 100, first.cursor) };
  const cleared = await server.exchange(request([clear], first, now + 100), now + 100);
  const old = { ...history(), id: 'b_2', sourceKey: 'b', vodId: '2' };
  const stale = await server.exchange(request([op('history', old, 'seed', now + 200)], first, now + 200), now + 200);
  expect(value(stale, 'history', 'b_2')?.deleted).toBe(true);
  const restored = await server.exchange(request([op('history', history(0, now + 300), 'put', now + 300, cleared.cursor)], cleared, now + 300), now + 300);
  expect(value(restored)?.value?.playbackPosition).toBe(0);
});
it('hydrates follow progress from already-shared history and keeps availability changes independent', async () => {
  const first = await server.exchange(request([op('history', history(90))]), now);
  const entry = follow(), second = await server.exchange(request([op('follows', entry)], first), now);
  expect(value(second, 'follows', entry.id)?.value?.progress).toMatchObject({ playbackPosition: 90 });
  const third = await server.exchange(request([op('follows', { ...entry, checkedAt: now + 100, availability: { state: 'episodes', episodeCount: 6, latestEpisode: 6, previewLabels: [] } }, 'patch', now + 100, second.cursor, entry)], second, now + 100), now + 100);
  expect(value(third, 'follows', entry.id)?.value?.progress).toMatchObject({ playbackPosition: 90 });
});
it('clears old viewing activity even if classification was refreshed after the clear action', async () => {
  const first = await server.exchange(request([op('history', history())]), now);
  const updated = await server.exchange(request([op('history', { ...history(), kindCheckedAt: now + 200 }, 'patch', now + 200, first.cursor, history())], first, now + 200), now + 200);
  const result = await server.exchange(request([op('history', { id: '*' }, 'clear', now + 100, first.cursor)], updated, now + 300), now + 300);
  expect(value(result)?.deleted).toBe(true);
  const old = { ...history(), id: 'b_2', sourceKey: 'b', vodId: '2', kindCheckedAt: now + 400 };
  const stale = await server.exchange(request([op('history', old, 'seed', now + 400)], first, now + 400), now + 400);
  expect(value(stale, 'history', 'b_2')?.deleted).toBe(true);
});
it('rejects an old offline removal of history that has since been actively watched again', async () => {
  const first = await server.exchange(request([op('history', history())]), now);
  const watched = await server.exchange(request([op('history', history(100, now + 300), 'patch', now + 300, first.cursor, history())], first, now + 300), now + 300);
  const stale = await server.exchange(request([op('history', history(), 'delete', now + 100, first.cursor)], watched, now + 400), now + 400);
  expect(value(stale)?.value?.playbackPosition).toBe(100);
});
it('serializes concurrent writers and survives complete store reconstruction', async () => {
  await Promise.all([server.exchange(request([op('history', history())]), now), server.exchange(request([op('progress', { key: 'a_1_0', position: 20, duration: 1000, updatedAt: now })]), now)]);
  server = new UserStateStore(root); const result = await server.exchange(request(), now);
  expect(result.documents.filter(d => !d.deleted)).toHaveLength(2); expect((await fs.stat(path.join(root, 'state.json'))).mode & 0o777).toBe(0o600);
});
it('recovers a damaged primary from its previous backup, and refuses silently replacing two corrupt files', async () => {
  const first = await server.exchange(request([op('history', history())]), now);
  await server.exchange(request([op('history', history(100, now + 100), 'patch', now + 100, first.cursor, history())], first, now + 100), now + 100);
  await fs.writeFile(path.join(root, 'state.json'), 'broken'); server = new UserStateStore(root);
  expect(value(await server.exchange(request(), now))?.value?.playbackPosition).toBe(20);
  await fs.writeFile(path.join(root, 'state.backup.json'), 'broken');
  await fs.writeFile(path.join(root, 'state.json'), 'broken');
  await expect(new UserStateStore(root).exchange(request(), now)).rejects.toThrow('同步数据无法读取');
});
it('validates table/field allowlists, bounded values and complete playback groups', () => {
  const valid = request([op('history', history())]); expect(() => validateSyncRequest(valid)).not.toThrow();
  for (const fields of [{ position: { id: 'x', at: now, value: 20 } }, { watch: { id: 'x', at: now, value: { playbackPosition: 3 } } }, { title: { id: 'x', at: now, value: 'x'.repeat(1000) } }]) expect(() => validateSyncRequest({ ...valid, operations: [{ ...valid.operations[0], fields }] })).toThrow();
  expect(() => validateSyncRequest({ ...valid, operations: Array(201).fill(valid.operations[0]) })).toThrow();
});
it('persists and synchronizes completion and authoritative episode totals without altering progress',async()=>{
  const entry=follow(), initial=await server.exchange(request([op('follows',{...entry,availability:{state:'episodes',latestEpisode:12,episodeCount:12,previewLabels:[],totalEpisodes:24,totalSource:'douban'}})]),now);
  const result=await server.exchange(request([op('follows',{...entry,availability:{state:'episodes',latestEpisode:24,episodeCount:24,previewLabels:[],totalEpisodes:24,totalSource:'douban',completed:true}},'patch',now+100,initial.cursor,{...entry,availability:initial.documents[0].value!.availability})],initial,now+100),now+100);
  expect(value(result,'follows',entry.id)?.value?.availability).toMatchObject({completed:true,totalEpisodes:24,totalSource:'douban'});
  expect(value(await new UserStateStore(root).exchange(request(),now+200),'follows',entry.id)?.value?.availability).toMatchObject({completed:true,totalEpisodes:24});
});

it('handshakes a changed epoch before accepting an old-epoch operation or acknowledgement', async () => {
  const initial = await server.exchange(request([op('history', history())]), now);
  const pending = op('history', history(700, now + 100), 'patch', now + 100, initial.cursor, history());
  const mismatched = { ...request([pending], initial, now + 100), serverId: 'old-epoch', protocol: 2 as const };
  const reset = await server.exchange(mismatched, now + 100); expect(reset.reset).toBe(true); expect(reset.acknowledged).toEqual([]); expect(value(reset)?.value?.playbackPosition).toBe(20);
  await expect(server.exchange({ ...mismatched, protocol: undefined }, now + 100)).rejects.toBeInstanceOf(SyncReloadRequired);
});

const sqliteBinary = process.env.YYTV_TEST_SYNC_STORE;
function sqliteStore() {
  return new UserStateStore(root, new SqliteSyncPersistence(root, sqliteBinary!));
}

it.skipIf(!sqliteBinary)('migrates a revision with tombstones and receipts, then reopens and writes only to SQLite', async () => {
  const records = Array.from({ length: 280 }, (_, index) => ({
    ...history(), id: 'a_' + index, vodId: String(index), title: 'Movie ' + index,
  }));
  const first = await server.exchange(request(records.slice(0, 140).map(row => op('history', row))), now);
  const second = await server.exchange(request(records.slice(140).map(row => op('history', row)), first), now);
  const remove = op('history', records[279], 'delete', now + 1, second.cursor);
  const third = await server.exchange(request([remove], second, now + 1), now + 1);
  const oldFile = path.join(root, 'state.json');
  const oldContents = await fs.readFile(oldFile, 'utf8');
  const initial = await server.exchange(request(), now + 2);

  await server.close();
  server = sqliteStore();
  await server.ready();
  expect(await server.exchange(request(), now + 2)).toEqual(initial);
  const duplicate = await server.exchange(request([remove], third, now + 2), now + 2);
  expect(duplicate.cursor).toBe(third.cursor);
  expect(duplicate.documents[0].deleted).toBe(true);
  const clear = op('history', { id: '*' }, 'clear', now + 3, third.cursor);
  const cleared = await server.exchange(request([clear], third, now + 3), now + 3);
  expect(cleared.documents).toHaveLength(279);
  expect(cleared.documents.every(doc => doc.deleted)).toBe(true);
  await server.close();
  server = sqliteStore();
  expect((await server.exchange(request(), now + 4)).documents.every(doc => doc.deleted)).toBe(true);
  expect(await fs.readFile(oldFile, 'utf8')).toBe(oldContents);
  expect((await fs.stat(path.join(root, 'state.sqlite'))).mode & 0o777).toBe(0o600);
});

it.skipIf(!sqliteBinary)('refuses damaged JSON and a missing migrated database', async () => {
  await server.close();
  server = sqliteStore();
  await fs.writeFile(path.join(root, 'state.json'), 'damaged');
  await expect(server.ready()).rejects.toThrow('同步数据无法读取');
  await expect(fs.stat(path.join(root, 'state.sqlite'))).rejects.toMatchObject({ code: 'ENOENT' });
  await fs.rm(path.join(root, 'state.json'));
  await server.ready();
  await server.close();
  await fs.rm(path.join(root, 'state.sqlite'));
  server = sqliteStore();
  await expect(server.ready()).rejects.toThrow('找不到已迁移的同步数据库');
});

it.skipIf(!sqliteBinary)('recovers the previous JSON backup with a new sync identity', async () => {
  const first = await server.exchange(request([op('history', history(45))]), now);
  await server.exchange(request([op('history', history(60, now + 1), 'patch', now + 1, first.cursor, history(45))], first, now + 1), now + 1);
  await server.close();
  await fs.writeFile(path.join(root, 'state.json'), 'damaged');
  server = sqliteStore();
  const state = await server.exchange({ ...request([], first, now + 2), protocol: 2 }, now + 2);
  expect(state.serverId).not.toBe(first.serverId);
  expect(state.reset).toBe(true);
  expect(state.acknowledged).toEqual([]);
  expect(value(state)?.value?.playbackPosition).toBe(45);
});

it.skipIf(!sqliteBinary)('rolls back a native transaction interrupted before its commit', async () => {
  await server.close();
  server = sqliteStore();
  const first = await server.exchange(request([op('history', history(70))]), now);
  await server.close();
  const child = spawn(sqliteBinary!, [path.join(root, 'state.sqlite')], { stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = once(child, 'close');
  const reader = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  try {
    const send = async (request: object) => {
      child.stdin.write(JSON.stringify(request) + '\n');
      return JSON.parse((await reader.next()).value).result;
    };
    const { documents, ...metadata } = await send({ action: 'load' });
    await send({ action: 'begin', metadata: { ...metadata, revision: metadata.revision + 1 } });
    await send({ action: 'append', documents: [[entityKey('history', 'a_1'), { ...documents['history:a_1'], deleted: true }]] });
  } finally {
    child.kill('SIGKILL');
    await exited;
  }
  server = sqliteStore();
  const restored = await server.exchange(request(), now);
  expect(restored).toEqual({ ...first, acknowledged: [] });
});
