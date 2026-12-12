import 'fake-indexeddb/auto';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { parseBookSources, mergeBookSources, bookIdentity, readLibraryBackup, mergeBooks } from './sources';
import { libraryDB, importBookSources, saveLibraryBook, saveBookProgress, exportLibrary, importLibrary, journalBookProgress, recoverBookProgress } from './storage';
import { BookEngine, cleanBookText } from './engine';
import { ruleElements, ruleString, runBookScript, type RuleContext } from './rules';
import type { LibraryBook } from './types';

vi.mock('@/lib/fetch-utils', () => ({ fetchUpstreamWithMeta: vi.fn() }));
const raw = { bookSourceName: '测试书源', bookSourceUrl: 'https://books.example.com', searchUrl: '/search?key={{key}}&page={{page}}', exploreUrl: '[{"title":"精选","url":"/discover?page={{page}}"}]', ruleSearch: { bookList: '.book', name: 'h2@text', author: '.author@text', bookUrl: 'a@href', coverUrl: 'img@src', intro: '.intro@text', kind: '.kind@text', lastChapter: '.last@text' }, ruleBookInfo: { intro: '#intro@text', tocUrl: '#toc@href', lastChapter: '#latest@text' }, ruleToc: { chapterList: '.chapters a', chapterName: '@text', chapterUrl: '@href', nextTocUrl: '.next@href' }, ruleContent: { content: '#content@text', nextContentUrl: '.next-content@href' } };
const source = parseBookSources(JSON.stringify(raw)).sources[0];
const book: LibraryBook = { id: bookIdentity('山海来信', '林川'), name: '山海来信', author: '林川', cover: '', intro: '测试简介', kind: '文学 连载中', latestChapter: '第二章', wordCount: '', sourceId: source.id, sourceName: source.bookSourceName, bookUrl: 'https://books.example.com/book/1', tocUrl: 'https://books.example.com/toc/1' };
const context = (): RuleContext => ({ source, baseUrl: source.bookSourceUrl, key: '测试', page: 1, variables: {}, signal: AbortSignal.timeout(10000), request: async () => '{"ok":true}' });
beforeEach(async () => { await libraryDB.delete(); await libraryDB.open(); });
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); await libraryDB.delete(); });

