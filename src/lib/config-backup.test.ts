import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { db, exportConfig, importConfig, type HistoryEntry } from './db';
import { readConfigBackup, summarizeConfigBackup } from './config-backup';
import { legacyFollowId, followId, followTitleKey, type FollowEntry } from './following';
import { createThrottledStorage, flushPendingPersistStrict, PERSIST_KEY } from './persist-storage';
import { applySyncResponse, syncUserData } from './user-sync';
import { UserStateStore } from './user-state-store';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

vi.mock('./client-api', () => ({ api: { syncUserData: vi.fn() } }));
const now = Date.now();
const history = (patch: Partial<HistoryEntry> = {}): HistoryEntry => ({ id: 'source_123', sourceKey: 'source', sourceUrl: 'https://fixture.invalid/api', vodId: '123', title: '备份测试番', year: '2026', kind: 'anime', typeName: '日本动漫', episodeIndex: 2, episodeLabel: '第03集', totalEpisodes: 12, playbackPosition: 123.5, duration: 1440, timestamp: now, ...patch });
const follow = (patch: Partial<FollowEntry> = {}): FollowEntry => ({ title: '备份测试番', year: '2026', kind: 'anime', id: followId(history()), titleKey: followTitleKey(history().title), doubanId: '12345', bangumiId: '67890', addedAt: now - 1000, checkedAt: now, availability: { state: 'episodes', latestEpisode: 6, episodeCount: 6, totalEpisodes: 12, totalSource: 'douban', previewLabels: ['PV'] }, newUpdate: true, progress: history(), ...patch });
const settings = JSON.stringify({ version: 7, state: { customAPIs: [{ key: 'source', name: '备份源', url: 'https://fixture.invalid/api' }], subscriptions: [], liveSubscriptions: [], selectedKeys: ['source'], autoplayNext: false, skipMarks: { test: { segments: [{ start: 0, end: 60 }], enabled: true } } } });
const file = (data: Record<string, unknown>, name = 'YYTV-Settings') => JSON.stringify({ name, cfgVer: '3.0.0', data });
let storage: Map<string, string>, directory: string;
beforeEach(async () => {
  storage = new Map();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } });
  await db.delete(); await db.open(); directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-backup-test-'));
});
afterEach(async () => { vi.restoreAllMocks(); flushPendingPersistStrict(); vi.unstubAllGlobals(); await db.delete(); await fs.rm(directory, { recursive: true, force: true }); });

it('round-trips actual settings, complete follow state, modern history and multiple episode positions into an empty profile', async () => {
  createThrottledStorage().setItem(PERSIST_KEY, settings);
  await db.history.put(history()); await db.follows.put(follow());
  const positions = [{ key: 'source_123_0', position: 25.25, duration: 1440, updatedAt: now - 20 }, { key: 'source_123_2', position: 123.5, duration: 1440, updatedAt: now }];
  await db.progress.bulkPut(positions);
  await db.downloads.put({ id: 'private-download', url: 'https://fixture.invalid/file', title: '下载', format: 'TS', status: 'completed', finished: 1, total: 1, errorNum: 0, createdAt: now, updatedAt: now });
  const exported = await exportConfig(), config = JSON.parse(exported);
  expect(config).toMatchObject({ name: 'YYTV-Settings', cfgVer: '3.0.0' });
  expect(config.data[PERSIST_KEY]).toBe(settings); expect(JSON.parse(config.data.followingList)).toEqual([follow()]); expect(JSON.parse(config.data.playbackProgress)).toEqual(positions);
  expect(exported).not.toContain('private-download'); expect(config.data).not.toHaveProperty('syncMeta');
  expect(summarizeConfigBackup(exported)).toContain('1 部关注影片'); expect(summarizeConfigBackup(exported)).toContain('2 条逐集播放进度');
  await db.history.clear(); await db.progress.clear(); await db.follows.clear(); localStorage.removeItem(PERSIST_KEY);
  await importConfig(exported);
  expect(await db.history.toArray()).toEqual([history()]); expect(await db.follows.toArray()).toEqual([follow()]); expect(await db.progress.toArray()).toEqual(positions); expect(localStorage.getItem(PERSIST_KEY)).toBe(settings);
  expect(await db.downloads.count()).toBe(1); expect(new Set((await db.syncOutbox.toArray()).map(op => op.table))).toEqual(new Set(['history', 'follows', 'progress']));
});

it('restores history exported by the previously released YYTV, which the legacy-only importer skipped', async () => {
  const data = { viewingHistory: JSON.stringify([history()]), [PERSIST_KEY]: settings };
  await importConfig(JSON.stringify({ name: 'LibreTV-Settings', cfgVer: '2.0.0', data }));
  expect(await db.history.get('source_123')).toEqual(history());
  expect(await db.progress.get('source_123_2')).toMatchObject({ position: 123.5, duration: 1440 });
});

