import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bookIdentity, parseBookSources, readLibraryBackup } from './sources';
import { INDIVIDUAL_BOOK_GROUP, bookGroupSources } from './source-groups';
import { libraryDB, importBookSources, importBookSubscription, renameBookSubscription, removeBookSubscription, removeBookSources, saveLibraryBook, exportLibrary, importLibrary } from './storage';
import type { LibraryBook } from './types';

const source = (name: string) => parseBookSources(JSON.stringify({ bookSourceName: name, bookSourceUrl: `https://${name}.example.com`, ruleSearch: { bookList: '.book' } })).sources[0];
const a = source('alpha'), b = source('beta'), c = source('gamma');
const book: LibraryBook = { id: bookIdentity('山海', '林川'), name: '山海', author: '林川', sourceId: a.id, sourceName: a.bookSourceName, bookUrl: `${a.bookSourceUrl}book/1`, cover: '', intro: '原创测试简介', kind: '文学', wordCount: '', latestChapter: '' };
const saved = () => saveLibraryBook(book, { followed: true, progress: { chapterUrl: `${a.bookSourceUrl}chapter/1`, chapterTitle: '第一章', chapterIndex: 0, offset: .42, updatedAt: 100 } });
beforeEach(async () => { await libraryDB.delete(); await libraryDB.open(); });
afterEach(async () => { vi.restoreAllMocks(); await libraryDB.delete(); });

