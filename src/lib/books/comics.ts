import type { BookContentType, BookSource, LibraryBook } from './types';

export const isComicSource = (source: Pick<BookSource, 'bookSourceType'>): boolean => source.bookSourceType === 2;
export const isComicBook = (book: Pick<LibraryBook, 'contentType'>): boolean => book.contentType === 'comic';
export const sourceContentType = (source: BookSource): BookContentType => isComicSource(source) ? 'comic' : 'text';
export const bookContentType = (book: LibraryBook): BookContentType => isComicBook(book) ? 'comic' : 'text';
export function validComicPosition(value: Record<string, unknown>): boolean {
  return (value.pageIndex === undefined || Number.isInteger(value.pageIndex) && Number(value.pageIndex) >= 0 && Number(value.pageIndex) < 500)
    && (value.pageOffset === undefined || typeof value.pageOffset === 'number' && Number.isFinite(value.pageOffset) && value.pageOffset >= 0 && value.pageOffset <= 1);
}
