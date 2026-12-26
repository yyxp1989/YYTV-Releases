import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { BookEngine } from './engine';
import { bookIdentity, bookSourceId, normalizeBookSource, parseBookSources, readLibraryBackup } from './sources';
import { parseComicPages, readComicImage } from './comic-content';
import { probeBookSource } from './probe';
import { libraryDB, importBookSources, saveLibraryBook, saveBookProgress, exportLibrary, importLibrary } from './storage';
import { bookCanCheckUpdates } from './bookshelf';
import { findCatalogVersions } from './catalog-lookup';
import type { LibraryBook, BookChapter } from './types';

vi.mock('@/lib/fetch-utils', () => ({ fetchUpstreamWithMeta: vi.fn() }));
const raw = { bookSourceName: '漫画样例', bookSourceUrl: 'https://comic.example/', bookSourceType: 2, searchUrl: '/search?q={{key}}', ruleSearch: { bookList: '.comic', name: 'b@text', author: 'i@text', bookUrl: 'a@href' }, ruleBookInfo: { intro: '#intro@text' }, ruleToc: { chapterList: '.toc a', chapterName: '@text', chapterUrl: '@href' }, ruleContent: { content: '#pages@html', nextContentUrl: '.next@href' } };
const source = parseBookSources(JSON.stringify(raw)).sources[0];
const book: LibraryBook = { id: bookIdentity('山海图卷', '林川', 'comic'), contentType: 'comic', name: '山海图卷', author: '林川', cover: '', intro: '原创漫画测试', kind: '冒险 连载中', wordCount: '', latestChapter: '第二话', status: 'ongoing', sourceId: source.id, sourceName: source.bookSourceName, bookUrl: 'https://comic.example/book' };
const chapter: BookChapter = { title: '第一话', index: 0, url: 'https://comic.example/chapter/1' };
beforeEach(async () => { await libraryDB.delete(); await libraryDB.open(); });
afterEach(async () => { vi.clearAllMocks(); await libraryDB.delete(); });