it('keeps shelf dismissals through export/import while retaining the original watch position', async () => {
  await db.history.put(history({ continueWatchingDismissedAt: now + 100 }));
  const exported = await exportConfig();
  await db.history.clear();
  await importConfig(exported);
  expect(await db.history.get('source_123')).toMatchObject({ playbackPosition: 123.5, continueWatchingDismissedAt: now + 100 });
  expect(await db.progress.get('source_123_2')).toMatchObject({ position: 123.5 });
  expect(() => readConfigBackup(file({ viewingHistory: JSON.stringify([history({ continueWatchingDismissedAt: -1 })]) }))).toThrow('观看历史格式不正确');
});

it('migrates old sourceCode/vod_id history without storing obsolete playlist URLs and reconstructs episode resume', async () => {
  await db.follows.put(follow({ progress: undefined }));
  await importConfig(file({ viewingHistory: JSON.stringify([{ sourceCode: 'source', vod_id: 123, title: '备份测试番', year: '2026', episodes: ['one', 'two', 'three'], episodeIndex: 2, playbackPosition: 60, duration: 100, timestamp: now + 100 }]) }, 'LibreTV-Settings'));
  expect(await db.history.get('source_123')).toMatchObject({ sourceKey: 'source', vodId: '123', episodeIndex: 2, totalEpisodes: 3, playbackPosition: 60 });
  expect(await db.history.get('source_123')).not.toHaveProperty('episodes');
  expect(await db.progress.get('source_123_2')).toMatchObject({ position: 60 });
  expect((await db.follows.toArray())[0].progress).toMatchObject({ episodeIndex: 2, playbackPosition: 60 });
});

it('merges without clearing existing records and keeps newer history, progress and episode counts', async () => {
  const current = history({ timestamp: now + 100, playbackPosition: 300 });
  await db.history.bulkPut([current, history({ id: 'other_99', sourceKey: 'other', vodId: '99', title: '原有电影' })]);
  await db.progress.put({ key: 'source_123_2', position: 300, duration: 1440, updatedAt: now + 100 });
  await db.follows.put(follow({ progress: current, availability: { state: 'episodes', episodeCount: 8, latestEpisode: 8, previewLabels: [] } }));
  await importConfig(file({ viewingHistory: JSON.stringify([history()]), followingList: JSON.stringify([follow()]), playbackProgress: JSON.stringify([{ key: 'source_123_2', position: 12, duration: 1440, updatedAt: now - 1 }]) }));
  expect(await db.history.count()).toBe(2); expect((await db.history.get('source_123'))?.playbackPosition).toBe(300); expect((await db.progress.get('source_123_2'))?.position).toBe(300);
  expect((await db.follows.toArray())[0]).toMatchObject({ availability: { latestEpisode: 8, totalEpisodes: 12 }, progress: { playbackPosition: 300 } });
});

it('retains unrelated follows and resume rows when importing a settings-only legacy file', async () => {
  await db.follows.put(follow()); await db.progress.put({ key: 'x', position: 20, duration: 100, updatedAt: now });
  await importConfig(file({ [PERSIST_KEY]: settings }, 'LibreTV-Settings'));
  expect(await db.follows.toArray()).toEqual([follow()]); expect(await db.progress.count()).toBe(1); expect(await db.syncOutbox.count()).toBe(0);
});

it('uses a newer per-episode position in history and follow summaries instead of linking to an older resume point', async () => {
  await importConfig(file({ viewingHistory: JSON.stringify([history()]), followingList: JSON.stringify([follow()]), playbackProgress: JSON.stringify([{ key: 'source_123_2', position: 500, duration: 1440, updatedAt: now + 100 }]) }));
  expect(await db.history.get('source_123')).toMatchObject({ episodeIndex: 2, playbackPosition: 500, timestamp: now + 100 });
  expect((await db.follows.toArray())[0].progress).toMatchObject({ episodeIndex: 2, playbackPosition: 500, timestamp: now + 100 });
});

it.each([
  { followingList: '[bad' }, { followingList: '{}' }, { viewingHistory: JSON.stringify([{ sourceKey: 'source', vodId: '123', playbackPosition: -10 }]) },
  { playbackProgress: JSON.stringify([{ key: 'a', position: -1, duration: 1, updatedAt: now }]) },
  { followingList: JSON.stringify([follow({ progress: { ...history(), episodeIndex: -1 } })]) },
  { [PERSIST_KEY]: '{"state":[]}' },
])('rejects invalid sections before changing any settings, existing data or pending sync operations: %j', async invalid => {
  localStorage.setItem(PERSIST_KEY, settings); await db.history.put(history());
  const originalSettings = localStorage.getItem(PERSIST_KEY), originalRows = await db.history.toArray();
  await expect(importConfig(file({ [PERSIST_KEY]: JSON.stringify({ state: { autoplayNext: true }, version: 7 }), ...invalid }))).rejects.toThrow();
  expect(localStorage.getItem(PERSIST_KEY)).toBe(originalSettings); expect(await db.history.toArray()).toEqual(originalRows); expect(await db.syncOutbox.count()).toBe(0);
});

