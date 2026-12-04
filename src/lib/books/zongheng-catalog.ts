import { load } from 'cheerio';
import { asCatalogBook, type BookBoardOptions, type BookBoardResponse } from './catalog-model';
import { object, publicBookUrl } from './sources';
import type { BookCatalogRef, LibraryBook } from './types';

const CATEGORIES = new Set(['8101', '8102', '8103', '8104', '8105', '8106', '8109']);
const text = (value: unknown, max = 12000) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const status = (value: unknown) => value === 0 ? 'ongoing' as const : value === 1 ? 'completed' as const : undefined;
export function zonghengBoardLocation(opts: BookBoardOptions) {
  if (opts.board !== 'zongheng-month' || opts.channel !== 'male' || !Number.isInteger(opts.page) || opts.page < 1 || opts.page > 10 || opts.category && !CATEGORIES.has(opts.category)) throw new Error('纵横榜单参数无效');
  const url = new URL('https://www.zongheng.com/rank');
  url.search = new URLSearchParams({ nav: 'monthly-ticket', rankType: '1', ...(opts.category ? { cateFineId: opts.category } : {}) }).toString();
  return { url: url.href, api: 'https://www.zongheng.com/api/rank/details', body: new URLSearchParams({ cateFineId: opts.category || '0', cateType: '0', pageNum: String(opts.page), pageSize: '20', period: '0', rankNo: '', rankType: '1' }).toString() };
}
export function parseZonghengBoard(value: unknown, opts: BookBoardOptions): Pick<BookBoardResponse, 'items' | 'title' | 'hasMore' | 'categories' | 'category' | 'warning'> {
  zonghengBoardLocation(opts);
  if (!object(value) || value.code !== 0 || !object(value.result)) throw new Error('纵横月票榜暂时无法读取');
  const data = value.result, offset = (opts.page - 1) * 20;
  if (data.rankType !== 1 || data.period !== 2 || data.pageNum !== opts.page || data.pageSize !== 20 || !Number.isInteger(data.rankCount) || Number(data.rankCount) < 0 || Number(data.rankCount) > 10000 || !Array.isArray(data.resultList) || data.resultList.length > 20 || !Array.isArray(data.cateList)) throw new Error('纵横榜单类型或分页资料不一致');
  const categories = [{ id: '', title: '全部分类' }, ...data.cateList.filter(object).filter(row => CATEGORIES.has(String(row.cateFineId)) && text(row.cateFineName, 100)).map(row => ({ id: String(row.cateFineId), title: text(row.cateFineName, 100) }))];
  if (opts.category && !categories.some(c => c.id === opts.category)) throw new Error('该纵横分类暂不可用，请重新选择');
  const items: LibraryBook[] = [], ids = new Set<string>(); let previousRank = offset;
  for (const row of data.resultList) {
    if (!object(row)) continue;
    const id = String(row.bookId), rank = Number(row.orderNo), name = text(row.bookName, 300), author = text(row.pseudonym, 300);
    if (!Number.isInteger(rank) || rank <= previousRank || rank > offset + 20) throw new Error('纵横榜单分页排名不一致');
    previousRank = rank;
    if (!/^\d{1,24}$/.test(id) || !name || !author || row.showStatus === 1 || ids.has(id) || opts.category && String(row.cateFineId) !== opts.category) continue;
    ids.add(id);
    const ref: BookCatalogRef = { provider: 'zongheng', itemId: id, kind: 'web', url: `https://www.zongheng.com/detail/${id}`, rank, metric: typeof row.number === 'number' && Number.isFinite(row.number) && row.number >= 0 ? `月票 ${row.number.toLocaleString('zh-CN')}` : '月票榜' };
    items.push(asCatalogBook(name, author, ref, { cover: publicBookUrl(row.bookCover), intro: text(load(text(row.description)).text()), kind: text(row.cateFineName, 100), latestChapter: text(row.latestChapterName, 500), status: status(row.serialStatus) }));
  }
  if (offset < Number(data.rankCount) && !items.length) throw new Error('纵横榜单未返回可确认的书籍资料');
  return { items, categories, category: opts.category, title: '纵横月票榜', hasMore: data.resultList.length > 0 && opts.page < 10 && offset + 20 < Number(data.rankCount), ...(items.length < data.resultList.length ? { warning: '部分书籍资料暂不可用，已保留可确认的榜单条目。' } : {}) };
}
export function parseZonghengDetail(html: string, ref: BookCatalogRef): LibraryBook {
  const $ = load(html), og = (field: string) => $(`meta[property="og:${field}"],meta[name="og:${field}"]`).first().attr('content') || '', meta = (field: string) => og(`novel:${field}`);
  const url = publicBookUrl(meta('read_url'), ref.url), name = text(meta('book_name'), 300), author = text(meta('author'), 300);
  if (url !== `https://www.zongheng.com/detail/${ref.itemId}` || !name || !author) throw new Error('纵横书籍资料暂时无法读取或条目不一致');
  const description = og('description'), intro = description.match(/观看小说[:：]([\s\S]*?)(?:"$|$)/)?.[1] || '';
  const count = $('.book-info--nums > div').filter((_, el) => /字数/.test($(el).find('i').text())).first();
  return asCatalogBook(name, author, ref, { cover: publicBookUrl(og('image'), ref.url), intro: text(load(intro).text()), kind: text(meta('category'), 300), latestChapter: text(meta('latest_chapter_name'), 500), status: /完结|完本/.test(meta('status')) ? 'completed' : /连载/.test(meta('status')) ? 'ongoing' : undefined, wordCount: count.length ? text(count.find('span').text() + count.find('i').text().replace(/字数/, '字'), 100) : '' });
}
