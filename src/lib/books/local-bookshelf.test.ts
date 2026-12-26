import 'fake-indexeddb/auto';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { readBookshelf } from './local-bookshelf';
import { libraryDB } from './storage';
import { sourceFingerprint } from './source-health';
import { readBookToc, readText } from './local-cache';
import type { BookSource, SavedBook } from './types';
import { bookApi } from './client';
vi.mock('./client', () => ({ bookApi: vi.fn() }));

const source = { id: 'novel-source', enabled: true, bookSourceName: '测试', bookSourceUrl: 'https://books.example', ruleContent: { content: '#text' } } as BookSource;
const chapter = { index: 7, title: '第八章', url: 'https://books.example/8' };
const book: SavedBook = { id: 'book-test', sourceId: source.id, sourceName: '测试', bookUrl: 'https://books.example/b',
  name: '测试书', author: 'YY', latestChapter: chapter.title, intro: '简介', kind: '小说', wordCount: '', cover: '',
  onShelf: true, followed: false, addedAt: 1, updatedAt: 2, unread: true,
  progress: { chapterIndex: 7, chapterTitle: chapter.title, chapterUrl: chapter.url, offset: .25, updatedAt: 2 } };
const part = 'local-bookshelf' as const;
const content = { part, action: 'content' as const, id: book.id, index: 7 };
const api = vi.mocked(bookApi);
beforeEach(async () => {
  await Promise.all(libraryDB.tables.map(table => table.clear()));
  await libraryDB.sources.put(source);
  await libraryDB.books.bulkPut([book, { ...book, id: 'book-private', onShelf: false, followed: true },
    { ...book, id: 'comic-demo', contentType: 'comic' }]);
  api.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

it('lists only shelf novels, omits URLs and excludes even directly addressed comics and followed books', async () => {
  const list = await readBookshelf({ part, action: 'list' });
  expect(list).toMatchObject({ data: { books: [{ id: book.id }] } });
  const detail = await readBookshelf({ part, action: 'detail', id: book.id });
  expect(detail).toMatchObject({ data: { progress: { chapterIndex: 7, offset: .25 } } });
  expect(JSON.stringify([list, detail])).not.toContain('https:');
  for (const id of ['comic-demo', 'book-private', 'missing']) expect((await readBookshelf({ ...content, id })).status).toBe(404);
  expect(api).not.toHaveBeenCalled();
});

it('prefers partial TXT downloads, then cache, without mutating cache metadata, shelf, or reading progress', async () => {
  api.mockResolvedValueOnce([chapter]).mockResolvedValueOnce('缓存');
  await readBookToc(source, book);
  await readText(source, book, chapter);
  api.mockReset();
  const before = await libraryDB.mediaCache.toArray();
  await libraryDB.downloads.put({ id: 'download', book, chapters: [chapter], fingerprint: sourceFingerprint(source),
    receipt: 'receipt', filename: 'book.txt', status: 'completed', done: 1, bytes: 30, pages: 0, current: '', createdAt: 1, updatedAt: 2 });
  const read = vi.fn().mockResolvedValueOnce('下载');
  vi.stubGlobal('window', { libreTVDesktop: { libraryDownloadChapter: read } });
  expect(await readBookshelf(content)).toMatchObject({ data: { from: 'download', content: '下载' } });
  expect(read.mock.calls[0][0].position).toBe(0);
  expect(await readBookshelf(content)).toMatchObject({ data: { from: 'cache', content: '缓存' } });
  expect(await libraryDB.mediaCache.toArray()).toEqual(before);
  await libraryDB.mediaBodies.clear();
  expect(await readBookshelf({ part, action: 'chapters', id: book.id })).toEqual({ status: 200, data: { id: book.id, chapters: [{ index: 7, title: '第八章' }] } });
  expect(api).not.toHaveBeenCalled();
  expect(await libraryDB.books.get(book.id)).toEqual(book);
});

it('uses the book source silently only when needed and keeps upstream errors private', async () => {
  api.mockResolvedValueOnce([chapter]).mockResolvedValueOnce('在线').mockRejectedValueOnce(Error('sensitive'));
  expect(await readBookshelf(content)).toMatchObject({ data: { from: 'online', content: '在线' } });
  expect(await readBookshelf(content)).toEqual({ status: 502 });
  expect(await readBookshelf({ ...content, index: 8 })).toEqual({ status: 404 });
  expect(api.mock.calls.map(args => args[1])).toEqual(['chapters','content','content']);
  expect(api.mock.calls.every(args => args[4]?.verification === 'silent')).toBe(true);
  expect(await libraryDB.books.get(book.id)).toEqual(book);
  expect(await libraryDB.mediaBodies.count()).toBe(0);
});

it('does not contact a disabled source', async () => {
  await libraryDB.sources.update(source.id, { enabled: false });
  expect(await readBookshelf(content)).toEqual({ status: 409, reason: 'disabled' });
  await libraryDB.sources.delete(source.id);
  expect(await readBookshelf(content)).toEqual({ status: 409, reason: 'missing' });
  await libraryDB.books.update(book.id, { sourceId: 'catalog:qidian', catalog: { provider: 'qidian', itemId: '123', kind: 'web', url: book.bookUrl } });
  expect(await readBookshelf(content)).toEqual({ status: 409, reason: 'unbound' });
  expect(api).not.toHaveBeenCalled();
});
