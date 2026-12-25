import { expect, it } from 'vitest';
import { BOOK_BOARD_ORDER, BOOK_BOARDS, type BookBoardOptions, asCatalogBook } from './catalog-model';
import { validBookCatalog } from './catalog-validation';
import { readLibraryBackup } from './sources';
import { parseZonghengBoard, parseZonghengDetail, zonghengBoardLocation } from './zongheng-catalog';

const opts: BookBoardOptions = { board: 'zongheng-month', page: 1, channel: 'male', category: '' };
const record = (id: number, rank: number) => ({ bookId: id, bookName: `山海来信${id}`, pseudonym: '林川', orderNo: rank, number: 1234, bookCover: 'https://images.example/cover.jpg', description: '<p>自行编写的简介</p>', serialStatus: 0, cateFineId: 8101, cateFineName: '玄幻奇幻', latestChapterName: '第二章', showStatus: 2 });
const payload = (rows = [record(101, 1), record(102, 2)], patch: Record<string, unknown> = {}) => ({ code: 0, result: { rankType: 1, period: 2, pageNum: 1, pageSize: 20, rankCount: 200, resultList: rows, cateList: [{ cateFineId: 8101, cateFineName: '玄幻奇幻' }], ...patch } });
const ref = { provider: 'zongheng' as const, itemId: '101', kind: 'web' as const, url: 'https://www.zongheng.com/detail/101' };

it('adds one Zongheng monthly chart to featured and web sections while preserving previous platform order', () => {
  expect(BOOK_BOARDS['zongheng-month']).toMatchObject({ provider: 'zongheng', section: 'web', title: '纵横月票榜' });
  for (const section of ['featured', 'web'] as const) expect(BOOK_BOARD_ORDER[section].at(-1)).toBe('zongheng-month');
  expect(BOOK_BOARD_ORDER.publication).not.toContain('zongheng-month'); expect(BOOK_BOARD_ORDER.comic).not.toContain('zongheng-month');
});
it('constructs only official read-only ranking requests with native category and page parameters', () => {
  const location = zonghengBoardLocation({ ...opts, page: 2, category: '8101' });
  expect(location.api).toBe('https://www.zongheng.com/api/rank/details');
  expect(Object.fromEntries(new URLSearchParams(location.body))).toEqual({ cateFineId: '8101', cateType: '0', pageNum: '2', pageSize: '20', period: '0', rankNo: '', rankType: '1' });
  expect(new URL(location.url).searchParams.get('cateFineId')).toBe('8101');
  for (const patch of [{ category: 'https://localhost' }, { category: '999' }, { page: 11 }, { page: 1.5 }, { channel: 'female' as const }, { board: 'qidian-month' as const }]) expect(() => zonghengBoardLocation({ ...opts, ...patch })).toThrow();
});
it('keeps native rank, author, votes, image and readable metadata without creating a reading source', () => {
  const result = parseZonghengBoard(payload(), opts);
  expect(result).toMatchObject({ title: '纵横月票榜', hasMore: true, category: '', categories: [{ id: '', title: '全部分类' }, { id: '8101', title: '玄幻奇幻' }], items: [{ name: '山海来信101', author: '林川', sourceId: 'catalog:zongheng', cover: 'https://images.example/cover.jpg', intro: '自行编写的简介', status: 'ongoing', latestChapter: '第二章', catalog: { rank: 1, metric: '月票 1,234' } }, { catalog: { rank: 2 } }] });
  expect(result.items.every(book => validBookCatalog(book.catalog))).toBe(true);
});
it('keeps later page positions and stops at the native count or global page limit', () => {
  expect(parseZonghengBoard(payload([record(103, 21)], { pageNum: 2, rankCount: 21 }), { ...opts, page: 2 })).toMatchObject({ hasMore: false, items: [{ catalog: { rank: 21 } }] });
  expect(parseZonghengBoard(payload([record(104, 181)], { pageNum: 10, rankCount: 200 }), { ...opts, page: 10 }).hasMore).toBe(false);
  expect(() => parseZonghengBoard(payload([record(101, 1)], { pageNum: 2 }), { ...opts, page: 2 })).toThrow('排名');
  expect(() => parseZonghengBoard(payload(), { ...opts, page: 2 })).toThrow('分页');
});
it('does not relabel a failed, wrong chart, or incomplete response as an empty valid chart', () => {
  for (const value of [{ code: -3 }, { code: 0, result: {} }, payload([], { rankCount: 200 }), payload(undefined, { rankType: 3 }), payload(undefined, { period: 1 })]) expect(() => parseZonghengBoard(value, opts)).toThrow();
  expect(parseZonghengBoard(payload([], { rankCount: 0 }), opts)).toMatchObject({ items: [], hasMore: false });
});
it('skips hidden or wrong-category records without making up replacement ranks or metadata', () => {
  const hidden = { ...record(102, 2), showStatus: 1 }, wrong = { ...record(103, 3), cateFineId: 8102 };
  const result = parseZonghengBoard(payload([record(101, 1), hidden, wrong, { ...record(104, 4), serialStatus: 1 }]), { ...opts, category: '8101' });
  expect(result.items.map(b => b.catalog?.rank)).toEqual([1, 4]); expect(result.items[1].status).toBe('completed'); expect(result.warning).toBeTruthy();
});
it('reads only public detail metadata and verifies the requested identity without executing Nuxt scripts', () => {
  const html = '<meta property="og:novel:book_name" content="山海来信101"><meta property="og:novel:author" content="林川"><meta property="og:novel:read_url" content="//www.zongheng.com/detail/101"><meta property="og:novel:status" content="连载中"><meta property="og:novel:latest_chapter_name" content="第三章"><meta property="og:image" content="//images.example/c.jpg"><meta property="og:description" content="平台说明，欢迎观看小说：自行编写的简介"><div class="book-info--nums"><div><span>12.3</span><i>万字数</i></div></div><script>globalThis.executed=true</script>';
  expect(parseZonghengDetail(html, ref)).toMatchObject({ name: '山海来信101', author: '林川', intro: '自行编写的简介', wordCount: '12.3万字', latestChapter: '第三章', cover: 'https://images.example/c.jpg' });
  expect(parseZonghengDetail(html.replaceAll('property=', 'name='), ref)).toEqual(parseZonghengDetail(html, ref));
  expect(() => parseZonghengDetail(html.replace('/detail/101', '/detail/999'), ref)).toThrow('不一致');
  expect(() => parseZonghengDetail('<h1>请登录</h1>', ref)).toThrow();
  expect('executed' in globalThis).toBe(false);
});
it('accepts canonical Zongheng references in backups and rejects forged hosts, IDs and content kinds', () => {
  expect(validBookCatalog(ref)).toBe(true);
  for (const patch of [{ url: 'https://www.zongheng.com/detail/999' }, { url: 'https://www.zongheng.com.evil.test/detail/101' }, { url: ref.url + '?url=http://127.0.0.1' }, { kind: 'publication' }, { kind: 'comic' }]) expect(validBookCatalog({ ...ref, ...patch })).toBe(false);
  const book = { ...asCatalogBook('山海来信101', '林川', ref), followed: true, addedAt: 1, updatedAt: 1, onShelf: true };
  expect(readLibraryBackup({ sources: [], books: [book] }).books[0]).toEqual(book);
});
