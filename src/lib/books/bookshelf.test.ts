import 'fake-indexeddb/auto';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { bookCanCheckUpdates, bookUpdateDue, shelfBookKind, SHELF_UPDATE_INTERVAL } from './bookshelf';
import { checkBookUpdates } from './book-updates';
import { libraryDB, saveLibraryBook, importBookSources, saveBookProgress, exportLibrary, importLibrary } from './storage';
import { setBookOnShelf, moveBookToShelf } from './shelf-actions';
import { parseBookSources, bookIdentity, readLibraryBackup } from './sources';
import type { SavedBook, LibraryBook } from './types';

const source = parseBookSources('{"bookSourceName":"测试书源","bookSourceUrl":"https://books.example/","ruleSearch":{}}').sources[0];
let now = 2000000000000;
const book = (name: string, patch: Partial<SavedBook> = {}): SavedBook => ({ id: bookIdentity(name, '林川'), name, author: '林川', sourceId: source.id, sourceName: source.bookSourceName, bookUrl: `https://books.example/${encodeURIComponent(name)}`, cover: '', intro: '', kind: '网络小说', latestChapter: '第二章', wordCount: '', status: 'ongoing', onShelf: true, followed: false, addedAt: now, updatedAt: now, ...patch });
const deps = (sourceDetail = vi.fn(async (_source, before) => ({ ...before, latestChapter: '第三章' })), catalogDetail = vi.fn(async before => ({ ...before, latestChapter: '第三章' }))) => ({ now: () => now, sourceDetail, catalogDetail });
beforeEach(async () => { now = 2000000000000; await libraryDB.delete(); await libraryDB.open(); await importBookSources([source]); });
afterEach(async () => { vi.restoreAllMocks(); await libraryDB.delete(); });

