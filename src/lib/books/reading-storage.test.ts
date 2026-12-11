import 'fake-indexeddb/auto';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { libraryDB, saveBookProgress, saveLibraryBook, exportLibrary, importLibrary, switchBookSource, journalBookProgress, recoverBookProgress } from './storage';
import { bookIdentity, readLibraryBackup } from './sources';
import type { SavedBook } from './types';
import { desktopReadingLibrary } from './lan-reading-desktop';

const original = (): SavedBook => ({ id: bookIdentity('审计书籍', '林川'), name: '审计书籍', author: '林川', sourceId: 'source-a', sourceName: '来源 A', bookUrl: 'https://a.example/book', cover: '', intro: '', kind: '网络小说', latestChapter: '第二章', wordCount: '', status: 'ongoing', followed: true, onShelf: true, addedAt: 1, updatedAt: 10, progress: { chapterTitle: '第二章', chapterUrl: 'https://a.example/chapter/2', chapterIndex: 1, offset: .7, updatedAt: 10 } });
const alternate = (a = original()): SavedBook => ({ ...a, sourceId: 'source-b', sourceName: '来源 B', bookUrl: 'https://b.example/book', tocUrl: 'https://b.example/toc', updatedAt: 20, progress: { ...a.progress!, chapterUrl: 'https://b.example/chapter/2', updatedAt: 20 } });
beforeEach(async () => { await libraryDB.delete(); await libraryDB.open(); });
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); await libraryDB.delete(); });

it('shares enabled reading sources without headers and applies web membership and progress to the Mac database', async () => {
  const book = original();
  await libraryDB.sources.bulkPut([
    { id: book.sourceId, bookSourceUrl: 'https://a.example/sub?token=fixture', bookSourceName: '书源', enabled: true, header: 'fixture-cookie', ruleSearch: {} },
    { id: 'comic', bookSourceUrl: 'https://comic.example/', bookSourceName: '漫画源', bookSourceType: 2, enabled: true },
    { id: 'off', bookSourceUrl: 'https://b.example/', bookSourceName: '停用', enabled: false },
    { id: 'excluded', bookSourceUrl: 'https://c.example/', bookSourceName: '订阅排除', enabled: true },
  ]);
  await libraryDB.sourceGroups.put({ id: 'group', name: '订阅', kind: 'subscription', sourceIds: ['excluded'], excludedSourceIds: ['excluded'], createdAt: 1, updatedAt: 1 });
  await libraryDB.books.put(book);
  const read = () => desktopReadingLibrary({ part: 'reading' });
  const change = (input: unknown) => desktopReadingLibrary({ part: 'reading-change', change: input });

  const snapshot = await read();
  expect(snapshot).toMatchObject({ sources: [{ id: 'comic' }, { id: book.sourceId, bookSourceUrl: 'https://a.example' }], books: [book] });
  expect(JSON.stringify(snapshot)).not.toMatch(/fixture|excluded|停用/);
  expect(await desktopReadingLibrary({ part: 'reading-source', sourceId: 'excluded' })).toEqual({ source: undefined });
  await change({ action: 'follow', book, followed: false });
  await change({ action: 'shelf', book, onShelf: false });
  await change({ action: 'progress', book, progress: { ...book.progress!, updatedAt: 20, offset: .8 } });
  expect(await libraryDB.books.get(book.id)).toMatchObject({ followed: false, onShelf: false, progress: { offset: .8 } });
  await saveLibraryBook(book, { followed: true });
  await saveBookProgress(book, { ...book.progress!, updatedAt: 30, offset: .9 });
  await change({ action: 'progress', book: { ...book, sourceId: 'other' }, progress: { ...book.progress!, updatedAt: 40, offset: .5 } });
  await change({ action: 'progress', book, progress: { ...book.progress!, updatedAt: 21, offset: .3 } });
  expect(await read()).toMatchObject({ books: [{ followed: true, onShelf: false, progress: { offset: .9, updatedAt: 30 } }] });
});

