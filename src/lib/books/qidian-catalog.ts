import { load } from 'cheerio';
import { asCatalogBook, BOOK_BOARDS, qidianCategories, type BookBoardOptions, type BookBoardResponse } from './catalog-model';
import { object, publicBookUrl } from './sources';
import type { BookCatalogRef, LibraryBook } from './types';

const text = (v: unknown, limit = 12000) => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, limit) : '';
export const qidianStatus = (v: unknown) => /完本|完结/.test(text(v)) ? 'completed' as const : /连载/.test(text(v)) ? 'ongoing' as const : undefined;
/** Read the JSON payload, never the executable scripts or unrelated promotional carousels. */
export function qidianPageData(html: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(load(html)('script#vite-plugin-ssr_pageContext[type="application/json"]').text());
    if (object(value) && object(value.pageContext) && object(value.pageContext.pageProps) && object(value.pageContext.pageProps.pageData)) return value.pageContext.pageProps.pageData;
  } catch { /* Challenge, malformed data or changed markup. */ }
  throw new Error('起点当前需要网站验证或暂时无法读取');
}
export function qidianBoardLocation(opts: BookBoardOptions) {
  const categories = qidianCategories(opts.board), category = categories.find(c => c.id === opts.category);
  if (!category) throw new Error('起点分类无效，请重新选择');
  const [catId, subCatId] = opts.category.split('-'), isCategory = opts.board === 'qidian-category';
  const rank = opts.board === 'qidian-sales' ? 'hotsales' : 'yuepiao';
  const url = isCategory ? `https://m.qidian.com/category/catid${catId || '-1'}/${subCatId ? `subcatid${subCatId}-male/` : ''}` : `https://m.qidian.com/rank/${rank}/${catId ? `catid${catId}/` : ''}`;
  const api = new URL(isCategory ? 'https://m.qidian.com/webcommon/category/list' : `https://m.qidian.com/webcommon/rank/${rank}list`);
  api.search = new URLSearchParams({ gender: 'male', pageNum: String(opts.page), catId: catId || '-1', ...(subCatId ? { subCatId } : {}) }).toString();
  return { url, api, categories, category: opts.category, title: isCategory ? `起点 · ${category.title === '全部分类' ? '全部作品' : category.title}` : BOOK_BOARDS[opts.board].title };
}
export function parseQidianRecords(data: unknown, opts: BookBoardOptions): Pick<BookBoardResponse, 'items' | 'hasMore'> {
  if (!object(data) || !Array.isArray(data.records) || Number(data.pageNum) !== opts.page || ![0, 1, false, true].includes(data.isLast as number)) throw new Error('起点榜单页码或数据暂时无法读取');
  const location = qidianBoardLocation(opts), catId = opts.category.split('-')[0];
  const rows = data.records.slice(0, 20), items: LibraryBook[] = [];
  for (const row of rows) {
    if (!object(row)) continue;
    const id = String(row.bid), name = text(row.bName, 300), author = text(row.bAuth, 300);
    if (!/^\d{1,24}$/.test(id) || !name || !author) continue;
    // A changed endpoint must not silently return the full-site chart for a selected genre.
    if (catId && String(row.catId) !== catId) throw new Error('起点未返回所选分类的书目，请稍后重试');
    const rank = Number(row.rankNum);
    const ref: BookCatalogRef = { provider: 'qidian', itemId: id, kind: 'web', url: `https://www.qidian.com/book/${id}/`, ...(opts.board !== 'qidian-category' && Number.isInteger(rank) && rank > 0 && rank <= 10000 ? { rank, metric: text(row.rankCnt, 100) || location.title } : {}) };
    items.push(asCatalogBook(name, author, ref, { cover: publicBookUrl(`https://bookcover.yuewen.com/qdbimg/349573/${id}/180`, location.url), intro: text(row.desc), kind: [text(row.cat, 100), text(row.subCat, 100)].filter(Boolean).join(' / '), wordCount: text(row.cnt, 100), status: qidianStatus(row.state) }));
  }
  if (rows.length && !items.length || !rows.length && opts.page === 1) throw new Error('起点暂无可确认的分类书目，请稍后重试');
  return { items, hasMore: items.length > 0 && opts.page < 10 && !data.isLast };
}
