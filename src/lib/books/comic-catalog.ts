import { load, type CheerioAPI } from 'cheerio';
import { asCatalogBook, BOOK_BOARDS, type BookBoardId, type BookBoardOptions, type BookBoardResponse } from './catalog-model';
import { publicBookUrl } from './sources';
import type { BookCatalogRef, LibraryBook } from './types';

const areas: Partial<Record<BookBoardId, string>> = { 'comic-japan': 'japan', 'comic-china': 'china', 'comic-korea': 'korea', 'comic-europe': 'europe', 'comic-completed': 'wanjie' };
const clean = (text: string) => text.replace(/\s+/g, ' ').trim();
const restricted = (text: string) => /成人|色情|限制[级級]|十八禁|18\s*[禁+＋]|\bR[- ]?18\b/i.test(text);
function imageUrl(value: string | undefined, base: string): string {
  try { const u = new URL(value || '', base); return value && publicBookUrl(u.href) ? u.href : ''; } catch { return ''; }
}
function field($: CheerioAPI, root: ReturnType<CheerioAPI>, label: string) {
  return clean(root.find('dl').filter((_, node) => clean($(node).find('dt').text()).replace(/[\s：:]/g, '') === label).first().find('dd').text());
}
export function comicBoardLocation(opts: BookBoardOptions): string {
  if (opts.category || opts.channel !== 'male') throw new Error('漫画推荐筛选参数无效');
  if (opts.board === 'comic-new') return 'https://ac.qq.com/Rank/comicRank/type/new';
  const area = areas[opts.board]; if (!area) throw new Error('漫画栏目无效');
  const url = new URL(`https://m.manhuagui.com/list/${area}/${opts.page > 1 ? '' : 'view.html'}`);
  if (opts.page > 1) url.search = new URLSearchParams({ page: String(opts.page), catid: '0', ajax: '1', order: 'view' }).toString();
  return url.href;
}
/** Use the platform's own area and view-count ordering, without a synthetic combined rank. */
export function parseComicBoard(html: string, opts: BookBoardOptions): BookBoardResponse {
  const requestUrl = comicBoardLocation(opts), url = `https://m.manhuagui.com/list/${areas[opts.board]}/view.html`, $ = load(html), rows = opts.page > 1 ? $('body > li') : $('#detail > li'), items: LibraryBook[] = [], seen = new Set<string>();
  if (!rows.length && (opts.page === 1 || html.trim())) throw new Error('漫画栏目暂时无法读取或需要网站验证');
  rows.each((_, node) => {
    const row = $(node), link = row.find('a[href]').first(), id = link.attr('href')?.match(/^\/comic\/(\d{1,24})\/?$/)?.[1];
    const name = clean(row.find('h3').text()), author = field($, row, '作者'), kind = field($, row, '类别');
    if (!id || !name || seen.has(id) || restricted([name, kind, row.find('.thumb i').text()].join(' '))) return;
    const state = clean(row.find('.thumb i').text()), completed = state === '完结';
    if (opts.board === 'comic-completed' && !completed) return;
    seen.add(id);
    const ref: BookCatalogRef = { provider: 'manhuagui', itemId: id, kind: 'comic', url: `https://m.manhuagui.com/comic/${id}/`, metric: completed ? '已完结' : kind || '漫画' };
    items.push(asCatalogBook(name, author, ref, { cover: imageUrl(row.find('img').attr('data-src') || row.find('img').attr('src'), requestUrl), kind, latestChapter: field($, row, '更新至'), ...(completed || state === '连载' ? { status: completed ? 'completed' : 'ongoing' } : {}) }));
  });
  const count = Number(html.match(/var\s+pageCount\s*=\s*(\d+)/)?.[1]);
  return { items, hasMore: opts.page < 10 && (Number.isFinite(count) ? opts.page < count : rows.length === 20), title: `看漫画 · ${BOOK_BOARDS[opts.board].title} · 按浏览次数浏览`, url, categories: [], category: '', fetchedAt: Date.now() };
}
export function parseComicDetail(html: string, ref: BookCatalogRef): LibraryBook {
  const $ = load(html);
  if (ref.provider === 'qqcomic') {
    const name = clean($('.works-intro-title strong').first().text()), author = clean($('.works-intro-digi .first em').first().text());
    if (!name) throw new Error('漫画详情暂时无法读取');
    const kind = clean($('.works-intro-tags a[title]').map((_, node) => $(node).attr('title')).get().join(' / ')), status = clean($('.works-intro-status').text());
    if (restricted([name, kind, status].join(' '))) throw new Error('该作品不在普通漫画推荐范围内');
    return asCatalogBook(name, author, ref, { cover: imageUrl($('.works-cover img').first().attr('src'), ref.url), intro: clean($('.works-intro-short').text()).slice(0, 16000), kind, ...(status.includes('完结') ? { status: 'completed' } : status.includes('连载') ? { status: 'ongoing' } : {}) });
  }
  const name = clean($('h1').first().text()), author = field($, $('.book-detail .cont-list'), '作者'), kind = field($, $('.book-detail .cont-list'), '类别'), state = clean($('.book-detail .thumb i').text());
  if (!name || !$('.book-detail').length) throw new Error('漫画详情暂时无法读取');
  if (restricted([name, kind, state].join(' '))) throw new Error('该作品不在普通漫画推荐范围内');
  return asCatalogBook(name, author, ref, { cover: imageUrl($('.book-detail .thumb img').attr('src'), ref.url), intro: clean($('#bookIntro').text()).slice(0, 16000), kind, latestChapter: field($, $('.book-detail .cont-list'), '更新至'), ...(state === '完结' || state === '连载' ? { status: state === '完结' ? 'completed' : 'ongoing' } : {}) });
}
/** Tencent publishes a fixed new-work chart. Slice it locally while preserving native ranks. */
export function parseNewComicRefs(html: string): BookCatalogRef[] {
  const $ = load(html), rows = $('.tabs-panel').first().find('li'), refs: BookCatalogRef[] = [], seen = new Set<string>();
  rows.each((_, node) => {
    const row = $(node), link = row.find('a.mod-rank-name').first(), id = link.attr('href')?.match(/^\/Comic\/ComicInfo\/id\/(\d{1,24})\/?$/)?.[1], rank = Number(row.find('sub').text());
    if (!id || seen.has(id) || !Number.isInteger(rank) || rank < 1 || rank > 10000 || restricted(link.text())) return;
    seen.add(id); refs.push({ provider: 'qqcomic', itemId: id, kind: 'comic', url: `https://ac.qq.com/Comic/ComicInfo/id/${id}`, rank, metric: '腾讯动漫新作榜' });
  });
  if (!refs.length) throw new Error('新作榜暂时无法读取或需要网站验证');
  return refs;
}