it.each(['source-id', 'book-url'])('ignores stale progress when the %s binding has changed', async field => {
  const stale = original(), current = field === 'source-id' ? alternate(stale) : { ...alternate(stale), sourceId: stale.sourceId };
  await libraryDB.books.put(current);
  await saveBookProgress(stale, { ...stale.progress!, offset: .9, updatedAt: 30 });
  expect(await libraryDB.books.get(stale.id)).toEqual(current);
});
it('saves only reading position without reverting completion, new chapters or membership', async () => {
  const stale = original(), current = { ...stale, status: 'completed' as const, latestChapter: '完结章', followed: false, onShelf: false };
  await libraryDB.books.put(current);
  await saveBookProgress(stale, { ...stale.progress!, offset: .8, updatedAt: 30 });
  expect(await libraryDB.books.get(stale.id)).toMatchObject({ status: 'completed', latestChapter: '完结章', followed: false, onShelf: false, progress: { offset: .8 } });
});
it('a stale bookmark action preserves the current source and metadata', async () => {
  const stale = original(), current = { ...alternate(stale), status: 'completed' as const, latestChapter: '完结章' };
  await libraryDB.books.put(current); await saveLibraryBook(stale, { followed: false });
  expect(await libraryDB.books.get(stale.id)).toMatchObject({ sourceId: current.sourceId, bookUrl: current.bookUrl, status: 'completed', latestChapter: '完结章', followed: false, progress: current.progress });
});
it('commits a confirmed source and chapter together while preserving shelf and follow edits', async () => {
  const expected = original(), target = alternate(); await libraryDB.books.put({ ...expected, followed: false });
  await switchBookSource(expected, target, target.progress!, new AbortController().signal);
  expect(await libraryDB.books.get(expected.id)).toMatchObject({ sourceId: target.sourceId, bookUrl: target.bookUrl, progress: target.progress, onShelf: true, followed: false });
});
it('cancellation rolls back even when it arrives during the final source write', async () => {
  const expected = original(), target = alternate(), controller = new AbortController(); await libraryDB.books.put(expected);
  const put = libraryDB.books.put.bind(libraryDB.books);
  vi.spyOn(libraryDB.books, 'put').mockImplementationOnce(value => { controller.abort(); return put(value); });
  await expect(switchBookSource(expected, target, target.progress!, controller.signal)).rejects.toThrow();
  expect(await libraryDB.books.get(expected.id)).toEqual(expected);
});
it.each(['cancelled', 'other-source', 'other-progress'])('rejects a stale or %s source operation before mutation', async reason => {
  const expected = original(), target = alternate(), controller = new AbortController();
  const current = reason === 'other-source' ? alternate() : reason === 'other-progress' ? { ...expected, progress: { ...expected.progress!, updatedAt: 99 } } : expected;
  await libraryDB.books.put(current); if (reason === 'cancelled') controller.abort();
  await expect(switchBookSource(expected, target, target.progress!, controller.signal)).rejects.toThrow();
  expect(await libraryDB.books.get(expected.id)).toEqual(current);
});
it('restores the source owning the only saved progress instead of attaching it to the newer empty source', async () => {
  const a = original(); await libraryDB.books.put(a); const backup = readLibraryBackup(await exportLibrary());
  await libraryDB.books.put({ ...alternate(), progress: undefined }); await importLibrary(backup);
  expect(await libraryDB.books.get(a.id)).toMatchObject({ sourceId: a.sourceId, bookUrl: a.bookUrl, progress: a.progress });
});
it.each([false, true])('cross-source import keeps the newest reading binding (incoming wins: %s)', async incomingWins => {
  const a = { ...original(), updatedAt: 1000, progress: { ...original().progress!, updatedAt: incomingWins ? 30 : 10 } }, b = alternate();
  await libraryDB.books.put(b); await importLibrary({ sources: [], books: [a] });
  const owner = incomingWins ? a : b;
  expect(await libraryDB.books.get(a.id)).toMatchObject({ sourceId: owner.sourceId, bookUrl: owner.bookUrl, progress: owner.progress });
});
it('treats a changed book URL under the same source as a separate reading binding', async () => {
  const a = original(), b = { ...alternate(), sourceId: a.sourceId }; await libraryDB.books.put(b);
  await importLibrary({ sources: [], books: [{ ...a, updatedAt: 1000 }] });
  expect(await libraryDB.books.get(a.id)).toMatchObject({ sourceId: b.sourceId, bookUrl: b.bookUrl, progress: b.progress });
});
it('same-location import keeps newer metadata and membership with the newest chapter position', async () => {
  const a = original(); await libraryDB.books.put({ ...a, progress: { ...a.progress!, offset: .9, updatedAt: 50 } });
  await importLibrary({ sources: [], books: [{ ...a, followed: false, status: 'completed', updatedAt: 100 }] });
  expect(await libraryDB.books.get(a.id)).toMatchObject({ followed: false, status: 'completed', progress: { offset: .9, updatedAt: 50 } });
});
it('does not replay a recovery journal after the book URL changes under the same source', async () => {
  const values = new Map<string, string>(); vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) || null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) });
  const a = original(), b = { ...alternate(), sourceId: a.sourceId }; journalBookProgress(a, { ...a.progress!, updatedAt: 99 });
  expect(recoverBookProgress(b)).toEqual(b.progress);
});
