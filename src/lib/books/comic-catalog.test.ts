import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { comicBoardLocation, parseComicBoard, parseComicDetail, parseNewComicRefs } from './comic-catalog';
import { asCatalogBook, catalogOnly, catalogVersionMatch, validBookCatalog } from './catalog-model';
import { findCatalogVersions, independentReadingCandidate } from './catalog-lookup';
import { bookIdentity, readLibraryBackup } from './sources';
import { libraryDB, saveLibraryBook, exportLibrary } from './storage';
import type { BookCatalogRef, BookSource } from './types';
const opts = { board: 'comic-japan', page: 1, category: '', channel: 'male' } as const;
const ref: BookCatalogRef = { provider: 'manhuagui', itemId: '123', kind: 'comic', url: 'https://m.manhuagui.com/comic/123/' };
const target = asCatalogBook('山海图卷', '林川', ref);
const row = (id: number, name = '山海图卷', status = '完结') => `<li><div class="order">${id}</div><a href="/comic/${id}/"><div class="thumb"><img data-src="//images.example/${id}.jpg"><i>${status}</i></div><h3>${name}</h3><dl><dt>作 者：</dt><dd>林川</dd></dl><dl><dt>类 别：</dt><dd>冒险,科幻</dd></dl><dl><dt>更新至：</dt><dd>第十卷</dd></dl></a></li>`;
afterEach(async () => { await libraryDB.delete(); });
it('uses native regional view ordering and preserves platform paging with no arbitrary URLs', () => {
  const first = parseComicBoard(`<ul id="detail">${row(3)}${row(1, '云中来信')}${row(7, '18禁测试')}${row(3)}</ul><script>var pageCount = 55;</script>`, opts);
  expect(first.items.map(b => b.catalog?.itemId)).toEqual(['3', '1']);
  expect(first.items[0]).toMatchObject({ contentType: 'comic', author: '林川', cover: 'https://images.example/3.jpg', status: 'completed', latestChapter: '第十卷', catalog: { provider: 'manhuagui' } });
  expect(first.items[0].catalog?.rank).toBeUndefined();
  expect(parseComicBoard(row(21), { ...opts, page: 2 }).items[0].catalog?.itemId).toBe('21');
  expect(parseComicBoard('', { ...opts, page: 3 }).hasMore).toBe(false);
  expect(first.hasMore).toBe(true); expect(first.title).toContain('浏览次数');
  expect(comicBoardLocation({ ...opts, page: 2 })).toBe('https://m.manhuagui.com/list/japan/?page=2&catid=0&ajax=1&order=view');
  expect(() => comicBoardLocation({ ...opts, category: 'https://localhost/' })).toThrow();
  expect(() => parseComicBoard('<h1>网站验证</h1>', opts)).toThrow('验证');
  expect(parseComicBoard(`<ul id="detail">${row(1, '海岸', '连载')}${row(2)}</ul>`, { ...opts, board: 'comic-completed' }).items).toHaveLength(1);
});
it('reads actual manga metadata and Tencent native new-work ranks without executing scripts', () => {
  const detail = parseComicDetail('<h1>山海图卷</h1><div class="book-detail"><div class="cont-list"><div class="thumb"><img src="//images.example/1.jpg"><i>连载</i></div><dl><dt>作者：</dt><dd>林川</dd></dl><dl><dt>类别：</dt><dd>冒险</dd></dl></div><div id="bookIntro">一本原创漫画</div></div>', ref);
  expect(detail).toMatchObject({ name: '山海图卷', author: '林川', intro: '一本原创漫画', contentType: 'comic', status: 'ongoing' });
  const refs = parseNewComicRefs('<div class="tabs-panel"><li><sub>7</sub><a class="mod-rank-name" href="/Comic/ComicInfo/id/456">山海图卷</a></li></div><script>throw new Error()</script>');
  expect(refs[0]).toMatchObject({ rank: 7, provider: 'qqcomic', kind: 'comic' });
  expect(validBookCatalog(refs[0])).toBe(true);
  const qq = parseComicDetail('<h1 class="works-intro-title"><strong>山海图卷</strong></h1><div class="works-intro-digi"><span class="first">作者：<em>林川</em></span></div><div class="works-cover"><img src="https://images.example/c.jpg"></div><p class="works-intro-short">跨越山海</p><label class="works-intro-status">连载中</label>', refs[0]);
  expect(qq).toMatchObject({ name: '山海图卷', author: '林川', intro: '跨越山海' });
  expect(() => parseNewComicRefs('<h1>登录</h1>')).toThrow();
});
it('validates comic provider identities and keeps text book IDs and publication validation intact', () => {
  expect(validBookCatalog(ref)).toBe(true); expect(catalogOnly(target)).toBe(true);
  expect(target.id).toBe(bookIdentity('山海图卷', '林川', 'comic'));
  expect(independentReadingCandidate(target).id).toBe(target.id);
  for (const patch of [{ kind: 'web' }, { url: 'https://m.manhuagui.com/comic/456/' }, { url: 'https://m.manhuagui.com.evil.test/comic/123/' }, { url: 'http://m.manhuagui.com/comic/123/' }]) expect(validBookCatalog({ ...ref, ...patch })).toBe(false);
  expect(catalogVersionMatch(target, { ...target, contentType: 'text' })).toBe(false);
  expect(catalogVersionMatch(target, { ...target, author: '', bookUrl: 'https://www.manhuagui.com/comic/123/' })).toBe('verified');
  expect(catalogVersionMatch(target, { ...target, author: '', bookUrl: 'https://elsewhere.example/comic/123/' })).toBe(false);
});
it('looks for comic reading versions only in enabled comic sources and requires a real nonempty TOC', async () => {
  const comic = { id: 'comic-source-test', bookSourceName: '原创漫画源', bookSourceUrl: 'https://comics.example/', bookSourceType: 2, enabled: true };
  const request = vi.fn(async (_source: BookSource, action: string, data: Record<string, unknown>) => action === 'search' ? [{ ...target, sourceId: comic.id, catalog: undefined }] : action === 'detail' ? data.book : [{ index: 0, title: '第一话', url: 'https://comics.example/1' }]);
  const result = await findCatalogVersions(target, [{ ...comic, id: 'text-source', bookSourceType: 0 }, comic], AbortSignal.timeout(1000), request as never);
  expect(result.checked).toBe(1); expect(result.versions).toHaveLength(1); expect(result.versions[0].verified).toBe(true);
  expect(request.mock.calls.every(call => call[0].bookSourceType === 2)).toBe(true);
});
it('roundtrips comic recommendations and resolved reading progress without adding bundled sources', async () => {
  await libraryDB.open(); await saveLibraryBook(target, { followed: true });
  const backup = readLibraryBackup(await exportLibrary());
  expect(backup.books[0]).toMatchObject({ contentType: 'comic', catalog: ref }); expect(backup.sources).toHaveLength(0);
  expect(() => readLibraryBackup({ ...backup, books: [{ ...backup.books[0], contentType: 'text' }] })).toThrow();
});
