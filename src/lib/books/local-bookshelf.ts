import type { BookshelfRequest, BookshelfResponse } from '../lan-server';
import { catalogOnly } from './catalog-model';
import { bookApi } from './client';
import { isComicBook, isComicSource } from './comics';
import { cacheBookKey, peekReadingCache } from './local-cache';
import { activeBookSources } from './source-groups';
import { sourceFingerprint } from './source-health';
import { libraryDB, recoverBookProgress, sameBookLocation } from './storage';
import type { BookChapter, BookSource, SavedBook } from './types';

const onShelf = (book?: SavedBook): book is SavedBook => !!book?.onShelf && !isComicBook(book);
function summary(book: SavedBook) {
  const { id, name, author, status, latestChapter } = book;
  return { id, name, author, status: status || 'unknown', latestChapter };
}

// Share a recently fetched directory across consecutive chapter requests without writing to IndexedDB.
const directories = new Map<string, { expires: number; rows: Promise<BookChapter[]> }>();
function onlineDirectory(source: BookSource, book: SavedBook) {
  const key = cacheBookKey(source, book);
  const current = directories.get(key);
  if (current && current.expires > Date.now()) return current.rows;
  const rows = bookApi<BookChapter[]>(source, 'chapters', { book }, AbortSignal.timeout(28000), { verification: 'silent' });
  if (directories.size >= 8) directories.delete(directories.keys().next().value!);
  directories.set(key, { rows, expires: Date.now() + 60000 });
  void rows.catch(() => { if (directories.get(key)?.rows === rows) directories.delete(key); });
  return rows;
}

export async function readBookshelf({ action, id, index }: BookshelfRequest): Promise<BookshelfResponse> {
  if (action === 'list') {
    const books = (await libraryDB.books.toArray()).filter(onShelf)
      .sort((a, b) => (b.shelvedAt || b.addedAt) - (a.shelvedAt || a.addedAt)).map(summary);
    return { status: 200, data: { books } };
  }
  const book = id && await libraryDB.books.get(id);
  if (!book || !onShelf(book)) return { status: 404 };
  const source = await libraryDB.sources.get(book.sourceId);
  const enabled = source && !isComicSource(source) && activeBookSources([source], await libraryDB.sourceGroups.toArray()).length > 0;
  const sourceStatus = catalogOnly(book) ? 'unbound' : !source ? 'missing' : enabled ? 'enabled' : 'disabled';
  const unavailable = { status: 409, reason: sourceStatus };
  if (action === 'detail') {
    const progress = recoverBookProgress(book);
    return { status: 200, data: { ...summary(book), sourceStatus, intro: book.intro, kind: book.kind, wordCount: book.wordCount,
      progress: progress ? { chapterIndex: progress.chapterIndex, chapterTitle: progress.chapterTitle,
        offset: progress.offset, characterOffset: progress.characterOffset, updatedAt: progress.updatedAt } : null } };
  }
  const fingerprint = source && sourceFingerprint(source);
  const downloads = (await libraryDB.downloads.where('status').equals('completed').toArray())
    .filter(row => row.receipt && row.book.id === id && sameBookLocation(row.book, book) && (!source || row.fingerprint === fingerprint))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const cached = source && await peekReadingCache(source, book);
  const chapters = new Map<number, BookChapter>();
  const include = (rows: BookChapter[]) => {
    for (const row of rows) if (!chapters.has(row.index)) chapters.set(row.index, row);
  };
  if (Array.isArray(cached)) include(cached as BookChapter[]);
  for (const row of downloads) include(row.chapters);
  if (source && enabled && (!chapters.size || (index !== undefined && !chapters.has(index)))) {
    try { include(await onlineDirectory(source, book)); }
    catch { return { status: 502 }; }
  }
  if (!chapters.size && !enabled) return unavailable;
  if (action === 'chapters') {
    const rows = [...chapters.values()].sort((a, b) => a.index - b.index).map(({ index, title }) => ({ index, title }));
    return { status: 200, data: { id, chapters: rows } };
  }
  const chapter = index !== undefined && chapters.get(index);
  if (!chapter) return { status: 404 };
  const text = (content: string, from: string) => ({ status: 200, data: { id, index, title: chapter.title, content, from } });
  for (const row of downloads) {
    const position = row.chapters.findIndex(item => item.url === chapter.url);
    if (position < 0) continue;
    const content = await window.libreTVDesktop?.libraryDownloadChapter({ receipt: row.receipt!, bytes: row.bytes,
      name: row.book.name, author: row.book.author, titles: row.chapters.map(item => item.title), position });
    if (content?.trim()) return text(content, 'download');
  }
  if (!source) return unavailable;
  const body = await peekReadingCache(source, book, chapter);
  if (typeof body === 'string' && body.trim()) return text(body, 'cache');
  const legacy = await libraryDB.chapters.get(source.id + ':' + chapter.url);
  if (legacy?.content?.trim() && Date.now() - legacy.savedAt < 86400000) return text(legacy.content, 'cache');
  if (!enabled) return unavailable;
  try {
    const content = await bookApi<string>(source, 'content', { book, chapter }, AbortSignal.timeout(30000), { verification: 'silent' });
    if (content?.trim()) return text(content, 'online');
  } catch { /* Never expose upstream URLs, cookies or verification details. */ }
  return { status: 502 };
}
