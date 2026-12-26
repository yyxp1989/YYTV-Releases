import { libraryDB } from './storage';
import { bookApi, bookRequestBody } from './client';
import { sourceFingerprint } from './source-health';
import { isComicBook } from './comics';
import type { BookChapter, BookContentType, BookSource, ComicPage, LibraryBook } from './types';
import type { LibraryCacheBody, LibraryCacheRecord, LibraryCacheSettings } from './local-media-types';
const MiB = 1024 * 1024;
export const defaultLibraryCache = (kind: BookContentType): LibraryCacheSettings => ({ kind, enabled: true, maxBytes: (kind === 'comic' ? 1024 : 100) * MiB, epoch: 0 });
export const cacheBookKey = (source: BookSource, book: LibraryBook) => JSON.stringify([source.id, sourceFingerprint(source), book.bookUrl]);
function key(source: BookSource, book: LibraryBook, type: LibraryCacheRecord['type'], part: unknown) { return JSON.stringify([cacheBookKey(source, book), type, part]); }
// External reads must not touch LRU timestamps, evict content or update the reader.
export async function peekReadingCache(source: BookSource, book: LibraryBook, chapter?: BookChapter) {
  const id = chapter ? key(source, book, 'text', chapter.url) : key(source, book, 'toc', '');
  return (await libraryDB.mediaBodies.get(id))?.value;
}
export async function cacheSettings(kind: BookContentType) { return await libraryDB.mediaSettings.get(kind) || defaultLibraryCache(kind); }
export async function setLibraryCache(kind: BookContentType, patch: Partial<Pick<LibraryCacheSettings, 'enabled' | 'maxBytes'>>) {
  if (patch.maxBytes !== undefined && (!Number.isSafeInteger(patch.maxBytes) || patch.maxBytes < MiB || patch.maxBytes > 10 * 1024 * MiB)) throw Error('缓存容量无效');
  await libraryDB.transaction('rw', libraryDB.mediaSettings, libraryDB.mediaCache, libraryDB.mediaBodies, async () => {
    const before = await cacheSettings(kind); await libraryDB.mediaSettings.put({ ...before, ...patch, epoch: before.epoch + 1 });
    await trim(kind, patch.maxBytes ?? before.maxBytes);
  });
}
async function trim(kind: BookContentType, max: number) {
  const rows = await libraryDB.mediaCache.where('kind').equals(kind).sortBy('accessedAt');
  let bytes = rows.reduce((n, r) => n + r.bytes, 0); const removed: string[] = [];
  for (const row of rows) { if (bytes <= max) break; bytes -= row.bytes; removed.push(row.id); }
  await libraryDB.mediaBodies.bulkDelete(removed); await libraryDB.mediaCache.bulkDelete(removed);
}
async function read<T>(id: string): Promise<T | undefined> {
  return libraryDB.transaction('rw', libraryDB.mediaCache, libraryDB.mediaBodies, async () => {
    const row = await libraryDB.mediaCache.get(id); if (!row) return;
    const body = await libraryDB.mediaBodies.get(id); if (!body) { await libraryDB.mediaCache.delete(id); return; }
    await libraryDB.mediaCache.update(id, { accessedAt: Date.now() }); return body.value as T;
  });
}
async function put(source: BookSource, book: LibraryBook, id: string, type: LibraryCacheRecord['type'], value: LibraryCacheBody['value'], epoch: number, signal?: AbortSignal) {
  const kind = isComicBook(book) ? 'comic' : 'text';
  const bytes = value instanceof Blob ? value.size : new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)).byteLength;
  await libraryDB.transaction('rw', libraryDB.mediaCache, libraryDB.mediaBodies, libraryDB.mediaSettings, async () => {
    const settings = await cacheSettings(kind); if (signal?.aborted || !settings.enabled || settings.epoch !== epoch || bytes > settings.maxBytes) return;
    await libraryDB.mediaBodies.put({ id, value });
    await libraryDB.mediaCache.put({ id, bookKey: cacheBookKey(source, book), bookId: book.id, name: book.name, author: book.author, cover: book.cover, sourceName: source.bookSourceName, kind, type, bytes, savedAt: Date.now(), accessedAt: Date.now() });
    await trim(kind, settings.maxBytes);
  });
}
export async function clearLibraryCache(kind: BookContentType, bookKeys?: string[]) {
  await libraryDB.transaction('rw', libraryDB.mediaSettings, libraryDB.mediaCache, libraryDB.mediaBodies, libraryDB.chapters, async () => {
    const settings = await cacheSettings(kind); await libraryDB.mediaSettings.put({ ...settings, epoch: settings.epoch + 1 });
    const selected = bookKeys && new Set(bookKeys), rows = await libraryDB.mediaCache.where('kind').equals(kind).toArray();
    const ids = rows.filter(r => !selected || selected.has(r.bookKey)).map(r => r.id);
    await libraryDB.mediaBodies.bulkDelete(ids); await libraryDB.mediaCache.bulkDelete(ids);
    if (kind === 'text' && (!selected || selected.has('legacy'))) await libraryDB.chapters.clear();
  });
}
async function cached<T extends LibraryCacheBody['value']>(source: BookSource, book: LibraryBook, type: LibraryCacheRecord['type'], part: unknown, fetcher: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const id = key(source, book, type, part), body = await read<T>(id).catch(() => undefined); signal?.throwIfAborted();
  const saved = type === 'pages' && body !== undefined ? await libraryDB.mediaCache.get(id) : undefined;
  if (body !== undefined && (type !== 'pages' || saved && Date.now() - saved.savedAt < 5 * 60 * 1000)) return body;
  const settings = await cacheSettings(isComicBook(book) ? 'comic' : 'text');
  let value: T;
  try { value = await fetcher(); } catch (e) { signal?.throwIfAborted(); if (type === 'pages' && body !== undefined) return body; throw e; }
  signal?.throwIfAborted();
  // A quota or storage error must never prevent reading an already fetched chapter.
  await put(source, book, id, type, value, settings.epoch, signal).catch(() => {}); return value;
}
export function readText(source: BookSource, book: LibraryBook, chapter: BookChapter, signal?: AbortSignal) {
  return cached(source, book, 'text', chapter.url, async () => {
    const legacy = await libraryDB.chapters.get(`${source.id}:${chapter.url}`).catch(() => undefined);
    if (legacy && Date.now() - legacy.savedAt < 86400000) return legacy.content;
    return bookApi<string>(source, 'content', { book, chapter }, signal);
  }, signal);
}
export function readComicPages(source: BookSource, book: LibraryBook, chapter: BookChapter, signal?: AbortSignal) {
  return cached(source, book, 'pages', chapter.url, () => bookApi<ComicPage[]>(source, 'images', { book, chapter }, signal), signal);
}
export function readComicImage(source: BookSource, book: LibraryBook, chapter: BookChapter, page: ComicPage, signal?: AbortSignal) {
  return cached(source, book, 'image', [chapter.url, page], async () => {
    const response = await fetch('/api/books', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: bookRequestBody(source, 'image', { book, chapter, image: page }) });
    if (!response.ok) { const data = await response.json().catch(() => ({})); throw Error(data.error || '漫画图片加载失败'); }
    const blob = await response.blob(); if (!blob.size || blob.size > 32 * MiB || !blob.type.startsWith('image/')) throw Error('漫画图片无效或过大'); return blob;
  }, signal);
}
export async function readBookToc(source: BookSource, book: LibraryBook, signal?: AbortSignal): Promise<BookChapter[]> {
  const id = key(source, book, 'toc', ''), settings = await cacheSettings(isComicBook(book) ? 'comic' : 'text');
  try {
    const rows = await bookApi<BookChapter[]>(source, 'chapters', { book }, signal); signal?.throwIfAborted();
    if (!rows.length) throw Error('目录为空'); await put(source, book, id, 'toc', rows, settings.epoch, signal).catch(() => {}); return rows;
  } catch (e) { signal?.throwIfAborted(); const cached = await read<BookChapter[]>(id).catch(() => undefined); if (cached?.length) return cached; throw e; }
}
export async function libraryCacheGroups(kind: BookContentType) {
  const groups = new Map<string, { key: string; name: string; author: string; cover: string; sourceName: string; bytes: number; chapters: number; images: number }>();
  for (const row of await libraryDB.mediaCache.where('kind').equals(kind).toArray()) {
    const group = groups.get(row.bookKey) || { key: row.bookKey, name: row.name, author: row.author, cover: row.cover, sourceName: row.sourceName, bytes: 0, chapters: 0, images: 0 };
    group.bytes += row.bytes; if (row.type === 'text' || row.type === 'pages') group.chapters++; if (row.type === 'image') group.images++; groups.set(row.bookKey, group);
  }
  if (kind === 'text') { const rows = await libraryDB.chapters.toArray(); if (rows.length) groups.set('legacy', { key: 'legacy', name: '旧版章节缓存', author: '', cover: '', sourceName: '尚未关联书籍', bytes: rows.reduce((n, r) => n + new TextEncoder().encode(r.content).byteLength, 0), chapters: rows.length, images: 0 }); }
  return [...groups.values()].sort((a, b) => b.bytes - a.bytes);
}