it('only schedules positively identified ongoing web novels; publication evidence overrides serial flags', () => {
  expect(bookCanCheckUpdates(book('网文'))).toBe(true);
  for (const patch of [{ status: 'completed' as const }, { status: undefined }, { isbn: '9781234567897' }, { publisher: '山海出版社' }, { catalog: { provider: 'douban' as const, kind: 'publication' as const, itemId: '123', url: 'https://book.douban.com/subject/123/' } }]) expect(bookCanCheckUpdates(book('不检测', patch))).toBe(false);
  expect(shelfBookKind(book('印刷本', { status: 'ongoing', isbn: '9781234567897' }))).toBe('publication');
});
it('uses five hours for shelf membership even when followed, and reuses persisted due times after restart', () => {
  const saved = book('网文', { followed: true, checkedAt: now });
  expect(bookUpdateDue(saved, now + 2 * 3600000)).toBe(false);
  expect(bookUpdateDue(saved, now + SHELF_UPDATE_INTERVAL - 1)).toBe(false);
  expect(bookUpdateDue(saved, now + SHELF_UPDATE_INTERVAL)).toBe(true);
  expect(bookUpdateDue({ ...saved, onShelf: false }, now + 48 * 3600000)).toBe(false);
});
it('never checks shortlist-only books, including forced and legacy follow-only requests', async () => {
  await libraryDB.books.put(book('备选', { followed: true, onShelf: false })); const d = deps();
  for (const scope of ['all', 'shelf', 'follows'] as const) expect(await checkBookUpdates({ scope, force: true }, d)).toEqual({ checked: 0, updated: 0, errors: 0 });
  expect(d.sourceDetail).not.toHaveBeenCalled(); expect(d.catalogDetail).not.toHaveBeenCalled();
});
it('moves a shortlisted book atomically while preserving newer reading data and the bound source', async () => {
  const original = book('备选转入', { onShelf: false, followed: true }), progress = { chapterUrl: 'https://books.example/c/2', chapterTitle: '第二章', chapterIndex: 1, offset: .75, updatedAt: now + 1 };
  await saveLibraryBook(original, { progress });
  const stale = { ...original, sourceId: 'catalog:fanqie', bookUrl: 'https://fanqienovel.com/page/123' };
  await moveBookToShelf(stale); expect(await libraryDB.books.get(original.id)).toMatchObject({ followed: false, onShelf: true, sourceId: original.sourceId, bookUrl: original.bookUrl, progress });
  expect(bookUpdateDue((await libraryDB.books.get(original.id))!, now + SHELF_UPDATE_INTERVAL)).toBe(true);
});
it('keeps shortlist and shelf membership unchanged if the transfer cannot be saved', async () => {
  const original = book('保存失败', { onShelf: false, followed: true }); await libraryDB.books.put(original);
  vi.spyOn(libraryDB.books, 'put').mockRejectedValueOnce(new Error('disk unavailable'));
  await expect(moveBookToShelf(original)).rejects.toThrow('disk unavailable'); expect(await libraryDB.books.get(original.id)).toEqual(original);
});
it('does not replace platform artwork with a reading-source cover during update checks', async () => {
  const saved = book('玄鉴仙族', { catalog: { provider: 'qidian', kind: 'web', itemId: '123', url: 'https://www.qidian.com/book/123/' }, cover: 'https://img.example/platform.jpg', intro: '平台简介' });
  await saveLibraryBook(saved, { onShelf: true });
  await checkBookUpdates({ scope: 'shelf', force: true }, deps(vi.fn(async () => ({ ...saved, cover: 'https://img.example/wrong-book.jpg', intro: '书源简介', latestChapter: '第三章' }))));
  expect(await libraryDB.books.get(saved.id)).toMatchObject({ cover: saved.cover, intro: saved.intro, latestChapter: '第三章' });
});
it('adding and removing shelf membership preserves follow, progress and independent reading identity', async () => {
  const saved = book('山海来信', { onShelf: false, followed: true }), progress = { chapterUrl: 'https://books.example/c/2', chapterTitle: '第二章', chapterIndex: 1, offset: .6, updatedAt: now };
  await saveLibraryBook(saved, { progress, followed: true }); await setBookOnShelf(saved, true);
  const added = await libraryDB.books.get(saved.id); expect(added).toMatchObject({ onShelf: true, followed: true, progress });
  await saveBookProgress(saved, { ...progress, offset: .7, updatedAt: now + 1 }); expect((await libraryDB.books.get(saved.id))?.onShelf).toBe(true);
  await setBookOnShelf(saved, false); expect(await libraryDB.books.get(saved.id)).toMatchObject({ onShelf: false, followed: true, progress: { offset: .7 } });
});
it('manual shelf checks also skip completed, printed and unknown-status books', async () => {
  await libraryDB.books.bulkPut([book('连载'), book('完结', { status: 'completed' }), book('印刷', { isbn: '9781234567897' }), book('待确认', { status: undefined }), book('未入架', { onShelf: false })]);
  const d = deps(); expect(await checkBookUpdates({ scope: 'shelf', force: true }, d)).toEqual({ checked: 1, updated: 1, errors: 0 }); expect(d.sourceDetail).toHaveBeenCalledTimes(1);
});
it('marks genuine chapter changes and stops polling once the source confirms completion', async () => {
  const saved = book('连载'); await libraryDB.books.put(saved);
  const d = deps(vi.fn(async (_source, before) => ({ ...before, latestChapter: '第三章', status: 'completed' as const })));
  await checkBookUpdates({}, d); expect(await libraryDB.books.get(saved.id)).toMatchObject({ unread: true, latestChapter: '第三章', status: 'completed', checkedAt: now });
  now += 6 * 3600000; expect((await checkBookUpdates({ force: true }, d)).checked).toBe(0); expect(d.sourceDetail).toHaveBeenCalledTimes(1);
});
it('does not invent an update when the first known chapter establishes the baseline', async () => {
  const saved = book('连载', { latestChapter: '' }); await libraryDB.books.put(saved); await checkBookUpdates({}, deps());
  expect(await libraryDB.books.get(saved.id)).toMatchObject({ latestChapter: '第三章', unread: false });
});
it('stops future queries when fresh source metadata identifies a printed edition', async () => {
  const saved = book('尚无版本资料'); await libraryDB.books.put(saved);
  const d = deps(vi.fn(async (_source, before) => ({ ...before, isbn: '9781234567897', publisher: '山海出版社' })));
  await checkBookUpdates({}, d); now += 6 * 3600000;
  expect((await checkBookUpdates({ force: true }, d)).checked).toBe(0); expect(d.sourceDetail).toHaveBeenCalledTimes(1);
});
it('failed automatic checks retain metadata and progress and do not retry every minute', async () => {
  const saved = book('连载'), d = deps(vi.fn(async () => { throw new Error('offline'); })); await libraryDB.books.put(saved);
  expect((await checkBookUpdates({}, d)).errors).toBe(1); now += 60000; expect((await checkBookUpdates({}, d)).checked).toBe(0);
  expect(await libraryDB.books.get(saved.id)).toMatchObject({ latestChapter: '第二章', updateAttemptAt: now - 60000, checkError: '本次查询未完成，可稍后重试' });
  expect((await checkBookUpdates({ scope: 'shelf', force: true }, d)).checked).toBe(1);
});
it('deduplicates overlapping requests and bounds concurrent source checks', async () => {
  await libraryDB.books.bulkPut(Array.from({ length: 5 }, (_, i) => book(`网文${i}`))); let active = 0, maximum = 0;
  const d = deps(vi.fn(async (_source, before) => { active++; maximum = Math.max(active, maximum); await new Promise(resolve => setTimeout(resolve, 10)); active--; return before; }));
  const first = checkBookUpdates({}, d), second = checkBookUpdates({}, d); expect(first).toBe(second); await first; expect(maximum).toBe(2); expect(d.sourceDetail).toHaveBeenCalledTimes(5);
});
it('discards a late result after the user removes a book from this shelf', async () => {
  const saved = book('连载'); await libraryDB.books.put(saved); let release!: (b: LibraryBook) => void;
  const d = deps(vi.fn(() => new Promise<LibraryBook>(resolve => { release = resolve; })));
  const work = checkBookUpdates({ scope: 'shelf', force: true }, d); await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  await libraryDB.books.update(saved.id, { onShelf: false }); release({ ...saved, latestChapter: '第三章' }); await work;
  expect(await libraryDB.books.get(saved.id)).toMatchObject({ onShelf: false, latestChapter: '第二章' });
});
it('platform fallback preserves the selected reading source when that source is unavailable', async () => {
  const saved = book('连载', { catalog: { provider: 'fanqie', kind: 'web', itemId: '123', url: 'https://fanqienovel.com/page/123' } }); await libraryDB.books.put(saved);
  const d = deps(vi.fn(async () => { throw new Error('offline'); }), vi.fn(async before => ({ ...before, sourceId: 'catalog:fanqie', bookUrl: before.catalog!.url, latestChapter: '第三章' })));
  expect((await checkBookUpdates({}, d)).updated).toBe(1); expect(await libraryDB.books.get(saved.id)).toMatchObject({ sourceId: source.id, bookUrl: saved.bookUrl, latestChapter: '第三章' });
});
it('unresolved platform novels can update without adding any new reading source', async () => {
  const saved = book('连载', { sourceId: 'catalog:fanqie', bookUrl: 'https://fanqienovel.com/page/123', catalog: { provider: 'fanqie', kind: 'web', itemId: '123', url: 'https://fanqienovel.com/page/123' } }); await libraryDB.books.put(saved);
  const d = deps(); expect((await checkBookUpdates({}, d)).updated).toBe(1); expect(d.sourceDetail).not.toHaveBeenCalled(); expect(d.catalogDetail).toHaveBeenCalledTimes(1); expect(await libraryDB.sources.count()).toBe(1);
});
it('roundtrips shelf state and polling dates, accepts old backups and rejects malformed flags', async () => {
  const saved = book('连载', { shelvedAt: now, checkedAt: now, updateAttemptAt: now }); await libraryDB.books.put(saved);
  const backup = readLibraryBackup(await exportLibrary()); await libraryDB.books.clear(); await importLibrary(backup);
  expect(await libraryDB.books.get(saved.id)).toMatchObject({ onShelf: true, shelvedAt: now, updateAttemptAt: now });
  expect(() => readLibraryBackup({ ...backup, books: [{ ...saved, onShelf: 'true' }] })).toThrow('书架');
  expect(() => readLibraryBackup({ ...backup, books: [{ ...saved, updateAttemptAt: -1 }] })).toThrow('时间');
  const { onShelf: _shelf, shelvedAt: _added, updateAttemptAt: _attempt, ...old } = saved; void _shelf; void _added; void _attempt;
  expect(readLibraryBackup({ ...backup, books: [old] }).books[0].onShelf).toBeUndefined();
  await libraryDB.close(); await libraryDB.open(); expect(bookUpdateDue((await libraryDB.books.get(saved.id))!, now + 60000)).toBe(false);
});
it('checks unresolved ongoing comic catalog entries and skips completed comics', async () => {
  const catalog = { provider: 'manhuagui' as const, kind: 'comic' as const, itemId: '123', url: 'https://m.manhuagui.com/comic/123/' };
  const ongoing = book('连载漫画', { id: bookIdentity('连载漫画', '林川', 'comic'), contentType: 'comic', sourceId: 'catalog:manhuagui', bookUrl: catalog.url, catalog });
  await libraryDB.books.put(ongoing); await libraryDB.books.put({ ...ongoing, id: bookIdentity('完结漫画', '林川', 'comic'), name: '完结漫画', status: 'completed' });
  const d = deps(); expect(await checkBookUpdates({}, d)).toMatchObject({ checked: 1, updated: 1, errors: 0 });
  expect(d.catalogDetail).toHaveBeenCalledTimes(1); expect(d.sourceDetail).not.toHaveBeenCalled(); expect(await libraryDB.books.get(ongoing.id)).toMatchObject({ unread: true, contentType: 'comic', sourceId: 'catalog:manhuagui' });
});