it('imports single and array Legado 3 JSON intact, rejects film/audio rows and preserves local enablement on reimport', () => {
  const result = parseBookSources(JSON.stringify([raw, { ...raw, enabled: false }, { name: '影视源', url: 'https://example.com' }, { ...raw, bookSourceType: 1 }]));
  expect(result).toMatchObject({ skipped: 2, duplicates: 1 }); expect(result.sources).toHaveLength(1);
  const updated = mergeBookSources([{ ...source, enabled: false }], [{ ...source, enabled: true, searchUrl: '/new' }]);
  expect(updated[0]).toMatchObject({ enabled: false, searchUrl: '/new' });
  expect(() => parseBookSources('[{}]')).toThrow('未找到 Legado 3');
});
it('accepts Legado optional null fields without rejecting a complete text source', () => {
  expect(parseBookSources(JSON.stringify({ ...raw, header: null, jsLib: null, exploreUrl: null, ruleExplore: null, bookSourceGroup: null })).sources).toHaveLength(1);
});
it('merges identical titles only with matching authors, preserving source alternatives', () => {
  const merged = mergeBooks([book, { ...book, sourceId: 'second', sourceName: '第二源', bookUrl: 'https://other.example/book' }, { ...book, id: bookIdentity(book.name, '另一位作者'), author: '另一位作者' }]);
  expect(merged).toHaveLength(2); expect(merged[0].alternatives).toHaveLength(2);
});
it('extracts Legado CSS chains, element-local text, attributes and JSONPath without duplicating nested text', async () => {
  const ctx = context(), html = '<article class="book"><h2>山海来信</h2><a href="/book/1">阅读</a><p>正文<br>第二行</p></article>';
  const elements = await ruleElements(html, 'class.book', ctx); expect(elements).toHaveLength(1);
  expect(await ruleString(elements[0], 'tag.a@href', ctx)).toBe('/book/1');
  expect(await ruleString('<a href="/1">第一章</a>', '@text', ctx)).toBe('第一章');
  expect(await ruleString(html, 'p@text', ctx)).toBe('正文\n第二行');
  expect(await ruleElements('{"data":{"books":[{"name":"甲"},{"name":"乙"}]}}', '$.data.books', ctx)).toHaveLength(2);
  expect(await ruleString({ name: '甲' }, '$.name', ctx)).toBe('甲');
  expect(await ruleString('<b>甲</b>', 'i@text||b@text', ctx)).toBe('甲');
  expect(await ruleString('<a href="/chapter/1">第一章</a>', 'href', ctx)).toBe('/chapter/1');
  expect(await ruleString('<p><span>玄幻</span><span>连载</span></p>', 'tag.p.0@tag.span[0:1]@text', ctx)).toBe('玄幻\n连载');
  expect(await ruleElements('<div class="chapters"><ul><li><a href="/1">一</a></li></ul><footer>结束</footer></div>', 'class.chapters@children[0]@tag.a', ctx)).toHaveLength(1);
});
it('supports XPath extraction, regex replacement and JavaScript transformations', async () => {
  const ctx = context();
  expect(await ruleString('<html><body><p>第一章</p></body></html>', '@xpath:string(//*[local-name()="p"])', ctx)).toBe('第一章');
  expect(await ruleString('<html><body><a href="/c/1">第一章</a></body></html>', '//a/@href', ctx)).toBe('/c/1');
  expect(await ruleString('<p>作者：林川</p>', 'p@text##作者：##', ctx)).toBe('林川');
  expect(await ruleString('<p>甲</p>', 'p@text@js:result + "乙"', ctx)).toBe('甲乙');
  expect(await ruleString('a1 b2', '@regex:([a-z][0-9])', ctx)).toBe('a1\nb2');
});
it('executes JS in an isolated realm with bounded CPU and exposes only supported helpers', async () => {
  const ctx = context();
  expect(await runBookScript('typeof process+":"+typeof require', '', ctx)).toBe('undefined:undefined');
  expect(await runBookScript('JSON.parse(java.ajax("/api")).ok', '', ctx)).toBe(true);
  expect(await runBookScript('java.put("x","saved"); java.get("x")', '', ctx)).toBe('saved');
  await expect(runBookScript('while(true){}', '', ctx)).rejects.toThrow();
  expect(await runBookScript('1+1', '', ctx)).toBe(2);
}, 10000);
it('isolates concurrent and nested async book scripts when reusing WASM modules', async () => {
  const run = (name: string) => {
    const ctx = context();
    ctx.request = async () => String(await runBookScript('typeof privateName + ":" + result', name, ctx));
    return runBookScript('globalThis.privateName = result; java.ajax("/nested") + ":" + privateName', name, ctx);
  };
  const names = ['one', 'two', 'three', 'four'];
  expect(await Promise.all(names.map(run))).toEqual(names.map(name => `undefined:${name}:${name}`));
  expect(await runBookScript('typeof privateName', '', context())).toBe('undefined');
});
it('runs search → detail → paginated TOC → paginated body with relative URLs and plain text', async () => {
  const { fetchUpstreamWithMeta } = await import('@/lib/fetch-utils');
  const fixtures: Record<string, string> = {
    '/search': '<article class="book"><h2>山海来信</h2><span class="author">作者：林川</span><a href="/book/1">阅读</a><i class="kind">文学 连载中</i><i class="last">第二章</i></article>',
    '/book/1': '<div id="intro">山海之间的故事。</div><a id="toc" href="/toc/1">目录</a><b id="latest">第二章</b>',
    '/toc/1': '<div class="chapters"><a href="/chapter/1">第一章</a></div><a class="next" href="/toc/2">更多</a>',
    '/toc/2': '<div class="chapters"><a href="/chapter/1">第一章</a><a href="/chapter/2">第二章</a></div>',
    '/chapter/1': '<div id="content">正文第一行。<br>正文第二行。</div><a class="next-content" href="/chapter/1_2">下一页</a>',
    '/chapter/1_2': '<div id="content">正文第三行。</div>',
  };
  vi.mocked(fetchUpstreamWithMeta).mockImplementation(async (url) => ({ res: new Response(fixtures[new URL(url).pathname] || ''), finalUrl: url }));
  const engine = new BookEngine({ ...source }, AbortSignal.timeout(10000), '林 川'); await engine.prepare();
  expect(await engine.categories()).toHaveLength(1);
  const found = await engine.books('search'); expect(found[0]).toMatchObject({ name: book.name, author: book.author, bookUrl: book.bookUrl, status: 'ongoing' });
  const detailed = await engine.detail(found[0]); expect(detailed.tocUrl).toBe(book.tocUrl);
  const toc = await engine.chapters(detailed); expect(toc.map(c => c.title)).toEqual(['第一章', '第二章']);
  const content = await engine.content(detailed, toc[0]); expect(content).toContain('正文第三行。'); expect(content).not.toContain('<');
  const searchUrl = String(vi.mocked(fetchUpstreamWithMeta).mock.calls[0][0]); expect(searchUrl).toContain(encodeURIComponent('林 川'));
});
it('keeps scripts and markup out of rendered plain chapter text', () => { expect(cleanBookText('<script>alert(1)</script><p>甲</p><iframe src="x"></iframe><p>乙</p>')).toBe('甲\n乙'); });
it('resolves missing candidate identity from details only when requested, preserving ordinary saved reading identities', async () => {
  const { fetchUpstreamWithMeta } = await import('@/lib/fetch-utils');
  vi.mocked(fetchUpstreamWithMeta).mockImplementation(async () => ({ res: new Response('<h1>山海来信</h1><p id="author">林川</p>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } }), finalUrl: book.bookUrl }));
  const configured = { ...source, ruleBookInfo: { name: 'h1@text', author: '#author@text' } }, candidate = { ...book, author: '', id: bookIdentity(book.name, '') };
  const engine = new BookEngine(configured, AbortSignal.timeout(1000)); await engine.prepare();
  const original = await engine.detail(candidate); expect(original.author).toBe(''); expect(original.id).toBe(candidate.id);
  const resolved = await engine.detail(candidate, { resolveIdentity: true }); expect(resolved.author).toBe('林川'); expect(resolved.id).toBe(bookIdentity(book.name, '林川')); expect(candidate.author).toBe('');
});
it('omits blank discovery separators instead of rendering empty category buttons', async () => {
  const engine = new BookEngine({ ...source, exploreUrl: JSON.stringify([{ title: '  ', url: '/separator' }, { title: '分类分隔', url: '  ' }, { title: '  推荐  ', url: '/discover' }]) }, AbortSignal.timeout(10000));
  expect(await engine.categories()).toEqual([{ title: '推荐', url: '/discover' }]);
});
it('retains catalog artwork through repeated reading details and rejects a conflicting title or author', async () => {
  const catalog = { provider: 'qidian', itemId: '123', kind: 'web', url: 'https://www.qidian.com/book/123/' } as const;
  const original = { ...book, catalog, cover: 'https://img.example/official-cover.jpg', intro: '平台提供的简介' };
  const engine = new BookEngine({ ...source, ruleBookInfo: { name: 'h1@text', author: '.author@text', coverUrl: 'img@src', intro: '#intro@text' } }, AbortSignal.timeout(10000));
  vi.spyOn(engine, 'request').mockResolvedValue({ url: book.bookUrl, content: '<h1>山海来信</h1><p class="author">林川</p><img src="https://img.example/another-book.jpg"><p id="intro">书源简介</p>' });
  const detailed = await engine.detail(original); expect(detailed.cover).toBe(original.cover); expect(detailed.intro).toBe(original.intro);
  expect((await engine.detail(detailed)).cover).toBe(original.cover);
  vi.spyOn(engine, 'request').mockResolvedValue({ url: book.bookUrl, content: '<h1>家族修仙开局成为镇族法器</h1><p class="author">另一作者</p><img src="https://img.example/another-book.jpg">' });
  await expect(engine.detail(original)).rejects.toThrow('书名或作者');
  const candidate = await engine.detail({ ...book }, { resolveIdentity: true }); expect(candidate.name).toBe('家族修仙开局成为镇族法器'); expect(candidate.catalog).toBeUndefined();
});
it('sends Legado POST forms and JSON bodies with correct content type and keyword encoding', async () => {
  const { fetchUpstreamWithMeta } = await import('@/lib/fetch-utils');
  vi.mocked(fetchUpstreamWithMeta).mockImplementation(async url => ({ res: new Response('ok'), finalUrl: url }));
  const engine = new BookEngine({ ...source }, AbortSignal.timeout(10000), '林 川');
  await engine.request('/search,{"method":"POST","body":"key={{key}}&page={{page}}"}');
  expect(vi.mocked(fetchUpstreamWithMeta).mock.calls.at(-1)?.[1]).toMatchObject({ method: 'POST', body: `key=${encodeURIComponent('林 川')}&page=1`, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  await engine.request('/search,{"method":"POST","body":{"key":"{{key}}"}}');
  expect(vi.mocked(fetchUpstreamWithMeta).mock.calls.at(-1)?.[1]).toMatchObject({ method: 'POST', body: JSON.stringify({ key: '林 川' }), headers: { 'Content-Type': 'application/json' } });
  await engine.request("/search,{'method':'post','body':'key={{key}}'}");
  expect(vi.mocked(fetchUpstreamWithMeta).mock.calls.at(-1)?.[1]).toMatchObject({ method: 'POST', body: `key=${encodeURIComponent('林 川')}` });
});
it('expands embedded JSONPath URLs and keeps empty optional artwork empty', async () => {
  const ctx = context();
  expect(await ruleString({ book_id: 123 }, '/api/books/{{$.book_id}}', ctx)).toBe('/api/books/123');
  expect(await ruleString({ a: '分类', b: 30 }, '{{$.a}},{{$.b}}@js:result.replace("30","连载")', ctx)).toBe('分类,连载');
});
it('persists independent book follows and chapter offsets without stale readers undoing follow edits', async () => {
  await importBookSources([source]);
  const stale = await saveLibraryBook(book, { followed: true });
  await saveLibraryBook(book, { followed: false });
  await saveBookProgress(stale, { chapterUrl: 'https://books.example.com/chapter/1', chapterTitle: '第一章', chapterIndex: 0, offset: .42, updatedAt: 100 });
  expect(await libraryDB.books.get(book.id)).toMatchObject({ followed: false, progress: { offset: .42 } });
  await saveBookProgress(book, { chapterUrl: 'https://books.example.com/chapter/1', chapterTitle: '第一章', chapterIndex: 0, offset: .1, updatedAt: 50 });
  expect((await libraryDB.books.get(book.id))?.progress?.offset).toBe(.42);
});
it('roundtrips source rules, follows, positions and reader preferences; rejects malformed backups before mutation', async () => {
  await importBookSources([source]); await saveLibraryBook(book, { followed: true, progress: { chapterUrl: 'https://books.example.com/chapter/1', chapterTitle: '第一章', chapterIndex: 0, offset: .7, updatedAt: 100 } });
  const backup = readLibraryBackup(JSON.parse(JSON.stringify(await exportLibrary())));
  await libraryDB.books.clear(); await libraryDB.sources.clear(); await importLibrary(backup);
  expect((await libraryDB.books.get(book.id))?.progress?.offset).toBe(.7); expect(await libraryDB.sources.count()).toBe(1);
  expect(() => readLibraryBackup({ ...backup, books: [{ ...backup.books[0], progress: { offset: 10 } }] })).toThrow('阅读进度格式不正确');
});
it('recovers a just-scrolled position after reload without applying an older or another-source journal', async () => {
  const values = new Map<string, string>(); vi.stubGlobal('localStorage', { getItem: (k: string) => values.get(k) || null, setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k) });
  const saved = await saveLibraryBook(book, { followed: true, progress: { chapterUrl: 'https://books.example.com/chapter/1', chapterTitle: '第一章', chapterIndex: 0, offset: .2, updatedAt: 100 } });
  const latest = { ...saved.progress!, offset: .64, updatedAt: 200 };
  journalBookProgress(saved, latest); expect(recoverBookProgress(saved)).toEqual(latest);
  expect(recoverBookProgress({ ...saved, sourceId: 'different-source' })).toEqual(saved.progress);
  expect(recoverBookProgress({ ...saved, progress: { ...latest, updatedAt: 300 } })).toMatchObject({ updatedAt: 300 });
  await saveBookProgress(saved, latest); expect(values.size).toBe(0); expect((await libraryDB.books.get(book.id))?.progress?.offset).toBe(.64);
});
