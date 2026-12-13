import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { libraryDB, exportLibrary } from './storage';
import { cacheSettings, clearLibraryCache, libraryCacheGroups, readBookToc, readComicImage, readComicPages, readText, setLibraryCache } from './local-cache';
import type { BookSource, LibraryBook } from './types';
vi.mock('./client', async importOriginal => ({ ...await importOriginal<typeof import('./client')>(), bookApi: vi.fn() }));
import { bookApi } from './client';
const source = { id: 'cache-source', enabled: true, bookSourceName: '原创测试源', bookSourceUrl: 'https://cache.example', ruleContent: { content: '#body@text' } } as BookSource;
const book = { id: 'cache-book', sourceId: source.id, sourceName: source.bookSourceName, bookUrl: 'https://cache.example/book', name: '原创缓存测试', author: 'YY', cover: '', intro: '', kind: '', wordCount: '', latestChapter: '' } as LibraryBook;
const chapter = { url: 'https://cache.example/1', title: '第一章', index: 0 };
beforeEach(async () => { await Promise.all(libraryDB.tables.map(t => t.clear())); vi.mocked(bookApi).mockReset(); vi.unstubAllGlobals(); });
describe('library cache isolation and cleanup', () => {
  it('caches text per source rules, preserves persistent book data, and backup excludes bodies', async () => {
    vi.mocked(bookApi).mockResolvedValue('原创正文'); await libraryDB.sources.put(source); await libraryDB.books.put({ ...book, followed: true, onShelf: true, addedAt: 1, updatedAt: 1 });
    expect(await readText(source, book, chapter)).toBe('原创正文'); await readText(source, book, chapter); expect(bookApi).toHaveBeenCalledTimes(1);
    await readText({ ...source, ruleContent: { content: '.different' } }, book, chapter); expect(bookApi).toHaveBeenCalledTimes(2);
    expect((await libraryCacheGroups('text'))[0].chapters).toBe(1); expect((await libraryDB.mediaBodies.count())).toBe(2);
    expect(Object.keys(await exportLibrary())).not.toContain('mediaBodies');
    await clearLibraryCache('text'); expect(await libraryDB.mediaBodies.count()).toBe(0); expect((await libraryDB.books.get(book.id))?.onShelf).toBe(true); expect(await libraryDB.sources.count()).toBe(1);
  });
  it('does not repopulate cache after an in-flight fetch is cleared or disabled', async () => {
    let resolve!: (value: string) => void; vi.mocked(bookApi).mockImplementation(() => new Promise(r => { resolve = r; }));
    const request = readText(source, book, chapter); await vi.waitFor(() => expect(resolve).toBeTypeOf('function'));
    await clearLibraryCache('text'); resolve('迟到正文'); await request; expect(await libraryDB.mediaBodies.count()).toBe(0);
    await setLibraryCache('text', { enabled: false }); vi.mocked(bookApi).mockResolvedValue('正文'); await readText(source, book, chapter); expect(await libraryDB.mediaBodies.count()).toBe(0);
  });
  it('evicts least recently used chapters by bytes, and clearing comics keeps text', async () => {
    await setLibraryCache('text', { maxBytes: 1024 * 1024 }); vi.mocked(bookApi).mockResolvedValue('a'.repeat(600000));
    await readText(source, book, chapter); await readText(source, book, { ...chapter, url: chapter.url + '/2' }); expect(await libraryDB.mediaCache.count()).toBe(1);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob(['image'], { type: 'image/png' }))));
    const comic = { ...book, id: 'comic-cache', contentType: 'comic' as const }; await readComicImage(source, comic, chapter, { url: 'https://cache.example/page.png', referer: chapter.url });
    expect((await libraryCacheGroups('comic'))[0].images).toBe(1); await clearLibraryCache('comic'); expect(await libraryDB.mediaCache.count()).toBe(1);
    expect((await cacheSettings('text')).maxBytes).toBe(1024 * 1024);
  });
  it('falls back to the actual cached table of contents when upstream is unavailable', async () => {
    vi.mocked(bookApi).mockResolvedValue([chapter]); expect(await readBookToc(source, book)).toEqual([chapter]);
    vi.mocked(bookApi).mockRejectedValue(Error('offline')); expect(await readBookToc(source, book)).toEqual([chapter]);
    await clearLibraryCache('text'); await expect(readBookToc(source, book)).rejects.toThrow('offline');
  });
  it('clears legacy chapters explicitly and aborted fetches cannot store content', async () => {
    await libraryDB.chapters.put({ url: 'old', sourceId: source.id, content: 'old text', savedAt: Date.now() });
    expect((await libraryCacheGroups('text'))[0].key).toBe('legacy'); await clearLibraryCache('text', ['legacy']); expect(await libraryDB.chapters.count()).toBe(0);
    const ctrl = new AbortController(); vi.mocked(bookApi).mockImplementation(async () => { ctrl.abort(); return 'body'; });
    await expect(readText(source, book, chapter, ctrl.signal)).rejects.toThrow(); expect(await libraryDB.mediaCache.count()).toBe(0);
  });
  it('refreshes stale comic page addresses while keeping actual cached pages available offline', async () => {
    const comic = { ...book, contentType: 'comic' as const }, pages = [{ url: 'https://cache.example/image.png', referer: chapter.url }];
    vi.mocked(bookApi).mockResolvedValue(pages); await readComicPages(source, comic, chapter);
    await libraryDB.mediaCache.toCollection().modify({ savedAt: Date.now() - 3600000 });
    vi.mocked(bookApi).mockRejectedValue(Error('offline')); expect(await readComicPages(source, comic, chapter)).toEqual(pages);
    vi.mocked(bookApi).mockResolvedValue([{ ...pages[0], url: 'https://cache.example/renewed.png' }]);
    expect((await readComicPages(source, comic, chapter))[0].url).toContain('renewed.png');
  });
});
