import { libraryDB, saveLibraryBook } from './storage';
import { bookCatalogRequest } from './client';
import { shelfBookKind } from './bookshelf';
import type { LibraryBook, SavedBook } from './types';

/** Membership is independent of follows and progress; old reader snapshots cannot undo it. */
export async function setBookOnShelf(book: LibraryBook, onShelf: boolean, options: { removeFromFollows?: boolean } = {}): Promise<SavedBook> {
  const before = await libraryDB.books.get(book.id);
  let status = before?.status || book.status, latestChapter = before?.latestChapter || book.latestChapter;
  if (onShelf && !status && book.catalog?.kind === 'web' && shelfBookKind(book) !== 'publication') {
    try { const detail = await bookCatalogRequest<LibraryBook>(book.catalog, AbortSignal.timeout(10000)); status = detail.status; latestChapter = detail.latestChapter || latestChapter; } catch { /* Add the book; unknown status stays excluded from automatic checks. */ }
  }
  return libraryDB.transaction('rw', libraryDB.books, async () => {
    const current = await libraryDB.books.get(book.id);
    return saveLibraryBook(current || book, { onShelf, ...(onShelf ? { shelvedAt: Date.now(), status: current?.status || status, latestChapter: current?.latestChapter || latestChapter } : {}), ...(onShelf && options.removeFromFollows ? { followed: false } : {}) });
  });
}
/** Transfer membership in one transaction, preserving the latest reading location and progress. */
export function moveBookToShelf(book: LibraryBook): Promise<SavedBook> { return setBookOnShelf(book, true, { removeFromFollows: true }); }