it('upgrades version 2 into individual management while preserving all existing data', async () => {
  await libraryDB.delete();
  const old = new Dexie('yytv-library');
  old.version(2).stores({ sources: 'id, enabled', books: 'id, updatedAt, addedAt', preferences: 'id', chapters: 'url, sourceId, savedAt', sourceHealth: 'sourceId, checkedAt, status' });
  await old.open(); await old.table('sources').put({ ...a, enabled: false, preferred: true });
  await old.table('books').put({ ...book, followed: true, addedAt: 1, updatedAt: 1, progress: { offset: .42 } });
  await old.table('sourceHealth').put({ sourceId: a.id, status: 'ready', checkedAt: 1 }); old.close();
  await libraryDB.open();
  expect((await libraryDB.sourceGroups.get(INDIVIDUAL_BOOK_GROUP))?.sourceIds).toEqual([a.id]);
  expect(await libraryDB.sources.get(a.id)).toMatchObject({ enabled: false, preferred: true });
  expect((await libraryDB.books.get(book.id))?.progress?.offset).toBe(.42);
  expect(await libraryDB.sourceHealth.count()).toBe(1);
});
it('imports named subscriptions atomically and reuses URLs without overwriting user choices', async () => {
  await importBookSources([{ ...a, enabled: false, preferred: true }]);
  const beforeBook = await saved();
  const id = await importBookSubscription([a, b], { name: ' 我的订阅 ', url: 'https://feeds.example.com/books' });
  await importBookSubscription([{ ...b, searchUrl: '/new' }, c], { name: '我的订阅', url: 'https://feeds.example.com/books' });
  expect(await libraryDB.sources.count()).toBe(3);
  expect((await libraryDB.sourceGroups.get(id))?.sourceIds).toEqual([a.id, b.id, c.id]);
  expect(await libraryDB.sources.get(a.id)).toMatchObject({ enabled: false, preferred: true });
  expect(await libraryDB.sources.get(b.id)).toMatchObject({ searchUrl: '/new' });
  expect((await libraryDB.sourceGroups.where('kind').equals('subscription').count())).toBe(1);
  expect(await libraryDB.books.get(book.id)).toEqual(beforeBook);
  const groups = await libraryDB.sourceGroups.toArray(), sources = await libraryDB.sources.toArray();
  expect(bookGroupSources(sources, groups, id)).toHaveLength(3);
  expect(bookGroupSources(sources, groups, INDIVIDUAL_BOOK_GROUP).map(s => s.id)).toEqual([a.id]);
});
it('keeps shared sources in other groups when removing them from one subscription', async () => {
  const first = await importBookSubscription([a], { name: '第一组' });
  const second = await importBookSubscription([a, b], { name: '第二组' });
  await removeBookSources([a.id], first);
  expect((await libraryDB.sourceGroups.get(first))?.sourceIds).toEqual([]);
  expect((await libraryDB.sourceGroups.get(second))?.sourceIds).toContain(a.id);
  expect(await libraryDB.sources.get(a.id)).toBeDefined();
  await removeBookSources([a.id], second);
  expect(await libraryDB.sources.get(a.id)).toBeUndefined();
});
it('deletes group-exclusive sources and health records while preserving shared sources and reading data', async () => {
  const beforeBook = await saved();
  await importBookSources([a]); // Legacy manual membership must not keep the removed group's source alive.
  const first = await importBookSubscription([a, b], { name: '旧名称' });
  const second = await importBookSubscription([b], { name: '其他订阅' });
  await libraryDB.sourceHealth.bulkPut([{ sourceId: a.id, fingerprint: 'a', status: 'ready', checkedAt: 1, ms: 1, steps: [] }, { sourceId: b.id, fingerprint: 'b', status: 'ready', checkedAt: 1, ms: 1, steps: [] }]);
  await libraryDB.chapters.put({ url: `${a.bookSourceUrl}chapter/1`, sourceId: a.id, content: '已缓存的正文', savedAt: 1 });
  await libraryDB.sourceGroups.update(first, { excludedSourceIds: [a.id] });
  await renameBookSubscription(first, '新名称');
  expect((await libraryDB.sourceGroups.get(first))?.name).toBe('新名称');
  await expect(renameBookSubscription(first, '其他订阅')).rejects.toThrow('已存在');
  expect(await removeBookSubscription(first)).toEqual({ removed: 1, shared: 1 });
  expect((await libraryDB.sourceGroups.get(INDIVIDUAL_BOOK_GROUP))?.sourceIds).toEqual([]);
  expect((await libraryDB.sourceGroups.get(second))?.sourceIds).toEqual([b.id]);
  expect(await libraryDB.sources.get(a.id)).toBeUndefined();
  expect(await libraryDB.sourceHealth.get(a.id)).toBeUndefined();
  expect(await libraryDB.sourceHealth.get(b.id)).toBeDefined();
  expect(await libraryDB.sources.count()).toBe(1);
  expect(await libraryDB.books.get(book.id)).toEqual(beforeBook);
  expect(await libraryDB.chapters.count()).toBe(1);
  expect(bookGroupSources(await libraryDB.sources.toArray(), await libraryDB.sourceGroups.toArray(), INDIVIDUAL_BOOK_GROUP)).toEqual([]);
});
it('rolls back group, source, manual-membership and health removal together if a write fails', async () => {
  await importBookSources([a]); const id = await importBookSubscription([a], { name: '原子删除' });
  await libraryDB.sourceHealth.put({ sourceId: a.id, fingerprint: 'a', status: 'ready', checkedAt: 1, ms: 1, steps: [] });
  vi.spyOn(libraryDB.sourceHealth, 'bulkDelete').mockRejectedValueOnce(new Error('disk unavailable'));
  await expect(removeBookSubscription(id)).rejects.toThrow('disk unavailable');
  expect(await libraryDB.sourceGroups.get(id)).toBeDefined();
  expect(await libraryDB.sources.get(a.id)).toBeDefined();
  expect(await libraryDB.sourceHealth.get(a.id)).toBeDefined();
  expect((await libraryDB.sourceGroups.get(INDIVIDUAL_BOOK_GROUP))?.sourceIds).toEqual([a.id]);
});
it.each(['text', 'comic'] as const)('removes only %s members of a mixed subscription, preserving the other type and reading data', async type => {
  const comic = parseBookSources(JSON.stringify({ ...a, bookSourceType: 2, bookSourceName: '漫画源' })).sources[0];
  await importBookSources([a, comic], true); await saved();
  const beforeBook = await libraryDB.books.get(book.id), id = await importBookSubscription([a, comic], { name: '混合订阅' });
  await libraryDB.sourceGroups.update(id, { excludedSourceIds: [a.id], acceptedSourceIds: [comic.id] });
  await libraryDB.sourceHealth.bulkPut([a, comic].map(s => ({ sourceId: s.id, fingerprint: 'test', status: 'ready', checkedAt: 1, ms: 1, steps: [] })));
  const removed = type === 'text' ? a : comic, kept = type === 'text' ? comic : a;
  expect(await removeBookSubscription(id, type)).toEqual({ removed: 1, shared: 0 });
  expect(await libraryDB.sourceGroups.get(id)).toMatchObject({ sourceIds: [kept.id], excludedSourceIds: type === 'text' ? [] : [a.id], acceptedSourceIds: type === 'comic' ? [] : [comic.id] });
  expect(await libraryDB.sources.get(removed.id)).toBeUndefined(); expect(await libraryDB.sourceHealth.get(removed.id)).toBeUndefined();
  expect(await libraryDB.sources.get(kept.id)).toEqual(kept); expect(await libraryDB.sourceHealth.get(kept.id)).toBeDefined();
  expect((await libraryDB.sourceGroups.get(INDIVIDUAL_BOOK_GROUP))?.sourceIds).toEqual([kept.id]);
  expect(await libraryDB.books.get(book.id)).toEqual(beforeBook);
  expect(await removeBookSubscription(id, type === 'text' ? 'comic' : 'text')).toEqual({ removed: 1, shared: 0 });
  expect(await libraryDB.sourceGroups.get(id)).toBeUndefined();
});
it('rolls back scoped mixed-subscription removal when a write fails', async () => {
  const comic = parseBookSources(JSON.stringify({ ...a, bookSourceType: 2 })).sources[0];
  const id = await importBookSubscription([a, comic], { name: '混合订阅' });
  vi.spyOn(libraryDB.sourceHealth, 'bulkDelete').mockRejectedValueOnce(new Error('disk unavailable'));
  await expect(removeBookSubscription(id, 'comic')).rejects.toThrow('disk unavailable');
  expect((await libraryDB.sourceGroups.get(id))?.sourceIds).toEqual([a.id, comic.id]);
  expect(await libraryDB.sources.count()).toBe(2);
});
it('normalizes the independent-source label in old backups without changing membership or IDs', () => {
  const legacy = readLibraryBackup({ sources: [a], books: [], sourceGroups: [{ id: INDIVIDUAL_BOOK_GROUP, kind: 'individual', name: '单个添加', sourceIds: [a.id], createdAt: 1, updatedAt: 1 }] });
  expect(legacy.sourceGroups?.[0]).toMatchObject({ id: INDIVIDUAL_BOOK_GROUP, name: '独立书源', sourceIds: [a.id] });
});
it('rejects invalid subscription imports without partial writes or resurrecting deleted groups', async () => {
  await expect(importBookSubscription([a], { name: ' ' })).rejects.toThrow('名称');
  await expect(importBookSubscription([a], { name: '测试', url: 'file:///etc/passwd' })).rejects.toThrow('地址');
  await expect(importBookSubscription([a], { name: '测试', id: 'deleted-subscription' })).rejects.toThrow('已移除');
  expect(await libraryDB.sources.count()).toBe(0);
  expect(await libraryDB.sourceGroups.count()).toBe(0);
});
it('roundtrips subscription membership and reading progress in library backups', async () => {
  await saved(); await importBookSources([a]);
  const id = await importBookSubscription([a, b], { name: '外部书源', url: 'https://feeds.example.com/books' });
  const backup = readLibraryBackup(JSON.parse(JSON.stringify(await exportLibrary())));
  await libraryDB.delete(); await libraryDB.open(); await importLibrary(backup);
  expect((await libraryDB.sourceGroups.get(id))?.sourceIds).toEqual([a.id, b.id]);
  expect((await libraryDB.sourceGroups.get(INDIVIDUAL_BOOK_GROUP))?.sourceIds).toEqual([a.id]);
  expect((await libraryDB.books.get(book.id))?.progress?.offset).toBe(.42);
  await importLibrary(backup); expect(await libraryDB.sources.count()).toBe(2);
  expect(await libraryDB.sourceGroups.count()).toBe(2);
});
it('accepts older backups without groups and rejects dangling group references before restoring', async () => {
  const legacy = readLibraryBackup({ sources: [a], books: [] }); await importLibrary(legacy);
  expect((await libraryDB.sourceGroups.get(INDIVIDUAL_BOOK_GROUP))?.sourceIds).toEqual([a.id]);
  expect(() => readLibraryBackup({ ...legacy, sourceGroups: [{ id: 'test', name: '测试', kind: 'subscription', sourceIds: ['missing-source'], createdAt: 1, updatedAt: 1 }] })).toThrow('分组');
  expect(await libraryDB.sources.count()).toBe(1);
});
