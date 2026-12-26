import 'fake-indexeddb/auto';
import { beforeEach, afterEach, expect, it } from 'vitest';
import { asCatalogBook, attachCatalogVersion, catalogVersionMatch, catalogOnly, readBookBoardOptions, validBookCatalog } from './catalog-model';
import { embeddedBookData, fanqieCategories, parseDoubanBoard, parseDoubanDetail, parseFanqieDetail, parseJinjiangBoard, parseJinjiangDetail, parseQidianBoard } from './catalog-parsers';
import { libraryDB, saveLibraryBook, exportLibrary, importLibrary } from './storage';
import { bookIdentity, readLibraryBackup } from './sources';
import type { BookCatalogRef } from './types';
const ref: BookCatalogRef = { provider: 'douban', kind: 'publication', itemId: '123', url: 'https://book.douban.com/subject/123/' };
const book = asCatalogBook('山海来信', '林川', ref);
beforeEach(async () => { await libraryDB.delete(); await libraryDB.open(); });
afterEach(async () => { await libraryDB.delete(); });
it('validates bounded board choices and rejects arbitrary upstream targets', () => {
  expect(readBookBoardOptions(new URLSearchParams('board=fanqie-read&page=3&channel=female&category=23'))).toMatchObject({ page: 3, channel: 'female' });
  for (const query of ['board=__proto__', 'board=unknown', 'page=11', 'page=1.5', 'category=https://127.0.0.1', 'channel=unknown']) expect(() => readBookBoardOptions(new URLSearchParams(query))).toThrow();
  expect(validBookCatalog(ref)).toBe(true);
  for (const patch of [{ url: 'http://book.douban.com/subject/123/' }, { url: 'https://book.douban.com.evil.test/subject/123/' }, { url: 'https://book.douban.com/subject/456/' }, { provider: '__proto__' }, { kind: 'web' }, { rating: 11 }, { itemId: 123 }]) expect(validBookCatalog({ ...ref, ...patch })).toBe(false);
});
it('reads SSR data without executing scripts and preserves string contents', () => {
  expect(embeddedBookData('window.__INITIAL_STATE__={"title":"undefined { } \\"","blank":undefined}; globalThis.attacked=true', 'window.__INITIAL_STATE__=')).toEqual({ title: 'undefined { } "', blank: null });
  expect(embeddedBookData('window.__INITIAL_STATE__={"x":(globalThis.attacked=true)}', 'window.__INITIAL_STATE__=')).toEqual({});
  expect(fanqieCategories('x={"rank":{"rankCategoryTypeList":{"female":[{"id":"23","name":"田园"}],"male":[]}}}', 'female')).toEqual([{ id: '23', title: '田园' }]);
});
it('uses normal Fanqie detail metadata instead of garbled font text in rankings', () => {
  const fan = { provider: 'fanqie', kind: 'web', itemId: '456', url: 'https://fanqienovel.com/page/456' } as BookCatalogRef;
  const parsed = parseFanqieDetail('x={"page":{"bookId":"456","bookName":"山海来信","author":"林川","abstract":"一封写向山海的信","thumbUri":"https://img.example/a.jpg","wordNumber":20000,"lastChapterTitle":"第二章"}}<div class="info-label"><span>连载中</span><span>现实</span></div>', fan);
  expect(parsed).toMatchObject({ id: bookIdentity('山海来信', '林川'), sourceId: 'catalog:fanqie', name: '山海来信', author: '林川', kind: '现实', status: 'ongoing' });
  expect(() => parseFanqieDetail('x={"page":{"bookId":"456","bookName":"\ue000","author":"林川"}}', fan)).toThrow();
  expect(() => parseFanqieDetail('x={"page":{"bookId":"457","bookName":"错误的书","author":"林川"}}', fan)).toThrow();
});
it('parses real ranking fields without renumbering and reads Jinjiang cover metadata', () => {
  const html = '<title>晋江文学城[月度排行榜]</title><table><tr><td>7</td><td><a href="oneauthor.php?authorid=1">林川</a></td><td><a href="onebook.php?novelid=456" rel="<p>一封信</p>">山海来信</a></td><td>原创-现实</td><td>连载</td><td>20000</td><td>1,234</td></tr></table>';
  const parsed = parseJinjiangBoard(html, 'https://www.jjwxc.net/topten.php?orderstr=5').items[0];
  expect(parsed).toMatchObject({ author: '林川', intro: '一封信', status: 'ongoing', catalog: { rank: 7, metric: '作品积分 1,234' } });
  const detail = parseJinjiangDetail('<title>《山海来信》林川_晋江文学城</title><meta name="Author" content="林川"><img class="noveldefaultimage" src="//img.example/cover.jpg"><div id="novelintro">一封写向山海的信</div><span itemprop="updataStatus">连载</span><table><tr itemprop="chapter"><td><span itemprop="headline">第三章[VIP]</span></td></tr></table>', parsed.catalog!);
  expect(detail.cover).toBe('https://img.example/cover.jpg');
  expect(detail).toMatchObject({ status: 'ongoing', latestChapter: '第三章' });
  expect(() => parseJinjiangBoard('<html>请登录</html>', 'https://www.jjwxc.net/')).toThrow();
});
it('keeps publication editions separate and parses native rating, publisher, date and next-page availability', () => {
  const html = '<h1>每月热门图书榜</h1><li class="media"><div class="rank-info"><strong>3</strong></div><img src="https://img.example/c.jpg"><h2><a href="https://book.douban.com/subject/123/">山海来信</a></h2><p class="subject-abstract">林川 / 2026-10 / 山海出版社 / 40元</p><p class="subject-rating"><span class="font-small">8.8</span></p><div class="subject-tags"><span class="tag">文学</span></div></li><div class="paginator"><span class="next"><a href="?p=2">后页</a></span></div>';
  const result = parseDoubanBoard(html, { board: 'douban-hot', page: 1, channel: 'male', category: '' }, 'https://book.douban.com/chart');
  expect(result).toMatchObject({ hasMore: true, items: [{ id: 'book-edition-douban-123', author: '林川', catalog: { rank: 3, rating: 8.8, publisher: '山海出版社', publishedAt: '2026-10' } }] });
  expect(asCatalogBook('山海来信', '林川', { ...ref, itemId: '124', url: 'https://book.douban.com/subject/124/' }).id).not.toBe(book.id);
});
it('keeps Jinjiang gold genre columns separate instead of inventing a combined ranking', () => {
  const html = '<title>【完结金榜排行榜】_晋江文学城</title><div class="box_06"><h5>古代言情</h5><ul class="list_01"><li><a href="onebook.php?novelid=1">春山</a><a href="oneauthor.php?authorid=1">甲</a></li></ul></div><div class="box_06"><h5>现代言情</h5><ul class="list_01"><li><a href="onebook.php?novelid=2">远行</a><a href="oneauthor.php?authorid=2">乙</a></li></ul></div>';
  const result = parseJinjiangBoard(html, 'https://www.jjwxc.net/topten.php?orderstr=16', 'c1');
  expect(result).toMatchObject({ category: 'c1', categories: [{ id: 'c0', title: '古代言情' }, { id: 'c1', title: '现代言情' }], items: [{ name: '远行', status: 'completed', catalog: { rank: 1 } }] }); expect(result.items).toHaveLength(1);
});
it('reads ISBN and translator from publication details without creating a reading source', () => {
  const parsed = parseDoubanDetail('<h1><span property="v:itemreviewed">山海来信</span></h1><div id="info"> 作者: 林川 出版社: 山海出版社 译者: 陈雨 出版年: 2026-10 ISBN: 9781234567897 页数: 200</div><div id="mainpic"><img src="https://img.example/cover.jpg"></div><div id="link-report"><div class="intro">一封写向山海的信</div></div><div id="interest_sectl"><strong class="rating_num">8.8</strong></div>', ref);
  expect(parsed).toMatchObject({ sourceId: 'catalog:douban', isbn: '9781234567897', translator: '陈雨', catalog: { publisher: '山海出版社', publishedAt: '2026-10', rating: 8.8 } });
  expect(catalogOnly(parsed)).toBe(true);
});
it('rejects challenge pages as chart failures instead of successful empty recommendations', () => {
  const opts = { board: 'qidian-month', page: 1, category: '', channel: 'male' } as const;
  expect(() => parseQidianBoard('<script src="probe.js"></script>', opts)).toThrow('暂时无法读取');
  const parsed = parseQidianBoard('<div class="book-img-text"><li><div class="num-box">5</div><div class="book-mid-info"><h2><a href="//www.qidian.com/book/123/">山海来信</a></h2><p class="author"><a class="name">林川</a></p></div></li></div>', opts);
  expect(parsed.items[0]).toMatchObject({ name: '山海来信', catalog: { rank: 5 } });
});
it('requires title and author; only a matching ISBN automatically verifies a publication edition', () => {
  const target = { ...book, catalog: { ...ref, isbn: '9781234567897', translator: '陈雨', publisher: '山海出版社' } };
  expect(catalogVersionMatch(target, { ...book, author: '另一作者' })).toBe(false);
  expect(catalogVersionMatch(target, { ...book, name: '山海来信 第二部' })).toBe(false);
  expect(catalogVersionMatch(target, { ...book, isbn: '9781234567897' })).toBe('verified');
  expect(catalogVersionMatch(target, { ...book, isbn: '9781111111111' })).toBe(false);
  expect(catalogVersionMatch(target, { ...book, publisher: '其他出版社' })).toBe(false);
  expect(catalogVersionMatch(target, { ...book, publisher: '山海出版社', translator: '别人' })).toBe(false);
  expect(catalogVersionMatch(target, { ...book, publisher: '山海出版社', translator: '陈雨' })).toBe('unverified');
  expect(catalogVersionMatch(target, book)).toBe('unverified');
});
it('preserves resolved reading location and progress when following an unresolved recommendation card', async () => {
  const resolved = attachCatalogVersion(book, { ...book, sourceId: 'book-source-actual', sourceName: '个人书源', bookUrl: 'https://books.example/read/1', catalog: undefined });
  const progress = { chapterUrl: 'https://books.example/chapter/1', chapterTitle: '第一章', chapterIndex: 0, offset: .5, updatedAt: Date.now() };
  await saveLibraryBook(resolved, { onShelf: true, progress }); await saveLibraryBook(book, { onShelf: false });
  expect(await libraryDB.books.get(book.id)).toMatchObject({ sourceId: 'book-source-actual', bookUrl: resolved.bookUrl, onShelf: false, progress, catalog: ref });
  expect(await libraryDB.sources.count()).toBe(0);
});
it('roundtrips unresolved and resolved publication shelf entries while preserving old backup compatibility', async () => {
  await saveLibraryBook(book, { onShelf: true }); const backup = readLibraryBackup(await exportLibrary());
  await libraryDB.books.clear(); await importLibrary(backup); expect(await libraryDB.books.get(book.id)).toMatchObject({ catalog: ref, onShelf: true });
  expect(() => readLibraryBackup({ ...backup, books: [{ ...backup.books[0], id: 'book-edition-douban-999' }] })).toThrow();
  expect(() => readLibraryBackup({ ...backup, books: [{ ...backup.books[0], catalog: { ...ref, url: 'http://127.0.0.1/' } }] })).toThrow();
});
