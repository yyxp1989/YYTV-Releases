import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { beforeEach, expect, it, vi } from 'vitest';
import { addFollow, bootstrapSharedData, clearAllHistory, db, deleteShared, dismissContinueWatching, undoContinueWatchingDismissal, putShared, updateShared, upsertHistory, updateHistoryProgress, type HistoryEntry } from './db';
import { continueWatchingItems } from './history-catalog';
import { validateSyncRequest } from './user-sync-model';
import { applySyncResponse, syncUserData, userSyncStatus } from './user-sync';
import { UserStateStore } from './user-state-store';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { followId } from './following';
import { afterEach } from 'vitest';

vi.mock('./client-api', () => ({ api: { syncUserData: vi.fn() } }));
const row = (position = 12): HistoryEntry => ({ id: 'a_1', sourceKey: 'a', vodId: '1', title: 'Shared', year: '2024', kind: 'movie', episodeIndex: 0, totalEpisodes: 1, playbackPosition: position, duration: 1000, timestamp: Date.now() });
let root: string;
beforeEach(async () => { await db.delete(); await db.open(); root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-outbox-')); });
afterEach(async () => { await db.delete(); await fs.rm(root, { recursive: true, force: true }); });
it('atomically coalesces updates while retaining the full initial record and newest position', async () => {
  await putShared('history', row()); const first = (await db.syncOutbox.toArray())[0];
  await updateShared('history', 'a_1', { playbackPosition: 40, timestamp: Date.now() + 100 });
  const pending = await db.syncOutbox.toArray(); expect(pending).toHaveLength(1); expect(pending[0].seq).not.toBe(first.seq); expect(pending[0].kind).toBe('put'); expect(pending[0].fields.title.value).toBe('Shared'); expect(pending[0].fields.watch.value).toMatchObject({ playbackPosition: 40 });
});
it('rolls back both the materialized row and outbox when its transaction fails', async () => {
  await expect(db.transaction('rw', db.history, db.syncMeta, db.syncOutbox, async () => { await putShared('history', row()); throw new Error('rollback'); })).rejects.toThrow('rollback');
  expect(await db.history.count()).toBe(0); expect(await db.syncOutbox.count()).toBe(0);
});
it('keeps a quick pause below ten seconds when history is first created and preserves the playing episode tuple', async () => {
  await upsertHistory(row(4)); expect((await db.history.get('a_1'))?.playbackPosition).toBe(4);
  await updateShared('history', 'a_1', { episodeIndex: 2, episodeLabel: '第3集', playbackPosition: 90 });
  await updateHistoryProgress('a', '1', 8, 1000, { episodeIndex: 0, episodeLabel: '第1集', totalEpisodes: 10 });
  expect(await db.history.get('a_1')).toMatchObject({ episodeIndex: 0, episodeLabel: '第1集', playbackPosition: 8 });
});
it('does not let delayed page entry replace a newer remote episode or a pause recorded before history exists', async () => {
  const opened = row(0), newer = { ...row(90), episodeIndex: 2, episodeLabel: '第3集', timestamp: opened.timestamp + 100 };
  await db.history.put(newer); await upsertHistory(opened); expect(await db.history.get('a_1')).toMatchObject(newer);
  await db.history.clear(); await db.progress.put({ key: 'a_1_0', position: 4, duration: 1000, updatedAt: opened.timestamp + 200 });
  await upsertHistory(opened); expect(await db.history.get('a_1')).toMatchObject({ playbackPosition: 4, timestamp: opened.timestamp + 200 });
});
it('keeps history and follow progress when a player pauses before restoring its media clock', async () => {
  const progress = row(42);
  await upsertHistory(progress);
  const followed = await addFollow({ title: progress.title, year: progress.year, kind: 'movie' });
  const episode = { episodeIndex: 0, episodeLabel: '第1集', totalEpisodes: 1 };
  for (const [position, duration] of [[0, 0], [0, 1000], [42, 0]]) {
    await updateHistoryProgress('a', '1', position, duration, episode);
  }
  expect((await db.history.get(progress.id))?.playbackPosition).toBe(42);
  expect((await db.follows.get(followed.id))?.progress?.playbackPosition).toBe(42);
  await updateHistoryProgress('a', '1', 55, 1000, episode);
  expect((await db.history.get(progress.id))?.playbackPosition).toBe(55);
  expect((await db.follows.get(followed.id))?.progress?.playbackPosition).toBe(55);
});
it('bootstraps legacy records once, merges first local patches and never duplicates provider identities', async () => {
  await db.history.put(row()); await updateShared('history', 'a_1', { kind: 'anime' });
  await bootstrapSharedData(); await bootstrapSharedData(); expect(await db.syncOutbox.count()).toBe(1); const operation = (await db.syncOutbox.toArray())[0]; expect(operation.kind).toBe('put'); expect(operation.fields.kind.value).toBe('anime'); expect(operation.fields.title.value).toBe('Shared');
  const a = await addFollow({ title: 'Shared', year: '2024', doubanId: '123' }), b = await addFollow({ title: 'Shared', year: '2024', bangumiId: '456' }); expect(a.id).toBe(followId(a)); expect(a.id).toBe(b.id); expect(await db.follows.count()).toBe(1);
});
it('acknowledges exactly the sent sequence and preserves a newer local edit during the request', async () => {
  const server = new UserStateStore(root); await putShared('history', row());
  let changed = false;
  await syncUserData(async request => { const response = await server.exchange(request); if (!changed) { changed = true; await updateShared('history', 'a_1', { playbackPosition: 88, timestamp: Date.now() + 100 }); expect((await db.syncOutbox.toArray())[0].seq).not.toBe(request.operations[0].seq); await applySyncResponse(response); expect((await db.history.get('a_1'))?.playbackPosition).toBe(88); expect(await db.syncOutbox.count()).toBe(1); } return response; });
  // A normal retry drains the coalesced edit; receiving server rows creates no further changes.
  await syncUserData(request => server.exchange(request)); expect(await db.syncOutbox.count()).toBe(0); expect((await db.history.get('a_1'))?.playbackPosition).toBe(88);
});
it('migrates version 4 provider IDs and merges duplicate follows without losing progress', async () => {
  await db.delete(); const legacy = new Dexie('libretv');
  legacy.version(4).stores({ history: 'id,timestamp', progress: 'key,updatedAt', searchHistory: 'text,timestamp', liveProbe: 'url', segmentMeta: 'key,episodeKey,lastAccess', downloads: 'id,createdAt', follows: 'id,titleKey,addedAt,checkedAt,doubanId,bangumiId' });
  await legacy.open(); const identity = { title: 'Shared', year: '2024', titleKey: 'shared', availability: { state: 'waiting', episodeCount: 0, previewLabels: [] }, newUpdate: false };
  await legacy.table('follows').bulkPut([{ ...identity, id: 'douban:123', doubanId: '123', addedAt: 5, checkedAt: 10, progress: row(99) }, { ...identity, id: 'bangumi:456', bangumiId: '456', addedAt: 7, checkedAt: 11 }]); legacy.close(); await db.open();
  const entries = await db.follows.toArray(); expect(entries).toHaveLength(1); expect(entries[0]).toMatchObject({ id: followId(identity), addedAt: 5, progress: { playbackPosition: 99 } });
});
it('retains offline changes across reopening IndexedDB and uploads without echo on reconnection', async () => {
  await putShared('history', row(77)); await expect(syncUserData(async () => { throw new Error('offline'); })).rejects.toThrow('offline');
  db.close(); await db.open(); expect(await db.syncOutbox.count()).toBe(1);
  const server = new UserStateStore(root); await syncUserData(request => server.exchange(request)); expect((await db.history.get('a_1'))?.playbackPosition).toBe(77); expect(await db.syncOutbox.count()).toBe(0);
  await syncUserData(request => server.exchange(request)); expect(await db.syncOutbox.count()).toBe(0);
});
it('sends deletions and shared clear-history barriers without touching settings or downloads', async () => {
  const server = new UserStateStore(root); await putShared('history', row()); await putShared('progress', { key: 'a_1_0', position: 12, duration: 1000, updatedAt: Date.now() }); await addFollow({ title: 'Shared', year: '2024' }); await syncUserData(request => server.exchange(request));
  await clearAllHistory(); expect(await db.follows.count()).toBe(1); expect((await db.syncOutbox.toArray()).map(op => op.kind)).toEqual(['clear', 'clear']); await syncUserData(request => server.exchange(request)); expect(await db.history.count()).toBe(0); expect(await db.progress.count()).toBe(0);
  const entry = (await db.follows.toArray())[0]; await deleteShared('follows', entry.id); await syncUserData(request => server.exchange(request)); expect(await db.follows.count()).toBe(0);
});
it('does not apply an out-of-order reply over a newer server revision', async () => {
  await db.syncMeta.put({ key: 'state', clientId: 'x', serverId: 's', cursor: 10 }); await db.history.put(row(100));
  await applySyncResponse({ serverId: 's', cursor: 9, serverTime: Date.now(), acknowledged: [], documents: [{ table: 'history', key: 'a_1', revision: 9, deleted: false, value: row(20) as unknown as Record<string, unknown> }] });
  expect((await db.history.get('a_1'))?.playbackPosition).toBe(100);
});

it('dismisses every source for a shelf title, persists and syncs the choice without deleting history, progress or follows', async () => {
  const server = new UserStateStore(root);
  const histories = [row(77), { ...row(44), id: 'b_1', sourceKey: 'b', timestamp: Date.now() - 100 }, { ...row(), id: 'a_2', vodId: '2', title: 'Other' }];
  for (const entry of histories) await putShared('history', entry);
  await putShared('progress', { key: 'a_1_0', position: 77, duration: 1000, updatedAt: Date.now() });
  await addFollow({ title: 'Shared', year: '2024' });
  await syncUserData(request => server.exchange(validateSyncRequest(request)));
  const dismissal = await dismissContinueWatching('Shared');
  expect(dismissal.map(row => row.id).sort()).toEqual(['a_1', 'b_1']);
  db.close(); await db.open();
  expect(await db.history.count()).toBe(3);
  expect((await db.progress.get('a_1_0'))?.position).toBe(77);
  expect((await db.follows.toArray())[0].progress?.playbackPosition).toBe(77);
  expect(continueWatchingItems(await db.history.toArray()).map(row => row.title)).toEqual(['Other']);
  await syncUserData(request => server.exchange(validateSyncRequest(request)));
  const remote = await server.exchange({ clientId: 'fresh-browser', cursor: 0, sentAt: Date.now(), operations: [] });
  expect(remote.documents.filter(doc => doc.table === 'history' && doc.value?.title === 'Shared').every(doc => Number(doc.value?.continueWatchingDismissedAt) > 0)).toBe(true);
  expect(await db.syncOutbox.count()).toBe(0);
  await upsertHistory({ ...histories[0], playbackPosition: 88, timestamp: dismissal[0].dismissedAt + 100 });
  expect(continueWatchingItems(await db.history.toArray()).some(row => row.title === 'Shared' && row.playbackPosition === 88)).toBe(true);
  await undoContinueWatchingDismissal(dismissal);
  expect((await db.history.get('a_1'))?.playbackPosition).toBe(88);
  expect((await db.history.get('b_1'))?.continueWatchingDismissedAt).toBe(0);
  await syncUserData(request => server.exchange(validateSyncRequest(request)));
  expect(await db.syncOutbox.count()).toBe(0);
});

it('does not let an old undo overwrite a more recent dismissal from another device', async () => {
  await putShared('history', row());
  const dismissal = await dismissContinueWatching('Shared');
  const newer = dismissal[0].dismissedAt + 100;
  await updateShared('history', 'a_1', { continueWatchingDismissedAt: newer });
  await undoContinueWatchingDismissal(dismissal);
  expect((await db.history.get('a_1'))?.continueWatchingDismissedAt).toBe(newer);
  expect(continueWatchingItems(await db.history.toArray())).toHaveLength(0);
});

it('reconciles a recovered empty backup without losing acknowledged history, progress or follows', async () => {
  let server = new UserStateStore(root);
  await putShared('history', row(77)); await putShared('progress', { key: 'a_1_0', position: 77, duration: 1000, updatedAt: Date.now() }); await addFollow({ title: 'Shared', year: '2024' });
  await syncUserData(request => server.exchange(validateSyncRequest(request)));
  const priorEpoch = (await db.syncMeta.get('state'))!.serverId;
  await fs.writeFile(path.join(root, 'state.json'), '{interrupted'); server = new UserStateStore(root);
  await syncUserData(request => server.exchange(validateSyncRequest(request)));
  expect((await db.syncMeta.get('state'))!.serverId).not.toBe(priorEpoch);
  expect((await db.history.get('a_1'))?.playbackPosition).toBe(77); expect((await db.progress.get('a_1_0'))?.position).toBe(77); expect(await db.follows.count()).toBe(1); expect(await db.syncOutbox.count()).toBe(0);
  const remote = await new UserStateStore(root).exchange({ clientId: 'another-device', cursor: 0, sentAt: Date.now(), operations: [] });
  expect(remote.documents.filter(doc => !doc.deleted)).toHaveLength(3);
  expect(remote.serverId).toBe((await db.syncMeta.get('state'))!.serverId);
});

it('preserves a newer acknowledged position and repairs a pending partial record after server rollback', async () => {
  let server = new UserStateStore(root);
  await putShared('history', row(20)); await syncUserData(request => server.exchange(request));
  await updateShared('history', 'a_1', { playbackPosition: 300, timestamp: Date.now() + 100 }); await syncUserData(request => server.exchange(request));
  await updateShared('history', 'a_1', { typeName: '电影' });
  await fs.writeFile(path.join(root, 'state.json'), 'broken'); server = new UserStateStore(root);
  await syncUserData(request => server.exchange(request));
  expect(await db.history.get('a_1')).toMatchObject({ playbackPosition: 300, typeName: '电影' }); expect(await db.syncOutbox.count()).toBe(0);
  const remote = await server.exchange({ clientId: 'new-device', cursor: 0, sentAt: Date.now(), operations: [] });
  expect(remote.documents.find(doc => doc.key === 'a_1')?.value).toMatchObject({ playbackPosition: 300, typeName: '电影' });
});

it('replays acknowledged deletions instead of resurrecting a cancelled follow from the older backup', async () => {
  let server = new UserStateStore(root); const follow = await addFollow({ title: 'Shared', year: '2024' });
  await syncUserData(request => server.exchange(request)); await deleteShared('follows', follow.id); await syncUserData(request => server.exchange(request));
  db.close(); await db.open(); await fs.writeFile(path.join(root, 'state.json'), 'broken'); server = new UserStateStore(root);
  await syncUserData(request => server.exchange(request)); expect(await db.follows.count()).toBe(0); expect(await db.syncOutbox.count()).toBe(0);
  const remote = await server.exchange({ clientId: 'new-device', cursor: 0, sentAt: Date.now(), operations: [] }); expect(remote.documents.find(doc => doc.key === follow.id)?.deleted).toBe(true);
});

it('replays a clear-history barrier when its acknowledgement was lost from the server backup', async () => {
  let server = new UserStateStore(root); await putShared('history', row()); await syncUserData(request => server.exchange(request));
  await clearAllHistory(); await syncUserData(request => server.exchange(request));
  await fs.writeFile(path.join(root, 'state.json'), 'broken'); server = new UserStateStore(root);
  await syncUserData(request => server.exchange(request)); expect(await db.history.count()).toBe(0); expect(await db.progress.count()).toBe(0); expect(await db.syncOutbox.count()).toBe(0);
});

it('repairs an existing durable relative-artwork operation and syncs the whole batch after restart', async () => {
  const server = new UserStateStore(root);
  await putShared('history', { ...row(), sourceUrl: 'https://source.example/api', pic: '//images.example/poster.jpg' });
  await addFollow({ title: 'Another', year: '2024' }); await putShared('progress', { key: 'a_1_0', position: 12, duration: 1000, updatedAt: Date.now() });
  const operation = (await db.syncOutbox.toArray()).find(operation => operation.table === 'history')!;
  operation.fields.pic.value = '//images.example/poster.jpg'; await db.syncOutbox.put(operation);
  await bootstrapSharedData(); db.close(); await db.open();
  await syncUserData(request => server.exchange(validateSyncRequest(request)));
  expect(await db.syncOutbox.count()).toBe(0); expect(await db.history.count()).toBe(1); expect(await db.follows.count()).toBe(1); expect(await db.progress.count()).toBe(1);
  const remote = await server.exchange({ clientId: 'another', cursor: 0, sentAt: Date.now(), operations: [] });
  expect(remote.documents.find(doc => doc.table === 'history')?.value?.pic).toBe('https://images.example/poster.jpg');
});

it('keeps an incompatible record locally while later valid changes and incoming records continue syncing', async () => {
  const server = new UserStateStore(root);
  await putShared('history', { ...row(), title: 'x'.repeat(600) }); await addFollow({ title: 'Another', year: '2024' }); await putShared('progress', { key: 'a_1_0', position: 12, duration: 1000, updatedAt: Date.now() });
  await syncUserData(request => server.exchange(validateSyncRequest(request)));
  expect(await db.history.count()).toBe(1); expect(await db.syncOutbox.count()).toBe(1); expect((await db.syncOutbox.toArray())[0].blocked).toBeTruthy(); expect(userSyncStatus.snapshot().blocked).toBe(1);
  db.close(); await db.open(); await syncUserData(request => server.exchange(validateSyncRequest(request)));
  const remote = await server.exchange({ clientId: 'another', cursor: 0, sentAt: Date.now(), operations: [] }); expect(remote.documents.filter(doc => !doc.deleted)).toHaveLength(2);
  await updateShared('history', 'a_1', { title: 'Shared' }); await syncUserData(request => server.exchange(validateSyncRequest(request)));
  expect(await db.syncOutbox.count()).toBe(0); expect(userSyncStatus.snapshot().blocked).toBe(0); expect(userSyncStatus.snapshot().error).toBeUndefined();
});

it('retains removal intent from a legacy pending queue before acknowledging it', async () => {
  let server = new UserStateStore(root); const followed = await addFollow({ title: 'Shared', year: '2024' }); await syncUserData(request => server.exchange(request));
  await deleteShared('follows', followed.id);
  const meta = (await db.syncMeta.get('state'))!; delete meta.removals; await db.syncMeta.put(meta);
  await syncUserData(request => server.exchange(request)); expect((await db.syncMeta.get('state'))?.removals).toBeTruthy();
  await fs.writeFile(path.join(root, 'state.json'), 'broken'); server = new UserStateStore(root); await syncUserData(request => server.exchange(request)); expect(await db.follows.count()).toBe(0);
});

it('rebases every recovery operation and requests the full epoch again after pending clears', async () => {
  await putShared('history', row()); await bootstrapSharedData(); await db.syncOutbox.clear();
  await db.syncMeta.put({ ...(await db.syncMeta.get('state'))!, serverId: 'old', cursor: 20 }); await clearAllHistory();
  await applySyncResponse({ serverId: 'recovered', cursor: 10, serverTime: Date.now(), acknowledged: [], reset: true, documents: [] });
  expect((await db.syncMeta.get('state'))?.cursor).toBe(0); expect((await db.syncOutbox.toArray()).every(operation => operation.base === 0)).toBe(true);
});

it('keeps remakes, different kinds and distinct provider IDs independent across sync and dismissal', async () => {
  const base = { title: 'Shared', year: '2024' };
  const movie = await addFollow({ ...base, kind: 'movie', doubanId: '101' });
  const tv = await addFollow({ ...base, kind: 'tv', doubanId: '102' });
  expect(movie.id).not.toEqual(tv.id);
  await upsertHistory(row());
  await upsertHistory({ ...row(), kind: 'tv', vodId: '2' });
  await upsertHistory({ ...row(), year: '1994', vodId: '3' });
  const server = new UserStateStore(root);
  await syncUserData(request => server.exchange(request));
  expect((await db.follows.get(movie.id))?.progress?.vodId).toBe('1');
  expect((await db.follows.get(tv.id))?.progress?.vodId).toBe('2');
  expect(continueWatchingItems(await db.history.toArray())).toHaveLength(3);
  expect(await dismissContinueWatching(row())).toHaveLength(1);
  expect(continueWatchingItems(await db.history.toArray())).toHaveLength(2);
  const other = await addFollow({ ...base, kind: 'movie', doubanId: '103' });
  expect(await db.follows.count()).toBe(3);
  expect(other.progress).toBeUndefined();
  await upsertHistory({ ...row(50), vodId: '4' });
  await syncUserData(request => server.exchange(request));
  await db.delete(); await db.open();
  await syncUserData(request => server.exchange(request));
  expect((await db.follows.get(other.id))?.progress).toBeUndefined();
  expect((await db.follows.get(movie.id))?.progress?.vodId).toBe('1');
});

it('syncs progress played under a confirmed anime alias to its original follow', async () => {
  const entry = await addFollow({ title:'原名', year:'2024', kind:'anime', bangumiId:'567', titleAliases:['别名'] });
  await upsertHistory({ ...row(), kind:'anime', title:'别名' });
  expect((await db.follows.get(entry.id))?.progress?.vodId).toBe('1');
  const server = new UserStateStore(root);
  await syncUserData(req => server.exchange(req));
  await db.delete(); await db.open();
  await syncUserData(req => server.exchange(req));
  expect((await db.follows.get(entry.id))?.progress?.vodId).toBe('1');
  expect((await db.follows.get(entry.id))?.titleAliases).toEqual(['别名']);
});

it('accepts old blank labels without carrying a clock to another episode at the same index', async () => {
  const server = new UserStateStore(root);
  await upsertHistory({ ...row(), episodeLabel: '' });
  await syncUserData(req => server.exchange(req));
  expect(await db.syncOutbox.count()).toBe(0);
  await upsertHistory({ ...row(70), episodeLabel: '第2集' });
  await upsertHistory({ ...row(0), episodeLabel: '第1集' });
  expect((await db.history.get('a_1'))?.playbackPosition).toBe(0);
});