it('imports mixed text/comic rules without source or title collisions; other source types stay rejected', () => {
  const sources = parseBookSources(JSON.stringify([raw, { ...raw, bookSourceType: 0 }, { ...raw, bookSourceType: 1 }])).sources;
  expect(sources).toHaveLength(2); expect(sources[0].id).not.toBe(sources[1].id);
  expect(bookSourceId(raw.bookSourceUrl)).toBe(sources[1].id);
  expect(book.id).not.toBe(bookIdentity(book.name, book.author));
  for (const type of [1, 3, 4, '2', null]) expect(normalizeBookSource({ ...raw, bookSourceType: type })).toBeNull();
});
it('parses ordered relative images, lazy attributes, URL lines and JSON/JS arrays without active markup', () => {
  const html = '<img data-src="/1.png"><img src="//cdn.example/2.webp"><img src="/1.png"><img src="data:image/png;base64,x"><img src="javascript:alert(1)">';
  expect(parseComicPages(html, chapter.url).map(page => page.url)).toEqual(['https://comic.example/1.png', 'https://cdn.example/2.webp']);
  expect(parseComicPages('["/a.png", {"src":"/b.png"}]', chapter.url)).toHaveLength(2);
  expect(parseComicPages(['/a.png', '/b.png\n/a.png'], chapter.url)).toHaveLength(2);
  expect(() => parseComicPages(Array.from({ length: 501 }, (_, i) => `/${i}.png`), chapter.url)).toThrow();
});
it('runs comic search, details, directory and paginated image extraction with stable order', async () => {
  const { fetchUpstreamWithMeta } = await import('@/lib/fetch-utils');
  const fixture: Record<string, string> = { '/search': '<div class="comic"><b>山海图卷</b><i>林川</i><a href="/book">漫画</a></div>', '/book': '<div id="intro">原创漫画说明</div><div class="toc"><a href="/chapter/1">第一话</a></div>', '/chapter/1': '<div id="pages"><img src="/a.png"><img src="/b.png"></div><a class="next" href="/chapter/1?page=2">下一页</a>', '/chapter/1?page=2': '<div id="pages"><img src="/b.png"><img src="/c.png"></div>' };
  vi.mocked(fetchUpstreamWithMeta).mockImplementation(async url => { const u = new URL(url); return { res: new Response(fixture[u.pathname + u.search] || fixture[u.pathname]), finalUrl: url }; });
  const engine = new BookEngine(source, AbortSignal.timeout(10000), '山海图卷'); await engine.prepare();
  const found = await engine.books('search'); expect(found[0]).toMatchObject({ id: book.id, contentType: 'comic' });
  const detail = await engine.detail(found[0]); const chapters = await engine.chapters(detail);
  expect(chapters).toHaveLength(1);
  expect((await engine.images(detail, chapters[0])).map(p => p.url)).toEqual(['https://comic.example/a.png', 'https://comic.example/b.png', 'https://comic.example/c.png']);
  await expect(engine.content(detail, chapters[0])).rejects.toThrow('图片阅读器');
});
it('checks actual image bytes rather than trusting Content-Type and rejects HTML, SVG and oversized responses', async () => {
  const png = await sharp({ create: { width: 30, height: 45, channels: 3, background: '#168bff' } }).png().toBuffer();
  expect((await readComicImage(new Response(new Uint8Array(png), { headers: { 'Content-Type': 'application/octet-stream' } }))).type).toBe('image/png');
  for (const bytes of ['<html>login</html>', '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>']) await expect(readComicImage(new Response(bytes, { headers: { 'Content-Type': 'image/png' } }))).rejects.toThrow();
  await expect(readComicImage(new Response(png, { headers: { 'Content-Length': '17000000' } }))).rejects.toThrow('16 MB');
});
it('forwards source image headers and referer while dropping source credentials on another origin', async () => {
  const { fetchUpstreamWithMeta } = await import('@/lib/fetch-utils');
  const png = await sharp({ create: { width: 3, height: 4, channels: 3, background: '#168bff' } }).png().toBuffer();
  vi.mocked(fetchUpstreamWithMeta).mockImplementation(async url => ({ res: new Response(png), finalUrl: url }));
  const engine = new BookEngine({ ...source, header: JSON.stringify({ Authorization: 'fixture-value', Cookie: 'fixture=1', 'X-Image': 'yes' }) }, AbortSignal.timeout(10000)); await engine.prepare();
  await engine.image({ url: 'https://cdn.example/page.png', referer: chapter.url });
  const headers = new Headers(vi.mocked(fetchUpstreamWithMeta).mock.calls[0][1]?.headers);
  expect(headers.get('referer')).toBe(chapter.url); expect(headers.get('x-image')).toBe('yes');
  expect(headers.has('authorization')).toBe(false); expect(headers.has('cookie')).toBe(false);
});
it('comic probes require a decoded image sample, not just a chapter list', async () => {
  const engine = { prepare: vi.fn(async () => {}), categories: vi.fn(async () => []), books: vi.fn(async () => [book]), detail: vi.fn(async () => book), chapters: vi.fn(async () => [chapter]), content: vi.fn(async () => ''), images: vi.fn(async () => [{ url: 'https://comic.example/a.png', referer: chapter.url }]), image: vi.fn(async () => ({ bytes: Buffer.from('fixture'), type: 'image/png' })) };
  const health = await probeBookSource(source, AbortSignal.timeout(10000), '', engine); expect(health.status).toBe('ready'); expect(health.imageCount).toBe(1); expect(engine.image).toHaveBeenCalledOnce(); expect(engine.content).not.toHaveBeenCalled();
  engine.image.mockRejectedValueOnce(new Error('漫画图片 HTTP 403'));
  expect((await probeBookSource(source, AbortSignal.timeout(10000), '', engine)).status).toBe('access');
});
it('comic source is excluded from publication/novel reading version lookup', async () => {
  const request = vi.fn(); const result = await findCatalogVersions({ ...book, contentType: undefined }, [source], AbortSignal.timeout(10000), request);
  expect(result.checked).toBe(0); expect(request).not.toHaveBeenCalled();
});
it('keeps comic and novel progress separate and roundtrips image page coordinates in existing backups', async () => {
  const textSource = normalizeBookSource({ ...raw, bookSourceType: 0 })!;
  await importBookSources([source, textSource]);
  const novel = { ...book, id: bookIdentity(book.name, book.author), contentType: undefined, sourceId: textSource.id };
  await saveLibraryBook(novel, { onShelf: true });
  await saveLibraryBook(book, { onShelf: true, followed: true });
  const progress = { chapterUrl: chapter.url, chapterTitle: chapter.title, chapterIndex: 0, offset: .4, pageIndex: 8, pageOffset: .3, updatedAt: Date.now() };
  await saveBookProgress(book, progress);
  const backup = readLibraryBackup(await exportLibrary()); await libraryDB.books.clear(); await importLibrary(backup);
  expect((await libraryDB.books.get(book.id))?.progress).toMatchObject({ pageIndex: 8, pageOffset: .3 });
  expect((await libraryDB.books.get(novel.id))?.progress).toBeUndefined();
  const malformed = structuredClone(backup); malformed.books.find(b => b.id === book.id)!.progress!.pageIndex = -1;
  expect(() => readLibraryBackup(malformed)).toThrow('阅读进度');
  expect(bookCanCheckUpdates(book)).toBe(true); expect(bookCanCheckUpdates({ ...book, status: 'completed' })).toBe(false);
});
it('keeps per-image Referer options while discarding credential and transport header injection', () => {
  const [page] = parseComicPages('https://cdn.example/a.png,{"headers":{"Referer":"https://comic.example/read","Cookie":"fixture=secret","Host":"elsewhere"}}', chapter.url);
  expect(page.url).toBe('https://cdn.example/a.png'); expect(page.headers).toEqual({ Referer: 'https://comic.example/read' });
});
it('accepts real AVIF image payloads', async () => {
  const bytes = await sharp({ create: { width: 20, height: 30, channels: 3, background: '#168bff' } }).avif().toBuffer();
  expect((await readComicImage(new Response(bytes))).type).toBe('image/avif');
});

