import { checkBookUpdates } from './book-updates';
import { catalogOnly } from './catalog-model';
import { setBookOnShelf } from './shelf-actions';
import { activeBookSources } from './source-groups';
import { bookIdentity, object, readLibraryBackup, validBookProgress } from './sources';
import { libraryDB, sameBookLocation, saveBookProgress, saveLibraryBook, switchBookSource } from './storage';
import type { LanReadingRequest, LanReadingResponse, LanReadingResult } from './lan-reading-types';
import type { BookProgress, BookSource, LibraryBook, SavedBook } from './types';

async function activeSources(id?: string) {
  const rows = id === undefined ? await libraryDB.sources.toArray() : [await libraryDB.sources.get(id)];
  return activeBookSources(rows.filter((source): source is BookSource => !!source), await libraryDB.sourceGroups.toArray());
}

function publicSource(source: BookSource): BookSource {
  return {
    id: source.id, bookSourceName: source.bookSourceName, bookSourceUrl: new URL(source.bookSourceUrl).origin,
    bookSourceType: source.bookSourceType, preferred: source.preferred, enabled: true,
    shared: { canExplore: source.enabledExplore !== false && !!source.exploreUrl && !!(source.ruleExplore || source.ruleSearch) },
  };
}

function readProgress(value: unknown): BookProgress {
  if (!validBookProgress(value) || value.updatedAt < 0 || value.chapterTitle.length > 4096) throw new Error('阅读进度格式不正确');
  const { chapterUrl, chapterTitle, chapterIndex, offset, characterOffset, pageIndex, pageOffset } = value;
  return { chapterUrl, chapterTitle, chapterIndex, offset, characterOffset, pageIndex, pageOffset, updatedAt: Math.min(value.updatedAt, Date.now()) };
}

function readBook(value: unknown): LibraryBook {
  if (!object(value) || typeof value.name !== 'string' || typeof value.author !== 'string' || typeof value.id !== 'string' ||
      !/^(?:(?:book|comic)-[a-z0-9]{1,16}|book-edition-douban-\d{1,24})$/.test(value.id)) throw new Error('书籍资料无效');
  const id = value.id.startsWith('book-edition-douban-') ? value.id : bookIdentity(value.name, value.author, value.contentType === 'comic' ? 'comic' : 'text');
  const book = readLibraryBackup({ sources: [], books: [{ ...value, id, followed: false, addedAt: 0, updatedAt: 0 }] }).books[0];
  return { ...book, id: value.id };
}

function matchExpected(current: SavedBook, expected: unknown) {
  if (!object(expected) || expected.id !== current.id || expected.sourceId !== current.sourceId || expected.bookUrl !== current.bookUrl ||
      (object(expected.progress) ? expected.progress.updatedAt : undefined) !== current.progress?.updatedAt) {
    throw new Error('阅读来源或进度已变化，请重新打开书籍');
  }
}

async function changeReadingLibrary(input: unknown): Promise<LanReadingResult> {
  if (!object(input)) throw new Error('图书馆操作无效');
  if (input.action === 'check') {
    void checkBookUpdates({ scope: 'shelf', force: true }).catch(() => {});
    return { checking: true };
  }
  if (input.action === 'progress') {
    const location = input.book;
    if (!object(location) || typeof location.id !== 'string') throw new Error('阅读记录无效');
    const progress = readProgress(input.progress);
    return libraryDB.transaction('rw', libraryDB.books, async () => {
      const current = await libraryDB.books.get(location.id as string);
      if (!current) throw new Error('阅读记录已移除，请重新打开书籍');
      if (location.sourceId === current.sourceId && location.bookUrl === current.bookUrl &&
          (!current.progress || current.progress.updatedAt < progress.updatedAt)) {
        await saveBookProgress(current, progress);
      }
      return { book: await libraryDB.books.get(current.id) };
    });
  }

  const book = readBook(input.book);
  const progress = input.progress === undefined ? undefined : readProgress(input.progress);
  if (input.action === 'shelf') {
    if (typeof input.onShelf !== 'boolean') throw new Error('书架操作无效');
    const current = await libraryDB.books.get(book.id);
    if (!current && (!input.onShelf || !catalogOnly(book) && !(await activeSources(book.sourceId)).length)) throw new Error('书源已停用或移除');
    return { book: await setBookOnShelf(current || book, input.onShelf, { removeFromFollows: input.removeFromFollows === true }) };
  }

  return libraryDB.transaction('rw', libraryDB.books, libraryDB.sources, libraryDB.sourceGroups, async () => {
    const current = await libraryDB.books.get(book.id);
    if (input.action === 'dismiss' && current) return { book: await saveLibraryBook(current, { dismissedAt: Date.now() }) };
    if (input.action === 'follow' && typeof input.followed === 'boolean') {
      if (!current && (!input.followed || !catalogOnly(book) && !(await activeSources(book.sourceId)).length)) throw new Error('书源已停用或移除');
      return { book: await saveLibraryBook(current || book, { followed: input.followed }) };
    }
    if (input.action !== 'open' && input.action !== 'switch') throw new Error('图书馆操作无效');
    if (!(await activeSources(book.sourceId)).length) throw new Error('书源已停用或移除');
    if (current && input.action === 'open' && !progress && sameBookLocation(current, book)) return { book: current };
    if (current && (input.action === 'switch' || progress || !sameBookLocation(current, book))) matchExpected(current, input.expected);
    if (input.action === 'switch') {
      if (!current || !progress) throw new Error('阅读记录已变化，请重新查找书源');
      return { book: await switchBookSource(current, book, progress, AbortSignal.timeout(5000)) };
    }
    return { book: await saveLibraryBook(book, progress ? { progress } : {}) };
  });
}

export async function desktopReadingLibrary(request: LanReadingRequest): Promise<LanReadingResponse> {
  if (request.part === 'reading-source') return libraryDB.transaction('r', libraryDB.sources, libraryDB.sourceGroups, async () =>
    ({ source: (await activeSources(request.sourceId))[0] }));
  if (request.part === 'reading') return libraryDB.transaction('r', libraryDB.books, libraryDB.sources, libraryDB.sourceGroups, async () => ({
    books: await libraryDB.books.toArray(),
    sources: (await activeSources()).map(publicSource),
  }));
  return changeReadingLibrary(request.change).catch(error => ({
    error: error instanceof Error && /^(书源|书架|书籍|图书馆|阅读)/.test(error.message) ? error.message : '图书馆资料保存失败',
  }));
}
