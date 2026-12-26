import { friendCover, type FriendDraft, type SharedBook } from '../friends';
import { bookIdentity } from './sources';
import { bookAuthorSearch } from './search-results';
import { catalogVersionMatch } from './catalog-model';
import type { LibraryBook, SavedBook } from './types';

// Never serialize a LibraryBook or SavedBook into a social request.
export function bookShare(book: LibraryBook): (FriendDraft & { work: SharedBook }) | undefined {
  const title = book.name.trim();
  if (!title || [...title].length > 200 || /[\p{Cc}]/u.test(title)) return;
  const author = bookAuthorSearch(book)?.author;
  if (author && ([...author].length > 120 || /[\p{Cc}]/u.test(author))) return;
  return { status: 'shared', work: {
    kind: book.contentType === 'comic' ? 'comic' : 'book',
    title, author, cover: friendCover(book.cover),
  } };
}

// A recommendation is only a lookup target. Only a local version can be saved or read.
export function sharedBookTarget(work: SharedBook): LibraryBook {
  const contentType = work.kind === 'comic' ? 'comic' : 'text';
  const author = bookAuthorSearch({ author: work.author || '' })?.author || '';
  return {
    id: bookIdentity(work.title, author, contentType), name: work.title, author, contentType,
    cover: friendCover(work.cover) || '', sourceId: '', sourceName: '', bookUrl: '',
    intro: '', kind: '', wordCount: '', latestChapter: '',
  };
}

export function savedBookMatch(target: LibraryBook, saved: SavedBook[], enabled: Set<string>) {
  if (!target.author) return;
  return saved.filter(row => enabled.has(row.sourceId) && catalogVersionMatch(target, row) === 'verified')
    .sort((a, b) => Number(b.onShelf) - Number(a.onShelf) || (b.progress?.updatedAt || 0) - (a.progress?.updatedAt || 0))[0];
}