it('merges image header names case-insensitively and rejects truncated image bodies', async () => {
  const { fetchUpstreamWithMeta } = await import('@/lib/fetch-utils');
  const png = await sharp({ create: { width: 100, height: 150, channels: 3, background: '#168bff' } }).png().toBuffer();
  vi.mocked(fetchUpstreamWithMeta).mockImplementation(async url => ({ res: new Response(png), finalUrl: url }));
  const engine = new BookEngine({ ...source, header: JSON.stringify({ referer: 'https://comic.example/source' }) }, AbortSignal.timeout(10000)); await engine.prepare();
  await engine.image({ url: 'https://cdn.example/page.png', referer: chapter.url, headers: { REFERER: 'https://comic.example/image' } });
  expect(new Headers(vi.mocked(fetchUpstreamWithMeta).mock.calls[0][1]?.headers).get('referer')).toBe('https://comic.example/image');
  await expect(readComicImage(new Response(png.subarray(0, png.length - 25)))).rejects.toThrow();
});
it('retains confirmed comic platform identity through localized detail aliases without weakening novel checks', async () => {
  const id = '829fc3a7-d4f4-42e9-9032-0917083f9e0d', url = `https://api.mangadex.org/manga/${id}`;
  const initial = { ...book, bookUrl: url, cover: 'https://images.example/catalog.jpg', catalog: { provider: 'mangadex' as const, kind: 'comic' as const, itemId: id, url: `https://mangadex.org/title/${id}` } };
  const engine = new BookEngine({ ...source, ruleBookInfo: { name: 'h1@text', author: 'i@text', coverUrl: 'img@src' } }, AbortSignal.timeout(10000));
  vi.spyOn(engine, 'request').mockResolvedValue({ url, content: '<h1>Shan Hai</h1><i>Lin Chuan</i><img src="https://images.example/reading.jpg">' });
  expect(await engine.detail(initial)).toMatchObject({ id: book.id, name: book.name, author: book.author, cover: initial.cover, catalog: initial.catalog });
  vi.spyOn(engine, 'request').mockResolvedValue({ url: 'https://api.mangadex.org/manga/812f9696-048f-496d-9ed4-84c99345d1fb', content: '<h1>Another Title</h1><i>Another Author</i>' });
  await expect(engine.detail(initial)).rejects.toThrow('书名或作者');
});
