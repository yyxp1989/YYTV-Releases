import type { BookCatalogProvider, BookCatalogRef, LibraryBook } from './types';
import { bookIdentity } from './sources';
export { validBookCatalog } from './catalog-validation';

export const BOOK_CATALOG_PROVIDERS: Record<BookCatalogProvider, string> = { qidian: '起点', fanqie: '番茄', zongheng: '纵横', jinjiang: '晋江', douban: '豆瓣读书', manhuagui: '看漫画', qqcomic: '腾讯动漫', mangadex: 'MangaDex', dc: 'DC' };
export type LibrarySection = 'featured' | 'web' | 'publication' | 'comic' | 'shelf';
export type BookDiscoverySection = Exclude<LibrarySection, 'shelf'>;
export const LIBRARY_SECTIONS: { id: LibrarySection; title: string }[] = [{ id: 'featured', title: '精选' }, { id: 'web', title: '网络小说' }, { id: 'publication', title: '出版图书' }, { id: 'comic', title: '漫画' }, { id: 'shelf', title: '我的书架' }];
export const BOOK_BOARDS = {
  'qidian-month': { provider: 'qidian', title: '起点月票榜', section: 'web', description: '按起点月票排名浏览' },
  'qidian-sales': { provider: 'qidian', title: '起点畅销榜', section: 'web', description: '起点畅销作品' },
  'qidian-category': { provider: 'qidian', title: '起点分类推荐', section: 'web', description: '按起点原生分类浏览作品' },
  'fanqie-read': { provider: 'fanqie', title: '番茄阅读榜', section: 'web', description: '按平台在读数据排名' },
  'fanqie-new': { provider: 'fanqie', title: '番茄新书榜', section: 'web', description: '发现正在上榜的新作' },
  'zongheng-month': { provider: 'zongheng', title: '纵横月票榜', section: 'web', description: '纵横中文网 · 当前月票排行' },
  'jinjiang-month': { provider: 'jinjiang', title: '晋江月榜', section: 'web', description: '晋江月度作品积分榜' },
  'jinjiang-total': { provider: 'jinjiang', title: '晋江总分榜', section: 'web', description: '晋江总分排行榜' },
  'jinjiang-gold': { provider: 'jinjiang', title: '晋江收入金榜', section: 'web', description: '晋江收入金榜' },
  'jinjiang-completed': { provider: 'jinjiang', title: '晋江完结金榜', section: 'web', description: '寻找已完结的作品' },
  'douban-hot': { provider: 'douban', title: '出版热门', section: 'publication', description: '豆瓣每月热门图书' },
  'douban-top': { provider: 'douban', title: '豆瓣图书 Top 250', section: 'publication', description: '跨类别的经典与高分图书' },
  'comic-japan': { provider: 'mangadex', title: '日漫人气', section: 'comic', description: 'MangaDex · 日本原创漫画收藏热度' },
  'comic-china': { provider: 'mangadex', title: '国漫热门', section: 'comic', description: 'MangaDex · 中国原创漫画收藏热度' },
  'comic-korea': { provider: 'mangadex', title: '韩漫热门', section: 'comic', description: 'MangaDex · 韩国原创漫画收藏热度' },
  'comic-europe': { provider: 'dc', title: '欧美精选', section: 'comic', description: 'DC · 欧美漫画近期出版精选' },
  'comic-new': { provider: 'qqcomic', title: '新作推荐', section: 'comic', description: '腾讯动漫 · 新作榜当周顺序' },
  'comic-completed': { provider: 'mangadex', title: '完结佳作', section: 'comic', description: 'MangaDex · 已完结漫画收藏热度' },
} as const;
export type BookBoardId = keyof typeof BOOK_BOARDS;
export const BOOK_BOARD_ORDER: Record<BookDiscoverySection, BookBoardId[]> = {
  featured: ['qidian-month', 'qidian-sales', 'fanqie-read', 'fanqie-new', 'douban-hot', 'douban-top', 'jinjiang-month', 'zongheng-month'],
  web: ['qidian-month', 'qidian-sales', 'fanqie-read', 'fanqie-new', 'jinjiang-month', 'jinjiang-completed', 'jinjiang-total', 'jinjiang-gold', 'zongheng-month'],
  publication: ['douban-hot', 'douban-top'],
  comic: ['comic-japan', 'comic-china', 'comic-korea', 'comic-europe', 'comic-new', 'comic-completed'],
};
// Official mobile category IDs; subcategories are separate recommendations, not fabricated ranks.
export const QIDIAN_CATEGORIES = [
  { id: '', title: '全部分类' }, { id: '9', title: '科幻' }, { id: '9-253', title: '末世危机' },
  { id: '22-44', title: '幻想修仙' }, { id: '9-251', title: '时空穿梭' }, { id: '5-22', title: '架空历史' },
  { id: '21', title: '玄幻' }, { id: '22', title: '仙侠' }, { id: '4', title: '都市' },
  { id: '5', title: '历史' }, { id: '1', title: '奇幻' }, { id: '2', title: '武侠' },
  { id: '7', title: '游戏' }, { id: '10', title: '悬疑灵异' }, { id: '20109', title: '诸天无限' },
  { id: '12', title: '轻小说' }, { id: '15', title: '现实' }, { id: '6', title: '军事' }, { id: '8', title: '体育' },
];
export const qidianCategories = (board: BookBoardId) => QIDIAN_CATEGORIES.filter(c => board === 'qidian-category' ? !!c.id : !c.id.includes('-'));
export interface BookBoardOptions { board: BookBoardId; page: number; channel: 'male' | 'female'; category: string }
export interface BookBoardResponse {
  items: LibraryBook[]; hasMore: boolean; title: string; url: string; fetchedAt: number;
  categories: { id: string; title: string }[]; category: string; stale?: boolean; warning?: string;
}
export function readBookBoardOptions(params: URLSearchParams): BookBoardOptions {
  const board = params.get('board') || 'douban-hot', page = Number(params.get('page') || 1), channel = params.get('channel') || 'male', category = params.get('category') || '';
  if (!Object.hasOwn(BOOK_BOARDS, board) || !Number.isInteger(page) || page < 1 || page > 10 || !['male', 'female'].includes(channel) || !/^[\w-]{0,40}$/.test(category)) throw new Error('图书榜单参数无效');
  return { board: board as BookBoardId, page, channel: channel as 'male' | 'female', category };
}
export function catalogRecordId(name: string, author: string, ref: BookCatalogRef) { return ref.kind === 'publication' ? `book-edition-douban-${ref.itemId}` : bookIdentity(name, author, ref.kind === 'comic' ? 'comic' : 'text'); }
export function catalogOnly(book: LibraryBook): boolean { return !!book.catalog && book.sourceId === `catalog:${book.catalog.provider}`; }
export function asCatalogBook(name: string, author: string, ref: BookCatalogRef, fields: Partial<LibraryBook> = {}): LibraryBook {
  return { name, author, sourceId: `catalog:${ref.provider}`, sourceName: BOOK_CATALOG_PROVIDERS[ref.provider], bookUrl: ref.url, cover: '', intro: '', kind: '', wordCount: '', latestChapter: '', ...fields, ...(ref.kind === 'comic' ? { contentType: 'comic' } : {}), id: catalogRecordId(name, author, ref), catalog: ref };
}
const normalizedTitle = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s《》「」【】]/g, '');
const normalizedAuthor = (s: string) => normalizedTitle(s.replace(/^(?:作者[:：]?\s*|\[[^\]]{1,12}\]|【[^】]{1,12}】|\([^)]{1,12}\)|（[^）]{1,12}）)\s*/g, ''));
export function catalogVersionMatch(target: LibraryBook, candidate: LibraryBook): 'verified' | 'unverified' | false {
  if ((target.contentType === 'comic') !== (candidate.contentType === 'comic')) return false;
  // A source's exact platform identity can verify a comic even when it omits the author.
  // No title-only fallback: a different domain or work ID still requires title and author.
  if (target.contentType === 'comic' && target.catalog?.provider === 'manhuagui') {
    try { const u = new URL(candidate.bookUrl); if (['m.manhuagui.com', 'www.manhuagui.com'].includes(u.hostname) && /^https?:$/.test(u.protocol) && !u.port && !u.username && !u.password && u.pathname === `/comic/${target.catalog.itemId}/`) return 'verified'; } catch { /* Check ordinary metadata below. */ }
  }
  if (target.contentType === 'comic' && target.catalog?.provider === 'mangadex') {
    try { const u = new URL(candidate.bookUrl); if (!u.port && !u.username && !u.password && u.protocol === 'https:' && (u.hostname === 'api.mangadex.org' && u.pathname === `/manga/${target.catalog.itemId}` || u.hostname === 'mangadex.org' && u.pathname === `/title/${target.catalog.itemId}`)) return 'verified'; } catch { /* Fall back to title and author. */ }
  }
  if (!target.author || !candidate.author || normalizedTitle(target.name) !== normalizedTitle(candidate.name) || normalizedAuthor(target.author) !== normalizedAuthor(candidate.author)) return false;
  if (target.catalog?.kind !== 'publication') return 'verified';
  const ref = target.catalog;
  if (ref.isbn && candidate.isbn) return ref.isbn.replace(/[-\s]/g, '') === candidate.isbn.replace(/[-\s]/g, '') ? 'verified' : false;
  if (ref.publisher && candidate.publisher && normalizedTitle(ref.publisher) !== normalizedTitle(candidate.publisher)) return false;
  if (ref.translator && candidate.translator && normalizedTitle(ref.translator) !== normalizedTitle(candidate.translator)) return false;
  return 'unverified';
}
/** Keep a catalog edition's identity while using an explicitly matched reading location. */
export function attachCatalogVersion(target: LibraryBook, candidate: LibraryBook): LibraryBook {
  return { ...target, ...candidate, id: target.id, name: target.name, author: target.author, catalog: target.catalog, cover: target.cover || candidate.cover, intro: target.intro || candidate.intro };
}
