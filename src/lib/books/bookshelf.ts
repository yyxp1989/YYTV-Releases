import type { LibraryBook, SavedBook } from './types';

export const SHELF_UPDATE_INTERVAL = 5 * 60 * 60 * 1000;
/** Publication evidence wins over a reading site's possibly incorrect serial flag. */
export function shelfBookKind(book: LibraryBook): 'web' | 'publication' | 'comic' | 'unknown' {
  if (book.contentType === 'comic') return 'comic';
  if (book.catalog?.kind === 'publication' || book.isbn?.trim() || book.publisher?.trim() || book.catalog?.isbn?.trim() || book.catalog?.publisher?.trim()) return 'publication';
  if (book.catalog?.kind === 'web' || book.status === 'ongoing' || book.status === 'completed') return 'web';
  return 'unknown';
}
export function bookCanCheckUpdates(book: LibraryBook): boolean { return ['web', 'comic'].includes(shelfBookKind(book)) && book.status === 'ongoing'; }
export function bookUpdateDue(book: SavedBook, now: number): boolean {
  return !!book.onShelf && bookCanCheckUpdates(book) && now - Math.max(book.checkedAt || 0, book.updateAttemptAt || 0) >= SHELF_UPDATE_INTERVAL;
}
export function shelfBookStatus(book: LibraryBook): string {
  return shelfBookKind(book) === 'publication' ? '出版图书' : book.status === 'completed' ? '已完结' : bookCanCheckUpdates(book) ? '连载中' : '状态待确认';
}