it('aborts the database import and its outbox if writing restored settings fails', async () => {
  localStorage.setItem(PERSIST_KEY, settings); await db.history.put(history({ playbackPosition: 500, timestamp: now + 100 }));
  vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
  await expect(importConfig(file({ [PERSIST_KEY]: settings, followingList: JSON.stringify([follow()]) }))).rejects.toThrow('quota');
  expect(await db.follows.count()).toBe(0); expect(await db.syncOutbox.count()).toBe(0); expect((await db.history.toArray())[0].playbackPosition).toBe(500); expect(localStorage.getItem(PERSIST_KEY)).toBe(settings);
});

it('restores previous settings if IndexedDB aborts after the localStorage write', async () => {
  localStorage.setItem(PERSIST_KEY, settings);
  const replacement = JSON.stringify({ state: { autoplayNext: true }, version: 7 });
  const write = localStorage.setItem.bind(localStorage);
  // Abort the enclosing transaction immediately after storage succeeds, simulating a commit failure.
  const Dexie = (await import('dexie')).default;
  vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => { write(key, value); if (value === replacement) Dexie.currentTransaction?.abort(); });
  await expect(importConfig(file({ [PERSIST_KEY]: replacement, followingList: JSON.stringify([follow()]) }))).rejects.toThrow();
  expect(localStorage.getItem(PERSIST_KEY)).toBe(settings); expect(await db.follows.count()).toBe(0); expect(await db.syncOutbox.count()).toBe(0);
});

it('selects the newest 100 history entries by timestamp instead of taking file order', async () => {
  const rows = Array.from({ length: 105 }, (_, i) => history({ id: `source_${i}`, vodId: String(i), timestamp: now + i }));
  await importConfig(file({ viewingHistory: JSON.stringify(rows) }));
  expect(await db.history.count()).toBe(100); expect(await db.history.get('source_0')).toBeUndefined(); expect(await db.history.get('source_104')).toBeDefined();
});

it('keeps imported data pending during an in-flight old pull and shares it bidirectionally after reconnection', async () => {
  const server = new UserStateStore(directory); await syncUserData(request => server.exchange(request));
  const meta = (await db.syncMeta.get('state'))!;
  const old = await server.exchange({ clientId: meta.clientId, serverId: meta.serverId, cursor: meta.cursor, sentAt: now, operations: [] });
  await importConfig(file({ viewingHistory: JSON.stringify([history()]), followingList: JSON.stringify([follow()]) }));
  await applySyncResponse(old); expect(await db.follows.count()).toBe(1); expect(await db.history.count()).toBe(1);
  await expect(syncUserData(async () => { throw new Error('offline'); })).rejects.toThrow('offline'); expect(await db.syncOutbox.count()).toBeGreaterThan(0);
  await syncUserData(request => server.exchange(request)); expect(await db.syncOutbox.count()).toBe(0);
  const state = await server.exchange({ clientId: 'another-device', cursor: 0, sentAt: Date.now(), operations: [] });
  expect(state.documents.find(doc => doc.table === 'follows')?.value?.progress).toMatchObject({ episodeIndex: 2, playbackPosition: 123.5 });
  expect(state.documents.find(doc => doc.table === 'progress')?.value).toMatchObject({ position: 123.5 });
});

it('rejects incompatible, empty and newer-schema files with no silent success', () => {
  for (const content of ['no json', file({}, 'other'), file({}), JSON.stringify({ name: 'YYTV-Settings', cfgVer: '9.0.0', data: { followingList: '[]' } })]) expect(() => readConfigBackup(content)).toThrow();
});

it('keeps a legacy follow key and a distinct provider record across repeated backup imports and sync', async () => {
  const id = legacyFollowId(history());
  const original = follow({ id, titleAliases: ['甲', '乙', '丙', '丁', '戊'] });
  const other = follow({ id, doubanId: '99999', bangumiId: undefined, progress: undefined });
  const backup = file({ followingList: JSON.stringify([original, other]) });
  await importConfig(backup);
  await importConfig(backup);
  const server = new UserStateStore(directory);
  await syncUserData(request => server.exchange(request));
  await db.delete(); await db.open();
  await syncUserData(request => server.exchange(request));
  expect(await db.follows.count()).toBe(2);
  expect((await db.follows.get(id))?.progress?.playbackPosition).toBe(123.5);
  expect((await db.follows.get(id))?.titleAliases).toEqual(original.titleAliases);
  expect((await db.follows.get(followId(other)))?.doubanId).toBe('99999');
});

it('removes legacy H visibility on load, export and import while keeping other H preferences', async () => {
  const raw = JSON.stringify({ version: 7, state: { adultPageEnabled: true, adultAutoMetadata: false, adultHiddenSections: ['short'] } });
  const expected = { version: 7, state: { adultAutoMetadata: false, adultHiddenSections: ['short'] } };
  storage.set(PERSIST_KEY, raw);
  const backup = JSON.parse(await exportConfig());
  expect(JSON.parse(backup.data[PERSIST_KEY])).toEqual(expected);
  expect(JSON.parse(await createThrottledStorage().getItem(PERSIST_KEY) as string)).toEqual(expected);
  expect(JSON.parse(storage.get(PERSIST_KEY)!)).toEqual(expected);
  storage.clear();
  await importConfig(file({ [PERSIST_KEY]: raw }));
  expect(JSON.parse(storage.get(PERSIST_KEY)!)).toEqual(expected);
});
