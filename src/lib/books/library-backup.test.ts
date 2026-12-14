import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bookIdentity, parseBookSources, readLibraryBackup } from './sources';
import { activeBookSources, individualBookGroup } from './source-groups';
import { exportLibrary, importBookSources, importLibrary, libraryDB } from './storage';
import type { BookSourceGroup, LibraryBackup, ReaderPreferences, SavedBook } from './types';

// Text and comic sources deliberately share an origin to catch cross-type ID collisions.
const sources = parseBookSources(JSON.stringify([0, 2].flatMap(type => [1, 2, 3].map(n => ({ bookSourceName: `${type === 2 ? '漫画' : '文本'}-${n}`, bookSourceType: type, bookSourceUrl: `https://backup-${n}.example/`, bookSourceGroup: '原始分类', enabled: n !== 3, preferred: n === 2, searchUrl: '/search?q={{key}}', ruleSearch: { bookList: '.book', name: 'h2@text' }, ruleToc: { chapterList: 'a' }, ruleContent: { content: type === 2 ? 'img@src' : '#text@text' } }))))).sources;
const [text, disabled, comic] = [sources[0], sources[2], sources[3]];
const group = (patch: Partial<BookSourceGroup> = {}): BookSourceGroup => ({ id: 'book-subscription-test', kind: 'subscription', name: '混合订阅', url: 'https://feeds.example/combined.json', sourceIds: [text.id, disabled.id, comic.id], excludedSourceIds: [disabled.id], acceptedSourceIds: [comic.id], createdAt: 1, updatedAt: 10, fetchedAt: 9, ...patch });
const preferences: ReaderPreferences = { theme: 'paper', mode: 'paged', font: 'serif', fontSize: 24, lineHeight: 2, width: 900, comicMode: 'double', comicDirection: 'rtl', comicZoom: 125 };
const saved = (isComic: boolean): SavedBook => {
  const source = isComic ? comic : text, name = '备份测试作品', author = 'YY';
  return { id: bookIdentity(name, author, isComic ? 'comic' : 'text'), contentType: isComic ? 'comic' : 'text', name, author, sourceId: source.id, sourceName: source.bookSourceName, bookUrl: `${source.bookSourceUrl}book/1`, cover: 'https://images.example/cover.jpg', intro: '原创测试资料', kind: isComic ? '漫画' : '小说', wordCount: '十万字', latestChapter: '第二章', followed: true, onShelf: true, shelvedAt: 20, addedAt: 10, updatedAt: 50, updateAttemptAt: 40, status: 'ongoing', progress: { chapterUrl: `${source.bookSourceUrl}chapter/2`, chapterTitle: '第二章', chapterIndex: 1, offset: .6, updatedAt: 45, ...(isComic ? { pageIndex: 7, pageOffset: .25 } : { characterOffset: 320 }) } };
};
beforeEach(async () => { await libraryDB.delete(); await libraryDB.open(); });
afterEach(async () => { vi.restoreAllMocks(); await libraryDB.delete(); });

it('roundtrips mixed subscriptions, independent sources, disabled rules, bookshelf and both reader positions through JSON', async () => {
  await libraryDB.sources.bulkPut(sources);
  await libraryDB.sourceGroups.bulkPut([group(), individualBookGroup([sources[1].id, sources[4].id, sources[5].id], 5)]);
  await libraryDB.books.bulkPut([saved(false), saved(true)]);
  await libraryDB.preferences.put({ id: 'reader', value: preferences });
  await libraryDB.chapters.put({ url: 'https://backup-1.example/chapter/2', sourceId: text.id, content: '缓存不属于备份', savedAt: 1 });
  await libraryDB.sourceHealth.put({ sourceId: text.id, fingerprint: 'old', status: 'ready', checkedAt: 1, ms: 1, steps: [] });
  const exported = JSON.parse(JSON.stringify(await exportLibrary())) as LibraryBackup;
  expect(Object.keys(exported).sort()).toEqual(['books', 'preferences', 'sourceGroups', 'sources']);
  expect(exported.sources).toHaveLength(6);
  expect(new Set(exported.sources.map(s => s.id)).size).toBe(6);
  await libraryDB.delete(); await libraryDB.open(); await importLibrary(readLibraryBackup(exported));
  expect(JSON.parse(JSON.stringify(await exportLibrary()))).toEqual(exported);
  expect(await libraryDB.chapters.count()).toBe(0); expect(await libraryDB.sourceHealth.count()).toBe(0);
  await importLibrary(readLibraryBackup(exported));
  expect(await libraryDB.sources.count()).toBe(6); expect(await libraryDB.books.count()).toBe(2); expect(await libraryDB.sourceGroups.count()).toBe(2);
});

it.each(['name', 'url', 'id'] as const)('preserves each incoming member decision while merging equivalent subscriptions matched by %s', async match => {
  await libraryDB.sources.bulkPut(sources);
  const existing = group({ id: 'existing', sourceIds: [text.id], excludedSourceIds: [text.id], acceptedSourceIds: [], updatedAt: 20 });
  await libraryDB.sourceGroups.put(existing);
  const incoming = group({ id: match === 'id' ? existing.id : 'incoming', name: match === 'url' ? '来自另一设备的名称' : existing.name, url: match === 'name' ? 'https://feeds.example/other.json' : existing.url });
  await importLibrary(readLibraryBackup({ sources, books: [], sourceGroups: [incoming] }));
  const merged = await libraryDB.sourceGroups.get(existing.id);
  expect(merged).toMatchObject({ excludedSourceIds: [text.id, disabled.id], acceptedSourceIds: [comic.id] });
  expect(merged?.sourceIds).toEqual([text.id, disabled.id, comic.id]);
  expect((await libraryDB.sourceGroups.toArray()).filter(g => g.kind === 'subscription')).toHaveLength(1);
  // Importing a previously rejected member must not quietly activate it.
  expect(activeBookSources(await libraryDB.sources.toArray(), await libraryDB.sourceGroups.toArray()).map(s => s.id)).not.toContain(text.id);
  await importLibrary(readLibraryBackup({ sources, books: [], sourceGroups: [incoming] }));
  expect(await libraryDB.sourceGroups.get(existing.id)).toEqual(merged);
});

it('uses the newer decision for shared members, including returning a rejected member to normal membership', async () => {
  await libraryDB.sources.bulkPut(sources);
  await libraryDB.sourceGroups.put(group({ sourceIds: [text.id, comic.id], excludedSourceIds: [text.id], acceptedSourceIds: [comic.id] }));
  await importLibrary(readLibraryBackup({ sources, books: [], sourceGroups: [group({ sourceIds: [text.id, comic.id, disabled.id], excludedSourceIds: [comic.id], acceptedSourceIds: [disabled.id], updatedAt: 30 })] }));
  expect(await libraryDB.sourceGroups.get(group().id)).toMatchObject({ excludedSourceIds: [comic.id], acceptedSourceIds: [disabled.id], updatedAt: 30 });
});

it('rolls back source rules and group merges together if restoring reader preferences fails', async () => {
  await importBookSources([text], true);
  const before = await exportLibrary();
  vi.spyOn(libraryDB.preferences, 'put').mockRejectedValueOnce(new Error('disk unavailable'));
  await expect(importLibrary({ sources, sourceGroups: [group()], books: [saved(true)], preferences })).rejects.toThrow('disk unavailable');
  expect(await exportLibrary()).toEqual(before);
});
