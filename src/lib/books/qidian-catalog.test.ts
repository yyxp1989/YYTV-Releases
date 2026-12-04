import { expect, it } from 'vitest';
import { BOOK_BOARD_ORDER, BOOK_BOARDS, type BookBoardOptions } from './catalog-model';
import { parseQidianRecords, qidianBoardLocation, qidianPageData } from './qidian-catalog';
import { parseQidianDetail } from './catalog-parsers';

const options: BookBoardOptions = { board: 'qidian-category', page: 1, channel: 'male', category: '9-253' };
const row = { bid: 123, bName: '长街来信', bAuth: '林川', catId: 9, cat: '科幻', desc: '自行编写的介绍', state: '连载', cnt: '20万字' };
const ssr = (data: unknown) => `<script id="vite-plugin-ssr_pageContext" type="application/json">${JSON.stringify({ pageContext: { pageProps: { pageData: data } } })}</script>`;

it('groups featured platforms in the requested order and exposes both Fanqie charts', () => {
  const providers = BOOK_BOARD_ORDER.featured.map(id => BOOK_BOARDS[id].provider).filter((v, i, a) => v !== a[i - 1]);
  expect(providers).toEqual(['qidian', 'fanqie', 'douban', 'jinjiang', 'zongheng']);
  for (const section of ['featured', 'web'] as const) expect(BOOK_BOARD_ORDER[section]).toEqual(expect.arrayContaining(['qidian-month', 'fanqie-read', 'fanqie-new']));
});
it('constructs only official, allowlisted category and ranking URLs', () => {
  const location = qidianBoardLocation(options);
  expect(location.url).toBe('https://m.qidian.com/category/catid9/subcatid253-male/');
  expect(location.api.searchParams.get('subCatId')).toBe('253');
  expect(qidianBoardLocation({ ...options, board: 'qidian-month', category: '9' }).url).toBe('https://m.qidian.com/rank/yuepiao/catid9/');
  for (const category of ['https://evil.test', '__proto__', '9999', '9-9999', '']) expect(() => qidianBoardLocation({ ...options, category })).toThrow('分类无效');
  expect(() => qidianBoardLocation({ ...options, board: 'qidian-sales' })).toThrow('分类无效');
});
it('reads the selected category list rather than unrelated promotional selections, without inventing a rank', () => {
  const data = qidianPageData(ssr({ selected: [{ ...row, bName: '不相关推荐' }], list: { records: [row], isLast: 0, pageNum: 1 } }));
  const result = parseQidianRecords(data.list, options);
  expect(result).toMatchObject({ hasMore: true, items: [{ name: '长街来信', author: '林川', status: 'ongoing', kind: '科幻' }] });
  expect(result.items[0].catalog?.rank).toBeUndefined();
  expect(result.items[0].cover).toContain('/123/180');
  expect(() => qidianPageData('<script>throw new Error("challenge")</script>')).toThrow('验证');
});
it('preserves original ranks and rejects repeated pages and wrong-category results', () => {
  const ranked = { ...row, rankNum: 21, rankCnt: '200月票' }, opts = { ...options, board: 'qidian-month' as const, page: 2, category: '9' };
  expect(parseQidianRecords({ records: [ranked], isLast: 1, pageNum: 2 }, opts)).toMatchObject({ hasMore: false, items: [{ catalog: { rank: 21, metric: '200月票' } }] });
  expect(() => parseQidianRecords({ records: [ranked], isLast: 0, pageNum: 1 }, opts)).toThrow('页码');
  expect(() => parseQidianRecords({ records: [{ ...row, catId: 21 }], isLast: 0, pageNum: 1 }, options)).toThrow('所选分类');
});
it('reads exact Qidian book metadata while retaining the existing canonical identity', () => {
  const ref = { provider: 'qidian' as const, kind: 'web' as const, itemId: '123', url: 'https://www.qidian.com/book/123/' };
  const html = ssr({ bookInfo: { bookId: 123, bookName: '长街来信', authorName: '林川', actionStatus: '已完结', updChapterName: '终章', chanName: '科幻', subCateName: '末世危机' } });
  expect(parseQidianDetail(html, ref)).toMatchObject({ name: '长街来信', catalog: ref, status: 'completed', latestChapter: '终章', kind: '科幻 / 末世危机' });
  expect(() => parseQidianDetail(html, { ...ref, itemId: '456' })).toThrow('暂时无法读取');
});
